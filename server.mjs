import { controls } from './controls.mjs'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { sessionFacts } from './facts.mjs'
import { sessionDetail } from './detail.mjs'
import { findSession, handleSession } from './sessions.mjs'
import { bindMessages, handleMessages } from './messages.mjs'
import { bindPermissions, handlePermissions } from './permissions.mjs'
import { bindQuestions, handleQuestions } from './questions.mjs'

const model = { providerID: 'dsh', id: 'dsh' }
const catalog = new Map([
  ['/api/provider', [{ id: 'dsh', name: 'DSH' }]],
  ['/api/agent', [{ id: 'build', name: 'Build', mode: 'primary', model }]],
  ['/api/model', [{ ...model, name: 'DeepSeek Harness', variants: [] }]],
])
// Most lookups return a location envelope. Config is explicitly unwrapped by the TUI.
const emptyLists = new Set(['command', 'integration', 'mcp/resource', 'mcp', 'shell',
  'skill', 'reference'].map(name => `/api/${name}`))

async function readBody(req) {
  // Allow base64 expansion of the 20 MiB paste budget only for prompt submission.
  const maxBytes = (/^\/api\/session\/[^/]+\/prompt$/.test(req.url.split('?')[0]) ? 30 : 8) * 1024 * 1024
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error('Request too large'), { status: 413 })
    chunks.push(chunk)
  }
  return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}

export async function startServer({ client, cwd = process.cwd(), remember }) {
  const directory = resolve(cwd)
  const project = { id: 'project', directory, canonical: directory }
  const location = { directory, project }
  const password = randomBytes(32).toString('hex')
  const authorization = 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64')
  const streams = new Set()
  function frame(event) {
    return `data: ${JSON.stringify({ ...event, id: event.id ?? `evt_${randomUUID()}` })}\n\n`
  }
  const sequences = new Map()
  function emit({ ephemeral, ...event }) {
    event.created ??= Date.now()
    const id = event.data?.sessionID
    if (id && event.type.startsWith('session.') && !ephemeral &&
        event.type !== 'session.text.delta' && event.type !== 'session.reasoning.delta') {
      const seq = (sequences.get(id) ?? 0) + 1
      sequences.set(id, seq)
      event.durable = { aggregateID: id, seq, version: event.durable?.version ?? 1 }
    }
    const data = frame(event)
    for (const stream of streams) {
      if (stream.writableLength > 8 * 1024 * 1024) stream.destroy()
      else stream.write(data)
    }
  }
  // Share reads between the prompt and sidebar, but never across sessions.
  const summaries = new Map()
  const settings = controls(client, () => summaries.clear())
  function summary(id) {
    const hit = summaries.get(id)
    if (hit && hit.until > Date.now()) return hit.value
    const value = (async () => {
      const session = id ? await findSession(client, id) : null
      if (id && !session) return null
      const projection = session && client.api?.rpcCall?.('session/projections', {
        request: { sessionId: session.sessionId },
      })
      const [facts, detail] = await Promise.all([
        sessionFacts(client, session?.sessionId, projection),
        session ? sessionDetail(client, session.sessionId, projection).catch(() => null) : null,
      ])
      return { ...facts, ...(session ? {} : settings.preview()), detail }
    })()
    if (summaries.size > 10) summaries.clear()
    summaries.set(id, { value, until: Date.now() + (id ? 8000 : 15000) })
    return value
  }
  const server = createServer(async (req, res) => {
    const json = (value, status = 200) => {
      const encoded = JSON.stringify(value)
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(encoded)
    }
    try {
      if (req.headers.authorization !== authorization) return json({ error: 'Unauthorized' }, 401)
      const url = new URL(req.url, 'http://127.0.0.1')
      const path = url.pathname
      if (req.method === 'GET') {
        // OpenCode keys catalogs by the selected session's location, not the launch directory.
        const target = url.searchParams.get('location[directory]')
        const location = target && target !== directory && target.startsWith('/')
          ? { directory: target, project: { ...project, directory: target, canonical: target } }
          : { directory, project }
        if (path === '/api/dsh/summary') {
          const data = await summary(url.searchParams.get('sessionID'))
          return json(data, data ? 200 : 404)
        }
        if (path === '/api/info') return json({ version: '2.4.4', pid: process.pid, urls: [], paths: { tmp: tmpdir() } })
        if (path === '/api/event') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
          streams.add(res)
          res.on('close', () => streams.delete(res))
          res.write(frame({ type: 'server.connected', created: Date.now(), data: {} }))
          return
        }
        if (path === '/api/fs/list') return json({ location, data: [] })
        if (path === '/api/location') return json(location)
        if (path === '/api/project') return json([project])
        if (path === '/api/vcs') return json({ location, data: null })
        if (path === '/api/experimental/flag') return json({ location, data: {} })
        if (path === '/api/experimental/migration/v1') return json({ available: false })
        if (path === '/api/plugin' || path === '/api/config') return json([])
        if (catalog.has(path)) return json({ location, data: catalog.get(path) })
        if (emptyLists.has(path)) return json({ location, data: [] })
      }
      const body = await readBody(req)
      const context = { req, res, url, body, client, emit, json, location, settings, remember }
      if (await settings.handle(context)) return
      const selection = /^\/api\/session\/(ses_[\w-]+)\/(model|agent)$/.exec(path)
      if (req.method === 'POST' && selection) {
        const key = selection[2]
        const value = body[key]
        if (key === 'model' ? value?.providerID !== model.providerID || value.id !== model.id : value !== 'build') {
          return json({ error: 'Unavailable selection' }, 400)
        }
        // OpenCode resubmits these fixed placeholders before prompts. Only DSH controls change real selections.
        return json(null, 204)
      }
      if (req.method === 'GET' && /^\/api\/experimental\/session\/ses_[\w-]+\/terminal$/.test(path)) return json([])
      if (req.method === 'GET' && path === '/api/experimental/job') return json([])
      if (await handleQuestions(context) || await handlePermissions(context) || await handleMessages(context) || await handleSession(context)) return
      json({ error: 'Not found' }, 404)
    } catch (error) {
      if (res.headersSent) return res.destroy()
      const status = error instanceof SyntaxError ? 400 : error?.status
      if (Number.isInteger(status) && status >= 400 && status < 500) json({ error: 'Invalid adapter request' }, status)
      else json({ error: 'Adapter request failed' }, 500)
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const disposers = []
  try {
    disposers.push(client.onFrame(frame => {
      if (frame.type === 'session/projection' || frame.type === 'session/jobs' || frame.type === 'host/session-status') {
        summaries.clear()
      }
    }))
    for (const bind of [bindPermissions, bindQuestions, bindMessages]) disposers.push(bind({ client, emit, location }))
  } catch (error) {
    server.close()
    for (const dispose of disposers) await dispose?.()
    throw error
  }
  const heartbeat = setInterval(() => {
    for (const stream of streams) stream.write(': heartbeat\n\n')
  }, 15000)
  let closing
  async function shutdown() {
    clearInterval(heartbeat)
    const stopped = new Promise(resolve => server.close(resolve))
    server.closeAllConnections()
    for (const dispose of disposers) await dispose?.()
    await stopped
  }
  return { url: `http://127.0.0.1:${server.address().port}`, password, close: () => closing ??= shutdown() }
}
