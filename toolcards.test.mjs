import test from 'node:test'
import assert from 'node:assert/strict'
import {bindMessages,handleMessages,transcript} from './messages.mjs'

const call=(seq,name='write',args={file_path:'hello.txt',content:'Hello'})=>({
  seq,time:seq*100,type:'tool/call',data:{turn:1,step:1,callId:`id${seq}`,name,arguments:JSON.stringify(args)},
})
const result=(seq,id,text,error)=>({
  seq,time:seq*100,type:'tool/result',data:{turn:1,step:1,error,meta:{private:'omit-me'},
    message:{toolCallId:`id${id}`,isError:!!error,content:[{type:'text',text},{type:'image',data:'omit-me'}]}},
})
const end={seq:9,time:900,type:'turn/end',data:{reason:'interrupted'}}

test('native tool history pairs parallel calls in call order; errors include clickable details',()=>{
  const rows=transcript([call(1),call(2,'bash',{command:'false'}),result(3,2,'exit 1',{reason:'Failed',code:'ERR'}),result(4,1,'Saved'),result(5,1,'duplicate')])
  assert.deepEqual(rows.map(r=>r.finish),['tool-calls','tool-calls'])
  const [write,bash]=rows.map(r=>r.content[0])
  assert.equal(write.type,'tool')
  assert.equal(write.name,'dsh.write')
  assert.equal(write.state.status,'completed')
  assert.equal(write.state.input.arguments.file_path,'hello.txt')
  assert.match(write.state.content[0].text,/Saved/)
  assert.equal(write.time.completed,400)
  assert.equal(bash.state.status,'error')
  assert.match(bash.state.error.message,/Failed.*false.*exit 1/s)
  assert.doesNotMatch(JSON.stringify(rows),/omit-me|duplicate/)
})

test('bounded sanitized previews, no private tool metadata or raw malformed input',()=>{
  const malformed=call(3);malformed.data.arguments='not JSON: omit-me'
  const rows=transcript([
    call(1,'write',{headers:{Authorization:'omit-me'},api_key:'omit-me',content:'x'.repeat(100000)}),
    result(2,1,'Bearer omit-me\nhttps://user:omit-me@example.com\nPASSWORD=omit-me\n'+'y'.repeat(100000),{reason:'token=omit-me'}),
    malformed,call(4,'read',{file_path:'/project/.env.local'}),result(5,4,'SOMETHING=omit-me'),end,
  ])
  const json=JSON.stringify(rows)
  assert.doesNotMatch(json,/omit-me/)
  assert.match(json,/redacted/)
  assert.match(json,/truncated/)
  assert.ok(json.length<30000)
  assert.match(rows[1].content[0].state.error.message,/without a tool result/)
})

async function stream(t,history=[]) {
  const frames=[]
  let notify,rows
  const client={cwd:'/project',list:async()=>[{sessionId:'test',cwd:'/project'}],
    onFrame(fn){notify=fn},follow(){},history:async()=>history}
  t.after(bindMessages({client,emit:e=>frames.push(e)}))
  await handleMessages({client,url:new URL('http://localhost/api/session/ses_test/message'),req:{method:'GET'},json:r=>{rows=structuredClone(r.data)}})
  return {rows,frames,send:event=>notify({sessionId:'test',type:'session/event',event})}
}

test('live calls send native lifecycle, sanitized inputs and v2 results without text placeholders',async t=>{
  const {frames,send}=await stream(t)
  const events=[call(1,'write',{password:'omit-me',file_path:'hello.txt'}),call(2,'read'),result(3,2,'read'),result(4,1,'write failed',{reason:'Denied'}),end]
  for(const event of events) {send(event);send(event)}
  assert.deepEqual(frames.map(f=>f.type.slice(8)),['execution.started',
    'step.started','tool.input.started','tool.input.ended','tool.called',
    'step.started','tool.input.started','tool.input.ended','tool.called',
    'tool.success','step.ended','tool.failed','step.ended','execution.interrupted'])
  assert.doesNotMatch(JSON.stringify(frames),/omit-me/)
  for(const row of transcript(events)) {
    const part=row.content[0]
    const [start,input,called,done]=frames.filter(f=>f.data.id===part.id)
    assert.equal(start.data.name,part.name)
    assert.equal(input.data.text,JSON.stringify(part.state.input))
    assert.deepEqual(called.data.input,part.state.input)
    assert.equal(done.data.assistantMessageID,row.id)
    assert.equal(done.durable.version,2)
    assert.deepEqual(done.data.content,part.state.content)
    assert.deepEqual(done.data.error,part.state.error)
  }
})

test('results after opening history update the existing tool; interruption settles pending calls',async t=>{
  const {rows,frames,send}=await stream(t,[call(1),call(2)])
  assert.equal(rows[1].content[0].state.status,'running')
  send(call(2));send(result(3,1,'done'));send(end)
  assert.equal(frames[0].type,'session.tool.success')
  assert.equal(frames[0].data.id,rows[1].content[0].id)
  assert.equal(frames[2].type,'session.tool.failed')
  assert.equal(frames[2].data.id,rows[0].content[0].id)
})

test('injected context shows only its source in history and live updates, once per event', async t => {
  const {frames,send}=await stream(t)
  const events=['time-context','skill-invocation','agent-instructions'].map((kind,i)=>({
    type:'user/message',seq:i+1,time:100+i,surfaceOp:'append',
    data:{source:{kind,name:'check-demo',sections:[{text:'private-section'}]},content:[{type:'text',text:'private-body'}]},
  }))
  events.push({...events[0],seq:4,surfaceOp:'replace'})
  for(const event of events){send(event);send(event)}
  const expected=['上下文注入 · time-context','加载技能 · check-demo','上下文注入 · agent-instructions']
  const history=transcript(events)
  assert.deepEqual(history.map(row=>row.description),expected)
  assert.deepEqual(frames.map(frame=>frame.data.description),expected)
  assert.ok(frames.every(frame=>frame.type==='session.synthetic'))
  assert.doesNotMatch(JSON.stringify({history,frames}),/private-section|private-body/)
})
