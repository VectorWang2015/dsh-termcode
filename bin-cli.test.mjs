import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseOptions, promptToken, tokenFrom } from './bin/dtc.mjs'

const bin = fileURLToPath(new URL('./bin/dtc.mjs', import.meta.url))

// Stub native installation checks, setup and launcher before loading the CLI.
// No test should require a TUI installation, contact a Host or run a download.
const fixture = String.raw`
  import { registerHooks, syncBuiltinESMExports } from 'node:module'
  import fs from 'node:fs'
  import child from 'node:child_process'
  fs.accessSync = () => { if (process.env.MISSING) throw new Error() }
  child.spawnSync = (cmd, args, options) => {
    if (process.env.DSH_TOKEN || process.env.DSH_TUI_TOKEN) throw new Error()
    console.log(JSON.stringify([cmd, args, options.stdio]))
    return { status: 7 }
  }
  syncBuiltinESMExports()
  registerHooks({ load(url, context, next) {
    if (!url.endsWith('/launcher.mjs')) return next(url, context)
    return { format: 'module', shortCircuit: true, source: '\n      if (process.env.DSH_TOKEN !== "fake-123" || process.env.DSH_TUI_TOKEN) throw new Error();\n      console.log(JSON.stringify(process.argv.slice(2)))' }
  } })
`

function run(args, env = {}) {
  return spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(fixture)}`, bin, ...args], {
    cwd: '/', env, encoding: 'utf8', timeout: 5000,
  })
}

test('help/version work before setup; missing runtime explains the manual step', () => {
  const env = { MISSING: '1' }
  assert.match(run(['--help'], env).stdout, /--attach/)
  assert.equal(run(['--version'], env).stdout.trim(), '0.1.0')
  const result = run([], env)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /dtc setup/)
  assert.equal(result.stdout, '')
})

test('only explicit setup invokes bash; strips tokens and propagates exit code', () => {
  const result = run(['setup'], { DSH_TUI_TOKEN: 'fake', DSH_TOKEN: 'fake' })
  assert.equal(result.status, 7, result.stderr)
  const setup = fileURLToPath(new URL('./native-tools/setup.sh', import.meta.url))
  assert.deepEqual(JSON.parse(result.stdout), ['bash', [setup], 'inherit'])
  assert.deepEqual(JSON.parse(run(['setup', '--reinstall']).stdout), ['bash', [setup, '--reinstall'], 'inherit'])
  assert.equal(run(['setup', '--invalid']).status, 1)
})

test('imports launcher with local base, resolved cwd and exactly one legacy prefix', () => {
  const result = run(['--attach', '4096', '--cwd', '.', '-s', 'ses_session-example'], { DSH_TUI_TOKEN: 'fake-123' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ['--base', 'http://127.0.0.1:4096', '--cwd', '/', '--session', 'ses_session-example'])
  assert.deepEqual(parseOptions(['--session', 'session-example']).argv, ['--base', 'http://127.0.0.1:3080', '--cwd', process.cwd(), '--session', 'ses_session-example'])
  assert.equal(parseOptions(['-s', 'ses_other']).argv.at(-1), 'ses_ses_other')
  assert.equal(parseOptions(['--attach', 'http://127.0.0.1:65535']).argv[1], 'http://127.0.0.1:65535')
})

test('rejects nonlocal endpoints, malformed options and credential arguments without echoing', () => {
  for (const value of ['0', '65536', '-1', 'abc', 'https://127.0.0.1:123', 'http://localhost:123', 'http://127.0.0.1:123@other', 'http://127.0.0.1:123/?token=fake']) {
    assert.throws(() => parseOptions(['--attach', value]))
  }
  for (const args of [['--session'], ['-s', ''], ['--cwd', bin], ['setup', 'extra']]) assert.throws(() => parseOptions(args))
  const result = run(['--token=fake-123'])
  assert.equal(result.status, 1)
  assert.doesNotMatch(result.stdout + result.stderr, /fake-123/)
  assert.match(run([]).stderr, /DSH_TUI_TOKEN/)
})

test('extracts tokens from launch URL query or fragment; rejects empty or invalid input', () => {
  assert.equal(tokenFrom(' fake-123 '), 'fake-123')
  assert.equal(tokenFrom('http://127.0.0.1:3080/?token=fake%2B123&x=1'), 'fake+123')
  assert.equal(tokenFrom('http://127.0.0.1:3080/#token=fake-123&x=1'), 'fake-123')
  for (const input of ['', '   ', 'http://127.0.0.1:3080/', 'http://x/#token=%00']) assert.throws(() => tokenFrom(input))
})

test('hidden prompt never echoes user input and restores terminal mode on cancel', async () => {
  for (const line of ['fake-123\r', '\x03']) {
    const input = new PassThrough(), output = new PassThrough()
    input.isTTY = true
    input.setRawMode = raw => { input.isRaw = raw }
    const answer = promptToken(input, output)
    assert.equal(input.isRaw, true)
    input.write(line)
    if (line === '\x03') await assert.rejects(answer, /取消/)
    else assert.equal(await answer, 'fake-123')
    assert.equal(input.isRaw, false)
    assert.doesNotMatch(output.read().toString(), /fake-123/)
  }
})

test('session commands reject unsafe or ambiguous input before connecting', () => {
  assert.match(run(['send', '--help'], { MISSING: '1' }).stdout, /--queue/)
  for (const args of [['send','s','  '],['send','s','-','--token-stdin'],['ls','--attach','http://example.org:3080'],['send','s','message','--token=fake-123']]) {
    const result = run(args, { MISSING:'1', DSH_TUI_TOKEN:'fake-123' })
    assert.equal(result.status,1)
    assert.doesNotMatch(result.stderr,/fake-123|dtc setup/)
  }
})
