"""Run the unmodified OpenCode TUI against local stub modules, never the Host."""
import os, pty, re, select, shutil, subprocess, tempfile, termios, time
from pathlib import Path

root = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='server-smoke-') as temp:
    work = Path(temp)
    (work/'native-tools').symlink_to(root/'native-tools')
    for module in ['images.mjs','controls.mjs','presets.mjs','skills.mjs','models.mjs']:shutil.copy(root/module,work/module)
    for name in ['server.mjs', 'launcher.mjs', 'facts.mjs', 'detail.mjs']:
        shutil.copy(root/name, work/name)
    (work/'dsh.mjs').write_text('''
export async function connectDSH({cwd}) {
  const handlers = new Set(), rows = [], events = []
  return {cwd, api:{respond(id,answer){console.error("MOCK_ANSWER",id,JSON.stringify(answer))}}, close(){}, list:async()=>rows, async create(){
    rows.push({sessionId:'test',cwd,createdAt:Date.now()}); return 'test'
  }, async follow(){}, async history(){return [...events]},
  onFrame(fn){handlers.add(fn);return ()=>handlers.delete(fn)},
  async prompt(sessionId,text,requestId){
    console.error('MOCK_PROMPT', sessionId,text)
    function push(type,data){
      const event={seq:events.length+1,type,data,createdAt:Date.now()};events.push(event)
      for(const fn of handlers)fn({type:'session/event',sessionId,event})
    }
    setTimeout(()=>push('user/message',{source:{kind:'user',rpcId:requestId},content:[{type:'text',text}]}),100)
    setTimeout(()=>{for(const fn of handlers) fn({type:'question/requested',__rpcId:'qtest',sessionId,questions:[{id:'color',question:'PickColor',options:[{label:'MockRed'},{label:'MockBlue'}]}]})},280)
    setTimeout(()=>push('assistant/message',{message:{content:[{type:'text',text:'BridgeReply'}]}}),1700)
    setTimeout(()=>push('turn/end',{reason:'completed'}),2100)
  }}
}
''')
    for module in ['sessions.mjs','messages.mjs','questions.mjs','permissions.mjs']:
        shutil.copy(root/module,work/module)
    m,t=pty.openpty()
    termios.tcsetwinsize(t,(40,120))
    p=subprocess.Popen(['node','launcher.mjs','--base','http://invalid.invalid'],cwd=temp,
        env=dict(HOME=temp,PATH=os.environ['PATH'],TERM='xterm-256color',LANG='C.UTF-8',TMPDIR=temp),
        stdin=t,stdout=t,stderr=t,start_new_session=True)
    out=b''
    start=time.monotonic()
    sent=False
    answered=False
    try:
        while p.poll() is None and time.monotonic()-start<16:
            if select.select([m],[],[],.1)[0]:out+=os.read(m,65536)
            if not sent and b'Ask anything' in out:
                os.write(m,b'hello adapter'); time.sleep(.12); os.write(m,b'\r');sent=True
            if b'MockRed' in out and not answered:
                time.sleep(.15);os.write(m,b'\r');answered=True
            if b'BridgeReply' in out and b'state=idle:app=opencode' in out.split(b'BridgeReply',1)[1]:break
    finally:
        if p.poll() is None:p.terminate()
        p.wait(timeout=5)
        os.close(t);os.close(m)
    clean=' '.join(re.sub(r'\x1b\[[0-9;?<>:]*[a-zA-Z~]','',out.decode(errors='ignore')).split())
    assert 'Ask anything' in clean and 'MOCK_PROMPT test hello adapter' in clean and 'BridgeReply' in clean, repr(clean[-1300:])
    assert 'state=idle:app=opencode' in clean.split('BridgeReply',1)[1], repr(clean[-1000:])
    assert 'MOCK_ANSWER qtest' in clean and '"selected":["MockRed"]' in clean, repr(clean[-2500:])
    print('PASS: Ask anything → MOCK_PROMPT test hello adapter → PickColor → MockRed → BridgeReply → idle')
