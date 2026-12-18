import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startServer } from './server.mjs'

test('native adapter isolates loopback access, sends SSE and tears down live streams', async t => {
  const listeners = new Set()
  const client = { cwd: '/mock', list: async () => [{sessionId:'local',cwd:'/mock'}], rename: async () => {}, onFrame(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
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
  for (const path of ['/location','/model','/agent','/provider']) {
    const result = await (await get(`${path}?location%5Bdirectory%5D=%2Fother`)).json()
    assert.equal((result.location ?? result).directory, '/other')
  }
  const stream = await get('/event')
  const reader = stream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  async function event() {
    while (!buffer.includes('\n\n')) {
      const chunk = await reader.read()
      assert.ok(!chunk.done)
      buffer += decoder.decode(chunk.value, {stream:true})
    }
    const end = buffer.indexOf('\n\n')
    const data = buffer.slice(6,end)
    buffer = buffer.slice(end+2)
    return JSON.parse(data)
  }
  assert.equal((await event()).type, 'server.connected')
  for (const seq of [1,2]) {
    for (const [key,value] of [['agent','build'], ['model',{id:'dsh',providerID:'dsh'}]]) {
      const response = await fetch(`${api}/session/ses_local/${key}`, { method: 'POST', headers, body: JSON.stringify({[key]:value}) })
      assert.equal(response.status, 204)
    }
    // The next real event must be the rename, with no placeholder switches before it.
    const response = await fetch(api+'/session/ses_local', { method: 'PATCH', headers, body: JSON.stringify({title:`Title ${seq}`}) })
    assert.equal(response.status, 204)
    const renamed = await event()
    assert.equal(renamed.type, 'session.renamed')
    assert.deepEqual(renamed.durable, {aggregateID:'ses_local',seq,version:1})
  }
  await server.close()
  assert.equal(listeners.size, 0)
})
