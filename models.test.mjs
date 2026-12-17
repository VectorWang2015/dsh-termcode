import test from 'node:test'
import assert from 'node:assert/strict'
import { listModels, setModel } from './models.mjs'

function fixture() {
  const catalog = {
    default: { provider: 'gateway', model: 'vendor/chat', reasoningEffort: 'off' },
    routableProviders: ['gateway', 'gateway/vendor'],
    groups: [
      { id: 'gateway', name: 'Gateway', models: [{
        id: 'vendor/chat', name: 'Chat', description: 'Long context',
        reasoning: { defaultEffort: 'deep', efforts: [{ id: 'off', name: 'Off' }, { id: 'deep', name: 'Think' }] },
      }] },
      { id: 'gateway/vendor', name: 'Other', models: [{ id: 'chat', name: 'Chat' }] },
    ],
    failures: [{ id: 'broken', name: 'Broken', message: 'raw upstream error' }],
  }
  const modelSelection = { next: null, lastUsed: { provider: 'gateway/vendor', model: 'chat' } }
  const calls = []
  const api = {
    async rpcCall(method, args) {
      calls.push([method, args])
      if (method === 'session/modelCatalog') return catalog
      assert.equal(method, 'session/projections')
      assert.deepEqual(args, { request: { sessionId: 's1' } })
      return { kind: 'sequenced', asOfSeq: 9, values: { modelSelection } }
    },
    async call(method, args) {
      calls.push([method, args])
      assert.equal(method, 'session.selectModel')
      const { sessionId, ...selected } = args
      assert.equal(sessionId, 's1')
      modelSelection.next = selected
      return { selected }
    },
  }
  return { api, calls, catalog, modelSelection }
}

test('home only reads the catalog; route IDs distinguish slashes and effort IDs stay adapter-owned', async () => {
  const client = fixture()
  const { current, options } = await listModels(client, '')
  assert.deepEqual(client.calls, [['session/modelCatalog', {}]])
  assert.equal(new Set(options.map(o => o.id)).size, 3)
  assert.equal(current, options[0].id)
  assert.equal(options[0].effort, 'off')
  assert.match(options[0].description, /Gateway.*Long context/)
  assert.deepEqual(options[0].efforts, [{ id: 'off', label: 'Off' }, { id: 'deep', label: 'Think' }])
  assert.equal(options[1].efforts, undefined)
  assert.equal(options[2].disabled, true)
  assert.doesNotMatch(JSON.stringify(options), /raw upstream/)
})

test('next, not lastUsed, controls selection; non-current models use catalog reasoning defaults', async () => {
  const client = fixture()
  const { current, options } = await listModels(client, 's1')
  assert.equal(current, options[0].id)
  await setModel(client, 's1', options[1].id)
  assert.deepEqual(client.calls.at(-1), ['session.selectModel', { sessionId: 's1', provider: 'gateway/vendor', model: 'chat' }])
  const updated = await listModels(client, 's1')
  assert.equal(updated.current, options[1].id)
  assert.equal(updated.options[0].effort, 'deep')
  await setModel(client, 's1', current, 'off')
  assert.deepEqual(client.calls.at(-1), ['session.selectModel', { sessionId: 's1', provider: 'gateway', model: 'vendor/chat', reasoningEffort: 'off' }])
  assert.equal((await listModels(client, 's1')).options[0].effort, 'off')
})

test('no writes for missing session, disabled or stale routes, unsupported or malformed efforts', async () => {
  const client = fixture()
  const { current, options } = await listModels(client)
  await assert.rejects(setModel(client, '', current), /session/)
  await assert.rejects(setModel(client, 's1', options[2].id), /unavailable/)
  await assert.rejects(setModel(client, 's1', options[1].id, 'deep'), /effort/)
  for (const effort of [null, '', 'Think', 'max']) await assert.rejects(setModel(client, 's1', current, effort), /effort/)
  client.catalog.groups = []
  await assert.rejects(setModel(client, 's1', current), /unavailable/)
  const stale = await listModels(client, 's1')
  assert.equal(stale.options.find(o => o.id === stale.current).disabled, true)
  assert.ok(client.calls.every(([method]) => method !== 'session.selectModel'))
})

test('propagates Host errors and rejects missing or mismatched write receipts', async () => {
  const client = fixture()
  const { current } = await listModels(client)
  client.api.call = async () => { throw new Error('session/model-unavailable') }
  await assert.rejects(setModel(client, 's1', current), /session\/model-unavailable/)
  for (const result of [undefined, { selected: client.catalog.default }]) {
    client.api.call = async () => result
    await assert.rejects(setModel(client, 's1', current, 'deep'), /confirm/)
  }
  client.api.rpcCall = async method => method === 'session/modelCatalog' ? client.catalog : null
  await assert.rejects(listModels(client, 's1'), /projections/)
  client.api.rpcCall = async () => { throw new Error('offline') }
  await assert.rejects(listModels(client), /offline/)
  await assert.rejects(setModel(client, 's1', current), /offline/)
})
