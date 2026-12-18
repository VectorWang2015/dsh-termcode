import {promptParts} from './images.mjs'
import {randomUUID} from 'node:crypto'
import {sessionID, dshID, findSession} from './sessions.mjs'

const bridges = new WeakMap()
const model = {providerID:'dsh',id:'dsh'}
const tokens = {input:0,output:0,reasoning:0,cache:{read:0,write:0}}
const textOf = content => typeof content === 'string' ? content : (content ?? []).filter(p=>p.type==='text').map(p=>p.text).join('\n')
const created = e => Number.isFinite(e.time) ? e.time : Date.now()
const msgID = e => `msg_${e.seq ?? randomUUID()}`
// Only expose producer names, never the injected text, instructions or source metadata.
function contextNotice(e) {
  const source = (e.data.message ?? e.data).source
  if (e.surfaceOp !== 'append' || typeof source?.kind !== 'string' ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(source.kind) ||
      ['user','compaction','compaction-checkpoint','goal','subagent-report','subagent-settled'].includes(source.kind)) return
  const label = source.kind === 'skill-invocation' && /^[a-z0-9-]{1,80}$/.test(source.name ?? '')
    ? `加载技能 · ${source.name}` : `上下文注入 · ${source.kind}`
  return {type:'synthetic',id:msgID(e),description:label,text:label,time:{created:created(e)}}
}
function user(e) {
  const m=e.data.message ?? e.data
  if (m.source?.kind!=='user') return
  const images = Array.isArray(m.content) ? m.content.filter(p=>p.type==='image') : []
  const text = [textOf(m.content), ...images.map((_,i)=>`[Image ${i+1}]`)].filter(Boolean).join(' ')
  return {type:'user',id:msgID(e),text,time:{created:created(e)}}
}
function assistant(text,id,t) {
  return {type:'assistant',id,agent:'build',model,content:[{type:'text',text}],tokens,finish:'stop',time:{created:t,completed:t}}
}
// GenericTool shows primitive arguments even when collapsed. Keep DSH arguments
// nested and namespace names so write/read/bash don't use incompatible renderers.
const hidden = '[redacted]'
const sensitive = /password|passwd|passphrase|secret|token|api[_ -]?key|authorization|cookie|private[_ -]?key|credential|access[_ -]?key|signature|^env$|\b(?:pwd|auth|sessionid)\b/i
const sensitivePath = /(?:^|[\\/\s"'])(?:\.env(?:\.|\b)|\.netrc|\.npmrc|id_(?:rsa|ed25519)|credentials?\b)|\.(?:pem|p12|key)\b/i
function preview(value,limit=8192) {
  const text=String(value)
  if (/-----BEGIN [^\n]*PRIVATE KEY-----/.test(text.slice(0,limit))) return hidden
  const lines=text.slice(0,limit).split('\n',121)
  const safe=lines.slice(0,120).join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'')
    .replace(/(https?:\/\/)[^/\s@]+@/gi,'$1[redacted]@')
    .replace(/\b(?:Bearer|Basic)\s+[^\s"']+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w.-]+/gi,hidden)
    .split('\n').map(line=>sensitive.test(line) ? hidden : line).join('\n')
  return safe.slice(0,limit)+(text.length>limit || lines.length>120 || safe.length>limit?'\n… [truncated]':'')
}
function toolInput(raw) {
  let args=raw ?? {}
  if(typeof args==='string') {
    if(args.length>1024*1024) return {arguments:{notice:'[truncated: large arguments]'}}
    try {args=JSON.parse(args)} catch {return {arguments:{notice:'[invalid JSON]'}}}
  }
  if([args?.file_path,args?.filePath,args?.path,args?.command].some(v=>typeof v==='string' && sensitivePath.test(v))) {
    return {arguments:{notice:hidden}}
  }
  let remaining=4096, nodes=100
  function clean(value,depth=0) {
    if(typeof value==='string') {
      const text=preview(value,remaining)
      remaining-=text.length
      return text
    }
    if(!value || typeof value!=='object') return value
    if(depth>=6) return '[truncated]'
    const out=Array.isArray(value)?[]:Object.create(null)
    for(const key in value) {
      if(!Object.hasOwn(value,key)) continue
      if(--nodes<0 || remaining<1) {
        if(Array.isArray(out)) out.push('[truncated]')
        else out['…']='[truncated]'
        break
      }
      remaining=Math.max(0,remaining-Math.min(key.length,80))
      if(['__proto__','constructor','prototype'].includes(key)) continue
      out[preview(key,80)]=sensitive.test(key) ? hidden : clean(value[key],depth+1)
    }
    return out
  }
  return {arguments:clean(args)}
}
function toolCall(e) {
  const t=created(e), id=msgID(e)
  const part={type:'tool',id:`tool_${id}`,name:`dsh.${String(e.data.name).replace(/[^\w.-]/g,'_').slice(0,100)}`,
    executed:false,time:{created:t,ran:t},state:{status:'running',input:toolInput(e.data.arguments),metadata:{}}}
  return {type:'assistant',id,agent:'build',model,content:[part],time:{created:t}}
}
function toolResult(row,e) {
  const part=row.content[0], input=part.state.input
  const d=e.data, message=d.message ?? {}
  const failed=e.type==='turn/end' || message.isError || d.error
  let text=''
  if(typeof message.content==='string') text=message.content
  else for(const block of message.content ?? []) {
    const chunk=block?.type==='text' && typeof block.text==='string' ? block.text : '[non-text content omitted]'
    text+=(text?'\n':'')+chunk.slice(0,8193)
    if(text.length>8192) break
  }
  const redact=input.arguments?.notice===hidden
  const output=redact ? hidden : preview(text) || (failed?'':'[no output]')
  const state={status:failed?'error':'completed',input,metadata:{},content:[{type:'text',text:output}]}
  // InlineTool routes clicks on failed calls to the error panel, not GenericTool.
  if(failed) {
    const reason=e.type==='turn/end'?'Turn ended without a tool result':redact?'Tool failed':preview(d.error?.reason || d.error?.code || 'Tool failed',512)
    // OpenCode reserves specific phrases for its own non-expandable permission dismissals.
    const detail=[reason,`arguments: ${JSON.stringify(input.arguments,null,2)}`,output].filter(Boolean).join('\n')
      .replace(/QuestionRejectedError|rejected permission|specified a rule|user dismissed/g,phrase=>phrase[0].toUpperCase()+phrase.slice(1).toLowerCase())
    state.error={type:'ToolError',message:detail}
  }
  part.state=state
  row.time.completed=part.time.completed=created(e)
  row.finish='tool-calls';row.tokens=tokens;row.cost=0
}
// Fold calls by DSH callId, not adjacency: parallel tools can finish in any order.
function foldTools(calls,e,onStart,onEnd) {
  if(e.type==='tool/call') {
    const row=toolCall(e)
    calls.set(e.data.callId,row)
    onStart(row)
  } else if(e.type==='tool/result' || e.type==='turn/end') {
    const ids=e.type==='turn/end'?calls.keys():[e.data.message?.toolCallId]
    for(const id of ids) {
      const row=calls.get(id)
      if(!row) continue
      calls.delete(id)
      toolResult(row,e)
      onEnd(row)
    }
  }
}
export function transcript(events) {
  return historyRows(events,new Map())
}
function historyRows(events,calls) {
  const rows=[]
  for (const e of events) {
    if(e.type==='user/message') {
      const row=user(e) ?? contextNotice(e);if(row) rows.push(row)
    } else if(e.type==='assistant/message') {
      const text=textOf(e.data.message?.content)
      if(text) rows.push(assistant(text,msgID(e),created(e)))
    } else foldTools(calls,e,row=>rows.push(row),()=>{})
  }
  return rows
}
function makeStream(sid,emit) {
  const calls=new Map()
  const send=(type,data={},extra)=>emit({type:'session.'+type,data:{sessionID:sid,...data},...extra})
  function startTool(row) {
    finish(partial)
    start()
    const part=row.content[0], ref={assistantMessageID:row.id,id:part.id}, stamp={created:row.time.created}
    send('step.started',{assistantMessageID:row.id,started:row.time.created,agent:row.agent,model},stamp)
    send('tool.input.started',{...ref,name:part.name},stamp)
    send('tool.input.ended',{...ref,text:JSON.stringify(part.state.input)},stamp)
    send('tool.called',{...ref,input:part.state.input,executed:false},stamp)
  }
  function endTool(row) {
    const part=row.content[0], {content,error,metadata}=part.state
    const stamp={created:row.time.completed}
    send(error?'tool.failed':'tool.success',{assistantMessageID:row.id,id:part.id,content,metadata,executed:false,...(error?{error}:{})},
      {...stamp,durable:{version:2}})
    send('step.ended',{assistantMessageID:row.id,finish:row.finish,cost:0,tokens},stamp)
  }
  let assistantMessageID, partial='', running=false, attempt, index=-1
  const pending=new Set()
  function start() {
    if (!running) send('execution.started')
    running=true
  }
  function begin(e) {
    start()
    if(assistantMessageID) return
    assistantMessageID=msgID(e)
    send('step.started',{assistantMessageID,started:created(e),agent:'build',model})
    send('text.started',{assistantMessageID,ordinal:0})
  }
  function finish(text) {
    if(!assistantMessageID) return
    send('text.ended',{assistantMessageID,ordinal:0,text:text || partial})
    send('step.ended',{assistantMessageID,finish:'stop',cost:0,tokens})
    assistantMessageID=undefined;partial=''
  }
  return {cursor:-1,pending,restore:events=>historyRows(events,calls),accept({event:e,stream}) {
    if(!e) return
    if(Number.isFinite(e.seq)) {
      if(e.seq<=this.cursor) return
      this.cursor=e.seq
    }
    const d=e.data ?? {}
    if(e.type==='turn/start') start()
    if(e.type==='user/message') {
      const notice=contextNotice(e)
      if (notice) {
        send('synthetic',{description:notice.description,text:notice.text},{created:notice.time.created})
        return
      }
      const row=user(e);if(!row) return
      const id=(d.message??d).source?.rpcId
      const inboxID=pending.has(id)?id:row.id
      pending.delete(inboxID)
      send('inbox.enqueued',{inboxID,item:{type:'user',payload:{text:row.text},delivery:'steer'}})
      send('inbox.delivered',{inboxID})
    }
    if(e.type==='assistant/chunk' && d.chunk?.type==='text-delta') {
      if(stream) {
        if(stream.attemptId!==attempt){attempt=stream.attemptId;index=-1}
        if(stream.index<=index) return
        index=stream.index
      }
      begin(e)
      const delta=d.chunk.text ?? d.chunk.delta ?? ''
      partial+=delta;send('text.delta',{assistantMessageID,ordinal:0,delta})
    }
    if(e.type==='assistant/message') {
      const text=textOf(d.message?.content)
      if(text || assistantMessageID){begin(e);finish(text)}
    }
    foldTools(calls,e,startTool,endTool)
    if(e.type==='turn/end') {
      finish(partial)
      if(/cancel|interrupt|abort/i.test(d.reason)) send('execution.interrupted',{reason:'user'})
      else if(/fail|error/i.test(d.reason)) send('execution.failed',{error:{name:'UnknownError',data:{message:'DSH turn failed'}}})
      else send('execution.succeeded')
      running=false
    }
  }}
}
export function bindMessages({client,emit}) {
  let active
  const off=client.onFrame(frame=>{
    if(!active || frame.sessionId!==active.id || frame.type!=='session/event') return
    if(active.buffer) active.buffer.push(frame)
    else active.stream.accept(frame)
  })
  const open=async id=>{
    if(active?.id===id) return active.ready
    const state={id,stream:makeStream(sessionID(id),emit),buffer:[]}
    active=state
    state.ready=(async()=>{
      await client.follow(id)
      const events=await client.history(id)
      const rows=state.stream.restore(events)
      state.stream.cursor=events.at(-1)?.seq ?? -1
      if(active===state) for(const frame of state.buffer) state.stream.accept(frame)
      state.buffer=null
      return {stream:state.stream,rows}
    })().catch(err=>{if(active===state) active=undefined;throw err})
    return state.ready
  }
  bridges.set(client,{open,current:()=>active?.id})
  return ()=>{off?.();bridges.delete(client)}
}
export async function handleMessages({req,url,client,body,json}) {
  const m=/^\/api\/session\/([^/]+)\/(message|prompt|inbox|wait)$/.exec(url.pathname)
  if(!m) return false
  const [,sid,action]=m, id=dshID(sid)
  if(!id || !await findSession(client,sid)) {json({message:'Session not found'},404);return true}
  const bridge=bridges.get(client)
  if(action==='message' && req.method==='GET') {
    const existing=bridge.current()===id
    const initial=await bridge.open(id)
    const rows=existing?transcript(await client.history(id)):initial.rows
    // The OpenCode client reverses newest-first pages for display.
    json({data:rows.toReversed(),cursor:{}})
  } else if(action==='prompt' && req.method==='POST') {
    const parts=promptParts(body ?? {})
    if(parts.error){json({_tag:'InvalidRequestError',message:parts.error},400);return true}
    const {stream}=await bridge.open(id)
    const key=body.id ?? `msg_${randomUUID()}`
    stream.pending.add(key)
    try {await client.prompt(id,parts.text,key,...(parts.images.length ? [parts.images] : []))} catch(err){stream.pending.delete(key);throw err}
    json({data:{id:key,sessionID:sid,type:'user',time:{created:Date.now()},payload:{text:body.text || '[Image]'},delivery:'steer'}})
  } else if(action==='inbox' && req.method==='GET') json({data:[],cursor:{}})
  else if(action==='wait') json({message:'Blocking wait is unavailable; use the native TUI event stream'},501)
  else return false
  return true
}
