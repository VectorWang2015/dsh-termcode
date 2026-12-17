import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { connectDSH } from './dsh.mjs'
import { startServer } from './server.mjs'

const checkout = process.env.DSH_TEST_CHECKOUT
const loopback = '127.0.0.1'

async function isolatedHost(t) {
  const home = await mkdtemp('/tmp/dtu-controls-')
  const cleanup = []
  t.after(async () => {
    const failures = []
    for (const dispose of cleanup.reverse()) {
      try { await dispose() } catch (error) { failures.push(error) }
    }
    assert.match(home, /^\/tmp\/dtu-controls-[a-zA-Z0-9]{6}$/)
    assert.equal(await realpath(home), home)
    await rm(home, { recursive: true, force: true })
    if (failures.length) throw new AggregateError(failures, 'Isolated Host cleanup failed')
  })
  const skill = join(home, '.agents', 'skills', 'controls-fixture')
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, 'SKILL.md'), '---\nname: controls-fixture\ndescription: Local controls test skill\n---\nReply with Fixture.\n')
  const model = createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
    send({ type: 'message_start', message: { id: crypto.randomUUID(), model: 'mock-model', usage: { input_tokens: 3, output_tokens: 0 } } })
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Fixture' } })
    send({ type: 'content_block_stop', index: 0 })
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
    send({ type: 'message_stop' })
    res.end()
  })
  model.listen(0, loopback)
  await once(model, 'listening')
  cleanup.push(async () => {
    model.closeAllConnections()
    await new Promise(resolve => model.close(resolve))
  })
  const base = `http://${loopback}:${model.address().port}`
  const probe = createServer()
  probe.listen(0, loopback)
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  const host = spawn('pnpm', ['dsh', 'web', '--no-open', '--host', loopback, '--port', String(port)], {
    cwd: checkout, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      HOME: home, DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
      PATH: `${checkout}/node_modules/.bin:${dirname(process.execPath)}:/usr/bin:/bin`, NO_COLOR: '1',
      DEEPSEEK_BASE_URL: base, DEEPSEEK_SEARCH_BASE_URL: base, DEEPSEEK_API_KEY: 'local-fixture',
    },
  })
  const exited = once(host, 'close')
  cleanup.push(async () => {
    if (!host.pid) return
    const stop = signal => {
      try { process.kill(-host.pid, signal) } catch (error) { if (error.code !== 'ESRCH') throw error }
    }
    stop('SIGTERM')
    const timer = setTimeout(() => stop('SIGKILL'), 4000)
    try { await exited } finally { clearTimeout(timer) }
    probe.listen(port, loopback)
    await once(probe, 'listening')
    await new Promise(resolve => probe.close(resolve))
  })
  const launch = Promise.withResolvers()
  const timer = setTimeout(() => launch.reject(new Error('Host startup timeout')), 30000)
  for (const input of [host.stdout, host.stderr]) {
    createInterface({ input }).on('line', line => {
      const match = line.match(/dsh web: (https?:\/\/\S+)/)
      if (match) launch.resolve(new URL(match[1]))
    })
  }
  exited.then(([code]) => launch.reject(new Error(`Host exited (${code})`)), launch.reject)
  const url = await launch.promise.finally(() => clearTimeout(timer))
  assert.equal(url.origin, `http://${loopback}:${port}`)
  const token = url.searchParams.get('token')
  assert.ok(token)
  const client = await connectDSH({ base: url.origin, token, cwd: home })
  cleanup.push(() => client.close())
  assert.deepEqual(await client.list(), [])
  return { client, home, cleanup }
}

async function completeTurn(client, sessionId) {
  const done = Promise.withResolvers()
  const off = client.onFrame(frame => {
    if (frame.sessionId === sessionId && frame.event?.type === 'turn/end') done.resolve()
  })
  const timer = setTimeout(() => done.reject(new Error('No turn/end from local model')), 10000)
  try {
    client.follow(sessionId)
    await Promise.all([client.prompt(sessionId, 'first', crypto.randomUUID()), done.promise])
    const history = await client.history(sessionId)
    assert.ok(history.some(e => e.type === 'assistant/message' && e.data.message.content.some(p => p.text === 'Fixture')))
  } finally {
    clearTimeout(timer)
    off()
  }
}

// Opt in with a checkout path, never a URL or an existing Host token.
test('isolated rc.5 Host: authenticated controls before and after a local turn', { skip: !checkout, timeout: 60000 }, async t => {
  const { client, home, cleanup } = await isolatedHost(t)
  const server = await startServer({ client, cwd: home })
  cleanup.push(() => server.close())
  assert.equal(new URL(server.url).hostname, loopback)
  const sessionId = await client.create()
  const sessionID = `ses_${sessionId}`
  const projection = async () => (await client.api.rpcCall('session/projections', { request: { sessionId } })).values
  const authorization = 'Basic ' + Buffer.from(`opencode:${server.password}`).toString('base64')
  const api = server.url + '/api/dsh/'
  const request = (path, body, auth = true) => fetch(api + path, {
    headers: { ...(auth && { authorization }), 'content-type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  })
  async function get(path) {
    const response = await request(path)
    const data = await response.json()
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(data)}`)
    return data
  }
  async function options(kind) {
    const data = await get(`options?kind=${kind}&sessionID=${sessionID}`)
    if (kind !== 'skill') assert.ok(Object.hasOwn(data, 'current'))
    assert.ok(data.options.length > 0)
    for (const row of data.options) {
      assert.ok(row.id && row.label)
      assert.equal(typeof row.description, 'string')
    }
    return data
  }
  async function select(kind, id, extra = {}, accepted = true) {
    const result = await request('select', { kind, sessionID, id, ...extra })
    assert.ok(accepted ? result.ok : result.status >= 400 && result.status < 500,
      `${kind} ${id}: ${result.status} ${await result.text()}`)
  }
  const summary = () => get(`summary?sessionID=${sessionID}`)
  assert.equal((await request(`options?kind=mode&sessionID=${sessionID}`, null, false)).status, 401)
  assert.equal((await request('select', { kind: 'mode', sessionID, id: 'minimal' }, false)).status, 401)
  assert.equal((await request('options?kind=skill&sessionID=ses_missing')).status, 404)
  assert.equal((await summary()).mode, '标准模式')
  const modes = await options('mode')
  assert.equal(modes.current, 'standard')
  for (const id of ['minimal', 'ptc', 'standard']) assert.ok(modes.options.some(row => row.id === id))
  const remoteCommands = (await get(`options?kind=command&sessionID=${sessionID}`)).options
  assert.ok(remoteCommands.length > 0)
  assert.ok(!remoteCommands.some(c => c.id === 'permission'))
  await select('command',remoteCommands[0].id,{args:''},false)
  const skills = await options('skill')
  assert.equal(skills.options.find(row => row.id === 'controls-fixture')?.description, 'Local controls test skill')
  await select('skill', 'controls-fixture', {}, false)
  const permissions = await options('permission')
  assert.equal(permissions.current, 'workspace-write')
  assert.ok(permissions.options.some(row => row.id === 'danger-full-access'))
  await select('permission', 'danger-full-access', {}, false)
  assert.equal((await projection()).permissions.currentValue, 'workspace-write')
  await select('permission', 'read-only')
  assert.equal((await projection()).permissions.currentValue, 'read-only')
  assert.equal((await options('permission')).current, 'read-only')
  assert.equal((await summary()).permission, '只读')
  assert.equal((await projection()).sessionListMetadata.blank, true)
  await select('mode', 'minimal')
  assert.equal((await projection()).agentPreset, 'minimal')
  assert.equal((await options('mode')).current, 'minimal')
  assert.equal((await summary()).mode, '极简模式')
  await select('mode', 'ptc')
  assert.equal((await projection()).agentPreset, 'ptc')
  await select('mode', 'standard')
  await completeTurn(client, sessionId)
  assert.equal((await projection()).sessionListMetadata.blank, false)
  assert.ok((await options('mode')).options.every(row => row.disabled))
  await select('mode', 'minimal', {}, false)
  assert.equal((await projection()).agentPreset, 'standard')
  // No more prompts: exercise the explicit confirmation gate, then restore the default.
  await select('permission', 'danger-full-access', { confirmed: 'true' }, false)
  assert.equal((await projection()).permissions.currentValue, 'read-only')
  await select('permission', 'danger-full-access', { confirmed: true })
  assert.equal((await projection()).permissions.currentValue, 'danger-full-access')
  await select('permission', 'workspace-write')
  assert.equal((await projection()).permissions.currentValue, 'workspace-write')
  const models = await options('model')
  assert.equal(models.current, 'deepseek-official/deepseek-flash')
  const id = 'deepseek-official/deepseek-v4-pro'
  assert.ok(models.options.some(row => row.id === id))
  await select('model', id, { effort: 'unknown' }, false)
  await select('model', id, { effort: 'low' })
  const selection = (await projection()).modelSelection
  assert.equal(selection.lastUsed.model, 'deepseek-flash')
  assert.deepEqual(selection.next, { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'low' })
  const updated = await options('model')
  assert.equal(updated.current, id)
  assert.equal(updated.options.find(row => row.id === id).effort, 'low')
  assert.match((await summary()).model, /deepseek-v4-pro.*low/)

  // A home selection affects exactly one new session, not the open session or Host defaults.
  assert.deepEqual((await get('options?kind=skill')).options, [])
  for (const [kind, choice] of [['mode', 'minimal'], ['permission', 'read-only'], ['model', id]]) {
    await select(kind, choice, { sessionID: undefined, ...(kind === 'model' && { effort: 'max' }) })
    assert.equal((await get(`options?kind=${kind}`)).current, choice)
  }
  assert.equal((await client.list()).length, 1)
  assert.equal((await projection()).agentPreset, 'standard')
  async function create() {
    const response = await request('../session', {})
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result))
    const raw = result.data.id.slice(4)
    return (await client.api.rpcCall('session/projections', { request: { sessionId: raw } })).values
  }
  const staged = await create()
  assert.equal(staged.agentPreset, 'minimal')
  assert.equal(staged.permissions.currentValue, 'read-only')
  assert.deepEqual(staged.modelSelection.next, { ...selection.next, reasoningEffort: 'max' })
  const fresh = await create()
  assert.equal(fresh.agentPreset, 'standard')
  assert.equal(fresh.permissions.currentValue, 'workspace-write')
  assert.equal(fresh.modelSelection.next, null)
})
