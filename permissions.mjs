import { randomUUID } from 'node:crypto'
import { findSession, sessionID } from './sessions.mjs'

const states = new WeakMap()

// Host approval IDs are transport correlations, not user-supplied request IDs.
// Keep them private, including when a request is withdrawn and later reissued.
function requestFor(frame) {
  const tool = frame.toolName || 'DSH tool'
  const reason = frame.reason || 'DSH requests permission for this operation.'
  return {
    id: `per_${randomUUID().replaceAll('-', '')}`, sessionID: sessionID(frame.sessionId),
    // OpenCode only renders the action for unknown tools; include the reason.
    action: `${tool}: ${reason}`, resources: [reason],
    metadata: { toolName: tool, reason, ...(frame.callId && { callId: frame.callId }) },
    // No save patterns: DSH only supports a one-shot decision.
  }
}

export function bindPermissions({ client, emit, location }) {
  const pending = new Map()
  const finish = (item, reply) => {
    if (pending.get(item.rpc) !== item) return
    pending.delete(item.rpc)
    if (!item.request) return
    const { id: requestID, sessionID } = item.request
    emit({ type: 'permission.replied', created: Date.now(), location: { directory: location.directory },
      data: { requestID, sessionID, reply } })
  }
  states.set(client, { pending, finish })
  const off = client.onFrame(frame => {
    if (frame.type === 'approval/resolved') {
      const item = pending.get(frame.approvalId)
      if (item) finish(item, 'reject') // Withdrawal closes the UI; never answer back.
      return
    }
    if (frame.type !== 'approval/requested' || !frame.sessionId) return
    const rpc = frame.__rpcId ?? frame.approvalId
    if (!rpc || pending.has(rpc)) return
    const item = { rpc, frame }
    pending.set(rpc, item)
    // The operator socket is host-wide. Do not publish another workspace's prompt.
    item.ready = findSession(client, sessionID(frame.sessionId)).then(row => {
      if (pending.get(rpc) !== item) return
      if (!row) return pending.delete(rpc)
      item.request = requestFor(frame)
      emit({ type: 'permission.asked', created: Date.now(), location: { directory: location.directory }, data: item.request })
    }).catch(() => { if (pending.get(rpc) === item) pending.delete(rpc) })
    return item.ready
  })
  return () => {
    pending.clear()
    states.delete(client)
    off?.()
  }
}

export async function handlePermissions({ req, url, body, client, json, location }) {
  const global = url.pathname === '/api/permission/request' && req.method === 'GET'
  const match = /^\/api\/session\/(ses_[^/]+)\/permission(?:\/([^/]+)(\/reply)?)?$/.exec(url.pathname)
  if (!global && (!match || req.method !== (match[3] ? 'POST' : 'GET'))) return false
  const { pending, finish } = states.get(client)
  const id = match && decodeURIComponent(match[1])
  const requestID = match?.[2]
  await Promise.all(Array.from(pending.values(), item => item.ready))
  const entries = Array.from(pending.values()).filter(item => item.request && (global || item.request.sessionID === id))
  if (!requestID) {
    const data = entries.map(item => item.request)
    json(global ? { location, data } : { data })
    return true
  }
  const item = entries.find(item => item.request.id === requestID)
  const missing = () => json({ _tag: 'PermissionNotFoundError', requestID, message: 'Permission request not found' }, 404)
  if (!item) missing()
  else if (req.method === 'GET') json({ data: item.request })
  else if (body?.decision !== 'once' && body?.decision !== 'reject') {
    json({ _tag: 'InvalidRequestError', message: 'DSH supports only once or reject; always is not supported' }, 400)
  } else if (item.answering) {
    json({ _tag: 'ConflictError', resource: requestID, message: 'Decision in progress' }, 409)
  } else {
    item.answering = true
    try {
      const row = await findSession(client, id)
      const live = client.api.remoteState?.pending
      if (row?.sessionId !== item.frame.sessionId || pending.get(item.rpc) !== item || (live && !live.has(item.rpc))) {
        finish(item, 'reject')
        missing()
      } else {
        await client.api.respond(item.rpc, {
          sessionId: row.sessionId, approvalId: item.frame.approvalId ?? item.rpc,
          outcome: body.decision === 'once' ? 'allowed-once' : 'rejected',
        })
        finish(item, body.decision)
        json(null, 204)
      }
    } finally {
      item.answering = false
    }
  }
  return true
}
