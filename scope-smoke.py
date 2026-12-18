"""Drive the native Switch session picker against two fake DSH workspaces."""
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

root = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='dsh-scope-') as tmp:
    work = Path(tmp)
    current = work / 'current'
    current.mkdir()
    (work / 'external').mkdir()
    (work / 'native-tools').symlink_to(root / 'native-tools')
    for name in ('launcher server sessions messages facts controls permissions questions '
                 'images models presets skills').split():
        shutil.copy(root / (name + '.mjs'), work)
    (work / 'detail.mjs').write_text('export async function sessionDetail(){return {todos:[],jobs:[],agents:[]}}')
    (work / 'dsh.mjs').write_text(r'''
      import { subscribe } from 'node:diagnostics_channel'
      import { appendFileSync, existsSync } from 'node:fs'
      import { resolve } from 'node:path'
      subscribe('http.server.response.finish', ({request, response}) => {
        if (request.url.startsWith('/api/dsh') || request.url.startsWith('/api/session') || request.url.startsWith('/api/location'))
          appendFileSync('requests', `${response.statusCode} ${request.url}\n`)
      })
      export async function connectDSH({cwd}) {
        const rows = ['current', 'external'].map((id, i) => ({
          sessionId: id, workspace: {id, title: `Workspace-${id}`, path: resolve(id)}, title: i ? 'AwayNotebook' : 'HomeNotebook',
          createdAt: Date.now() - i * 10000,
        }))
        const values = {agentPreset:'standard', permissions:{currentValue:'workspace-write'}}
        return {cwd, close(){}, list:async()=>rows.map(row=>({...row,running:row.sessionId==='current' && !existsSync('idle')})), follow(){}, onFrame(){return ()=>{}},
          api:{rpcCall:async method => method === 'session/projections' ? {values,kind:'sequenced'} : undefined,
               call:async()=>({skills:[],presets:[]})},
          prompt:async (id,text) => { appendFileSync('prompts', `${id}:${text}\n`); return {accepted:true} },
          history:async id => [
            {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:`Question-${id}`}] }},
            {seq:2,type:'assistant/message',data:{message:{content:[{type:'text',text:`Answer-${id}`}]}}},
          ]}
      }
    ''')

    def tmux(*args, check=True):
        return subprocess.run(['tmux', '-S', tmp + '/socket', '-f', '/dev/null', *args], cwd=work,
                              env=dict(HOME=tmp, PATH=os.environ['PATH'], LANG='C.UTF-8', TMPDIR=tmp),
                              capture_output=True, text=True, check=check).stdout

    def wait_for(*texts, absent=None, timeout=4):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            screen = tmux('capture-pane', '-p')
            if all(text in screen for text in texts) and (not absent or absent not in screen):
                return screen
            time.sleep(.1)
        raise AssertionError((texts, screen.strip()))

    log = work / 'requests'

    def picker(key, scope, active=None):
        offset = log.stat().st_size
        tmux('send-keys', key)
        # Native labels Ctrl+A with its destination, not the active scope.
        hint = 'all projects' if scope == 'current' else 'current directory'
        local, other = ('AwayNotebook', 'HomeNotebook') if active == 'external' else ('HomeNotebook', 'AwayNotebook')
        if scope == 'current':
            wait_for(local, 'ctrl+a', hint, absent='Workspace-' + ('current' if active == 'external' else 'external'))
        else:
            wait_for(local, other, 'ctrl+a', hint)
        urls = [line.split(' ', 1)[1] for line in log.read_text()[offset:].splitlines()
                if line.startswith('200 /api/dsh/sessions?')]
        assert urls, scope
        params = parse_qs(urlsplit(urls[-1]).query, keep_blank_values=True)
        print(scope, urls[-1])
        assert params['scope'] == [scope] and params.get('current') == (['ses_' + active] if active else None), params

    def switch():
        tmux('send-keys', 'C-p')
        wait_for('Search commands')
        tmux('send-keys', '-l', 'switch session')
        wait_for('Switch session')

    def select(query, session, other):
        offset = log.stat().st_size
        tmux('send-keys', '-l', query)
        # The previous title may still be visible in the tab behind the dialog.
        wait_for(query + 'Notebook', 'Workspace-' + session, absent='Workspace-' + other)
        tmux('send-keys', 'Enter')
        wait_for('Question-' + session, 'Answer-' + session, str(work / session),
                 absent='Answer-' + other, timeout=8)
        requests = log.read_text()[offset:]
        assert '204 /api/dsh/visit' in requests, requests
        if session == 'external': assert '200 /api/session/ses_external/message?' in requests, requests
        print('PASS:', session, 'session history')

    tmux('new-session', '-d', '-x', '136', '-y', '34', '-s', 'scope',
         'node launcher.mjs --cwd current --base http://127.0.0.1:1; read x')
    try:
        wait_for('T E R M C O D E', timeout=15)
        switch()
        picker('Enter', 'current')
        tmux('send-keys','Enter')
        wait_for('Answer-current')
        def spinner(busy):
            deadline=time.monotonic()+5
            while time.monotonic()<deadline:
                line=tmux('capture-pane','-p').splitlines()[0]
                if 'HomeNotebook' in line and any(0x2800<=ord(ch)<=0x28ff for ch in line.split('HomeNotebook')[0]) == busy:
                    print('PASS: HomeNotebook busy =', busy);return
                time.sleep(.1)
            raise AssertionError((busy,line))
        spinner(True)
        switch()
        picker('Enter','current','current')
        picker('C-a', 'all','current')
        picker('C-a', 'current','current')
        picker('C-a', 'all','current')
        select('Away', 'external', 'current')
        spinner(True)
        (work / 'idle').touch()
        spinner(False)
        tmux('send-keys', '-l', 'TestMessage')
        wait_for('TestMessage')
        tmux('send-keys', 'Enter')
        end = time.monotonic() + 4
        while not (work / 'prompts').exists() and time.monotonic() < end:
            time.sleep(.1)
        assert (work / 'prompts').read_text().strip() == 'external:TestMessage'
        print('PASS: prompt sent to external')
        switch()
        picker('Enter', 'all', 'external')
        picker('C-a', 'current', 'external')
        picker('C-a', 'all', 'external')
        select('Home', 'current', 'external')
    except Exception:
        if log.exists():
            print(log.read_text())
        raise
    finally:
        tmux('kill-server', check=False)
