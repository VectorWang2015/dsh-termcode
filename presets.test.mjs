import test from 'node:test'
import assert from 'node:assert/strict'
import { listPresets, setPreset } from './presets.mjs'

function host() {
  const defaults = [{ value: 'workspace-write', name: 'Workspace' }, { value: 'danger-full-access' }]
  const presets = [{ id: 'standard', name: 'Standard', isDefault: true }, { id: 'ptc' }, { id: 'bad', broken: 'Unavailable' }]
  const values = { permissions: { currentValue: 'workspace-write' }, agentPreset: 'standard', sessionListMetadata: { blank: true } }
  const writes = []
  const client = { values, writes, kind: 'sequenced', api: { async rpcCall(method, params) {
    switch (method) {
      case 'permissionPresets/catalog':
        return { defaultOptions: defaults, defaultPreset: 'workspace-write', options: [...defaults, { value: 'auto' }, { value: 'deployment' }] }
      case 'agentPresets/list': return { presets }
      case 'session/projections':
        assert.deepEqual(params, { request: { sessionId: 's' } })
        return { kind: client.kind, values, asOfSeq: 42 }
      case 'commands/execute':
        writes.push(params)
        if (!client.stale) values.permissions.currentValue = params.line.slice('/permission '.length)
        return { commandId: 'c', result: client.result ?? { kind: 'success' } }
      case 'agentPresets/select':
        writes.push(params)
        if (!client.stale) values.agentPreset = params.agentPreset
        return params.agentPreset
      default: assert.fail(method)
    }
  } } }
  return client
}

test('home reads only defaults and never changes Host settings', async () => {
  const client = host()
  const permissions = await listPresets(client, '', 'permission')
  assert.equal(permissions.current, 'workspace-write')
  assert.deepEqual(permissions.options.map(o => o.id), ['workspace-write', 'danger-full-access'])
  assert.match(permissions.options[1].confirm, /full access/)
  assert.equal((await listPresets(client, undefined, 'mode')).current, 'standard')
  await assert.rejects(setPreset(client, '', 'mode', 'ptc'), /session/)
  assert.deepEqual(client.writes, [])
})

test('session-only and elevated permissions require explicit boolean confirmation', async () => {
  const client = host()
  client.values.permissions.currentValue = 'custom'
  const { current, options } = await listPresets(client, 's', 'permission')
  assert.equal(current, 'custom')
  assert.equal(options[0].label, 'Workspace')
  for (const id of ['auto', 'danger-full-access', 'deployment']) {
    assert.ok(options.find(row => row.id === id).confirm)
    for (const confirmed of [undefined, false, 1, 'true']) await assert.rejects(setPreset(client, 's', 'permission', id, confirmed))
  }
  assert.deepEqual(client.writes, [])
  assert.equal((await setPreset(client, 's', 'permission', 'auto', true)).current, 'auto')
  assert.deepEqual(client.writes, [{ agentId: 's', line: '/permission auto', submittedAttachments: [] }])
  assert.equal((await setPreset(client, 's', 'permission', 'workspace-write')).current, 'workspace-write')
})

test('never sends invalid, unknown, derived, stale or broken selections', async () => {
  const client = host()
  for (const id of ['custom', 'read-only', 'auto\n', 'toString', null]) await assert.rejects(setPreset(client, 's', 'permission', id, true))
  await assert.rejects(setPreset(client, 's', 'unknown', 'ptc'))
  await assert.rejects(setPreset(client, 's', 'mode', 'bad'))
  client.kind = 'migration-required'
  await assert.rejects(setPreset(client, 's', 'permission', 'auto', true), /projections/)
  assert.deepEqual(client.writes, [])
})

test('only a blank session permits switching mode, permission remains mutable', async () => {
  const client = host()
  const mode = await setPreset(client, 's', 'mode', 'ptc')
  assert.equal(mode.current, 'ptc')
  assert.equal(mode.options[2].disabled, true)
  client.values.sessionListMetadata.blank = false
  assert.ok((await listPresets(client, 's', 'mode')).options.every(row => row.disabled))
  await assert.rejects(setPreset(client, 's', 'mode', 'standard', true), /locked/)
  assert.deepEqual(client.writes, [{ agentId: 's', agentPreset: 'ptc' }])
  assert.equal((await setPreset(client, 's', 'permission', 'danger-full-access', true)).current, 'danger-full-access')
})

test('rejects command errors and unverified writes without retry', async () => {
  const client = host()
  client.stale = true
  client.result = { kind: 'error', text: 'policy refused' }
  await assert.rejects(setPreset(client, 's', 'permission', 'auto', true), /policy refused/)
  delete client.result
  await assert.rejects(setPreset(client, 's', 'permission', 'auto', true), /verified/)
  await assert.rejects(setPreset(client, 's', 'mode', 'ptc'), /verified/)
  assert.equal(client.writes.length, 3)
})
