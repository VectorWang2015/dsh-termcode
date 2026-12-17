import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const file = new URL('../native/packages/tui/src/util/presentation.ts', import.meta.url)
const upstream = 'fe5d0d96cae8e33ed947942b1df018aa9495297e9713fbb3bc7ede5bf042194e'

// The 2.4.4 presentation module contains only the wordmark and the exit summary.
export const exitSource = String.raw`import { readFileSync } from "node:fs"

const reset = "\x1b[0m"
const bold = "\x1b[1m"
const dim = "\x1b[90m"
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

export type SessionEpilogue = { readonly title: string; readonly sessionID?: string }

function alias(id: string): unknown {
  const file = process.env.DSH_TERMCODE_ALIAS_FILE
  if (!file) return
  try {
    const aliases = JSON.parse(readFileSync(file, "utf8"))
    if (aliases && Object.hasOwn(aliases, id)) return aliases[id]
  } catch {
    // Exit must still work if the launcher's temporary file is unavailable.
  }
}

function resume(id?: string) {
  if (!id?.startsWith("ses_")) return
  const mapped = alias(id)
  const raw = mapped === undefined && /^ses_session-[A-Za-z0-9]/.test(id) ? id.slice(4) : mapped
  if (typeof raw !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(raw)) return
  const args = ["dtc", "-s", raw]
  const port = process.env.DSH_TERMCODE_PORT
  if (port !== undefined && port !== "3080") {
    if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return
    args.push("--attach", port)
  }
  const cwd = process.env.DSH_TERMCODE_CWD
  if (cwd) {
    if (unsafe.test(cwd)) return
    args.push("--cwd", "'" + cwd.replaceAll("'", "'\\''") + "'")
  }
  return args.join(" ")
}

export function epilogue(input: { readonly session?: SessionEpilogue; readonly updatedVersion?: string }) {
  if (!input.session && !input.updatedVersion) return
  const row = (label: string, value: string) =>
    "  " + dim + label.padEnd(10) + reset + bold + [...value].filter((c) => !unsafe.test(c)).join("") + reset
  const lines = ["  " + bold + "DSH TermCode" + reset, ""]
  if (input.updatedVersion) lines.push(row("Updated", input.updatedVersion), "")
  if (input.session) {
    lines.push(row("Session", input.session.title))
    const command = resume(input.session.sessionID)
    if (command) lines.push(row("Continue", command))
    lines.push("")
  }
  return lines.join("\n")
}
`

export function patchExit(source) {
  if (source === exitSource) return source
  if (createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex') !== upstream) {
    throw Error('OpenCode 2.4.4 exit patch mismatch: util/presentation.ts')
  }
  return exitSource
}

export function applyExitPatch() {
  const source = readFileSync(file, 'utf8')
  const result = patchExit(source)
  if (source !== result) writeFileSync(file, result)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) applyExitPatch()
