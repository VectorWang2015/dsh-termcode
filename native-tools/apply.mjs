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
