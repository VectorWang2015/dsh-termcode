import { createEffect, createSignal, onCleanup } from "solid-js"
import { useClient } from "../context/client"
import { Keymap } from "../context/keymap"
import { useDshControls } from "./dsh-controls"

export function useDshCommands(sessionID: () => string | undefined) {
  const controls = useDshControls(sessionID)
  // Keep native binding IDs. OpenCode registers their shortcuts separately in base mode.
  Keymap.createLayer(() => ({
    mode: "global",
    commands: [
      { id: "dsh.commands", title: "DSH commands", slash: { name: "dsh" }, run: () => controls.open("command") },
      { id: "dsh.permission", title: "Switch permission", slash: { name: "permission" }, run: () => controls.open("permission") },
      { id: "dsh.mode", title: "Switch work mode", slash: { name: "mode" }, run: () => controls.open("mode") },
      { id: "model.list", title: "Switch model", suggested: true, slash: { name: "models" }, run: () => controls.open("model") },
      { id: "prompt.skills", title: "Skills", slash: { name: "skills" }, run: () => controls.open("skill") },
    ].map((command) => ({ ...command, group: "DSH", palette: true as const, bind: false as const })),
  }))
  Keymap.createLayer(() => ({
    commands: [
      { id: "agent.cycle", title: "Cycle permissions", group: "DSH", bind: false, run: () => controls.cycle("permission") },
      { id: "dsh.mode.cycle", title: "Cycle work mode", group: "DSH", bind: "alt+m", run: () => controls.cycle("mode") },
    ],
  }))
}

type SkillOption = { id: string; label: string; description?: string }

export function useDshSkills(sessionID: () => string | undefined) {
  const client = useClient()
  const [skills, setSkills] = createSignal<SkillOption[]>([])
  createEffect(() => {
    const id = sessionID()
    setSkills([])
    if (!id || !client.url) return
    const url = new URL("/api/dsh/options", client.url)
    url.searchParams.set("kind", "skill")
    url.searchParams.set("sessionID", id)
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    void fetch(url, {
      headers: client.headers,
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
    })
      .then((response) => response.ok ? response.json() : undefined)
      .then((data) => {
        if (controller.signal.aborted || !Array.isArray(data?.options)) return
        setSkills(data.options.filter((item: SkillOption) => typeof item?.id === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id)))
      })
      .catch(() => {}) // An unavailable skill catalog must not disable native slash commands.
  })
  return skills
}
