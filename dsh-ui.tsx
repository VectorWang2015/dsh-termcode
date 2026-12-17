import { dshRevision, useDshControls } from './dsh-controls'
import { type BoxRenderable, TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { useClient } from "../context/client"
import { useTheme } from "../context/theme"
import { stringWidth } from "../util/string-width"

const mark = [
  "   ▄████████▄    ▄██████████   ███▌    ███▌",
  "   ███▌  ▀███▌  ███▌          ▐███    ▐███ ",
  "  ▐███    ████  ▀████████▄    ███████████▌ ",
  "  ███▌   ▐███▌         ▀███▌ ▐███▀▀▀▀███▌  ",
  " ▐███▄▄▄████▀  ▄▄▄▄▄▄▄▄███▀  ███▌   ▐███   ",
  " ████████▀▀   ▀████████▀▀   ▐███    ███▌   ",
]
const glow = ["#94F6EC", "#62E2F8", "#55BEFF", "#609BFF", "#8385FF", "#A78BFA"]

export function DshLogo() {
  const size = useTerminalDimensions()
  const theme = useTheme()
  return (
    <box alignItems="center" flexShrink={0}>
      <Show when={size().height >= 22 && size().width >= 50} fallback={<text fg={glow[2]}><b>◢ DSH</b></text>}>
        <For each={mark}>{(line, i) => <text selectable={false} fg={glow[i()]}>{line}</text>}</For>
      </Show>
      <Show when={size().height > 15 && size().width >= 43}>
        <box paddingTop={1} flexDirection="row" gap={2}>
          <text fg={glow[3]}>╶──</text>
          <text fg={theme.text.base}>D S H  ·  T E R M C O D E</text>
          <text fg={glow[3]}>──╴</text>
        </box>
      </Show>
    </box>
  )
}

type Item = { name: string; status: string }
type Summary = {
  model: string; permission: string; mode: string; context: string
  detail?: {
    used: number | null; limit: number | null
    breakdown: { label: string; count: number }[]
    todos: { text: string; status: string }[]
    jobs: Item[]; agents: Item[]
  }
}

function useSummary(id: () => string | undefined) {
  const client = useClient()
  const [summary, set] = createSignal<Summary>()
  createEffect(() => {
    dshRevision()
    const key = id()
    set(undefined)
    if (!client.url) return
    const url = new URL('/api/dsh/summary', client.url)
    if (key) url.searchParams.set('sessionID', key)
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = async () => {
      const reply = await fetch(url, { headers: client.headers, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]) })
        .then(r => r.ok ? r.json() : undefined).catch(() => undefined)
      if (controller.signal.aborted) return
      set(reply)
      timer = setTimeout(update, key || !reply ? 2200 : 16000)
    }
    void update()
    onCleanup(() => { controller.abort(); clearTimeout(timer) })
  })
  return summary
}

function percent(row?: Summary) {
  return row?.context.match(/\d+%/)?.[0] ?? '—'
}

export function DshStatus(props: { sessionID?: string; shell: boolean }) {
  const theme = useTheme()
  const row = useSummary(() => props.sessionID)
  const controls = useDshControls(() => props.sessionID)
  const [width, measure] = createSignal(70)
  const mode = () => props.shell ? 'Shell' : row()?.mode ?? '…'
  const access = () => row()?.permission ?? '…'
  const model = createMemo(() => {
    const full = (row()?.model ?? '…').replace(/（推理：(.+)）$/, ' · $1')
    const room = width() - stringWidth(mode() + access()) - 20
    return room >= stringWidth(full) ? full : full.replace(/^[^/]+\//, '')
  })
  return (
    <box flexGrow={1} minWidth={0} gap={1} flexDirection="row" onSizeChange={function (this: BoxRenderable) { measure(this.width) }}>
      <text onMouseUp={e => { if (e.button === 0) controls.open('permission') }} fg={access() === '完全访问' ? theme.text.feedback.warning.base : glow[2]} attributes={TextAttributes.BOLD}>{access()}</text>
      <text onMouseUp={e => { if (e.button === 0) controls.open('model') }} fg={theme.text.base} flexShrink={1} minWidth={0} truncate wrapMode="none">{model()}</text>
      <box flexGrow={1} />
      <Show when={width() >= 39}><text onMouseUp={e => { if (e.button === 0) controls.open('mode') }} fg={glow[2]}>{mode()}</text></Show>
      <text fg={theme.text.muted}>·</text>
      <text fg={parseInt(percent(row())) >= 85 ? theme.text.feedback.warning.base : glow[1]}>{`ctx ${percent(row())}`}</text>
    </box>
  )
}

const tokens = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n)
const colors = ['#67DFCF','#68ADFF','#AD99FF','#FFC780','#EB90BB','#8291A8']

export function DshPanel(props: {sessionID: string}) {
  const theme = useTheme()
  const row = useSummary(() => props.sessionID)
  const info = () => row()?.detail
  const active = () => [...(info()?.agents ?? []), ...(info()?.jobs ?? [])].filter(item => item.status === 'running')
  const tasks = () => info()?.todos ?? []
  const done = () => tasks().filter(item => item.status === 'completed').length
  const meter = createMemo(() => {
    const used = info()?.used, limit = info()?.limit
    if (used == null || !limit) return
    const fraction = used / limit
    const bars = Math.min(32, Math.max(used > 0 ? 1 : 0, Math.round(fraction * 32)))
    return { label: `${tokens(used)} / ${tokens(limit)}`, bars, fraction }
  })
  return (
    <box gap={1} flexShrink={0}>
      <box>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={theme.text.base}><b>上下文</b></text>
          <text fg={glow[1]}>{percent(row())}</text>
        </box>
        <Show when={meter()} fallback={<text fg={theme.text.muted}>{row()?.context ?? '读取中…'}</text>}>
          {m => <>
            <box flexDirection="row" paddingTop={1}>
              <text fg={m().fraction >= .85 ? theme.text.feedback.warning.base : glow[1]}>{'▉'.repeat(m().bars)}</text>
              <text fg={theme.border.base}>{'░'.repeat(32 - m().bars)}</text>
            </box>
            <text fg={theme.text.muted}>{m().label} tokens</text>
            <Show when={info()?.breakdown?.length}><box paddingTop={1}><text fg={theme.text.base}><b>构成估算</b></text></box></Show>
          </>}
        </Show>
        <box paddingTop={1}>
          <For each={info()?.breakdown?.slice(0, 8)}>{(item, i) => (
            <box flexDirection="row" gap={1}>
              <text fg={colors[i()%colors.length]}>▪</text>
              <text flexShrink={1} truncate wrapMode="none" fg={theme.text.muted}>{item.label}</text>
              <box flexGrow={1}/><text fg={theme.text.base}>{tokens(item.count)}</text>
            </box>
          )}</For>
        </box>
      </box>
      <Show when={tasks().length > 0}>
        <box>
          <text fg={theme.text.base}><b>任务进度</b>  {done()}/{tasks().length}</text>
          <For each={tasks()}>{task => (
            <box flexDirection="row" gap={1}>
              <text fg={task.status === 'completed' ? colors[0] : colors[1]}>{task.status === 'completed' ? '✓' : task.status === 'in_progress' ? '◉' : '○'}</text>
              <text width="90%" fg={task.status === 'in_progress' ? theme.text.base : theme.text.muted}>{task.text}</text>
            </box>
          )}</For>
        </box>
      </Show>
      <Show when={active().length > 0}>
        <box>
          <text fg={theme.text.base}><b>子代理与后台任务</b></text>
          <For each={active()}>{item => <text fg={theme.text.muted}>◉ {item.name} · 运行中</text>}</For>
        </box>
      </Show>
    </box>
  )
}
