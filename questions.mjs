import { randomUUID } from 'node:crypto'
import { findSession, sessionID } from './sessions.mjs'

const states = new WeakMap()

// A skip is an explicit selection, never an absent answer or a form cancellation.
function makeForm(frame) {
  const id = `frm_${randomUUID().replaceAll('-', '')}`
  const fields = frame.questions.map((question, i) => {
    const review = question.intent?.kind === 'plan-review'
    const options = (question.options ?? []).map(({ label, description }) => ({ label, value: label, description }))
    if (review && !options.length) throw new Error('Missing plan review choices')
    if (!review) options.push({ label: 'Skip this question', value: `${id}_skip_${i}` })
    return {
      key: `q${i}`, type: question.multiSelect ? 'multiselect' : 'string', required: true,
      title: question.question, description: [question.header, question.detail].filter(Boolean).join('\n'),
      options, custom: !review,
    }
  })
  return { id, sessionID: sessionID(frame.sessionId), title: frame.questions[0].header || 'DSH question', fields }
}

function answersFor({ form, frame }, answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer) || Object.keys(answer).length !== form.fields.length) return
  const answers = []
  for (const [i, field] of form.fields.entries()) {
    const value = answer[field.key]
    const values = field.type === 'multiselect' ? value : [value]
    if (!Array.isArray(values) || !values.length || values.some(v => typeof v !== 'string' || !v.trim())) return
    const item = { id: frame.questions[i].id, selected: [] }
    for (const v of values) {
      if (field.custom && v === field.options.at(-1).value) {
        if (values.length !== 1) return
      } else if (field.options.some(o => o.value === v)) {
        if (item.selected.includes(v)) return
        item.selected.push(v)
      } else if (field.custom && !item.custom) item.custom = v.trim()
      else return
    }
    answers.push(item)
  }
  return answers
}

export function bindQuestions({ client, emit, location }) {
  const pending = new Map()
  const publish = (type, data) => emit({ type, location: { directory: location.directory }, data })
  function finish(item, answer) {
    if (pending.get(item.rpc) !== item) return
    pending.delete(item.rpc)
    if (!item.form) return
    const { id, sessionID } = item.form
    if (answer) publish('form.replied', { id, sessionID, answer })
    else publish('form.cancelled', { id, sessionID })
  }
  states.set(client, { pending, finish })
  const off = client.onFrame(frame => {
    if (frame.type === 'question/resolved') {
      const item = pending.get(frame.questionRpcId)
      if (item) finish(item) // Withdrawn by the Host, not a user cancellation.
      return
    }
    if (frame.type !== 'question/requested' || !frame.sessionId || !frame.questions?.length) return
    const rpc = frame.__rpcId
    if (!rpc || pending.has(rpc)) return
    const item = { rpc, frame }
    pending.set(rpc, item)
    item.ready = findSession(client, sessionID(frame.sessionId)).then(row => {
      if (pending.get(rpc) !== item) return
      if (row?.sessionId !== frame.sessionId) return pending.delete(rpc)
      item.form = makeForm(frame)
      publish('form.created', { form: item.form })
    }).catch(() => { if (pending.get(rpc) === item) pending.delete(rpc) })
    return item.ready
  })
  return () => { pending.clear(); states.delete(client); off?.() }
}

export async function handleQuestions({ req, url, body, client, json, location }) {
  if (req.method === 'GET' && url.pathname === '/api/form') {
    // DSH questions are scoped to their session, never the global owner.
    json({ location, data: [] })
    return true
  }
  const match = /^\/api\/session\/(ses_[^/]+)\/form(?:\/([^/]+)(\/reply)?)?$/.exec(url.pathname)
  if (!match) return false
  const [, sid, id, reply] = match
  if (reply ? req.method !== 'POST' : !(req.method === 'GET' || (id && req.method === 'DELETE'))) return false
  const { pending, finish } = states.get(client)
  await Promise.all([...pending.values()].map(item => item.ready))
  const items = [...pending.values()].filter(item => item.form?.sessionID === sid)
  const item = items.find(item => item.form.id === id)
  const missing = () => json({ _tag: 'FormNotFoundError', id, message: 'Question no longer pending' }, 404)
  if (!id) json({ data: items.map(item => item.form) })
  else if (!item) missing()
  else if (req.method === 'GET') json({ data: { ...item.form, state: { status: 'pending' } } })
  else if (item.answering) json({ _tag: 'FormAlreadySettledError', id, message: 'Answer in progress' }, 409)
  else {
    const answers = reply && answersFor(item, body?.answer)
    if (reply && !answers) {
      json({ _tag: 'FormInvalidAnswerError', id, message: 'Answer or explicitly skip each question; skip cannot be combined with another answer.' }, 400)
      return true
    }
    item.answering = true
    try {
      const row = await findSession(client, sid)
      const live = client.api.remoteState?.pending
      if (row?.sessionId !== item.frame.sessionId || pending.get(item.rpc) !== item || (live && !live.has(item.rpc))) {
        finish(item)
        missing()
      } else {
        if (reply) await client.api.respond(item.rpc, { answers })
        else await client.api.cancelResponse(item.rpc)
        finish(item, reply && body.answer)
        json(null, 204)
      }
    } finally { item.answering = false }
  }
  return true
}
