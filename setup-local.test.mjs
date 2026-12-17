import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Exercise real tar, sha256sum, staging and publication without network or an installed Bun.
function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dtu setup-'))
  t.after(() => {
    assert.equal(realpathSync(root), root)
    rmSync(root, { recursive: true })
  })
  const file = name => join(root, name)
  const read = name => readFileSync(file(name), 'utf8')
  const write = (name, data) => writeFileSync(file(name), data, { mode: 0o755 })
  for (const dir of ['native-tools', 'home', 'package/bin', 'source/packages/cli/src', 'source/packages/cli/node_modules/@opentui/solid/scripts']) {
    mkdirSync(file(dir), { recursive: true })
  }
  copyFileSync(new URL('./native-tools/opencode', import.meta.url), file('native-tools/opencode'))
  write('native-tools/apply.mjs', '')
  write('dsh-ui.tsx', '')
  write('source/packages/cli/src/index.ts', 'new')
  write('source/packages/cli/node_modules/@opentui/solid/scripts/preload.js', '')
  write('package/bin/bun', `#!/bin/sh
set -eu
case "$1" in
  --version) echo 1.4.4 ;;
  install) test ! -f ../../fail-install ;;
  --no-env-file)
    test "$2" = --no-install
    case "$3" in
      */apply.mjs) test -f dsh-ui.tsx ;;
      *) test "$OPENCODE_DISABLE_AUTOUPDATE" = 1; echo 'opencode v2.4.4' ;;
    esac ;;
  *) exit 9 ;;
esac
`)
  write('curl', `#!/bin/sh
set -eu
echo "$@" >> "$FIXTURE/requests"
while [ "$1" != -o ]; do shift; done
cp "$FIXTURE/$2" "$2"
`)
  let setup = readFileSync(new URL('./native-tools/setup.sh', import.meta.url), 'utf8')
  for (const [archive, dir, pin] of [
    ['source.tgz', 'source', '2a4015c8328bc3c5a4139c78db4f826e572ee4e9c1ac51f6ac97fc00e72286e8'],
    ['bun.tgz', 'package', '93ca5a2abe45f3bcac6dd55baff8bb06c4ac824b70f89650b54e5c8b80dbef18'],
  ]) {
    execFileSync('tar', ['-czf', archive, dir], { cwd: root })
    assert.ok(setup.includes(pin))
    setup = setup.replace(pin, createHash('sha256').update(readFileSync(file(archive))).digest('hex'))
  }
  write('native-tools/setup.sh', setup)
  const run = (cmd, ...args) => spawnSync(file(`native-tools/${cmd}`), args, {
    cwd: file('home'), encoding: 'utf8', env: { PATH: `${root}:/usr/bin:/bin`, FIXTURE: root, HOME: file('home') },
  })
  return { file, read, write, run }
}

test('launcher never fetches; explicit reinstall preserves the previous tree and Bun', t => {
  const { file, read, write, run } = fixture(t)
  assert.match(run('opencode').stderr, /setup.sh/)
  assert.equal(existsSync(file('requests')), false)
  const first = run('setup.sh')
  assert.equal(first.status, 0, first.stderr)
  assert.match(read('requests'), /refs\/tags\/v2\.4\.4\n/)
  assert.match(read('requests'), /bun-linux-x64-1\.4\.4\.tgz/)
  write('native/local-edit', 'keep')
  write('native-tools/bun', 'old')
  assert.match(run('setup.sh').stderr, /--reinstall/)
  assert.equal(read('requests').trim().split('\n').length, 2)
  const second = run('setup.sh', '--reinstall')
  assert.equal(second.status, 0, second.stderr)
  const backup = readdirSync(file('native-tools')).find(name => name.startsWith('backup.'))
  assert.equal(read(`native-tools/${backup}/native/local-edit`), 'keep')
  assert.equal(read(`native-tools/${backup}/bun`), 'old')
  assert.equal(existsSync(file('native/local-edit')), false)
  assert.equal(run('opencode', '--version').stdout.trim(), 'opencode v2.4.4')
  assert.deepEqual(readdirSync(file('home')), [])
})

for (const failure of ['source.tgz', 'bun.tgz', 'fail-install', 'fail-publish']) {
  test(`failed reinstall leaves existing files intact: ${failure}`, t => {
    const { file, read, write, run } = fixture(t)
    mkdirSync(file('native'))
    write('native/local-edit', 'keep')
    write('native-tools/bun', 'old')
    write(failure, 'bad')
    if (failure === 'fail-publish') {
      write('mv', `#!/bin/sh
case "$3" in */.setup.*/native) exit 1 ;; esac
exec /usr/bin/mv "$@"
`)
    }
    const result = run('setup.sh', '--reinstall')
    assert.notEqual(result.status, 0)
    if (failure.endsWith('.tgz')) assert.match(result.stdout, /FAILED/)
    assert.equal(read('native/local-edit'), 'keep')
    assert.equal(read('native-tools/bun'), 'old')
    assert.deepEqual(readdirSync(file('native-tools')).filter(name => /^(\.setup|backup)\./.test(name)), [])
  })
}
