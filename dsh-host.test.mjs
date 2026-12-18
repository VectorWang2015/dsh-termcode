import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { createServer as httpServer } from 'node:http'
import { join, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { sessionFacts } from './facts.mjs'
import { sessionDetail } from './detail.mjs'
import { connectDSH } from './dsh.mjs'

// Opt in with the checkout directory, never a URL. The child inherits no
// user settings or provider credentials. All model traffic goes to the fixture.
const checkout = process.env.DSH_TEST_CHECKOUT

async function localModel(cleanup) {
  const release = Promise.withResolvers()
  const requests = []
  const server = httpServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) body += part
    const { tools, messages } = JSON.parse(body)
    const main = tools?.length > 0
    if (main) requests.push(messages)
    const turn = requests.length
    const text = !main ? 'Fixture' : turn === 1 ? 'First answer' : 'Second answer'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
    send({ type: 'message_start', message: { id: `mock-${turn}`, model: 'mock-model', usage: { input_tokens: 3, output_tokens: 0 } } })
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
    if (main && turn === 1) await release.promise
    send({ type: 'content_block_stop', index: 0 })
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
    send({ type: 'message_stop' })
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup.push(async () => {
    release.resolve()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  return { url: `http://127.0.0.1:${server.address().port}`, requests, release: release.resolve }
}

test('isolated rc.5 Web Host with a loopback model: session lifecycle, streaming and steering', { skip: !checkout, timeout: 60000 }, async t => {
  const home = await mkdtemp('/tmp/dtu-dsh-test-')
  const cleanup = []
  t.after(async () => {
    for (const dispose of cleanup.reverse()) await dispose()
    assert.match(home, /^\/tmp\/dtu-dsh-test-[a-zA-Z0-9]{6}$/)
    assert.equal(await realpath(home), home)
    await rm(home, { recursive: true })
  })
  const model = await localModel(cleanup)
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  const host = spawn('pnpm', ['dsh', 'web', '--no-open', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: checkout, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      HOME: home, DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
      PATH: `${checkout}/node_modules/.bin:${dirname(process.execPath)}:/usr/bin:/bin`, NO_COLOR: '1',
      DEEPSEEK_BASE_URL: model.url, DEEPSEEK_SEARCH_BASE_URL: model.url, DEEPSEEK_API_KEY: 'local-fixture',
    },
  })
  const exited = once(host, 'close')
  cleanup.push(async () => {
    if (!host.pid) return
    try { process.kill(-host.pid, 'SIGTERM') } catch (e) { if (e.code !== 'ESRCH') throw e }
    const timer = setTimeout(() => {
      try { process.kill(-host.pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
    }, 4000)
    try {
      await exited
      // Check that no descendant retained the listening socket.
      probe.listen(port, '127.0.0.1')
      await once(probe, 'listening')
      await new Promise(resolve => probe.close(resolve))
    } finally { clearTimeout(timer) }
  })
  const launch = Promise.withResolvers()
  let errors = ''
  const startup = setTimeout(() => launch.reject(new Error('Isolated server failed to start')), 30000)
  for (const output of [host.stdout, host.stderr]) {
    createInterface({ input: output }).on('line', line => {
      const match = line.match(/dsh web: (https?:\/\/\S+)/)
      if (match) launch.resolve(new URL(match[1]))
      else if (!line.includes('token') && !line.includes('http')) errors = (errors + line + '\n').slice(-1200)
    })
  }
  exited.then(([code]) => launch.reject(new Error(`Host exited (${code}): ${errors}`)), launch.reject)
  const url = await launch.promise.finally(() => clearTimeout(startup))
  assert.equal(url.origin, `http://127.0.0.1:${port}`)
  const token = url.searchParams.get('token')
  assert.ok(token)
  const client = await connectDSH({ base: url.origin, token, cwd: home })
  cleanup.push(() => client.close())
  assert.deepEqual(await client.list(), [])
  const frames = []
  const observed = Promise.withResolvers()
  client.onFrame(frame => {
    frames.push(frame)
    if (frame.type === 'session/event' && frame.event.type.includes('title')) observed.resolve()
  })
  const sessionId = await client.create()
  assert.ok(sessionId)
  client.follow(sessionId)
  const rename = await client.rename(sessionId, 'Adapter smoke')
  const history = await client.history(sessionId)
  const state = await client.api.rpcCall('session/state', { request: { sessionId } })
  const rows = await client.list()
  const timer = setTimeout(() => observed.resolve(), 2000)
  await observed.promise
  clearTimeout(timer)
  t.diagnostic(JSON.stringify({ rename, state, history: history.map(e => e.type), frames: frames.map(f => [f.type, f.key ?? f.event?.type]), title: rows[0]?.projections?.values?.title }))
  assert.equal(state.running, false)
  assert.equal(rows[0]?.sessionId, sessionId)
  assert.equal(rename.title, 'Adapter smoke')
  assert.ok(history.some(e => e.seq === rename.seq))
  assert.ok(frames.some(f => f.type === 'session/subscribed' && f.sessionId === sessionId))
  assert.ok(frames.some(f => f.type === 'session/event' && f.event.seq === rename.seq))
  function waitFor(predicate) {
    const existing = frames.find(predicate)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off()
        reject(new Error(`Missing frame; model calls=${model.requests.length}; received ${frames.slice(-25).map(f => f.event?.type ?? f.type).join(',')}`))
      }, 10000)
      const off = client.onFrame(frame => {
        if (!predicate(frame)) return
        clearTimeout(timer)
        off()
        resolve(frame)
      })
    })
  }
  async function cli(args, input, viaStdin=false) {
    const env = { HOME:home, ...(viaStdin ? {} : {DSH_TUI_TOKEN:token}) }
    const task=promisify(execFile)(process.execPath,[fileURLToPath(new URL('./bin/dtc.mjs',import.meta.url)),...args,'--attach',String(port),'--json'],{env,cwd:home,timeout:10000})
    task.child.stdin.end(input)
    const {stdout,stderr}=await task
    assert.ok(!stdout.includes(token) && !stderr.includes(token))
    return JSON.parse(stdout)
  }
  const listed = await cli(['ls','--token-stdin'],token,true)
  assert.equal(listed[0].id,sessionId)
  const first = crypto.randomUUID()
  assert.deepEqual(await client.prompt(sessionId, 'initial message', first), { accepted: true })
  const live = await waitFor(f => f.event?.data?.chunk?.text === 'First answer')
  t.diagnostic(JSON.stringify(live))
  assert.equal(live.event.type, 'assistant/chunk')
  assert.equal(live.event.data.chunk.type, 'text-delta')
  const {requestId:second,accepted}=await cli(['send',sessionId,'-'],'steering message')
  assert.equal(accepted,true)
  const queued = await waitFor(f => f.type === 'session/queue' && f.items.some(item => item.rpcId === second))
  t.diagnostic(JSON.stringify(queued))
  assert.equal(queued.items.find(item => item.rpcId === second).placement, 'steering')
  model.release()
  await waitFor(f => f.event?.type === 'assistant/message' && f.event.data.message.content.some(p => p.text === 'Second answer'))
  const liveFacts = await sessionFacts(client,sessionId)
  assert.equal(liveFacts.mode, '标准模式')
  assert.equal(liveFacts.permission, '工作区可写')
  assert.equal(liveFacts.model, (await sessionFacts(client)).model)
  assert.match(liveFacts.context, /%/)
  const detail = await sessionDetail(client,sessionId)
  assert.ok(detail.used > 0 && detail.limit > detail.used)
  assert.ok(detail.breakdown.length > 0)
  const log = await client.history(sessionId)
  const users = log.filter(e => e.type === 'user/message' && e.data.source.kind === 'user')
  t.diagnostic(JSON.stringify({ users, replies: log.filter(e => e.type === 'assistant/message').map(e => e.data.message.content), types: log.map(e => e.type) }))
  assert.deepEqual(users.map(e => e.data.source.rpcId), [first, second])
  assert.equal(users[1].data.content[0].text, '[dtc send · 转发消息]\nsteering message')
  assert.ok(JSON.stringify(model.requests[1]).includes('steering message'))
  assert.ok(!log.some(e => e.type === 'assistant/chunk'))
})
