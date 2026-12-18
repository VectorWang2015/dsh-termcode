import { isAbsolute, resolve } from 'node:path'

// The TUI navigates to its optimistic ID before POST /api/session returns.
// Existing DSH sessions need no registry. Only newly minted IDs are aliases.
const uiIDs = new Map()
const hostIDs = new Map()
const creating = new Set()
export function sessionID(id) { return uiIDs.get(id) ?? `ses_${id}` }
export function dshID(id) {
  if (typeof id !== 'string' || !id.startsWith('ses_') || id.length === 4) return undefined
  return hostIDs.get(id) ?? id.slice(4)
}

function sameDirectory(path, cwd) {
  return typeof path === 'string' && isAbsolute(path) && resolve(path) === resolve(cwd)
}

const opened = new WeakMap()
function directoryOf(row) {
  const path = row.workspace?.path ?? row.cwd
  return typeof path === 'string' && isAbsolute(path) ? resolve(path) : undefined
}

function visibleRoot(row) {
  return row.sessionId && !row.archived && !row.parentSessionId && row.origin !== 'subagent'
}

// Listing titles does not admit a different workspace for prompts or approvals.
export async function visitSession(client, session, expectedDirectory) {
  const id = dshID(session)
  const row = id && (await client.list()).find(item => item.sessionId === id && visibleRoot(item))
  if (!row || (expectedDirectory !== undefined && (directoryOf(row) ?? client.cwd) !== expectedDirectory)) return false
  if (!opened.has(client)) opened.set(client,new Map())
  opened.get(client).set(id,directoryOf(row))
  return true
}

async function localSessions(client) {
  return (await client.list()).filter(row => row.sessionId && sameDirectory(row.workspace?.path ?? row.cwd, client.cwd))
}

function accessible(client, row) {
  if (sameDirectory(directoryOf(row),client.cwd)) return true
  const visits = opened.get(client)
  return visibleRoot(row) && visits?.has(row.sessionId) && visits.get(row.sessionId) === directoryOf(row)
}

export async function findSession(client, id) {
  const rawID = dshID(id)
  if (!rawID) return undefined
  const row = (await client.list()).find(row => row.sessionId === rawID)
  if (row && accessible(client,row)) return row
}

export function sessionInfo(raw, location) {
  const updated = raw.updatedAt ?? raw.createdAt ?? 0
  return {
    id: sessionID(raw.sessionId), projectID: location.project.id,
    location: { directory: directoryOf(raw) ?? location.directory },
    title: raw.projections?.values?.title || raw.title || (raw.blank ? 'New session' : raw.sessionId),
    ...(raw.parentSessionId ? { parentID: sessionID(raw.parentSessionId) } : {}),
    cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: raw.createdAt ?? updated, updated, ...(raw.archived ? { archived: updated } : {}) },
  }
}

function listPage(rows, location, params) {
  const search = params.get('search')?.trim().toLowerCase()
  const archived = params.get('archived')
  const parent = params.get('parentID')
  const directory = params.get('directory') ?? params.get('location[directory]')
  const limit = Number(params.get('limit') ?? 50)
  const order = params.get('order') === 'asc' ? 1 : -1
  const data = rows.map(row => sessionInfo(row, location)).filter(info =>
    (!directory || sameDirectory(directory, info.location.directory)) &&
    (!params.has('project') || params.get('project') === info.projectID) &&
    (!params.get('subpath') || params.get('subpath') === '.') &&
    (archived === null || (archived === 'true') === (info.time.archived !== undefined)) &&
    (parent === null || (parent === 'null' || parent === '' ? !info.parentID : parent === info.parentID)) &&
    (!search || info.title.toLowerCase().includes(search) || info.id.toLowerCase().includes(search))
  ).sort((a, b) => order * (a.time.updated - b.time.updated || a.id.localeCompare(b.id)))
  return { data: data.slice(0, limit), cursor: {} }
}

async function createSession({ client, location, body = {}, emit, json, settings, remember }) {
  const { id, title } = body
  if ((body.location?.directory !== undefined && !sameDirectory(body.location.directory, client.cwd)) || body.parentID != null) {
    return json({ _tag: 'InvalidRequestError', message: 'Only root sessions in the current directory are supported' }, 400)
  }
  if ((id !== undefined && (typeof id !== 'string' || !/^ses_[\w-]+$/.test(id))) || (title !== undefined && typeof title !== 'string')) {
    return json({ _tag: 'InvalidRequestError', message: 'Invalid session ID or title' }, 400)
  }
  if (id) {
    if (creating.has(id) || hostIDs.has(id)) return json({ _tag: 'ConflictError', resource: id, message: 'Session already exists' }, 409)
    creating.add(id)
  }
  try {
    if (id && (await client.list()).some(row => sessionID(row.sessionId) === id)) {
      return json({ _tag: 'ConflictError', resource: id, message: 'Session already exists' }, 409)
    }
    const rawID = await (settings ?? client).create(client.cwd)
    if (id) {
      remember?.(id, rawID)
      uiIDs.set(rawID, id)
      hostIDs.set(id, rawID)
    }
    if (title?.trim()) await client.rename(rawID, title.trim())
    const info = sessionInfo({ sessionId: rawID, blank: true, title: title?.trim(), createdAt: Date.now() }, location)
    if (body.agent) info.agent = body.agent
    if (body.model) info.model = body.model
    emit({ type: 'session.created', data: {
      sessionID: info.id, slug: info.id, projectID: info.projectID, location: info.location,
      title: info.title, version: '2.4.4',
    } })
    json({ data: info })
  } finally {
    creating.delete(id)
  }
}

export async function handleSession(ctx) {
  const { req: { method }, url, body, client, emit, json, location } = ctx
  const path = url.pathname
  if (path === '/api/dsh/sessions' && method === 'GET') {
    const all = url.searchParams.get('scope') === 'all'
    const query = (url.searchParams.get('search') || '').trim().toLowerCase()
    const rows = (await client.list()).filter(visibleRoot)
    const active = rows.find(row => row.sessionId === dshID(url.searchParams.get('current')))
    const cwd = active ? directoryOf(active) : client.cwd
    const data = rows.filter(row => all || directoryOf(row) === cwd)
      .map(row => ({...sessionInfo(row,location), workspaceLabel:row.workspace?.title || directoryOf(row) || '未分组'}))
      .filter(row => !query || [row.title,row.id,row.workspaceLabel].some(s => s.toLowerCase().includes(query)))
      .sort((a,b) => b.time.updated - a.time.updated || a.id.localeCompare(b.id))
    json({data})
    return true
  }
  if (path === '/api/dsh/visit' && method === 'POST') {
    if (typeof body?.directory === 'string' && await visitSession(client, body.sessionID, body.directory)) {
      ctx.remember?.(body.sessionID,dshID(body.sessionID))
      json(null,204)
    } else json({message:'Session has moved or is no longer available'},409)
    return true
  }
  if (path === '/api/session' && method === 'GET') {
    json(listPage(await localSessions(client), location, url.searchParams))
    return true
  }
  if (path === '/api/session' && method === 'POST') {
    await createSession(ctx)
    return true
  }
  if (path === '/api/session/active' && method === 'GET') {
    const running = (await client.list()).filter(row => row.running && accessible(client,row))
    json({ data: Object.fromEntries(running.map(row => [sessionID(row.sessionId), { type: 'running' }])) })
    return true
  }
  const match = /^\/api\/session\/(ses_[^/]+)(\/interrupt)?$/.exec(path)
  if (!match || (match[2] ? method !== 'POST' : !['GET', 'PATCH'].includes(method))) return false
  const id = decodeURIComponent(match[1])
  const raw = await findSession(client, id)
  if (!raw) {
    json({ _tag: 'SessionNotFoundError', sessionID: id, message: `Session not found: ${id}` }, 404)
  } else if (method === 'GET') {
    json({ data: sessionInfo(raw, location) })
  } else if (method === 'PATCH') {
    if (typeof body?.title !== 'string' || !body.title.trim() || Object.keys(body).some(key => key !== 'title')) {
      json({ _tag: 'InvalidRequestError', message: 'Only a non-empty title can be updated' }, 400)
    } else {
      const title = body.title.trim()
      await client.rename(raw.sessionId, title)
      emit({ type: 'session.renamed', data: { sessionID: sessionID(raw.sessionId), title } })
      json(null, 204)
    }
  } else {
    const result = await client.cancel(raw.sessionId)
    json({ interrupted: result?.accepted === true || result === true })
  }
  return true
}
