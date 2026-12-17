import { findSession } from './sessions.mjs'
import { listModels, setModel } from './models.mjs'
import { listPresets, setPreset } from './presets.mjs'
import { listSkills } from './skills.mjs'

const writable = ['permission', 'mode', 'model']
const modeMessage = '会话已开始，工作模式只能在新会话中选择。'

// Choices on the home screen are consumed by one creation, not written to Host settings.
export function controls(client, invalidate) {
  let staged = new Map()
  let applying = false
  const pending = new Set()
  async function commands(raw) {
    if (!raw) return []
    const rows = await client.api.rpcCall('commands/list',{agentId: raw})
    // Built-in choices are managed by typed pickers, including access confirmation.
    return rows.filter(item => /^[a-z0-9][a-z0-9-]*$/.test(item.name) &&
      !['permission','mode','models','skills'].includes(item.name))
      .map(item=>({id:item.name,label:'/'+item.name,description:item.description,hint:item.input?.hint}))
  }
  async function options(raw, kind) {
    if (kind === 'command') return {options:await commands(raw)}
    if (kind === 'skill') return {
      options: await listSkills(client, raw),
      note: raw ? '当前会话没有可用技能' : '请先打开会话，再查看工作区技能',
    }
    const result = kind === 'model' ? await listModels(client, raw) : await listPresets(client, raw, kind)
    if (!raw && staged.has(kind)) {
      const saved = staged.get(kind)
      result.current = saved.id
      const selected = result.options.find(o => o.id === saved.id)
      if (selected && saved.effort) selected.effort = saved.effort
    }
    if (kind === 'mode' && raw && result.options.every(item => item.disabled || item.id === result.current)) {
      result.note ??= modeMessage
    }
    return result
  }
  async function handle({ req, url, body, json }) {
    const read = url.pathname === '/api/dsh/options' && req.method === 'GET'
    if (!read && !(url.pathname === '/api/dsh/select' && req.method === 'POST')) return false
    const {sessionID,kind,id,effort,confirmed} = read ? Object.fromEntries(url.searchParams) : body
    const fail = (error,status=400) => { json({error},status); return true }
    if (!writable.includes(kind) && !(read && kind === 'skill') && kind !== 'command') return fail('不支持的操作')
    const raw = sessionID === undefined ? null : (await findSession(client,sessionID))?.sessionId
    if (raw === undefined) return fail('会话不在当前工作区',404)
    if (read) {json(await options(raw,kind));return true}
    if (applying || pending.size) return fail('正在切换，请稍后再试',409)
    pending.add(kind)
    try {
      const result = await options(raw,kind)
      const item = result.options.find(entry => entry.id === id)
      if (!item || item.disabled) return fail(result.note || '选项已不可用')
      if (item.confirm && confirmed !== true) return fail('此权限需要明确确认',409)
      if (kind === 'command') {
        if (!raw || confirmed !== true || typeof body.args !== 'string' || /[\r\n\0]/.test(body.args) || (body.args && item.hint === undefined)) return fail('请确认命令和参数')
        const response = await client.api.rpcCall('commands/execute',{
          agentId:raw,line:`/${id}${body.args ? ' '+body.args : ''}`,submittedAttachments:[],
        })
        if (response?.result?.kind !== 'success') return fail(response?.result?.text || '命令不可用',409)
        json({message:response.result.text || `已执行 /${id}`})
        return true
      }
      if (effort !== undefined && !item.efforts?.some(level=>level.id === effort)) return fail('不支持该推理强度')
      const label = item.label + (effort ? ` · ${effort}` : '')
      if (!raw) staged.set(kind,{id,effort,confirmed:confirmed===true,label})
      else if (kind === 'model') await setModel(client,raw,id,effort)
      else await setPreset(client,raw,kind,id,confirmed===true)
      json({message:(raw ? '已切换：' : '新会话将使用：') + label})
    } catch (error) {
      return fail(error?.message?.includes('already started') ? modeMessage : 'DSH 未确认变更，请重新查看当前设置',409)
    } finally {
      pending.delete(kind)
      invalidate()
    }
    return true
  }
  async function create(directory) {
    if (applying || pending.size) throw new Error('A DSH selection is in progress')
    applying = true
    const choices = staged
    try {
      const raw = await client.create(directory,choices.get('mode')?.id)
      staged = new Map()
      // Do not expose the optimistic alias to prompt delivery until all writes have succeeded.
      const permission = choices.get('permission')
      if (permission) await setPreset(client,raw,'permission',permission.id,permission.confirmed)
      const model = choices.get('model')
      if (model) await setModel(client,raw,model.id,model.effort)
      return raw
    } finally { applying = false;invalidate() }
  }
  function preview() {return Object.fromEntries([...staged].map(([kind,item])=>[kind,item.label]))}
  return {handle,create,preview}
}
