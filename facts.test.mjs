import test from 'node:test'
import assert from 'node:assert/strict'
import { Api, METHODS_015, PROTOCOL_030 } from './vendor/neotui/src/api.js'
import { sessionFacts } from './facts.mjs'

// Real dtu-minimal request encoding with a completely in-memory rc.5 peer.
function fixture(t, responses = {}) {
  class HostApi extends Api { get methods() { return METHODS_015 } }
  const calls = []
  const api = new HostApi({
    base: 'http://fake.invalid', token: '', protocol: PROTOCOL_030,
    async fetchImpl(url, init) {
      const { method, payload, rpcId } = JSON.parse(init.body)
      calls.push([method, payload.args])
      const result = Object.hasOwn(responses, method)
        ? { ok: true, value: responses[method] }
        : { ok: false, error: { code: 'fixture', message: 'unavailable' } }
      return Response.json({ type: 'server-response', rpcId, result })
    },
  })
  t.after(() => api.close())
  return { api, calls }
}

const defaults = {
  'session/modelCatalog': { default: { provider: 'p', model: 'base' } },
  'permissionPresets/catalog': { defaultPreset: 'workspace-write' },
  'agentPresets/list': { presets: [{ id: 'first' }, { id: 'base', isDefault: true }, { id: 'review', name: '审查' }] },
}

test('uses raw id and current session projections, not history or defaults', async t => {
  const client = fixture(t, { ...defaults, 'session/projections': { kind: 'sequenced', values: {
    modelSelection: { next: { provider: 'a', model: 'b', reasoningEffort: 'high' }, lastUsed: { model: 'old' } },
    permissions: { currentValue: 'read-only' }, agentPreset: 'review',
    contextPressure: { pressureTokens: 80, projectedTokens: 25, contextWindow: 100 },
  } } })
  assert.deepEqual(await sessionFacts(client, 'raw-id'), {
    model: 'a/b（推理：high）', permission: '只读', mode: '审查（review）', context: '预计 25 / 100 词元（25%）',
  })
  assert.deepEqual(client.calls, [['session/projections', { request: { sessionId: 'raw-id' } }], ['agentPresets/list', {}]])
})

test('no session: read only advertised defaults', async t => {
  const client = fixture(t, defaults)
  assert.deepEqual(await sessionFacts(client), {
    model: 'p/base', permission: '工作区可写', mode: 'base', context: '未选择',
  })
  assert.deepEqual(client.calls.map(([method]) => method).sort(), Object.keys(defaults).sort())
  const empty = fixture(t, { 'agentPresets/list': { presets: [{ id: 'first' }] } })
  assert.deepEqual(await sessionFacts(empty, null), { model: '未选择', permission: '未选择', mode: '未选择', context: '未选择' })
})

test('explicit null next, custom permission and incomplete pressure measurements', async t => {
  const values = { modelSelection: { next: null, lastUsed: { model: 'old' } }, permissions: { currentValue: 'local' },
    agentPreset: 'local-mode', contextPressure: { pressureTokens: 0 } }
  const client = fixture(t, { 'session/modelCatalog': defaults['session/modelCatalog'],
    'session/projections': { kind: 'sequenced', values },
    'permissionPresets/catalog': { options: [{ value: 'local', name: '本地' }] },
  })
  assert.deepEqual(await sessionFacts(client, 's'), { model: 'p/base', permission: '本地', mode: 'local-mode', context: '上次 0 词元' })
  values.contextPressure = { contextWindow: 8000 }
  assert.equal((await sessionFacts(client, 's')).context, '窗口 8000 词元')
})

test('failed, absent and partial projections never inherit unrelated defaults', async t => {
  for (const response of [{}, { 'session/projections': null }, { 'session/projections': { kind: 'migration-required', values: { agentPreset: 'stale' } } }]) {
    const client = fixture(t, { ...defaults, ...response })
    assert.deepEqual(await sessionFacts(client, 'missing'), { model: '未知', permission: '未知', mode: '未知', context: '暂无数据' })
  }
})
