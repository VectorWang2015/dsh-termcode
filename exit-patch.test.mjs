import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { runInNewContext } from 'node:vm'
import { exitSource, patchExit } from './native-tools/exit.mjs'

const file = new URL('./native/packages/tui/src/util/presentation.ts', import.meta.url)
const source = existsSync(file) ? readFileSync(file, 'utf8') : exitSource
const patched = patchExit(source)
// Execute the patched TS in memory with only a synthetic alias file and environment.
const script = stripTypeScriptTypes(patched).replace('import { readFileSync } from "node:fs"', '')
  .replace('export function epilogue', 'function epilogue') + '\nepilogue'
function render(sessionID, { aliases, env, title = '示例', updatedVersion } = {}) {
  const epilogue = runInNewContext(script, {
    process: { env: { DSH_TERMCODE_ALIAS_FILE: '/aliases', ...env } },
    readFileSync(file) {
      if (file !== '/aliases' || aliases === undefined) throw Error('missing')
      return typeof aliases === 'string' ? aliases : JSON.stringify(aliases)
    },
  })
  return stripVTControlCharacters(epilogue({ session: { title, sessionID }, updatedVersion }))
}

test('exit patch is idempotent and rejects unexpected local edits', () => {
  assert.equal(patchExit(patched), patched)
  assert.throws(() => patchExit(source + '// local change'), /patch mismatch/)
})

test('mapped ID wins over the inferred ID, with the default port omitted', () => {
  const text = render('ses_session-ui', { aliases: { 'ses_session-ui': 'real.123_4' }, env: { DSH_TERMCODE_PORT: '3080' } })
  assert.match(text, /DSH TermCode\n\n  Session +示例\n  Continue +dtc -s real\.123_4\n$/)
  assert.doesNotMatch(text, /opencode|ses_session-ui/i)
})

test('only an unambiguous session- ID survives a missing or broken mapping', () => {
  for (const aliases of [undefined, '{', {}, { ses_other: 'other' }]) {
    assert.match(render('ses_session-abc', { aliases }), /dtc -s session-abc\n$/)
    for (const id of [undefined, 'ses_unknown', 'ses_ses_session-abc', 'ses_session-', 'ses_session-a;bad']) {
      assert.doesNotMatch(render(id, { aliases }), /Continue|dtc -s/)
    }
  }
})

test('non-default port and shell-quoted working directory round-trip in the hint', () => {
  const env = { DSH_TERMCODE_PORT: '8100', DSH_TERMCODE_CWD: "/tmp/a b's $dir" }
  assert.ok(render('ses_abc', { aliases: { ses_abc: 'raw' }, env }).endsWith("dtc -s raw --attach 8100 --cwd '/tmp/a b'\\''s $dir'\n"))
})

test('unsafe inputs never form commands or inject terminal controls', () => {
  for (const raw of [null, {}, '--help', 'a;echo', 'a\n', 'a\x1b[2J', 'a\u202eb']) {
    assert.doesNotMatch(render('ses_session-a', { aliases: { 'ses_session-a': raw } }), /Continue/)
  }
  for (const env of [{ DSH_TERMCODE_CWD: '/tmp/\n' }, { DSH_TERMCODE_PORT: '99999' }, { DSH_TERMCODE_PORT: '1;echo' }]) {
    assert.doesNotMatch(render('ses_session-a', { env }), /Continue/)
  }
  const text = render(undefined, { title: 'A\r\nB\x07\u202e', updatedVersion: 'v\u009b\u20281' })
  assert.match(text, /Updated +v1\n\n  Session +AB\n$/)
})
