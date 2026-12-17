import assert from 'node:assert/strict'
import test from 'node:test'
import { METHODS_015 } from './vendor/neotui/src/api.js'
import { listSkills, useSkill } from './skills.mjs'

function fixture() {
  const calls = []
  const skills = [
    { name: 'user-2', description: '手动使用', modelInvocable: false, path: '/private/SKILL.md' },
    { name: 'review', description: 'Review code', modelInvocable: true },
  ]
  const client = {
    api: {
      async call(method, payload) {
        const { wire, args } = METHODS_015[method]
        calls.push([wire, args(payload)])
        return { skills }
      },
    },
    async prompt(...args) {
      calls.push(['prompt', ...args])
      return { accepted: true }
    },
  }
  return { calls, client, skills }
}

test('home neither contacts the Host nor creates a session', async () => {
  const client = new Proxy({}, { get() { assert.fail('unexpected client access') } })
  for (const rawID of [undefined, null, '', '   ']) {
    assert.deepEqual(await listSkills(client, rawID), [])
    await assert.rejects(useSkill(client, rawID, 'review'), /session is required/)
  }
})

test('uses the rc.5 session-scoped wire request and includes user-only names without paths', async () => {
  const { calls, client } = fixture()
  assert.deepEqual(await listSkills(client, 'raw'), [
    { id: 'user-2', label: 'user-2', description: '手动使用' },
    { id: 'review', label: 'review', description: 'Review code' },
  ])
  assert.deepEqual(calls, [['skills/list', { request: { sessionId: 'raw' } }]])
})

test('explicit use sends one literal prompt with the original request ID and returns the receipt', async () => {
  const { calls, client } = fixture()
  const args = '总结 "two words"\n  next line'
  assert.deepEqual(await useSkill(client, 'raw', 'user-2', args, 'req-1'), { accepted: true })
  await useSkill(client, 'other', 'review', undefined, 'req-2')
  assert.deepEqual(calls, [
    ['skills/list', { request: { sessionId: 'raw' } }],
    ['prompt', 'raw', `/user-2 ${args}`, 'req-1'],
    ['skills/list', { request: { sessionId: 'other' } }],
    ['prompt', 'other', '/review', 'req-2'],
  ])
})

test('rejects malformed and stale entries rather than submitting ordinary prose', async () => {
  const { calls, client, skills } = fixture()
  for (const id of ['review /other', '/review', 'bad--name', null]) {
    await assert.rejects(useSkill(client, 'raw', id), /Invalid skill name/)
  }
  await assert.rejects(useSkill(client, 'raw', 'review', {}), /must be text/)
  assert.equal(calls.length, 0)
  const [selected] = await listSkills(client, 'raw')
  skills.shift()
  await assert.rejects(useSkill(client, 'raw', selected.id), /unavailable/)
  assert.deepEqual(calls.map(([method]) => method), ['skills/list', 'skills/list'])
})

test('catalog errors stop submission; lost prompt receipts are never retried', async () => {
  const { client } = fixture()
  let attempts = 0
  client.prompt = async () => { attempts++; throw new Error('lost receipt') }
  await assert.rejects(useSkill(client, 'raw', 'review'), /lost receipt/)
  client.api.call = async () => { throw new Error('catalog failed') }
  await assert.rejects(useSkill(client, 'raw', 'review'), /catalog failed/)
  assert.equal(attempts, 1)
})
