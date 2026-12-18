import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { connectDSH } from './dsh.mjs'
import { transcript } from './messages.mjs'
import { startServer } from './server.mjs'

const checkout = process.env.DSH_TEST_CHECKOUT
const loopback = '127.0.0.1'

async function isolatedHost(t) {
  const home = await mkdtemp('/tmp/dtu-images-')
  const cleanup = []
  t.after(async () => {
    const failures = []
    for (const dispose of cleanup.reverse()) {
      try { await dispose() } catch (error) { failures.push(error) }
    }
    assert.match(home, /^\/tmp\/dtu-images-[a-zA-Z0-9]{6}$/)
    assert.equal(await realpath(home), home)
    await rm(home, { recursive: true, force: true })
    if (failures.length) throw new AggregateError(failures, 'Isolated Host cleanup failed')
  })
  const requests = []
  const model = createServer(async (req, res) => {
    // Decline Files uploads so the actual Messages request carries the pixels.
    if (req.method !== 'POST' || !req.url.endsWith('/messages')) {
      req.resume()
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Inline images only' } }))
      return
    }
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    const { tools, messages } = JSON.parse(body)
    if (tools?.length) requests.push(messages)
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
  return { client, home, cleanup, requests }
}

// Opt in with a local checkout path only, never an existing Host or token.
test('isolated rc.5 Host: adapter delivers images to the model', { skip: !checkout, timeout: 60000 }, async t => {
  const sharp = createRequire(resolve(checkout, 'packages/attachment/attachment-local/package.json'))('sharp')
  const { client, home, cleanup, requests } = await isolatedHost(t)
  const server = await startServer({ client, cwd: home })
  cleanup.push(() => server.close())
  assert.equal(new URL(server.url).hostname, loopback)
  const authorization = 'Basic ' + Buffer.from(`opencode:${server.password}`).toString('base64')

  // Separate sessions and colors prevent an earlier image in history from passing the next case.
  for (const [text, color] of [['', [235, 22, 40]], ['Describe this picture', [21, 55, 221]]]) {
    await t.test(text ? 'image with text' : 'image only', async () => {
      const [r, g, b] = color
      const png = await sharp({ create: { width: 32, height: 24, channels: 3, background: { r, g, b } } }).png().toBuffer()
      const files = [{ filename: 'p.png', uri: `data:image/png;base64,${png.toString('base64')}` }]
      const sessionId = await client.create()
      const id = `msg_${crypto.randomUUID()}`
      const before = requests.length
      const done = Promise.withResolvers()
      const off = client.onFrame(frame => {
        if (frame.sessionId === sessionId && frame.event?.type === 'turn/end') done.resolve()
      })
      const timer = setTimeout(() => done.reject(new Error('Missing turn/end from isolated Host')), 15000)
      try {
        const response = await fetch(`${server.url}/api/session/ses_${sessionId}/prompt`, {
          method: 'POST', headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify({ id, text, files }), signal: AbortSignal.timeout(10000),
        })
        const receipt = await response.json()
        assert.equal(response.status, 200, JSON.stringify(receipt))
        assert.equal(receipt.data.id, id)
        await done.promise
      } finally {
        clearTimeout(timer)
        off()
      }
      assert.equal(requests.length, before + 1, 'expected one main model request')
      const parts = requests[before].findLast(message => message.role === 'user').content
      const images = parts.filter(part => part.type === 'image')
      assert.equal(images.length, 1)
      const { source } = images[0]
      assert.equal(source.type, 'base64')
      assert.match(source.media_type, /^image\//)
      // DSH may transcode the PNG. Decode the provider payload instead of comparing base64 strings.
      const { data, info } = await sharp(Buffer.from(source.data, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      assert.deepEqual([info.width, info.height], [32, 24])
      assert.ok(color.every((value, i) => Math.abs(data[i] - value) < 10), `wrong RGB: ${data.subarray(0, 3).join(',')}`)
      if (text) assert.ok(parts.some(part => part.type === 'text' && part.text.includes(text)))
      const history = await client.history(sessionId)
      const user = history.find(e => e.type === 'user/message' && e.data.source?.rpcId === id)
      assert.ok(user)
      assert.match(transcript([user])[0].text, /\[Image 1\]/)
      assert.ok(history.some(e => e.type === 'assistant/message' && e.data.message.content.some(part => part.text === 'Fixture')))
    })
  }
})
