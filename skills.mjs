// rc.5 skills/list uses the session's working directory AND agent preset.
// There is no global directory: browsing home must not create or borrow a session.
export async function listSkills(client, rawID) {
  if (!rawID?.trim()) return []
  const { skills } = await client.api.call('skill.list', { sessionId: rawID })
  // The Host already filters by user invocation, not model invocation.
  return skills.map(({ name, description }) => ({ id: name, label: name, description }))
}

export async function useSkill(client, rawID, id, args, requestId) {
  if (!rawID?.trim()) throw new Error('A session is required to invoke a skill')
  if (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid skill name')
  if (args != null && typeof args !== 'string') throw new TypeError('Skill arguments must be text')

  // Unknown /names become ordinary prose. Check this session's current catalog
  // before submitting an explicit invocation from a possibly stale menu.
  const skills = await listSkills(client, rawID)
  if (!skills.some(skill => skill.id === id)) throw new Error(`Skill unavailable in this session: ${id}`)

  // tool-skill scans direct user text at the pre-step boundary. Reuse the
  // normal prompt path (queue/steer and request identity), not a tool RPC.
  return client.prompt(rawID, args?.trim() ? `/${id} ${args}` : `/${id}`, requestId)
}
