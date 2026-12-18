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

test('Ctrl+A shows all workspaces without the old 50-row limit; only visiting opens a session', async () => {
  const {client,request}=fixture()
  const rows=await client.list()
  for(let n=0;n<65;n++)rows.push({sessionId:`s${n}`,cwd:'/project-other',title:`Note ${n}`})
  rows.push({sessionId:'child',cwd:'/project-other',origin:'subagent'})
  const picker=async(scope,current='',search='')=>{
    let result
    await handleSession({req:{method:'GET'},client,location:{directory:client.cwd,project:{id:'project'}},
      url:new URL(`http://local/api/dsh/sessions?scope=${scope}&current=${current}&search=${search}`),json:v=>{result=v.data}})
    return result
  }
  assert.equal((await picker('current')).length,2)
  assert.equal((await picker('all')).length,69)
  assert.equal((await picker('all','','Note')).length,65)
  assert.equal((await request('GET','/ses_outside')).status,404)
  const visit=async directory=>{
    let status
    await handleSession({req:{method:'POST'},client,url:new URL('http://local/api/dsh/visit'),
      body:{sessionID:'ses_outside',directory},json:(_,code)=>{status=code}})
    return status
  }
  assert.equal(await visit('/wrong'),409)
  assert.equal(await visit('/project-other'),204)
  assert.equal((await request('GET','/active')).value.data.ses_outside.type,'running')
  assert.equal((await request('GET','/ses_outside')).value.data.location.directory,'/project-other')
  assert.equal((await picker('current','ses_outside')).length,66)
  assert.equal((await request('GET','/ses_s1')).status,404)
  rows.find(r=>r.sessionId==='outside').running=false
  assert.equal((await request('GET','/active')).value.data.ses_outside,undefined)
  rows.find(r=>r.sessionId==='outside').workspace.path='/moved'
  assert.equal((await request('GET','/ses_outside')).status,404)
})
