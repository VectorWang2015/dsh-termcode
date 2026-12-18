import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../native/packages/tui/src/', import.meta.url))
function inject(file, original, updated) {
  const source = readFileSync(root + file, 'utf8')
  if (source.includes(updated)) return
  if (!source.includes(original)) throw Error(`OpenCode 2.4.4 patch mismatch: ${file}`)
  writeFileSync(root + file, source.replace(original, updated))
}
copyFileSync(new URL('../dsh-controls.tsx',import.meta.url),root+'component/dsh-controls.tsx')
copyFileSync(new URL('../dsh-ui.tsx',import.meta.url),root+'component/dsh-ui.tsx')
inject('routes/home.tsx','import { Logo } from "../component/logo"','import { DshLogo } from "../component/dsh-ui"')
inject('routes/home.tsx','<Logo />','<DshLogo />')
inject('routes/session/sidebar.tsx','import { useData }','import { DshPanel } from "../../component/dsh-ui"\nimport { useData }')
inject('routes/session/sidebar.tsx','<Slot path="sidebar.content" input={{ sessionID: props.sessionID }} />','<DshPanel sessionID={props.sessionID} />')
const file='component/prompt/index.tsx'
inject(file,'import { useClient }','import { DshStatus } from "../dsh-ui"\nimport { useClient }')
const row=readFileSync(root+file,'utf8').match(/<PromptMetadataRow\s[\s\S]*?\/>/)
if(row) inject(file,row[0],'<DshStatus sessionID={props.sessionID} shell={store.mode === "shell"} />')

inject('routes/session/index.tsx', '{Locale.titlecase(props.message.agent)}', '{props.message.model.providerID === "dsh" ? "DSH" : Locale.titlecase(props.message.agent)}')
inject('routes/session/index.tsx', '<Show when={ctx.terminal.width >= 28}>\n            <span style={{ fg: theme.text.muted }}> · {model()}</span>', '<Show when={props.message.model.providerID !== "dsh" && ctx.terminal.width >= 28}>\n            <span style={{ fg: theme.text.muted }}> · {model()}</span>')

await import("./commands.mjs")

;(await import("./exit.mjs")).applyExitPatch()

const picker = 'component/dialog-session-list.tsx'
inject(picker, 'initial: { allProjects: config.tabs?.scope !== "cwd" }', 'initial: { allProjects: false }')
const listSource = readFileSync(root + picker,'utf8')
if (!listSource.includes('/api/dsh/sessions')) {
  const start = listSource.indexOf('        if (!data.location.info(location))')
  const end = listSource.indexOf('        return { query, allProjects, sessions, error: undefined }',start)
  if (start < 0 || end < start) throw Error('Unexpected session picker source')
  inject(picker,listSource.slice(start,end),`        const url = new URL('/api/dsh/sessions',client.url)
        url.searchParams.set('scope',allProjects ? 'all' : 'current')
        url.searchParams.set('search',query)
        if (route.data.type === 'session') url.searchParams.set('current',route.data.sessionID)
        const response = await fetch(url,{headers:client.headers,redirect:'error'})
        if (!response.ok) throw Error('Unable to list sessions')
        const sessions: SessionInfo[] = (await response.json()).data
`)
}
inject(picker,'        footer,\n        bg: deleting',`        footer: allProjects() ? Locale.truncate(path.basename((session as SessionInfo & {workspaceLabel:string}).workspaceLabel || directory) || '/', 25) : undefined,
        bg: deleting`)
inject(picker,'      onSelect={(option) => {\n        const selected = sessions().find((session) => session.id === option.value)\n        if (selected) activeLocation.set(selected.location)',`      onSelect={async (option) => {
        const selected = sessions().find((session) => session.id === option.value)
        if (!selected || searchResults.loading) return
        const ok = await fetch(new URL('/api/dsh/visit',client.url), {
          method:'POST',headers:{...client.headers,'Content-Type':'application/json'},redirect:'error',
          body:JSON.stringify({sessionID:selected.id,directory:selected.location.directory}),
        }).then(r=>r.ok).catch(()=>false)
        if (!ok) return toast.show({variant:'error',message:'会话已移动或不可用，请刷新列表'})
        activeLocation.set(selected.location)`)

// A single DSH follow subscription cannot deliver turn/end to every background tab.
const tabs = 'context/session-tabs.tsx'
inject(tabs, `        // Parked synthetic context (user shells, plan reminders) stays pending without execution; only work counts as busy.
        busy: members.some(
          (id) =>
            data.session.status(id) === "running" ||
            data.session.pending.list(id).some((item) => item.type !== "synthetic"),
        ),`, `        // Pending input is not an executing DSH turn.
        busy: data.session.status(session) === "running",`)
inject(tabs, '    const status = (sessionID: string) => {', `    // Recheck active tabs together. Ignore late snapshots after a tab or lifecycle transition.
    createEffect(() => {
      const ids = state().tabs.map(tab => tab.sessionID)
      const running = ids.filter(id => data.session.status(id) === "running")
      if (!ids.length || client.connection.status() !== 'connected') return
      let disposed = false
      let timer: ReturnType<typeof setTimeout>
      const check = async () => {
        const snapshot = await client.api.session.active().catch(() => undefined)
        if (disposed) return
        if (snapshot) {
          for (const id of ids) {
            const status = Object.hasOwn(snapshot, id) ? 'running' : 'idle'
            if (status !== data.session.status(id)) data.session.setStatus(id, status)
          }
        }
        if (!disposed && running.length) timer = setTimeout(check, 2000)
      }
      timer = setTimeout(check, 350)
      onCleanup(() => { disposed = true; clearTimeout(timer) })
    })
    const status = (sessionID: string) => {`)
inject(picker, '    return projectName(project) ?? ""', '    return path.basename(pickerLocation().directory) || projectName(project) || "/"')

// Keep DSH calls visible as individual, expandable rows in both history and live updates.
inject('routes/session/grouping/session.ts',
  'if (part.type === "tool" && part.name.toLowerCase() === "question") return []',
  'if (part.type === "tool" && (part.name.startsWith("dsh.") || part.name.toLowerCase() === "question")) return []')
const sessionView = 'routes/session/index.tsx'
inject(sessionView, 'function GenericTool(props: ToolProps) {', `function GenericTool(props: ToolProps) {
  const summary = createMemo(() => genericToolSummary(props.tool, props.input))`)
inject(sessionView, '        pending={props.tool}\n        spinner={loading()}', '        pending={summary()}\n        spinner={loading()}')
inject(sessionView, '        {genericToolSummary(props.tool, props.input)}', '        {summary()}')
inject(sessionView, 'export function genericToolSummary(tool: string, input: Record<string, unknown>) {', `export function genericToolSummary(tool: string, input: Record<string, unknown>) {
  if (tool.startsWith("dsh.")) {
    const name = tool.slice(4)
    const labels = new Map([
      ["bash", "运行命令"], ["pwsh", "运行命令"], ["read", "读取文件"], ["write", "写入文件"],
      ["edit", "编辑文件"], ["grep", "搜索内容"], ["glob", "查找文件"], ["read_image", "查看图片"],
      ["web_search", "搜索网页"], ["web_fetch", "读取网页"], ["skill", "加载技能"],
      ["subagent", "启动子代理"], ["subagent_fork", "启动子代理"], ["todo_write", "更新任务"],
      ["job_output", "读取任务输出"], ["browser_click", "点击页面"], ["browser_navigate", "打开网页"],
    ])
    const title = labels.get(name) ?? name
    const args = input.arguments
    if (!args || typeof args !== "object") return title
    const fields = args as Record<string, unknown>
    const hints = [fields.description, fields.file_path, fields.pattern, fields.name, fields.path, fields.label]
    const hint = hints.find((s): s is string => typeof s === 'string' && !!s.trim() && !s.includes('[redacted]'))
    if (!hint) return title
    const line = stripAnsi(hint).trim().split('\\n',1)[0].replace(/[\\p{Cc}\\p{Cf}]/gu, ' ').replace(/\\s+/g,' ')
    return title + ' · ' + Locale.truncateWidth(line, 76)
  }`)
