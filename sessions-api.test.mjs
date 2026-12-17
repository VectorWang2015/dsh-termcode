import test from 'node:test'
import assert from 'node:assert/strict'
import { dshID, findSession, handleSession, sessionID } from './sessions.mjs'

function fixture() {
  const cwd = '/project'
  const rows = [
    { sessionId: 'one', updatedAt: 10, running: true, workspace: { path: '/project/' }, projections: { values: { title: 'Test title' } } },
    { sessionId: 'two', updatedAt: 20, cwd, title: 'Other' },
    { sessionId: 'archived', archived: true, updatedAt: 30, cwd },
    { sessionId: 'outside', cwd, running: true, workspace: { path: '/project-other' } },
    { sessionId: 'unknown', running: true },
  ]
  const calls = [], events = []
  const client = {
    cwd, list: async () => rows,
    create: async directory => { calls.push(['create', directory]); rows.push({ sessionId: 'new', cwd: directory }); return 'new' },
    rename: async (id, title) => { calls.push(['rename', id, title]); rows.find(r => r.sessionId === id).title = title },
    cancel: async id => { calls.push(['cancel', id]); return { accepted: true } },
  }
  async function request(method, path = '', body = {}) {
    let response
    const handled = await handleSession({ req: { method }, url: new URL(`http://fake/api/session${path}`), body, client,
      emit: event => events.push(event), location: { directory: cwd, project: { id: 'project' } },
      json: (value, status = 200) => { response = { status, value } },
    })
    assert.equal(handled, !!response)
    return response
  }
  return { client, calls, events, request }
}

test('session list, get and active use the same workspace scope and V2 envelopes', async () => {
  const { request } = fixture()
  const list = await request('GET', '?archived=false&parentID=null&order=desc&limit=50')
  assert.deepEqual(list.value.data.map(s => s.id), ['ses_two', 'ses_one'])
  assert.deepEqual(list.value.cursor, {})
  const one = (await request('GET', '/ses_one')).value.data
  assert.deepEqual(one, list.value.data[1])
  assert.deepEqual(one.location, { directory: '/project' })
  assert.equal(one.title, 'Test title')
  assert.equal(one.time.updated, 10)
  assert.deepEqual((await request('GET', '/active')).value, { data: { ses_one: { type: 'running' } } })
  assert.deepEqual((await request('GET', '?search=TEST')).value.data, [one])
  assert.deepEqual((await request('GET', '?directory=/another')).value.data, [])
})

test('outside sessions cannot be read, renamed or interrupted; unrelated paths fall through', async () => {
  const { request, calls, events } = fixture()
  for (const [method, path] of [['GET', '/ses_outside'], ['PATCH', '/ses_outside'], ['POST', '/ses_outside/interrupt']]) {
    const result = await request(method, path, { title: 'Bad' })
    assert.equal(result.status, 404)
    assert.equal(result.value._tag, 'SessionNotFoundError')
  }
  assert.equal((await request('POST', '', { location: { directory: '/elsewhere' } })).status, 400)
  assert.equal((await request('PATCH', '/ses_two', { archived: true })).status, 400)
  assert.equal((await request('POST', '', { id: 'ses_one' })).status, 409)
  assert.equal(await request('POST', '/ses_one/prompt'), undefined)
  assert.equal(await request('GET', '/ses_one/message'), undefined)
  assert.deepEqual(calls, [])
  assert.deepEqual(events, [])
})

test('optimistic OpenCode ID survives creation, lookup, rename, list and interrupt', async () => {
  const { request, client, calls, events } = fixture()
  const id = 'ses_optimistic'
  const { value: { data } } = await request('POST', '', { id, location: { directory: '/project' }, title: 'Start' })
  assert.equal(data.id, id)
  assert.equal(dshID(id), 'new')
  assert.equal(sessionID('new'), id)
  assert.equal((await findSession(client, id)).sessionId, 'new')
  assert.equal((await request('PATCH', `/${id}`, { title: 'Renamed' })).status, 204)
  assert.equal((await request('GET', `/${id}`)).value.data.title, 'Renamed')
  assert.ok((await request('GET')).value.data.some(row => row.id === id))
  assert.deepEqual((await request('POST', `/${id}/interrupt`)).value, { interrupted: true })
  assert.deepEqual(calls, [['create', '/project'], ['rename', 'new', 'Start'], ['rename', 'new', 'Renamed'], ['cancel', 'new']])
  assert.equal(events[0].type, 'session.created')
  assert.equal(events[0].data.sessionID, id)
  assert.deepEqual(events[1], { type: 'session.renamed', data: { sessionID: id, title: 'Renamed' } })
})
