"""Real OpenCode PTY + loopback adapter + fake DSH. No user HOME or clipboard."""
import base64
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import subprocess
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parent
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
SERVER = r'''
import { subscribe } from 'node:diagnostics_channel'
import { startServer } from './server.mjs'
const cwd = process.env.HOME
const rows = []
const calls = []
const client = {
  cwd, onFrame() { return () => {} }, follow() {}, history: async () => [], list: async () => rows,
  async create() {
    const sessionId = `sample-${rows.length}`
    rows.push({sessionId, cwd, createdAt: Date.now()})
    return sessionId
  },
  api: {rpcCall: async () => ({values:{}}), call: async () => ({})},
  async prompt(...args) {
    calls.push(args)
    if (calls.length % 2) throw new Error('Intentional mock rejection')
  },
}
subscribe('http.server.request.start', ({request, response}) => {
  if (request.method !== 'POST' || !request.url.split('?')[0].endsWith('/prompt')) return
  const index = calls.length
  const chunks = []
  request.on('data', chunk => chunks.push(chunk))
  response.on('finish', () => console.log(JSON.stringify({
    status: response.statusCode, body: JSON.parse(Buffer.concat(chunks)), args: calls[index],
  })))
})
const server = await startServer({client, cwd})
console.log(JSON.stringify({url:server.url, OPENCODE_PASSWORD:server.password}))
'''


def drive(home, env, server):
    png = home / 'drop.png'
    png.write_bytes(base64.b64decode(PNG))
    config = json.loads(server.stdout.readline())
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (36, 120))
    app = subprocess.Popen([ROOT / 'native-tools/opencode', '--server', config.pop('url')],
                           env={**env, **config}, cwd=home, stdin=slave, stdout=slave,
                           stderr=slave, start_new_session=True)
    output = bytearray()
    records = []
    pending = bytearray()

    def screen():
        return re.sub(r'\x1b\[[0-9;?<>:]*[a-zA-Z~]', '', output.decode(errors='ignore'))

    def pump(timeout, until=None):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline and app.poll() is None:
            for fd in select.select([master, server.stdout.fileno()], [], [], .05)[0]:
                data = os.read(fd, 65536)
                if fd == master:
                    output.extend(data)
                else:
                    pending.extend(data)
                    while b'\n' in pending:
                        line, _, rest = pending.partition(b'\n')
                        pending[:] = rest
                        records.append(json.loads(line))
            if until and until():
                return
        if until:
            raise AssertionError((screen()[:1600], screen()[-300:], records))

    def drop(path):
        output.clear()
        os.write(master, b'\033[200~' + os.fsencode(path) + b'\033[201~')
        pump(5, lambda: '[Image 1]' in screen())

    def send():
        records.clear()
        output.clear()
        os.write(master, b'\r')
        pump(8, lambda: bool(records))
        result, = records
        return result

    def reject_and_retry(error, before='', after='', column=0):
        if before:
            os.write(master, before.encode())
            pump(.2)
        drop(png)
        if after:
            os.write(master, after.encode())
            pump(.3)
        caption = (before + ' ' + after).strip()
        first = send()
        assert first['status'] >= 400, first
        pump(5, lambda: error in screen())
        pump(.4)
        # Retry without another paste: both the chip and its bytes must survive.
        second = send()
        assert second['status'] == 200, second
        for result in (first, second):
            body = result['body']
            assert body['text'] == before + '[Image 1] ' + after, body
            image, = body['files']
            assert image['uri'] == 'data:image/png;base64,' + PNG
            assert image['name'] == png.name
            assert image['mention'] == dict(start=column, end=column + 9, text='[Image 1]'), image
            assert result.get('args', [])[1:] == [caption, body['id'], [
                dict(type='image', name=png.name, mediaType='image/png', data=PNG)
            ]], result
        print('PASS:', caption or 'image only', '→ rejected → draft retried → mock delivery')

    try:
        pump(15, lambda: 'Ask anything' in screen())
        pump(.3)
        reject_and_retry('Failed to set up session')
        pump(.5)
        # OpenTUI reports terminal columns, not JS string indices.
        reject_and_retry('Failed to send prompt', before='看图', after='请描述', column=4)
        pump(.5)
        # The TUI classifies dropped files by extension. Exercise an image MIME
        # accepted by the composer but rejected by the bridge, before client.prompt.
        unsupported = home / 'drop.avif'
        unsupported.write_bytes(b'\x00\x00\x00\x18ftypavif\x00\x00\x00\x00avifmif1')
        drop(unsupported)
        for attempt in range(2):
            result = send()
            assert result['status'] == 400 and 'args' not in result, result
            assert result['body']['files'][0]['name'] == unsupported.name
            if not attempt:  # The terminal need not repaint an identical toast on retry.
                pump(5, lambda: '仅支持粘贴' in screen())
                pump(.2)
        print('PASS: unsupported image → visible validation message and intact retry')
    finally:
        if app.poll() is None:
            os.killpg(app.pid, signal.SIGTERM)
            try:
                app.wait(timeout=4)
            except subprocess.TimeoutExpired:
                os.killpg(app.pid, signal.SIGKILL)
                app.wait()
        os.close(master)
        os.close(slave)


with tempfile.TemporaryDirectory(prefix='termcode-images-') as tmp:
    env = dict(HOME=tmp, TMPDIR=tmp, PATH=os.environ['PATH'], LANG='C.UTF-8', TERM='xterm-256color')
    with subprocess.Popen(['node', '--input-type=module', '-e', SERVER], cwd=ROOT,
                          env=env, stdout=subprocess.PIPE, bufsize=0) as server:
        try:
            drive(Path(tmp), env, server)
        finally:
            server.terminate()
