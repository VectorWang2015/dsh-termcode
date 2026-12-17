import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindQuestions, handleQuestions } from './questions.mjs'

function fixture() {
  const out = [], calls = []
  let onFrame
  const client = {
    cwd: '/mock', list: async () => [{ sessionId: 'local', cwd: '/mock' }, { sessionId: 'other', cwd: '/other' }],
    onFrame(fn) { onFrame = fn; return () => {} },
    api: { respond: (...args) => calls.push(args), cancelResponse: (...args) => calls.push(['cancel', ...args]) },
  }
  const location = { directory: '/mock' }
  const dispose = bindQuestions({ client, location, emit: e => out.push(e) })
  const request = (questions, sessionId = 'local') => onFrame({ type: 'question/requested', __rpcId: 'rpc', sessionId, questions })
  async function route(method = 'GET', suffix = '', answer) {
    let response
    const url = new URL(`http://mock/api/session/ses_local/form${suffix}`)
    assert.ok(await handleQuestions({ req: { method }, url, body: { answer }, client, location,
      json(value, status = 200) { response = { value, status } } }))
    return response
  }
  return { client, calls, out, request, route, onFrame, dispose }
}
const questions = [
  { id: 'a', question: 'Pick', multiSelect: true, options: [{label:'Red'}, {label:'Blue'}] },
  { id: 'b', question: 'Text' }, { id: 'c', question: 'Optional' },
]

test('multiselect, custom and deliberate skip form one Host reply', async () => {
  const f = fixture()
  await f.request(questions)
  const [form] = (await f.route()).value.data
  assert.equal(form.fields[0].type, 'multiselect')
  assert.equal(f.out[0].type, 'form.created')
  const path = `/${form.id}/reply`
  const answer = { q0: ['Blue', 'Red', 'Green'], q1: 'typed', q2: form.fields[2].options.at(-1).value }
  for (const bad of [{}, { ...answer, q0: [] }, { ...answer, q0: ['Blue', form.fields[0].options.at(-1).value] }]) {
    assert.equal((await f.route('POST', path, bad)).status, 400)
  }
  assert.equal(f.calls.length, 0)
  assert.equal((await f.route('POST', path, answer)).status, 204)
  assert.deepEqual(f.calls, [['rpc', { answers: [
    {id:'a', selected:['Blue','Red'], custom:'Green'}, {id:'b',selected:[],custom:'typed'}, {id:'c',selected:[]},
  ] }]])
  assert.equal(f.out.at(-1).type, 'form.replied')
  assert.equal((await f.route('POST', path, answer)).status, 404)
  f.dispose()
})

test('foreign, withdrawn and disconnected questions never send an answer', async () => {
  const f = fixture()
  await f.request(questions,'other')
  assert.deepEqual(f.out, [])
  await f.request(questions)
  f.onFrame({ type:'question/resolved', questionRpcId:'rpc' })
  assert.equal(f.out.at(-1).type, 'form.cancelled')
  assert.deepEqual((await f.route()).value.data, [])
  await f.request(questions)
  f.dispose()
  assert.deepEqual(f.calls, [])
})

test('only explicit DELETE cancels; review permits only supplied choices', async () => {
  const f = fixture()
  await f.request([{id:'review',question:'Review?',intent:{kind:'plan-review'},options:[{label:'Revise'}]}])
  const {id, fields} = f.out[0].data.form
  assert.equal(fields[0].options.length, 1)
  assert.equal((await f.route('POST', `/${id}/reply`, { q0:'Other' })).status, 400)
  assert.equal((await f.route('DELETE', `/${id}`)).status, 204)
  assert.deepEqual(f.calls, [['cancel','rpc']])
  f.dispose()
})
