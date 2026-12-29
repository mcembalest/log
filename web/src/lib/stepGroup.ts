// One line saying what a turn's tool calls did (from fx: "tool group headers say what the group
// did, such as Edited a file, ran commands, instead of a tool-call count").
//   "Edited UI.md · ran 3 commands · told 2 threads · read 4 files"
// Verbs: Edited, Wrote, Read, Ran, Told, Flagged, Updated todos, Ran a script. A count only where there is more than
// one; a file is named when exactly one distinct file was touched. Anything else reads "Used <name>".
type Call = { name: string; summary: string; artifact?: { action?: string } }

type Kind = { verb: string; one: string; many: string; file?: boolean }
const KINDS: Record<string, Kind> = {
  edit: { verb: "edited", one: "a file", many: "files", file: true },
  write: { verb: "wrote", one: "a file", many: "files", file: true },
  read: { verb: "read", one: "a file", many: "files", file: true },
  bash: { verb: "ran", one: "a command", many: "commands" },
  codemode: { verb: "ran", one: "a script", many: "scripts" },
  tell: { verb: "told", one: "a thread", many: "threads" },
  flag: { verb: "flagged", one: "one thing for the user", many: "things for the user" },
  folderList: { verb: "listed", one: "a folder", many: "folders" },
  folderCreate: { verb: "created", one: "a folder", many: "folders" },
  fileCreate: { verb: "created", one: "a file", many: "files" },
  fileOpen: { verb: "opened", one: "a file", many: "files" },
  itemUpdate: { verb: "updated", one: "an item", many: "items" },
  itemRead: { verb: "read", one: "an item", many: "items" },
  itemMove: { verb: "moved", one: "an item", many: "items" },
  itemDelete: { verb: "removed", one: "an item", many: "items" },
  viewUpdate: { verb: "updated", one: "a view", many: "views" },
}

function kindOf(t: Call): string {
  if (t.name !== "artifact") return t.name
  switch (t.artifact?.action) {
    case "tell": case "flag": return t.artifact.action
    case "room": return "folderCreate"
    case "list": return "folderList"
    case "create": return t.summary.startsWith("open ") ? "fileOpen" : "fileCreate"
    // A read, rename or move can target either a folder or a file.
    case "update": return "itemUpdate"
    case "read": return "itemRead"
    case "move": return "itemMove"
    case "delete": return "itemDelete"
    case "wear": case "panel": return "viewUpdate"
    default: return t.name
  }
}

export function stepGroupLine(tools: Call[]): string {
  const groups = new Map<string, { n: number; files: Set<string> }>()
  for (const t of tools) {
    const k = kindOf(t)
    const g = groups.get(k) ?? { n: 0, files: new Set<string>() }
    g.n++
    if (KINDS[k]?.file && t.summary) g.files.add(t.summary)
    groups.set(k, g)
  }
  const parts = [...groups].map(([k, g]) => {
    if (k === "todo") return "updated todos"
    const kind = KINDS[k]
    if (!kind) return g.n > 1 ? `used ${k} ${g.n} times` : `used ${k}`
    if (kind.file && g.files.size === 1) return `${kind.verb} ${[...g.files][0].split("/").pop()}`
    const what = kind.file ? g.files.size || g.n : g.n
    return `${kind.verb} ${what > 1 ? `${what} ${kind.many}` : kind.one}`
  })
  const line = parts.join(" · ")
  return line.charAt(0).toUpperCase() + line.slice(1)
}
