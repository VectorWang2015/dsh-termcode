import { createSignal, onCleanup } from 'solid-js'
import { useClient } from '../context/client'
import { usePromptRef } from '../context/prompt'
import { useDialog } from '../ui/dialog'
import { DialogPrompt } from '../ui/dialog-prompt'
import { DialogSelect } from '../ui/dialog-select'
import { useToast } from '../ui/toast'

const titles = { permission: '权限', mode: '工作模式', model: '模型', skill: '技能', command:'DSH 命令' }
type Kind = keyof typeof titles
type Option = {
  id: string
  label: string
  description?: string
  hint?: string
  confirm?: string
  disabled?: boolean
  efforts?: {id: string; label: string}[]
  effort?: string
}
type Options = { current?: string; options: Option[]; note?: string }
export const [dshRevision, refreshDsh] = createSignal(0)

export function useDshControls(session: () => string | undefined) {
  const client = useClient()
  const toast = useToast()
  const dialog = useDialog()
  const prompt = usePromptRef()
  let sequence = 0
  let busy = false
  onCleanup(() => sequence++)

  function warn(message: string) {
    toast.show({ variant: 'error', message, duration: 5000 })
  }
  async function request(path: string, body?: object) {
    if (!client.url) throw new Error('未连接 DSH')
    const result = await fetch(new URL('/api/dsh/' + path, client.url), {
      method: body ? 'POST' : 'GET', headers: { ...client.headers, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000),
    })
    const data = await result.json()
    if (!result.ok) throw new Error(data.error || '操作失败，请在 DSH Web 检查当前状态')
    return data
  }
  function runSkill(id: string) {
    const target = prompt.current
    if (!target || target.mode === 'shell') return warn('请在对话输入框使用技能')
    const draft = target.current
    const text = draft.text.replace(/^\/skills(?:\s+|$)/, '')
    dialog.clear()
    target.set({ ...draft, text: `/${id} ${text}` })
    target.focus()
  }
  async function choose(kind: Kind, cycle: boolean) {
    if (busy) return
    const key = session()
    const serial = ++sequence
    const valid = () => serial === sequence && key === session()
    const query = new URLSearchParams({kind})
    if (key) query.set('sessionID', key)
    const result: Options = await request('options?' + query)
    if (!valid()) return
    const options = result.options
    if (!options.length) {
      dialog.clear()
      return warn(result.note || `当前没有可用${titles[kind]}`)
    }
    if (kind === 'mode' && result.note && options.every(item=>item.disabled)) {
      dialog.clear()
      return warn(result.note)
    }
    const save = async (option: Option, effort?: string, confirmed = false, args = '') => {
      if (busy || !valid()) return
      if (option.disabled) return warn(option.description || '此选项不可用')
      if (kind === 'skill') return runSkill(option.id)
      if (kind === 'command' && !confirmed) {
        const confirm = (input: string) => dialog.replace(() => <DialogSelect title={`执行 /${option.id} ${input}？`} renderFilter={false}
          options={[{value:'no',title:'取消'},{value:'yes',title:'执行',description:option.description}]}
          focusTarget="no" onSelect={choice => {
            if (choice.value === 'yes') void save(option, undefined, true, input)
            else dialog.clear()
          }} />)
        if (option.hint !== undefined) dialog.replace(() => <DialogPrompt title={option.label} placeholder={option.hint} onConfirm={confirm} onCancel={()=>dialog.clear()} />)
        else confirm('')
        return
      }
      if (option.confirm && !confirmed) {
        dialog.replace(() => <DialogSelect title={`确认切换至${option.label}？`} renderFilter={false}
          options={[{value:'no', title:'取消'}, {value:'yes', title:`启用${option.label}`, description:option.confirm}]}
          focusTarget="no" onSelect={choice => {
            if (choice.value === 'yes') void save(option, effort, true)
            else dialog.clear()
          }} />)
        return
      }
      busy = true
      dialog.clear()
      try {
        const reply = await request('select', {sessionID:key, kind, id:option.id, effort, confirmed, args})
        if (valid()) toast.show({variant:'success',message:reply.message || `${titles[kind]}：${option.label}`})
      } catch (error) {
        warn(error instanceof Error ? error.message : '切换失败')
      } finally {
        busy = false
        refreshDsh(n => n+1)
      }
    }
    if (cycle) {
      const available = options.filter(o => !o.disabled)
      if (!available.length || (available.length === 1 && available[0].id === result.current)) {
        dialog.clear()
        return warn(result.note || `没有其他可选${titles[kind]}`)
      }
      return save(available[(available.findIndex(o=>o.id===result.current)+1) % available.length])
    }
    dialog.replace(() => <DialogSelect title={titles[kind] + (key ? '' : ' · 新会话')}
      current={result.current} placeholder={`搜索${titles[kind]}`} focusCurrent
      options={options.map(o => ({title:o.label, value:o.id, description:o.description, disabled:o.disabled,
        searchText:`${o.label} ${o.id} ${o.description ?? ''}`, truncateTitle:true}))}
      onSelect={choice => {
        const item = options.find(o=>o.id===choice.value)
        if (!item || !valid()) return
        if (item.efforts?.length) {
          dialog.replace(() => <DialogSelect title={`推理强度 · ${item.label}`} current={item.effort}
            options={item.efforts!.map(e=>({title:e.label, value:e.id}))}
            onSelect={selected => void save(item,selected.value)} />)
          return
        }
        void save(item)
      }} />)
  }
  function start(kind: Kind, cycle = false) {
    void choose(kind,cycle).catch(error => warn(error instanceof Error ? error.message : '读取 DSH 失败'))
  }
  return {open:(kind:Kind)=>start(kind), cycle:(kind:Kind)=>start(kind,true), runSkill}
}
