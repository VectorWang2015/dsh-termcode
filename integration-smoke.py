"""An isolated real DSH Host + native OpenCode UI. Only the model is fake."""
import json, os, pty, re, selectors, select, shutil, socket, subprocess, tempfile, termios, threading, time, signal
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
root=Path(__file__).resolve().parent
checkout=Path(os.environ['DSH_TEST_CHECKOUT']).resolve()
release=threading.Event()
main_requests=[]
class Model(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
        def push(kind,**kw):
            self.wfile.write(('event: '+kind+'\ndata: '+json.dumps(dict(type=kind,**kw))+'\n\n').encode());self.wfile.flush()
        push('message_start',message=dict(id='mock',type='message',role='assistant',model='fixture',content=[],usage=dict(input_tokens=3,output_tokens=0)))
        push('content_block_start',index=0,content_block=dict(type='text',text=''))
        if body.get('tools'):main_requests.append(body)
        text=('NativeReply' if len(main_requests)==1 else 'SteeredReply') if body.get('tools') else 'Fixture'
        push('content_block_delta',index=0,delta=dict(type='text_delta',text=text))
        if text=='NativeReply': release.wait(12)
        time.sleep(.25);push('content_block_stop',index=0)
        push('message_delta',delta=dict(stop_reason='end_turn'),usage=dict(output_tokens=2));push('message_stop')

def drive(home,base,token):
    m,s=pty.openpty();termios.tcsetwinsize(s,(36,115))
    def cli(*args):
        return subprocess.Popen(['node',str(root/'bin/dtc.mjs'),*args],cwd=home,stdin=s,stdout=s,stderr=s,start_new_session=True,
            env=dict(HOME=home,TMPDIR=home,PATH=os.environ['PATH'],DSH_TUI_TOKEN=token,LANG='C.UTF-8',TERM='xterm-256color'))
    port=base.rsplit(':',1)[-1]
    app=cli('--attach',port)
    out=bytearray()
    def screen():return ' '.join(re.sub(r'\x1b\[[0-9;?<>:]*[a-zA-Z~]','',out.decode(errors='ignore')).split())
    def pump(timeout,until=None):
        end=time.monotonic()+timeout
        while app.poll() is None and time.monotonic()<end:
            if select.select([m],[],[],.05)[0]:out.extend(os.read(m,65536))
            if until and until in screen():return
        if until and until not in screen():raise AssertionError((until,screen()[-1200:].replace(token,'[redacted]')))
    try:
        pump(10,'Ask anything');pump(.5)
        os.write(m,b'BridgeQuestion');pump(.2);os.write(m,b'\r');pump(15,'NativeReply');pump(.3)
        os.write(m,b'SteeringTest');pump(.2);os.write(m,b'\r');pump(.7);release.set()
        pump(12,'SteeredReply');pump(.5)
        assert 'SteeringTest' in json.dumps(main_requests[1]['messages'])
        print('OpenCode -> DSH -> fixture -> OpenCode native response OK')
        for key in [b'\x10',b'rename session',b'\r',b'\x01',b'\x0b',b'RenamedNative',b'\r']:
            os.write(m,key);pump(.25)
        pump(.5)
        inspect="""import {connectDSH} from './dsh.mjs';const c=await connectDSH({base:process.env.BASE,token:process.env.DSH_TOKEN,cwd:process.env.HOME});try{const rows=await c.list();const r=rows.find(r=>r.projections?.values?.title==='RenamedNative');if(!r)throw Error('rename missing');const events=await c.history(r.sessionId);if(events.filter(e=>e.type==='assistant/message').length!==2 || events.filter(e=>e.type==='turn/start').length!==1)throw Error('expected two steps in one turn');console.log('Independent DSH client sees rename and durable reply')}finally{c.close()}"""
        subprocess.run(['node','--input-type=module','-e',inspect],cwd=root,env=dict(HOME=home,PATH=os.environ['PATH'],BASE=base,DSH_TOKEN=token),check=True,timeout=12)
        assert 'DSH_SKILL_BODY_CHECK' not in json.dumps(main_requests[-1])
        os.write(m,b'/skills');pump(.4);os.write(m,b'\r');pump(5,'check-demo');pump(.35)
        os.write(m,b'check-demo');pump(.3);os.write(m,b'\r');pump(.4)
        os.write(m,b'run-this');pump(.2);os.write(m,b'\r');pump(1.5)
        assert len(main_requests)==3,screen()[-800:]
        assert 'DSH_SKILL_BODY_CHECK' in json.dumps(main_requests[-1]),screen()[-800:]
        assert 'Switched agent to Build' not in screen() and 'Switched model to DeepSeek Harness' not in screen()
        print('Skill picker -> /check-demo run-this -> DSH injected skill body OK')
        out.clear()
        os.write(m,b'\x03');pump(.25);os.write(m,b'\x03');pump(6,'Continue')
        app.wait(timeout=5)
        summary=screen().split('DSH TermCode')[-1]
        command=re.search(r'Continue dtc -s (session-[A-Za-z0-9-]+) --attach (\d+)', summary)
        assert 'DSH TermCode' in screen() and command and command[2]==port, summary[-380:]
        assert 'opencode -s' not in screen() and 'ses_session-' not in summary
        out.clear();app=cli('-s',command[1],'--attach',port);pump(12,'SteeredReply')
        # Additional context notices can put the first turn above the fold.
        if 'BridgeQuestion' not in screen():
            os.write(m,b'\x1b[5~');pump(4,'BridgeQuestion')
        assert 'BridgeQuestion' in screen()
        assert 'time-context' in screen(),screen()[-1600:]
        print('DSH TermCode → Continue dtc -s <raw ID> → original conversation OK')
    finally:
        release.set()
        if app.poll() is None:app.terminate()
        try:app.wait(timeout=6)
        except subprocess.TimeoutExpired:os.killpg(app.pid,signal.SIGKILL);app.wait()
        os.close(m);os.close(s)

with tempfile.TemporaryDirectory(prefix='native-dsh-test-') as home, ThreadingHTTPServer(('127.0.0.1',0),Model) as mock:
    folder=Path(home)/'.agents/skills/check-demo'
    folder.mkdir(parents=True)
    (folder/'SKILL.md').write_text('---\nname: check-demo\ndescription: Run demo checks\n---\n\nWhen asked, reply with DSH_SKILL_BODY_CHECK.\n')
    threading.Thread(target=mock.serve_forever,daemon=True).start()
    endpoint=f'http://127.0.0.1:{mock.server_port}'
    with socket.socket() as probe:
        probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
    env=dict(HOME=home,DSH_HOME=home+'/.dsh',PATH=f"{checkout}/node_modules/.bin:{Path(shutil.which('node')).parent}:/usr/bin:/bin",NO_COLOR='1',DEEPSEEK_API_KEY='local-fixture',DEEPSEEK_BASE_URL=endpoint,DEEPSEEK_SEARCH_BASE_URL=endpoint)
    host=subprocess.Popen(['pnpm','dsh','web','--no-open','--host','127.0.0.1','--port',str(port)],cwd=checkout,env=env,start_new_session=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    try:
        end=time.monotonic()+35;output=b''
        while time.monotonic()<end and host.poll() is None:
            if select.select([host.stdout],[],[],.2)[0]:output+=os.read(host.stdout.fileno(),65536)
            match=re.search(rb'dsh web: http://127\.0\.0\.1:\d+/\?token=([^\s]+)\s',output)
            if match:break
        else:raise RuntimeError('Host failed to start')
        drive(home,f'http://127.0.0.1:{port}',match[1].decode())
    finally:
        if host.poll() is None:os.killpg(host.pid,signal.SIGTERM)
        try:host.wait(timeout=6)
        except subprocess.TimeoutExpired:os.killpg(host.pid,signal.SIGKILL);host.wait()
        mock.shutdown()
