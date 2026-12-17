import test from 'node:test'
import assert from 'node:assert/strict'
import { bindMessages, handleMessages, transcript } from './messages.mjs'

const user = {seq:1,type:'user/message',data:{content:[{type:'text',text:'Hello'}],source:{kind:'user',rpcId:'msg_1'}}}
const answer = {seq:2,type:'assistant/message',data:{message:{content:[{type:'text',text:'Hello back'}]}}}
test('history excludes internal context and draft reasoning',()=>{
  const context={...user,data:{...user.data,source:{kind:'context'}}}
  const rows=transcript([context,user,answer])
  assert.deepEqual(rows.map(m=>m.type),['user','assistant'])
  assert.equal(rows[1].content[0].text,'Hello back')
})
test('known session receives incremental stream, without replay or cross-session duplicates',async t=>{
  const frames=[],sent=[]
  let notify,reply
  const client={cwd:'/project',list:async()=>[{sessionId:'test',cwd:'/project'}],
    onFrame(fn){notify=fn;return ()=>{}},
    follow(){notify({type:'session/event',sessionId:'test',event:user})},
    history:async()=>[user],prompt:async(...args)=>{sent.push(args);return {accepted:true}}}
  const dispose=bindMessages({client,emit:e=>frames.push(e)})
  t.after(dispose)
  const request=(path,body)=>handleMessages({client,url:new URL('http://localhost/api/session/ses_test/'+path),body,
    req:{method:body?'POST':'GET'},json:(value,status=200)=>{reply={value,status}}})
  await request('message');assert.equal(reply.value.data.length,1);assert.equal(frames.length,0)
  await request('prompt',{id:'msg_2',text:'steer',files:[]});assert.deepEqual(sent,[['test','steer','msg_2']])
  const send=(event,stream,sessionId='test')=>notify({sessionId,type:'session/event',event,stream})
  const chunk={type:'assistant/chunk',data:{chunk:{type:'text-delta',text:'Hello'}}}
  send(chunk,{index:0,attemptId:'attempt'});send(chunk,{index:0,attemptId:'attempt'})
  send(answer);send(answer);send({...answer,seq:3},null,'other');send({seq:3,type:'turn/end',data:{reason:'completed'}})
  assert.deepEqual(frames.map(e=>e.type),['session.execution.started','session.step.started','session.text.started','session.text.delta','session.text.ended','session.step.ended','session.execution.succeeded'])
  assert.equal(frames[4].data.text,'Hello back')
  await request('prompt',{text:'bad',files:[{}]});assert.equal(reply.status,400);assert.equal(sent.length,1)
})
