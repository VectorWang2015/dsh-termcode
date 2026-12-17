// Encode the two components independently: adapter model IDs may contain '/'.
function routeID(provider, model) {
  return `${encodeURIComponent(provider)}/${encodeURIComponent(model)}`
}

async function catalogFor(client) {
  // Bypass dtu-minimal's initial catalog and session/list selection cache.
  const catalog = await client.api.rpcCall('session/modelCatalog', {})
  if (!Array.isArray(catalog?.groups)) throw new Error('Invalid DSH model catalog')
  return catalog
}

export async function listModels(client, rawID) {
  const [catalog, projected] = await Promise.all([
    catalogFor(client),
    rawID ? client.api.rpcCall('session/projections', { request: { sessionId: rawID } }) : null,
  ])
  if (rawID && !projected?.values) throw new Error('DSH session projections unavailable')
  // lastUsed describes a past turn, not the selection for the next prompt.
  const selected = projected?.values?.modelSelection?.next ?? catalog.default
  const current = selected?.provider && selected.model ? routeID(selected.provider, selected.model) : null
  const options = new Map()
  for (const group of catalog.groups) {
    for (const model of group.models) {
      const id = routeID(group.id, model.id)
      const efforts = model.reasoning?.efforts.map(level => ({ id: level.id, label: level.name || level.id }))
      const effort = (id === current ? selected.reasoningEffort : undefined) ?? model.reasoning?.defaultEffort
      options.set(id, {
        id, label: model.name || model.id,
        description: [group.name || group.id, `${group.id}/${model.id}`, model.description].filter(Boolean).join(' · '),
        ...(efforts?.length && { efforts }),
        ...(effort && { effort }),
      })
    }
  }
  if (current && !options.has(current)) {
    options.set(current, {
      id: current, label: selected.model, description: `${selected.provider} · Model unavailable`, disabled: true,
      ...(selected.reasoningEffort && { effort: selected.reasoningEffort }),
    })
  }
  for (const failure of catalog.failures ?? []) {
    const id = `unavailable:${encodeURIComponent(failure.id)}`
    options.set(id, { id, label: failure.name || failure.id, description: 'Provider catalog unavailable', disabled: true })
  }
  return { current, options: [...options.values()] }
}

export async function setModel(client, rawID, id, effort) {
  if (typeof rawID !== 'string' || !rawID.trim()) throw new Error('A DSH session is required to select a model')
  // Re-read before writing: a route or an adapter-owned effort may have disappeared.
  const catalog = await catalogFor(client)
  for (const group of catalog.groups) {
    const model = group.models.find(item => routeID(group.id, item.id) === id)
    if (!model) continue
    if (effort !== undefined && !model.reasoning?.efforts.some(level => level.id === effort)) {
      throw new Error('Unsupported reasoning effort for this model')
    }
    const result = await client.api.call('session.selectModel', {
      sessionId: rawID, provider: group.id, model: model.id,
      ...(effort !== undefined && { reasoningEffort: effort }),
    })
    const selected = result?.selected
    if (selected?.provider !== group.id || selected.model !== model.id || selected.reasoningEffort !== effort) {
      throw new Error('DSH did not confirm the requested model selection')
    }
    return selected
  }
  throw new Error('Unknown or unavailable DSH model')
}
