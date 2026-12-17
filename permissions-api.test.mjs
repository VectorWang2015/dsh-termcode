import test from 'node:test'
import assert from 'node:assert/strict'
import { bindPermissions, handlePermissions } from './permissions.mjs'

function setup(t) {
  const events = [], replies = []
  let frame
  const client = {
    cwd: '/project',
    onFrame: fn => { frame = fn; return () => { frame = null } },
    list: async () => [{ sessionId: 'a', cwd: '/project' }, { sessionId: 'b', cwd: '/other' }],
    api: { respond: async (...args) => replies.push(args) },
  }
  const location = { directory: client.cwd }
  const dispose = bindPermissions({ client, location, emit: event => events.push(event) })
  t.after(dispose)
  const ask = (sessionId = 'a', approvalId = 'rpc') => frame({ type: 'approval/requested', sessionId, approvalId,
    __rpcId: approvalId, reason: 'write file', toolName: 'edit', callId: 'call' })
  const cancel = () => frame({ type: 'approval/resolved', approvalId: 'rpc' })
  async function request(path, decision) {
    let response
    const handled = await handlePermissions({ client, location, req: { method: decision ? 'POST' : 'GET' },
      url: new URL(`http://fake/api/${path}`), body: { decision }, json(value, status = 200) { response = { value, status } } })
    assert.equal(handled, !!response)
    return response
  }
  return { client, ask, cancel, request, events, replies }
}

test('approval prompt is workspace scoped and never offers always; malformed or mismatched replies are inert', async t => {
  const { ask, request, events, replies } = setup(t)
  await ask('b', 'other')
  await ask()
  await ask()
  assert.equal(events.length, 1)
  const { type, data } = events[0]
  assert.equal(type, 'permission.asked')
  assert.equal(data.sessionID, 'ses_a')
  assert.match(data.action, /write file/)
  assert.equal(data.save, undefined)
  assert.deepEqual((await request('permission/request')).value.data, [data])
  assert.deepEqual((await request('session/ses_a/permission')).value, { data: [data] })
  assert.deepEqual((await request('session/ses_b/permission')).value, { data: [] })
  const path = `session/ses_a/permission/${data.id}`
  assert.equal((await request(path)).value.data.id, data.id)
  assert.equal((await request(`${path}/reply`, 'always')).status, 400)
  assert.equal((await request(`${path}/reply`, 'yes')).status, 400)
  assert.equal((await request(`${path.replace('ses_a', 'ses_b')}/reply`, 'once')).status, 404)
  assert.deepEqual(replies, [])
  assert.equal((await request(`${path}/reply`, 'once')).status, 204)
  assert.deepEqual(replies, [['rpc', { sessionId: 'a', approvalId: 'rpc', outcome: 'allowed-once' }]])
  assert.equal(events[1].type, 'permission.replied')
  assert.deepEqual(events[1].data, { sessionID: 'ses_a', requestID: data.id, reply: 'once' })
  assert.equal((await request(`${path}/reply`, 'once')).status, 404)
  assert.equal(replies.length, 1)
})

test('host withdrawal cancels even during scope lookup and never submits a decision', async t => {
  const { ask, cancel, events, replies, request } = setup(t)
  const lookup = ask()
  cancel()
  await lookup
  assert.deepEqual(events, [])
  await ask()
  cancel()
  assert.equal(events[1].type, 'permission.replied')
  assert.equal(events[1].data.reply, 'reject')
  assert.deepEqual((await request('session/ses_a/permission')).value.data, [])
  assert.deepEqual(replies, [])
})

test('explicit rejection maps once to rejected, even with concurrent responses', async t => {
  const { ask, request, events, replies } = setup(t)
  await ask()
  const path = `session/ses_a/permission/${events[0].data.id}/reply`
  const results = await Promise.all([request(path, 'reject'), request(path, 'once')])
  assert.deepEqual(results.map(r => r.status), [204, 409])
  assert.deepEqual(replies, [['rpc', { sessionId: 'a', approvalId: 'rpc', outcome: 'rejected' }]])
})

test('transport failure keeps the prompt available for an explicit retry', async t => {
  const { ask, client, events, request } = setup(t)
  await ask()
  const path = `session/ses_a/permission/${events[0].data.id}/reply`
  client.api.respond = async () => { throw new Error('offline') }
  await assert.rejects(request(path, 'reject'), /offline/)
  assert.equal(events.length, 1)
  assert.equal((await request('session/ses_a/permission')).value.data.length, 1)
  client.api.respond = async () => {}
  assert.equal((await request(path, 'reject')).status, 204)
})
