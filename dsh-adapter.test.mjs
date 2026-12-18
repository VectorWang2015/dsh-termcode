import test from 'node:test'
import assert from 'node:assert/strict'
import { connectDSH } from './dsh.mjs'

// Exercise the real dtu-minimal client against in-memory HTTP and mux peers.
function fixture() {
  const calls = [], sockets = [], exchanges = []
  const host = { running: true, records: [], sessions: [], workspaces: { items: [] } }
  const base = 'http://fake.invalid'
  async function fetchImpl(url, options) {
    if (options.method === 'GET') {
      exchanges.push(url)
      return new Response(null, { status: host.authStatus ?? 302, headers: {
        'set-cookie': 'operator=fake; HttpOnly', location: './api/remote.mux',
      } })
    }
    const { method, payload, type, rpcId } = JSON.parse(options.body)
    calls.push({ method, args: payload.args, url, cookie: options.headers.cookie, type })
    const value = {
      'session/list': { items: host.sessions }, 'session/events': { records: host.records },
      'session/create': { sessionId: 'created' }, 'session/state': { running: host.running },
    }[method] ?? { accepted: true }
    const result = host.fail === method ? { ok: false, error: { code: 'fixture', message: 'failed' } } : { ok: true, value }
    return Response.json({ type: 'server-response', rpcId, result })
  }
  class Socket {
    streams = new Map()
    constructor(url, options) {
      this.url = url
      this.cookie = options.headers.cookie
      sockets.push(this)
      queueMicrotask(() => this.onopen())
    }
    send(data) {
      const frame = JSON.parse(data)
      if (frame.type === 'cancel') return this.streams.delete(frame.streamId)
      this.streams.set(frame.streamId, frame)
      queueMicrotask(() => {
        if (frame.endpoint === '$events') {
          this.item('$events', { type: 'ready', clientId: 'peer' })
          if (host.approval) this.item('$events', host.approval)
        } else if (frame.endpoint === 'workspace/follow') {
          this.item('workspace/follow', { type: 'baseline', value: host.workspaces })
        }
      })
    }
    stream(endpoint) { return [...this.streams.values()].find(s => s.endpoint === endpoint) }
    item(endpoint, value) {
      const { streamId } = this.stream(endpoint)
      this.onmessage({ data: JSON.stringify({ type: 'item', streamId, value }) })
    }
    close() { this.closed = true }
  }
  const connect = () => connectDSH({ base, token: 'dummy', cwd: '/one', fetchImpl, webSocket: Socket })
  return { host, connect, calls, sockets, exchanges }
}

test('all workspaces, ungrouped sessions, current history tail and mutation envelopes', async t => {
  const { host, connect, calls, sockets, exchanges } = fixture()
  host.sessions = [{ sessionId: 'a', cwd: '/one' }, { sessionId: 'b', cwd: '/two' }, { sessionId: 'c' }]
  const workspace = { workspaceId: 'second', title: 'Other', path: '/two', sessionIds: ['b'] }
  host.workspaces = { items: [workspace], archivedSessionIds: ['b'], pinnedSessionIds: ['a'] }
  host.records = Array.from({ length: 401 }, (_, seq) => ({ type: 'event', event: { seq, type: 'user/message' } }))
  const client = await connect()
  t.after(() => client.close())
  const rows = await client.list()
  assert.deepEqual(rows.map(row => row.sessionId), ['a', 'b', 'c'])
  assert.deepEqual(rows[1].workspace, workspace)
  assert.equal(rows[1].workspaceId, 'second')
  assert.ok(rows[1].archived && rows[0].pinned)
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].cookie, 'operator=fake')
  assert.equal(sockets[0].url, 'ws://fake.invalid/api/remote.mux')
  assert.deepEqual(exchanges, ['http://fake.invalid/connect?token=dummy&interactions=answer'])
  const events = await client.history('b')
  assert.equal(events.length, 400)
  assert.deepEqual(events.at(-1), host.records.at(-1).event)
  assert.equal(await client.create(), 'created')
  await client.rename('b', 'Test')
  await client.cancel('b')
  assert.deepEqual(calls.map(c => [c.method, c.args]), [
    ['session/list', { _request: {} }], ['session/events', { request: { address: { kind: 'session', sessionId: 'b' }, maxMessages: 400 } }],
    ['session/create', { request: { cwd: '/one' } }], ['session/rename', { request: { sessionId: 'b', title: 'Test' } }],
    ['session/cancel', { request: { sessionId: 'b' } }],
  ])
  assert.ok(calls.every(c => c.cookie === 'operator=fake' && c.type === 'client-request' && c.url === `http://fake.invalid/api/${c.method}`))
})

test('fresh state decides steer/queue; no speculative prompt after a failed read', async t => {
  const { host, connect, calls } = fixture()
  const client = await connect()
  t.after(() => client.close())
  await client.prompt('s', 'busy', 'r1')
  await client.prompt('s', 'after this turn', 'r2', [], true)
  host.running = false
  await client.prompt('s', 'idle')
  host.fail = 'session/state'
  await assert.rejects(client.prompt('s', 'no'), /fixture/)
  const sent = calls.filter(call => call.method === 'session/prompt').map(call => call.args.request)
  assert.deepEqual(sent.map(x => x.mode), ['steer', 'queue', 'queue'])
  assert.deepEqual(sent[0].content, [{ type: 'text', text: 'busy' }])
  assert.equal(sent[0].requestId, 'r1')
  assert.ok(sent[2].requestId)
})

test('pending decisions survive startup; live frames, switching, unsubscribing, and reconnect use one mux', async () => {
  const { host, connect, sockets, calls, exchanges } = fixture()
  host.approval = { type: 'waterfall', event: 'approval/request', agentId: 'a', eventId: 'q', request: { toolName: 'example' } }
  const client = await connect()
  const frames = []
  const off = client.onFrame(frame => frames.push(frame))
  assert.equal(frames[0].type, 'approval/requested')
  await client.api.respond(frames[0].__rpcId, 'rejected')
  assert.deepEqual(calls[0].args, { clientId: 'peer', eventId: 'q', outcome: { kind: 'result', value: 'rejected' } })
  const [ws] = sockets
  client.follow('a')
  const old = ws.stream('session/follow')
  assert.equal(old.payload.args.request.assistantStream, true)
  ws.item('session/observeState', { running: true, queue: [] })
  assert.equal(frames.at(-1).type, 'host/session-status')
  ws.item('session/follow', { type: 'snapshot', cursor: 5, records: [{ event: { type: 'user/message', seq: 5 } }] })
  assert.equal(frames.at(-1).event.seq, 5)
  const chunk = { type: 'text-delta', text: 'hello', index: 0 }
  ws.item('session/follow', { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'z', index: 0, chunk } })
  assert.deepEqual(frames.at(-1).event.data.chunk, chunk)
  assert.deepEqual(frames.at(-1).stream, { attemptId: 'z', index: 0 })
  client.follow('b')
  assert.equal(ws.streams.has(old.streamId), false)
  assert.equal(ws.stream('session/observeState').payload.args.request.sessionId, 'b')
  off()
  const n = frames.length
  ws.item('$events', { type: 'emit', event: 'api-session/status', args: ['b', false] })
  assert.equal(frames.length, n)
  client.api.refreshMux()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ws.closed)
  assert.equal(exchanges[1], exchanges[0])
  assert.equal(sockets[1].stream('session/follow').payload.args.request.address.sessionId, 'b')
  client.close()
  assert.ok(sockets[1].closed)
})

test('each new listener receives only outstanding decisions, including failed submissions', async t => {
  const { host, connect, sockets, calls } = fixture()
  const client = await connect()
  t.after(() => client.close())
  const received = []
  client.onFrame(f => received.push(f))
  function replay() {
    const ids = []
    const unsubscribe = client.onFrame(f => ids.push(f.__rpcId))
    unsubscribe()
    return ids
  }
  const send = (event, eventId) => sockets[0].item('$events', { type: 'waterfall', event, eventId, agentId: 'a', request: {} })
  send('approval/request', 'allow')
  send('user-questions/request', 'ask')
  assert.deepEqual(received.map(f => f.type), ['approval/requested', 'question/requested'])
  assert.deepEqual(replay(), ['allow', 'ask'])
  assert.deepEqual(replay(), ['allow', 'ask'])
  sockets[0].item('$events', { type: 'cancel', eventId: 'allow' })
  host.fail = '$events/result'
  const value = { answers: [{ id: 'choice', selected: ['one'] }] }
  await assert.rejects(client.api.respond('ask', value), /fixture/)
  assert.deepEqual(replay(), ['ask'])
  host.fail = undefined
  await client.api.respond('ask', value)
  assert.deepEqual(calls.at(-1).args.outcome, { kind: 'result', value })
  assert.deepEqual(replay(), [])
})

test('failed authentication rejects without opening a socket', async () => {
  const { host, connect, sockets } = fixture()
  host.authStatus = 403
  await assert.rejects(connect(), /403/)
  assert.equal(sockets.length, 0)
})
