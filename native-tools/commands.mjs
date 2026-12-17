import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'

const root = new URL('../native/packages/tui/src/', import.meta.url)
const changes = new Map()
function patch(file, edits) {
  const url = new URL(file, root)
  let source = readFileSync(url, 'utf8')
  for (const [original, replacement] of edits) {
    if (source.includes(replacement)) continue
    const parts = source.split(original)
    if (parts.length !== 2) throw Error(`OpenCode 2.4.4 command patch mismatch in ${file}: ${original}`)
    source = parts.join(replacement)
  }
  changes.set(url, source)
}

// Move the existing entries, not their bindings, into one shared command layer.
patch('app.tsx', [
  ['import { DialogModel, openAfterSignIn } from "./component/dialog-model"',
   'import { openAfterSignIn } from "./component/dialog-model"\nimport { useDshCommands } from "./component/dsh-commands"'],
  ['  const appCommands = createMemo(() =>',
   '  useDshCommands(() => route.data.type === "session" ? route.data.sessionID : undefined)\n\n  const appCommands = createMemo(() =>'],
  [/^      \{\n        name: "model\.list",\n[\s\S]*?^      \},$/m, '      // model.list: useDshCommands'],
  [/^      \{\n        name: "agent\.cycle",\n[\s\S]*?^      \},$/m, '      // agent.cycle: useDshCommands'],
])
patch('component/prompt/index.tsx', [
  ['import { DialogSkill } from "../dialog-skill"\n', '// prompt.skills is registered by useDshCommands.\n'],
  ['import { Skill } from "@opencode/schema/skill"\n', '// Skill mentions remain available via @ autocomplete.\n'],
  [/^      \{\n        title: "Skills",\n        name: "prompt\.skills",\n[\s\S]*?^      \},$/m, '      // prompt.skills: useDshCommands'],
])
patch('component/prompt/autocomplete.tsx', [
  ['import { useEditorContext }', 'import { useDshSkills } from "../dsh-commands"\nimport { useEditorContext }'],
  ['  const commands = createMemo((): AutocompleteOption[] => {',
   `  const dshSkills = useDshSkills(() => store.visible === "command" ? props.sessionID : undefined)
  const commands = createMemo((): AutocompleteOption[] => {`],
  ['    const commandNames = new Set<string>()', '    const commandNames = new Set(results.map((item) => item.display.slice(1).toLowerCase()))'],
  ['      commandNames.add(serverCommand.name)', '      commandNames.add(serverCommand.name.toLowerCase())'],
  ['    results.sort((a, b) => a.display.localeCompare(b.display))',
   `    for (const skill of dshSkills()) {
      if (commandNames.has(skill.id)) continue
      commandNames.add(skill.id)
      results.push({
        display: "/" + skill.id,
        description: skill.description || skill.label,
        queueable: true,
        onSelect: () => insertSlash(skill.id),
      })
    }
    results.sort((a, b) => a.display.localeCompare(b.display))`],
])
patch('feature-plugins/prompt/footer.tsx', [['>agents</span>', '>permissions</span>']])

copyFileSync(new URL('../dsh-commands.tsx', import.meta.url), new URL('component/dsh-commands.tsx', root))
for (const [file, source] of changes) writeFileSync(file, source)
