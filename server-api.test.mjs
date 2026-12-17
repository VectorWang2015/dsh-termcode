import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startServer } from './server.mjs'

test('native adapter isolates loopback access, sends SSE and tears down live streams', async t => {
  const listeners = new Set()
  const client = { onFrame(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
  const server = await startServer({ client, cwd: '/mock' })
  t.after(() => server.close())
  assert.equal(new URL(server.url).hostname, '127.0.0.1')
  const api = server.url + '/api'
  for (const path of ['/info', '/event', '/session']) assert.equal((await fetch(api+path)).status, 401)
  const headers = { authorization: 'Basic ' + Buffer.from(`opencode:${server.password}`).toString('base64') }
  const get = path => fetch(api+path, { headers })
  assert.equal((await (await get('/info')).json()).version, '2.4.4')
  assert.deepEqual(await (await get('/config')).json(), [])
  const models = await (await get('/model')).json()
  assert.equal(models.location.directory, '/mock')
  assert.equal(models.data[0].providerID, 'dsh')
  const stream = await get('/event')
  const reader = stream.body.getReader()
  const event = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6))
  assert.equal((await event()).type, 'server.connected')
  for (const seq of [1,2]) {
    const response = await fetch(api+'/session/ses_local/model', { method: 'POST', headers, body: JSON.stringify({model:{id:'dsh', providerID:'dsh'}}) })
    assert.equal(response.status, 204)
    const selected = await event()
    assert.equal(selected.type, 'session.model.selected')
    assert.deepEqual(selected.durable, {aggregateID:'ses_local',seq,version:1})
  }
  await server.close()
  assert.equal(listeners.size, 0)
})
