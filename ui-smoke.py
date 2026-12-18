"""Exercise the actual DSH UI in an isolated tmux instance with fixture data."""
import os, shutil, subprocess, tempfile, time
from pathlib import Path
root = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='dsh-ui-') as tmp:
    work = Path(tmp)
    (work/'native-tools').symlink_to(root/'native-tools')
    for module in ['images.mjs','controls.mjs','presets.mjs','skills.mjs','models.mjs']:shutil.copy(root/module,work/module)
    for name in ['launcher','server','messages','sessions','permissions','questions','facts']:
        shutil.copy(root/(name+'.mjs'),work)
    (work/'dsh.mjs').write_text('''import {existsSync} from 'node:fs'
const requireReady=()=>existsSync('finish-tool')
export async function connectDSH({cwd}) {
      let active; const handlers=new Set()
      const values={modelSelection:{next:{model:'deepseek-v4-pro',provider:'deepseek-official'}},agentPreset:'standard',permissions:{currentValue:'danger-full-access'},contextPressure:{projectedTokens:142300,contextWindow:1048576}}
      const permissions = [{value:'read-only',name:'只读'},{value:'workspace-write',name:'工作区可写'},{value:'danger-full-access',name:'完全访问'}]
      const presets = [{id:'standard',name:'标准模式',isDefault:true},{id:'minimal',name:'极简模式'}]
      const groups=[{id:'deepseek-official',name:'DeepSeek',models:[{id:'deepseek-v4-pro',name:'DeepSeek Pro',reasoning:{efforts:[{id:'low'},{id:'high'}]}}]}]
      return {cwd,close(){},list:async()=>[{sessionId:'sample',cwd,title:'TermCode · Release notes',createdAt:Date.now()}],follow(id){active=id},onFrame(fn){handlers.add(fn);return ()=>handlers.delete(fn)},
        async prompt(id,text,requestId){
          const push=(seq,type,data)=>{for(const fn of handlers)fn({sessionId:active,type:'session/event',event:{type,data,time:Date.now(),seq,surfaceOp:'append'}})}
          push(5,'turn/start',{});push(6,'user/message',{source:{kind:'user',rpcId:requestId},content:[{type:'text',text}]})
          push(7,'user/message',{source:{kind:'skill-invocation',name:'demo-review'},content:[{type:'text',text:'hidden skill body'}]})
          push(8,'tool/call',{name:'bash',callId:'live',arguments:JSON.stringify({description:'查看当前项目的会话标题',command:'echo test'})})
          const timer=setInterval(()=>{
            if(!requireReady())return
            clearInterval(timer);push(9,'tool/result',{message:{toolCallId:'live',content:[{type:'text',text:'LiveOutput'}]}});push(10,'turn/end',{reason:'completed'})
          },50)
          return {accepted:true}
        },
        api:{rpcCall:async (method,args)=>{
          if(method==='commands/execute'){values.permissions.currentValue=args.line.split(' ')[1];return {result:{kind:'success'}}}
          return {'commands/list':[{name:'sample-command',description:'Fixture Host command'}],'session/projections':{values,kind:'sequenced'},'session/modelCatalog':{default:values.modelSelection.next,groups},'permissionPresets/catalog':{defaultPreset:'workspace-write',options:permissions,defaultOptions:permissions},'agentPresets/list':{presets}}[method]
        },call:async (method,args)=>{
          if(method==='session.selectModel'){values.modelSelection.next=args;return {selected:args}}
          return {presets,skills:[{name:'demo-review',description:'Review fixture changes'}]}
        }},
        history:async()=>[{seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'检查本周的研究进展。'}]}},
        {seq:1.5,type:'user/message',surfaceOp:'append',data:{source:{kind:'time-context'},content:[{type:'text',text:'hidden fixture text'}]}},
        {seq:2,type:'tool/call',data:{name:'write',callId:'call123',arguments:{file_path:'report.md',content:'TestDocument'}}},
        {seq:3,type:'tool/result',data:{message:{toolCallId:'call123',content:[{type:'text',text:'ReportSaved'}]}}},
        {seq:4,type:'assistant/message',data:{message:{content:[{type:'text',text:'已完成数据核对，正在整理报告。'}]}}}]}
    }''')
    (work/'detail.mjs').write_text('''export async function sessionDetail(){return {used:142300,limit:1048576,breakdown:[{label:'消息',count:78900},{label:'工具定义',count:52400},{label:'系统提示',count:11000}],todos:[{text:'核对数据',status:'completed'},{text:'整理报告',status:'in_progress'}],jobs:[],agents:[]}}''')
    def tmux(*args,check=True):
        return subprocess.run(['tmux','-S',tmp+'/socket','-f','/dev/null',*args],cwd=work,env=dict(HOME=tmp,PATH=os.environ['PATH'],LANG='C.UTF-8',TMPDIR=tmp),capture_output=True,text=True,check=check).stdout
    def keys(*seq):
        for key in seq:
            tmux('send-keys',key);time.sleep(.3)
    def click(text):
        import unicodedata
        frame=tmux('capture-pane','-p').splitlines()
        y=next(i for i,line in enumerate(frame,1) if text in line)
        x=sum(2 if unicodedata.east_asian_width(ch) in 'WF' else 1 for ch in frame[y-1].split(text)[0])+2
        tmux('send-keys','-l',f'\x1b[<0;{x};{y}M\x1b[<0;{x};{y}m');time.sleep(.4)
    def check(text):
        end=time.monotonic()+2
        while time.monotonic()<end:
            frame=tmux('capture-pane','-p')
            if text in frame:print('PASS:',text);return
            time.sleep(.1)
        raise AssertionError((text,frame.strip()))
    def capture(match):
        end=time.monotonic()+15
        while time.monotonic()<end:
            screen=tmux('capture-pane','-p')
            if match in screen:break
            time.sleep(.15)
        if os.getenv('SAVE_ANSI'):
            (root/('home.ansi' if match=='工作区可写' else 'session.ansi' if len(screen.splitlines())>25 else 'narrow.ansi')).write_text(tmux('capture-pane','-p','-e'))
        print(screen.strip('\n'));assert match in screen,match
        return screen
    tmux('new-session','-d','-x','136','-y','34','-s','demo','node launcher.mjs --base http://127.0.0.1:1; read x')
    try:
        home=capture('工作区可写');assert 'T E R M C O D E' in home and 'opencode' not in home.lower()
        keys('BTab');check('确认切换');keys('Escape');check('工作区可写')
        keys('M-m');check('极简模式')
        for key in ['C-p','switch session','Enter','Enter']:
            tmux('send-keys',key);time.sleep(.35)
        if os.getenv('SAVE_ANSI'):time.sleep(4)
        session=capture('完全访问');assert '标准模式' in session and '14%' in session and 'deepseek-v4-pro' in session
        assert session.index('检查本周') < session.index('已完成数据')
        assert '+ 1 tool' not in session and 'hidden fixture text' not in session
        check('上下文注入 · time-context');check('写入文件 · report.md')
        click('写入文件');check('ReportSaved');click('写入文件')
        keys('live-check','Enter')
        check('加载技能 · demo-review');check('运行命令 · 查看当前项目的会话标题')
        before=tmux('capture-pane','-p');assert 'hidden skill body' not in before and '✓ 运行命令' not in before
        (work/'finish-tool').touch()
        check('✓ 运行命令 · 查看当前项目的会话标题');click('运行命令');check('LiveOutput');click('运行命令')
        click('完全访问');check('工作区可写');keys('Escape')
        click('标准模式');check('会话已开始')
        keys('BTab');check('只读')
        keys('/permission','Enter');check('工作区可写');keys('Escape')
        keys('C-p','Switch model','Enter');check('DeepSeek Pro');keys('Enter');check('推理强度');keys('Down','Enter');check('high')
        keys('/dsh','Enter');check('sample-command');keys('Escape')
        keys('/skills','Enter');check('demo-review');keys('Enter');check('/demo-review')
        keys('C-u','/demo');check('Review fixture changes');keys('Escape','C-u')
        tmux('resize-window','-x','65','-y','25');time.sleep(.4)
        capture('只读')
    finally:
        tmux('kill-server',check=False)
