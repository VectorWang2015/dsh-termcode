import test from 'node:test'
import assert from 'node:assert/strict'
import { sessionDetail } from './detail.mjs'

const empty = { used: null, limit: null, breakdown: [], todos: [], jobs: [], agents: [] }

test('reads only one projection and one job snapshot for the raw session id', async () => {
  const calls = []
  const api = {
    runningSessions: new Set(['child']),
    async rpcCall(...args) {
      calls.push(args)
      return { kind: 'sequenced', values: {
        contextPressure: { projectedTokens: 42, pressureTokens: 100, contextWindow: 4096 },
        contextBreakdown: { systemTokens: 12, toolsTokens: 0, messageTokens: 23 },
        todos: [{ content: '读代码', status: 'completed' }, { content: '测试', status: 'in_progress' }],
        subagentCatalog: [{ name: 'review', label: 'Review', id: 'child' }, { label: '检查', id: 'other' }],
      } }
    },
    async streamOnce(...args) {
      calls.push(args)
      return { type: 'rows', jobs: [
        { owner: 'raw', label: '构建', status: 'running' },
        { owner: 'elsewhere', label: '无关', status: 'completed' },
      ] }
    },
  }
  assert.deepEqual(await sessionDetail({ api }, 'raw'), {
    used: 42, limit: 4096,
    breakdown: [{ label: '系统提示', count: 12 }, { label: '工具定义', count: 0 }, { label: '消息', count: 23 }],
    todos: [{ text: '读代码', status: 'completed' }, { text: '测试', status: 'in_progress' }],
    jobs: [{ name: '构建', status: 'running' }],
    agents: [{ name: 'review', status: 'running' }, { name: '检查', status: '' }],
  })
  const args = { request: { sessionId: 'raw' } }
  assert.deepEqual(calls, [['session/projections', args], ['job/list', args, { timeoutMs: 2000 }]])
})

test('no session means no requests; no data or migration cache means no facts', async () => {
  let reads = 0
  const api = {
    rpcCall() { reads++; return { kind: 'migration-required', values: { contextPressure: { projectedTokens: 10 } } } },
    streamOnce() { reads++; throw new Error('unavailable') },
  }
  assert.deepEqual(await sessionDetail({ api }, null), empty)
  assert.equal(reads, 0)
  assert.deepEqual(await sessionDetail({ api }, 's'), empty)
  assert.equal(reads, 2)
})

test('shared projection is never re-read even on rejection or null result', async () => {
  let reads = 0
  const api = { rpcCall() { reads++ }, streamOnce() { return { type: 'rows', jobs: [] } } }
  const projection = Promise.resolve({ kind: 'sequenced', values: { contextPressure: { projectedTokens: 0, pressureTokens: 20 } } })
  assert.deepEqual(await sessionDetail({ api }, 's', projection), { ...empty, used: 0 })
  assert.deepEqual(await sessionDetail({ api }, 's', Promise.resolve(null)), empty)
  assert.deepEqual(await sessionDetail({ api }, 's', Promise.reject(new Error('offline'))), empty)
  assert.equal(reads, 0)
})

test('independent failures preserve zero measurements and available jobs', async () => {
  const api = {
    rpcCall: async () => ({ kind: 'sequenced', values: {
      contextPressure: { projectedTokens: -1, pressureTokens: 0, contextWindow: 0 },
      contextBreakdown: { toolsTokens: -1 }, todos: null,
    } }),
    streamOnce: async () => { throw new Error('offline') },
  }
  assert.deepEqual(await sessionDetail({ api }, 's'), { ...empty, used: 0 })
  api.rpcCall = async () => { throw new Error('offline') }
  api.streamOnce = async () => ({ type: 'rows', jobs: [{ id: 'bash-1', owner: 's', status: 'failed' }] })
  assert.deepEqual(await sessionDetail({ api }, 's'), { ...empty, jobs: [{ name: 'bash-1', status: 'failed' }] })
})
