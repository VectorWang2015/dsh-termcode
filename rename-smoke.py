"""Drive installed OpenCode against an isolated synthetic DSH client."""
import os,pty,select,shutil,subprocess,tempfile,termios,time,re
from pathlib import Path
root=Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='rename-smoke-') as temp:
    work=Path(temp)
    (work/'native-tools').symlink_to(root/'native-tools')
    for module in ['images.mjs','controls.mjs','presets.mjs','skills.mjs','models.mjs']:shutil.copy(root/module,work/module)
    for extra in ['facts.mjs','detail.mjs']:shutil.copy(root/extra,work/extra)
    for name in ['launcher','server','messages','sessions','permissions','questions']:
        src=root/(name+'.mjs')
        if src.exists():shutil.copy(src,work/src.name)
    (work/'dsh.mjs').write_text('''
import {appendFileSync} from 'node:fs'
export async function connectDSH({cwd}) {
  const row={sessionId:'sample',cwd,title:'Example',createdAt:Date.now()}
  return {cwd, close(){},list:async()=>[row],follow(){},onFrame(){return ()=>{}},
    history:async()=>[{seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'HistoryQuestion'}]}},
    {seq:2,type:'assistant/message',data:{message:{content:[{type:'text',text:'HistoryAnswer'}]}}}],
    async rename(id,title){row.title=title;appendFileSync('received',id+':'+title)}}
}''')
    master,slave=pty.openpty();termios.tcsetwinsize(slave,(36,115))
    child=subprocess.Popen(['node','launcher.mjs','--base','http://127.0.0.1:1'],cwd=temp,
        env=dict(HOME=temp,PATH=os.environ['PATH'],TERM='xterm-256color',LANG='C.UTF-8',TMPDIR=temp),stdin=slave,stdout=slave,stderr=slave,start_new_session=True)
    out=bytearray()
    def pump(seconds):
        end=time.monotonic()+seconds
        while child.poll() is None and time.monotonic()<end:
            if select.select([master],[],[],.04)[0]:out.extend(os.read(master,65536))
    try:
        pump(4.5)
        for key in [b'\x10',b'switch session',b'\r',b'\r']:
            os.write(master,key);pump(.4)
        pump(.6)
        for key in [b'\x10',b'rename session',b'\r',b'\x01',b'\x0b',b'Renamed',b'\r']:
            os.write(master,key);pump(.25)
        pump(.5)
    finally:
        if child.poll() is None:child.terminate()
        child.wait(timeout=5);os.close(slave);os.close(master)
    clean=' '.join(re.sub(r'\x1b\[[0-9;?<>:]*[a-zA-Z~]','',out.decode(errors='ignore')).split())
    result=(work/'received').read_text() if (work/'received').exists() else 'none'
    print('rename:',result, 'history:', 'HistoryQuestion' in clean,'HistoryAnswer' in clean)
    if result!='sample:Renamed' or 'HistoryAnswer' not in clean:print(clean[:1100],clean[-850:])
    assert result=='sample:Renamed' and 'HistoryQuestion' in clean and 'HistoryAnswer' in clean
