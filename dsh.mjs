import { Api, METHODS_015, PROTOCOL_030 } from './vendor/neotui/src/api.js'

// rc.5 already has the single operator socket, /connect, job/list and
// session/observeState, but not the later split model/subagent controllers.
// Pin the transport independently of the controller table, including on retry.
class WebHostApi extends Api {
  get methods() { return METHODS_015 }
  get catalogEndpoint() { return 'session/modelCatalog' }
}

const WINDOW = 400

export async function connectDSH({ base, token, cwd = process.cwd(), fetchImpl, webSocket } = {}) {
  const listeners = new Set()
  // A pending approval can arrive immediately after $events.ready, before
  // the application has finished loading its initial session list.
  // Let the transport's pending ledger own the lifetime of each frame:
  // responses remove entries, failed responses restore them, cancel retires them.
  const pending = new WeakMap()
  function emit(frame) {
    if (frame.type === 'approval/requested' || frame.type === 'question/requested') {
      const entry = api.remoteState.pending.get(frame.__rpcId)
      if (entry) pending.set(entry, frame)
    }
    for (const fn of listeners) {
      try { fn(frame) } catch { /* one renderer must not block another */ }
    }
  }

  const ready = Promise.withResolvers()
  const api = new WebHostApi({
    base, token, fetchImpl, webSocket, protocol: PROTOCOL_030,
    onFrame: emit, onHostFrame: emit,
    onStateChange(state, info) {
      if (state === 'connected') ready.resolve()
      if (state === 'auth-failed' || state === 'polling') {
        ready.reject(new Error(info.reason || 'DSH Host connection failed'))
      }
    },
    onDegrade(kind, message) { emit({ type: 'stream/error', kind, message }) },
  })
  const timeout = setTimeout(() => ready.reject(new Error('DSH Host connection timed out')), api.connectTimeoutMs)
  try {
    api.connectMux()
    await ready.promise
  } catch (error) {
    api.close()
    throw error
  } finally {
    clearTimeout(timeout)
  }

  return {
    api, cwd,
    async list() {
      const [sessions, registry] = await Promise.all([
        api.call('session.list'),
        // A missing optional workspace stream must not hide sessions.
        api.call('workspace.list').catch(() => null),
      ])
      const membership = new Map()
      for (const workspace of registry?.items ?? []) {
        for (const id of workspace.sessionIds ?? []) membership.set(id, workspace)
      }
      const archived = new Set(registry?.archivedSessionIds)
      const pinned = new Set(registry?.pinnedSessionIds)
      return sessions.items.map(row => {
        const workspace = membership.get(row.sessionId)
        return {
          ...row,
          ...(workspace && { workspace, workspaceId: workspace.workspaceId }),
          ...(registry && { archived: archived.has(row.sessionId), pinned: pinned.has(row.sessionId) }),
        }
      })
    },
    async history(sessionId) {
      // Omit throughSeq to read the current tail rather than a stale list cursor.
      const { records } = await api.rpcCall('session/events', {
        request: { address: { kind: 'session', sessionId }, maxMessages: WINDOW },
      })
      return records.slice(-WINDOW).map(({ event, view }) => view === undefined ? event : { ...event, view })
    },
    rename: (sessionId, title) => api.call('session.rename', { sessionId, title }),
    async create(directory = cwd, agentPreset) {
      const { sessionId } = await api.call('session.create', { cwd: directory, ...(agentPreset && { agentPreset }) })
      return sessionId
    },
    async prompt(sessionId, text, requestId, images = [], queue = false) {
      // Ask the Host even when this session isn't followed. Never guess or
      // retry a mutating call if the state read or the receipt fails.
      const { running } = await api.rpcCall('session/state', { request: { sessionId } })
      return api.call('session.prompt', {
        sessionId, requestId, mode: running && !queue ? 'steer' : 'queue',
        content: [...(text.trim() ? [{ type: 'text', text }] : []), ...images], clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
    },
    cancel: sessionId => api.call('session.cancel', { sessionId }),
    follow: sessionId => api.followSession(sessionId, { maxMessages: WINDOW }),
    onFrame(fn) {
      listeners.add(fn)
      for (const entry of api.remoteState.pending.values()) {
        const frame = pending.get(entry)
        if (frame) fn(frame)
      }
      return () => listeners.delete(fn)
    },
    close() {
      listeners.clear()
      api.close()
    },
  }
}
