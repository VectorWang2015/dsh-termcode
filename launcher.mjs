#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { connectDSH } from './dsh.mjs'
import { visitSession, dshID } from './sessions.mjs'
import { startServer } from './server.mjs'

const { values } = parseArgs({ options: {
  base: { type: 'string', default: process.env.DSH_BASE },
  cwd: { type: 'string', default: process.cwd() },
  session: { type: 'string', short: 's' },
  prompt: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} })
if (values.help || !values.base) {
  console.log('Usage: node launcher.mjs --base <DSH URL> [--cwd <path>] [--session <OpenCode ID>] [--prompt <text>]\nEnvironment: DSH_BASE, DSH_TOKEN')
  process.exit(values.help ? 0 : 2)
}

const cwd = resolve(values.cwd)
const token = process.env.DSH_TOKEN
delete process.env.DSH_TOKEN
const client = await connectDSH({ base: values.base, token, cwd })
let server, home, child
const forward = signal => child?.kill(signal)
try {
  home = await mkdtemp(join(tmpdir(), 'dsh-termcode-'))
  const aliasFile = join(home, 'session-map.json')
  const aliases = Object.create(null)
  function remember(uiID, rawID) {
    aliases[uiID] = rawID
    writeFileSync(aliasFile, JSON.stringify(aliases), {mode: 0o600})
  }
  if (values.session) {
    if (!await visitSession(client,values.session)) throw new Error('Session unavailable')
    remember(values.session,dshID(values.session))
  }
  server = await startServer({client,cwd,remember})
  const env = { HOME: home, OPENCODE_PASSWORD: server.password, OPENCODE_DISABLE_AUTOUPDATE: '1' }
  env.DSH_TERMCODE_ALIAS_FILE = aliasFile
  env.DSH_TERMCODE_PORT = new URL(values.base).port || '80'
  if (cwd !== process.cwd()) env.DSH_TERMCODE_CWD = cwd
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'TERM', 'COLORTERM', 'TERM_PROGRAM', 'NO_COLOR',
    'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'DISPLAY', 'XAUTHORITY']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  const args = ['--server', server.url]
  if (values.session) args.push('--session', values.session)
  if (values.prompt) args.push('--prompt', values.prompt)
  child = spawn(fileURLToPath(new URL('./native-tools/opencode', import.meta.url)), args, { stdio: 'inherit', cwd, env })
  for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, forward)
  // In a foreground terminal Ctrl+C is delivered to both processes. Let the TUI handle it.
  process.on('SIGINT', ignoreInterrupt)
  const [code, signal] = await once(child, 'exit')
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1)
} finally {
  process.off('SIGINT', ignoreInterrupt)
  for (const signal of ['SIGTERM', 'SIGHUP']) process.off(signal, forward)
  try {
    await server?.close()
  } finally {
    await client.close()
    // Only the freshly generated, per-launch private HOME may be removed.
    if (home && home.startsWith(join(tmpdir(), 'dsh-termcode-'))) await rm(home, { recursive: true, force: true })
  }
}
function ignoreInterrupt() {}
