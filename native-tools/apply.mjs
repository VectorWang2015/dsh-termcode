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
