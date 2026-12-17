// rc.5 publishes the roster separately from each session's durable selection.
async function projections(api, sessionId) {
  const block = await api.rpcCall('session/projections', { request: { sessionId } })
  if (!block?.values || block.kind !== 'sequenced') throw new Error('No current DSH session projections')
  return block.values
}

function permissionOption({ value: id, name, description }) {
  let confirm
  if (id === 'danger-full-access') confirm = 'Enable full access? Files and commands will no longer require approval.'
  else if (id === 'auto') confirm = 'Enable Auto? It grants full file access and uses automated review instead of asking you first.'
  // Custom deployment names do not disclose their sandbox and approval bundle.
  else if (id !== 'read-only' && id !== 'workspace-write') confirm = `Switch to ${id}? This preset may grant full access without approval.`
  return { id, label: name || id, description: description ?? '', ...(confirm && { confirm }) }
}

export async function listPresets({ api }, rawID, kind) {
  if (kind !== 'permission' && kind !== 'mode') throw new Error('Invalid preset kind')
  const home = rawID == null || rawID === ''
  const [catalog, values] = await Promise.all([
    api.rpcCall(kind === 'permission' ? 'permissionPresets/catalog' : 'agentPresets/list', {}),
    home ? undefined : projections(api, rawID),
  ])
  if (kind === 'permission') {
    const current = home ? catalog.defaultPreset : values.permissions?.currentValue
    if (!current) throw new Error('DSH permission selection unavailable')
    const rows = home ? catalog.defaultOptions : catalog.options
    const options = rows.filter(({ value }) => value !== 'custom' && !(home && value === 'auto')).map(permissionOption)
    return { current, options }
  }

  const current = home ? catalog.presets.find(row => row.isDefault)?.id : values.agentPreset
  const locked = !home && values.sessionListMetadata?.blank !== true
  const options = catalog.presets.map(({ id, name, description, broken }) => ({
    id, label: name || id,
    description: broken ?? (locked ? 'Mode is fixed after the first turn starts.' : description ?? ''),
    ...((locked || broken !== undefined) && { disabled: true }),
  }))
  return { current: current ?? null, options }
}

export async function setPreset(client, rawID, kind, id, confirmed) {
  if (typeof rawID !== 'string' || !rawID.trim()) throw new Error('A DSH session is required')
  if (typeof id !== 'string' || !id || id !== id.trim() || /[\r\n\0]/.test(id)) throw new Error('Invalid preset ID')
  const before = await listPresets(client, rawID, kind)
  const option = before.options.find(row => row.id === id)
  if (!option || option.disabled) throw new Error('Unavailable or locked DSH preset')
  if (option.confirm && confirmed !== true) throw new Error(option.confirm)
  if (before.current === id) return before

  if (kind === 'permission') {
    const execution = await client.api.rpcCall('commands/execute', {
      agentId: rawID, line: `/permission ${id}`, submittedAttachments: [],
    })
    if (execution?.result?.kind !== 'success') throw new Error(execution?.result?.text || 'DSH permission command failed')
  } else {
    const selected = await client.api.rpcCall('agentPresets/select', { agentId: rawID, agentPreset: id })
    if (selected !== id) throw new Error('DSH did not acknowledge the requested mode')
  }
  const after = await listPresets(client, rawID, kind)
  if (after.current !== id) throw new Error('DSH preset change could not be verified')
  return after
}
