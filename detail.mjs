const rows = value => Array.isArray(value) ? value : []
const text = value => typeof value === 'string' ? value.trim() : ''
const count = value => Number.isFinite(value) && value >= 0 ? value : null

async function read(get) {
  try { return await get() } catch { return null }
}

export async function sessionDetail(client, rawSessionId, projectionPromise) {
  const detail = { used: null, limit: null, breakdown: [], todos: [], jobs: [], agents: [] }
  if (!rawSessionId) return detail
  const api = client?.api
  const args = { request: { sessionId: rawSessionId } }
  const [projection, frame] = await Promise.all([
    read(() => projectionPromise ?? api.rpcCall('session/projections', args)),
    // job/list is a stream; only take the opening snapshot and release it.
    read(() => api.streamOnce('job/list', args, { timeoutMs: 2000 })),
  ])
  const values = projection?.kind === 'migration-required' ? null : projection?.values
  const pressure = values?.contextPressure
  detail.used = count(pressure?.projectedTokens) ?? count(pressure?.pressureTokens)
  detail.limit = count(pressure?.contextWindow) || null
  // These estimates describe composition, not the provider-anchored total.
  for (const [key, label] of [['systemTokens', '系统提示'], ['toolsTokens', '工具定义'], ['messageTokens', '消息']]) {
    const amount = count(values?.contextBreakdown?.[key])
    if (amount !== null) detail.breakdown.push({ label, count: amount })
  }
  for (const todo of rows(values?.todos)) {
    const content = text(todo?.content)
    if (content) detail.todos.push({ text: content, status: text(todo.status) })
  }
  if (frame?.type === 'rows') {
    for (const job of rows(frame.jobs)) {
      if (job?.owner && job.owner !== rawSessionId) continue
      const name = text(job?.label) || text(job?.id)
      if (name) detail.jobs.push({ name, status: text(job.status) })
    }
  }
  for (const child of rows(values?.subagentCatalog)) {
    const name = text(child?.name) || text(child?.label) || text(child?.id)
    if (!name) continue
    // The parent catalog has no lifecycle state. Absence from the event
    // cache does not prove inactivity; avoid an extra RPC for every child.
    const status = api.runningSessions?.has(child.id) ? 'running' : ''
    detail.agents.push({ name, status })
  }
  return detail
}
