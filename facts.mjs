const text = value => typeof value === 'string' ? value.trim() : ''
const count = n => Number.isFinite(n) && n >= 0

function contextLabel(pressure) {
  const { projectedTokens, pressureTokens, contextWindow } = pressure ?? {}
  const estimated = count(projectedTokens)
  const used = estimated ? projectedTokens : pressureTokens
  const capacity = count(contextWindow) && contextWindow > 0
  if (!count(used)) return capacity ? `窗口 ${contextWindow} 词元` : '暂无数据'
  const amount = `${estimated ? '预计' : '上次'} ${used}`
  if (!capacity) return `${amount} 词元`
  return `${amount} / ${contextWindow} 词元（${Math.round(used / contextWindow * 100)}%）`
}

function modelLabel(selection) {
  const provider = text(selection?.provider)
  const model = text(selection?.model)
  const effort = text(selection?.reasoningEffort)
  if (!model) return ''
  return [provider, model].filter(Boolean).join('/') + (effort ? `（推理：${effort}）` : '')
}

const permissions = new Map([
  ['read-only', '只读'], ['workspace-write', '工作区可写'],
  ['danger-full-access', '完全访问'], ['auto', '自动'], ['custom', '自定义'],
])

// Optional controllers can fail independently. Never turn an unavailable
// session read into a claim that this session uses the process defaults.
async function read(get) {
  try { return await get() } catch { return null }
}

export async function sessionFacts(client, rawSessionId, projectionPromise) {
  const api = client?.api
  const selected = !!rawSessionId
  const projection = selected && await read(() => projectionPromise ?? api.rpcCall('session/projections', {
    request: { sessionId: rawSessionId },
  }))
  // Migration-required snapshots carry only unsequenced cache hints.
  const values = projection?.kind === 'migration-required' ? undefined : projection?.values
  const fallback = selected ? '未知' : '未选择'
  // As in rc.5 ModelDirectory, explicit null means the next request uses
  // the catalog default. lastUsed is historical, not the selected route.
  const next = values?.modelSelection?.next
  const current = text(values?.permissions?.currentValue)
  const preset = text(values?.agentPreset)
  const [catalog, options, roster] = await Promise.all([
    (!selected || next === null) && read(() => api.rpcCall('session/modelCatalog', {})),
    (!selected || (current && !permissions.has(current))) && read(() => api.rpcCall('permissionPresets/catalog', {})),
    (!selected || preset) && read(() => api.call('agentPreset.list')),
  ])
  const permission = selected ? current : text(options?.defaultPreset)
  const option = Array.isArray(options?.options) && options.options.find(row => row?.value === permission)
  const presets = Array.isArray(roster?.presets) ? roster.presets : []
  const mode = presets.find(row => selected ? row?.id === preset : row?.isDefault === true && !row.broken)
  const modeId = selected ? preset : text(mode?.id)
  const name = text(mode?.name)
  const modes = new Map([['standard','标准模式'],['code','PTC 模式'],['ptc','PTC 模式'],['minimal','极简模式'],['cordis','创造模式']])
  return {
    model: modelLabel(next ?? catalog?.default) || fallback,
    permission: permissions.get(permission) || text(option?.name) || permission || fallback,
    mode: modes.get(modeId) ?? (modeId && name && name !== modeId ? `${name}（${modeId}）` : modeId || fallback),
    context: selected ? contextLabel(values?.contextPressure) : '未选择',
  }
}
