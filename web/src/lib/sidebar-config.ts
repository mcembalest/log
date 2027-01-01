// Shared declarative sidebar configuration: schema, built-in presets, strict validation,
// active-item matching, and a fast deterministic NL command interpreter.
// Zero DOM, React, or Node imports so server/config.ts, server/sidebar-ai.ts, and web/src share one truth.

import { names } from "./vocabulary.ts"
export type ToposSidebarTab = "organigram" | "timeweave" | "timewire" | "timetube" | "timeline" | "files" | "threads" | "almanac"
export type SystemSidebarTab = "settings" | "memory" | "design"

export type SidebarTarget =
  | { kind: "main" }
  | { kind: "files" }
  | { kind: "todos" }
  | { kind: "topos"; tab?: ToposSidebarTab; focus?: "membrane"; roomId?: number }
  | { kind: "library" }
  | { kind: "system"; tab?: SystemSidebarTab }
  | { kind: "plex"; cel?: string } // the live workers and their terminals; cel: an address (1.0) or a worker
  | { kind: "usage"; span?: "workers" }
  | { kind: "artifact"; id: number }
  | { kind: "file"; path: string }
  | { kind: "hash"; hash: string }
  | { kind: "url"; url: string }

export const SIDEBAR_ICON_NAMES = [
  "message",
  "todos",
  "topos",
  "files",
  "timeline",
  "mesh",
  "library",
  "system",
  "memory",
  "workers",
  "plex",
  "design",
  "usage",
  "folder",
  "doc",
  "terminal",
  "link",
  "star",
  "bookmark",
  "compass",
  "layers",
] as const

export type SidebarIconName = (typeof SIDEBAR_ICON_NAMES)[number]

export type SidebarItem = {
  id: string
  label: string
  icon: SidebarIconName
  target: SidebarTarget
  hidden?: boolean
}

export type SidebarPreset = {
  id: string
  label: string
  icon: SidebarIconName
  target: SidebarTarget
  hint: string
  aliases: readonly string[]
}

export type SidebarWorkspaceEntry = {
  id: number
  title: string
  kind: "room" | "artifact"
}

export type SidebarWorkspaceContext = {
  rooms?: readonly SidebarWorkspaceEntry[]
  artifacts?: readonly SidebarWorkspaceEntry[]
}

export const MAX_SIDEBAR_ITEMS = 16
export const MAX_SIDEBAR_LABEL = 24
const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const SAFE_HASH_RE = /^#[a-z][a-z0-9/_:?=&.%~+-]{0,200}$/i
const ICON_SET = new Set<string>(SIDEBAR_ICON_NAMES)
const TOPOS_TABS = new Set<string>(["organigram", "timeweave", "timewire", "timetube", "timeline", "files", "threads", "almanac"])
const SYSTEM_TABS = new Set<string>(["settings", "memory", "design"])
const SAFE_CEL_RE = /^[A-Za-z0-9._-]{1,64}$/

export const SIDEBAR_PRESETS: readonly SidebarPreset[] = [
  {
    id: "main",
    label: "Main chat",
    icon: "message",
    target: { kind: "main" },
    hint: "Return to the main conversation",
    aliases: ["main", "main chat", "chat", "home", "root", "conversation"],
  },
  {
    id: "files",
    label: names.folders,
    icon: "files",
    target: { kind: "files" },
    hint: "Live folders, files and threads",
    aliases: ["folders", "files", "artifacts", "rooms", "topos files"],
  },
  {
    id: "todos",
    label: "Todos",
    icon: "todos",
    target: { kind: "todos" },
    hint: `Commitments, gates and ${names.topos} flip`,
    aliases: ["todos", "todo", "tasks", "queue", "gates"],
  },
  {
    id: "topos",
    label: names.topos,
    icon: "topos",
    target: { kind: "topos", tab: "organigram" },
    hint: "Live organigram and folder topology",
    aliases: ["topos", "organigram", "explorer", "map", "topology"],
  },
  {
    id: "timeline",
    label: "Timeweave",
    icon: "timeline",
    target: { kind: "topos", tab: "timeweave" },
    hint: "Thread-map, stalks and workers over time",
    aliases: ["timeweave", "timeline", "sheaf", "history map", "time"],
  },
  {
    id: "timewire",
    label: "Timewire",
    icon: "layers",
    target: { kind: "topos", tab: "timewire" },
    hint: "4D braided cable of Log's full history",
    aliases: ["timewire", "timetube", "cable", "4d"],
  },
  {
    id: "mesh",
    label: "Mesh",
    icon: "mesh",
    target: { kind: "topos", tab: "organigram", focus: "membrane" },
    hint: "Mesh membrane and client channels",
    aliases: ["mesh", "membrane", "mcp"],
  },
  {
    id: "library",
    label: names.library,
    icon: "library",
    target: { kind: "library" },
    hint: "Papers, books and long-term files",
    aliases: ["library", "ref", "reading", "books", "papers"],
  },
  {
    id: "system",
    label: "System",
    icon: "system",
    target: { kind: "system" },
    hint: "Settings, memory and Design Kit",
    aliases: ["system", "settings", "config", "preferences"],
  },
  {
    id: "memory",
    label: "Memory",
    icon: "memory",
    target: { kind: "system", tab: "memory" },
    hint: "Pinned topics and global context",
    aliases: ["memory", "context", "pins", "knowledge"],
  },
  {
    id: "plex",
    label: names.plex,
    icon: "plex",
    target: { kind: "plex" },
    hint: "Workers, jobs and Rex terminals",
    aliases: ["workers", "worker", "multiplexer", "plex", "rex", "rexcel", "cels", "jobs", "terminals"],
  },
  {
    id: "design",
    label: "Design Kit",
    icon: "design",
    target: { kind: "system", tab: "design" },
    hint: "Visual schemes, tokens and primitives",
    aliases: ["design", "design kit", "theme", "schemes", "tokens", "visual"],
  },
  {
    id: "usage",
    label: "Usage",
    icon: "usage",
    target: { kind: "usage" },
    hint: "Cost, allocation and plan usage",
    aliases: ["usage", "cost", "spend", "billing", "plans"],
  },
] as const

const presetById = new Map<string, SidebarPreset>(SIDEBAR_PRESETS.map((p) => [p.id, p]))
// Ids presets used to have: "workers" was System's Workers tab, now a surface of its own (id plex).
const LEGACY_PRESET_IDS: Record<string, string> = { workers: "plex" }
export const presetOf = (id: string): SidebarPreset | undefined => presetById.get(id) ?? presetById.get(LEGACY_PRESET_IDS[id] ?? "")

// What a sidebar item says on hover and to a screen reader; the rail itself shows only the short label.
export const PLEX_SUBTITLE = "Jobs & Terminals"
export function sidebarItemTitle(item: Pick<SidebarItem, "label" | "target">): string {
  if (item.target.kind === "plex") return item.label === names.plex ? `${names.plex} — ${PLEX_SUBTITLE}` : `${item.label} — ${names.plex}, ${PLEX_SUBTITLE}`
  return item.label
}

export const DEFAULT_SIDEBAR_ITEMS: readonly SidebarItem[] = [
  { id: "todos", label: "Todos", icon: "todos", target: { kind: "todos" } },
  { id: "files", label: names.folders, icon: "files", target: { kind: "files" } },
  { id: "plex", label: names.plex, icon: "plex", target: { kind: "plex" } },
  { id: "library", label: names.library, icon: "library", target: { kind: "library" } },
  { id: "system", label: "System", icon: "system", target: { kind: "system" } },
  { id: "usage", label: "Usage", icon: "usage", target: { kind: "usage" } },
] as const

export function cloneSidebarItems(items: readonly SidebarItem[]): SidebarItem[] {
  return items.map((item) => ({
    ...item,
    target: { ...item.target },
    ...(item.hidden ? { hidden: true } : {}),
  }))
}

export function presetItem(id: string): SidebarItem | undefined {
  const p = presetOf(id)
  if (!p) return undefined
  return { id: p.id, label: p.label, icon: p.icon, target: { ...p.target } }
}

export function makeUniqueSidebarId(base: string, existing: readonly SidebarItem[]): string {
  const slug =
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "item"
  const used = new Set(existing.map((i) => i.id))
  if (!used.has(slug)) return slug
  for (let n = 2; n < 1000; n++) {
    const candidate = `${slug.slice(0, 42)}-${n}`
    if (!used.has(candidate)) return candidate
  }
  return `item-${Date.now().toString(36)}`
}

function isSafeHttpUrl(raw: string): boolean {
  if (raw.length > 500 || /[\x00-\x1f\s]/.test(raw)) return false
  try {
    const u = new URL(raw)
    return u.protocol === "https:" || u.protocol === "http:"
  } catch {
    return false
  }
}

export function normalizeSidebarTarget(raw: unknown): { target?: SidebarTarget; error?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "target must be an object" }
  const t = raw as Record<string, unknown>
  switch (t.kind) {
    case "main":
      return { target: { kind: "main" } }
    case "files":
      return { target: { kind: "files" } }
    case "todos":
      return { target: { kind: "todos" } }
    case "library":
      return { target: { kind: "library" } }
    case "topos": {
      const out: Extract<SidebarTarget, { kind: "topos" }> = { kind: "topos" }
      if (t.tab !== undefined) {
        if (typeof t.tab !== "string" || !TOPOS_TABS.has(t.tab)) return { error: "invalid topos tab" }
        out.tab = t.tab as ToposSidebarTab
      }
      if (t.focus !== undefined) {
        if (t.focus !== "membrane") return { error: "invalid topos focus" }
        out.focus = "membrane"
      }
      if (t.roomId !== undefined) {
        if (typeof t.roomId !== "number" || !Number.isInteger(t.roomId) || t.roomId <= 0) {
          return { error: "topos roomId must be a positive integer" }
        }
        out.roomId = t.roomId
      }
      return { target: out }
    }
    case "plex": {
      if (t.cel === undefined) return { target: { kind: "plex" } }
      if (typeof t.cel !== "string" || !SAFE_CEL_RE.test(t.cel.trim())) return { error: "invalid plex cel" }
      return { target: { kind: "plex", cel: t.cel.trim() } }
    }
    case "system": {
      // Workers left System for Plex: a saved { kind: "system", tab: "workers" } opens Plex.
      if (t.tab === "workers") return { target: { kind: "plex" } }
      const out: Extract<SidebarTarget, { kind: "system" }> = { kind: "system" }
      if (t.tab !== undefined) {
        if (typeof t.tab !== "string" || !SYSTEM_TABS.has(t.tab)) return { error: "invalid system tab" }
        out.tab = t.tab as SystemSidebarTab
      }
      return { target: out }
    }
    case "usage": {
      const out: Extract<SidebarTarget, { kind: "usage" }> = { kind: "usage" }
      if (t.span !== undefined) {
        if (t.span !== "workers") return { error: "invalid usage span" }
        out.span = "workers"
      }
      return { target: out }
    }
    case "artifact": {
      if (typeof t.id !== "number" || !Number.isInteger(t.id) || t.id <= 0) {
        return { error: "File or folder ID must be a positive integer" }
      }
      return { target: { kind: "artifact", id: t.id } }
    }
    case "file": {
      if (typeof t.path !== "string") return { error: "file path must be a string" }
      const p = t.path.trim()
      if (!p || p.length > 300 || /[\x00-\x1f]/.test(p)) return { error: "invalid file path" }
      return { target: { kind: "file", path: p } }
    }
    case "hash": {
      if (typeof t.hash !== "string") return { error: "hash must be a string" }
      const h = t.hash.trim()
      if (!SAFE_HASH_RE.test(h)) return { error: "hash must start with # and contain safe route characters" }
      return { target: { kind: "hash", hash: h } }
    }
    case "url": {
      if (typeof t.url !== "string") return { error: "url must be a string" }
      const u = t.url.trim()
      if (!isSafeHttpUrl(u)) return { error: "url must be a valid http:// or https:// address" }
      return { target: { kind: "url", url: u } }
    }
    default:
      return { error: `unknown target kind ${String(t.kind)}` }
  }
}

export function normalizeSidebarItems(raw: unknown): { items?: SidebarItem[]; error?: string } {
  if (!Array.isArray(raw)) return { error: "sidebar must be a JSON array of items" }
  if (raw.length === 0) return { error: "sidebar needs at least one button" }
  if (raw.length > MAX_SIDEBAR_ITEMS) return { error: `at most ${MAX_SIDEBAR_ITEMS} sidebar buttons` }
  const seen = new Set<string>()
  const out: SidebarItem[] = []
  for (let idx = 0; idx < raw.length; idx++) {
    const entry = raw[idx]
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { error: `item ${idx + 1} must be an object` }
    }
    const obj = entry as Record<string, unknown>
    const id = typeof obj.id === "string" ? obj.id.trim() : ""
    if (!SAFE_ID_RE.test(id)) return { error: `item ${idx + 1} has invalid id` }
    if (seen.has(id)) return { error: `duplicate sidebar id "${id}"` }
    seen.add(id)

    const label = typeof obj.label === "string" ? obj.label.trim().replace(/\s+/g, " ") : ""
    if (!label || label.length > MAX_SIDEBAR_LABEL || /[\x00-\x1f]/.test(label)) {
      return { error: `item "${id}" needs a label (1–${MAX_SIDEBAR_LABEL} chars)` }
    }

    const icon = typeof obj.icon === "string" && ICON_SET.has(obj.icon) ? (obj.icon as SidebarIconName) : undefined
    if (!icon) return { error: `item "${id}" has unknown icon` }

    const targetRes = normalizeSidebarTarget(obj.target)
    if (!targetRes.target) return { error: `item "${id}": ${targetRes.error}` }

    const hidden = obj.hidden === true
    out.push({ id, label, icon, target: targetRes.target, ...(hidden ? { hidden: true } : {}) })
  }
  if (!out.some((i) => !i.hidden)) return { error: "keep at least one visible sidebar button" }
  return { items: out }
}

export function sidebarConfigProblem(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return "must be valid JSON"
  }
  return normalizeSidebarItems(parsed).error
}

export function parseSidebarConfig(raw: string | undefined | null): SidebarItem[] {
  const trimmed = typeof raw === "string" ? raw.trim() : ""
  if (!trimmed) return cloneSidebarItems(DEFAULT_SIDEBAR_ITEMS)
  try {
    const res = normalizeSidebarItems(JSON.parse(trimmed))
    if (res.items) return res.items
  } catch {}
  return cloneSidebarItems(DEFAULT_SIDEBAR_ITEMS)
}

export function sameSidebarTarget(a: SidebarTarget, b: SidebarTarget): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function isDefaultSidebar(items: readonly SidebarItem[]): boolean {
  if (items.length !== DEFAULT_SIDEBAR_ITEMS.length) return false
  return items.every((item, idx) => {
    const def = DEFAULT_SIDEBAR_ITEMS[idx]
    return (
      item.id === def.id &&
      item.label === def.label &&
      item.icon === def.icon &&
      !item.hidden &&
      sameSidebarTarget(item.target, def.target)
    )
  })
}

export function serializeSidebarConfig(items: readonly SidebarItem[]): string {
  if (isDefaultSidebar(items)) return ""
  const clean = items.map((i) => ({
    id: i.id,
    label: i.label.trim().replace(/\s+/g, " "),
    icon: i.icon,
    target: i.target,
    ...(i.hidden ? { hidden: true } : {}),
  }))
  return JSON.stringify(clean)
}

export function describeSidebarTarget(target: SidebarTarget): string {
  switch (target.kind) {
    case "main":
      return "Main conversation"
    case "files":
      return "#files"
    case "todos":
      return `Todos ⟲ ${names.topos}`
    case "topos":
      if (target.roomId) return `#topos/room/${target.roomId}`
      if (target.focus === "membrane") return "#topos/mesh"
      return target.tab ? `#topos/${target.tab}` : "#topos"
    case "library":
      return "#library"
    case "system":
      return target.tab && target.tab !== "settings" ? `#system/${target.tab}` : "#system"
    case "plex":
      return target.cel ? `#plex/${encodeURIComponent(target.cel)}` : "#plex"
    case "usage":
      return target.span ? `#cost/${target.span}` : "#cost"
    case "artifact":
      return `#artifact/${target.id}`
    case "file":
      return target.path
    case "hash":
      return target.hash
    case "url":
      try {
        return new URL(target.url).hostname
      } catch {
        return target.url
      }
  }
}

export type ActiveModalShape = {
  kind: string
  tab?: string
  focus?: string
  roomId?: number
  id?: number | string
  path?: string
  span?: string
  topic?: string
  hash?: string
}

/** Most-specific-wins active sidebar item id for the current modal stack. */
export function activeSidebarId(items: readonly SidebarItem[], top?: ActiveModalShape): string | undefined {
  const visible = items.filter((i) => !i.hidden)
  if (!top) {
    return visible.find((i) => i.target.kind === "main")?.id
  }
  let bestId: string | undefined
  let bestScore = 0
  for (const item of visible) {
    const score = matchScore(item.target, top)
    if (score > bestScore) {
      bestScore = score
      bestId = item.id
    }
  }
  return bestId
}

function matchScore(target: SidebarTarget, top: ActiveModalShape): number {
  switch (target.kind) {
    case "main":
      return 0
    case "files":
      if (top.kind === "artifacts" || (top.kind === "topos" && top.tab === "files")) return 95
      if (top.kind === "artifact") return 65
      if (top.kind === "teach" && top.topic === "artifacts") return 45
      return 0
    case "artifact":
      if (top.kind === "artifact" && top.id === target.id) return 100
      if (top.kind === "topos" && top.roomId === target.id) return 95
      return 0
    case "file":
      return top.kind === "file" && top.path === target.path ? 100 : 0
    case "hash":
      return top.hash && top.hash === target.hash ? 100 : 0
    case "url":
      return 0
    case "topos": {
      if (target.roomId && top.kind === "topos" && top.roomId === target.roomId) return 100
      if (target.focus === "membrane" && top.kind === "topos" && top.focus === "membrane") return 95
      if ((target.tab === "threads" || target.tab === "almanac") && top.kind === "topos" && top.focus === "threads") return 95
      if (target.tab === "files" && (top.kind === "artifacts" || (top.kind === "topos" && top.tab === "files"))) return 92
      if (target.tab && top.kind === "topos" && top.tab === target.tab && !top.focus && !top.roomId) return 90
      if (!target.tab && top.kind === "topos") return 70
      return 0
    }
    case "todos":
      if (top.kind === "todos" || top.kind === "todo") return 80
      if ((top.kind === "topos" && top.tab !== "files") || top.kind === "explore") return 50
      if (top.kind === "teach" && top.topic === "todos") return 40
      return 0
    case "library":
      if (top.kind === "file") return 60
      if (top.kind === "teach" && top.topic === "library") return 40
      return 0
    case "system": {
      if (target.tab === "memory" && (top.kind === "memory" || (top.kind === "system" && top.tab === "memory"))) return 92
      if (target.tab && top.kind === "system" && top.tab === target.tab) return 92
      if (!target.tab && (top.kind === "system" || top.kind === "memory" || top.kind === "secrets")) return 60
      if (
        !target.tab &&
        top.kind === "teach" &&
        top.topic !== "artifacts" &&
        top.topic !== "todos" &&
        top.topic !== "library" &&
        top.topic !== "usage" &&
        top.topic !== "workers"
      ) {
        return 40
      }
      return 0
    }
    case "plex":
      if (target.cel && top.kind === "plex" && top.hash === `#plex/${encodeURIComponent(target.cel)}`) return 100
      if (top.kind === "plex") return target.cel ? 85 : 90
      if (top.kind === "teach" && top.topic === "workers") return 40
      return 0
    case "usage":
      if (target.span === "workers" && top.kind === "cost" && top.span === "workers") return 92
      if (top.kind === "cost" || top.kind === "q") return 60
      if (top.kind === "teach" && top.topic === "usage") return 40
      return 0
  }
}

// ---- Deterministic NL command interpreter (instant tier) ----

export type SidebarCommandResult = {
  items: SidebarItem[]
  summary: string
  changed: boolean
  confidence: "exact" | "partial" | "none"
}

const cleanPhrase = (s: string): string =>
  s
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/\b(button|buttons|tab|tabs|item|items|shortcut|shortcuts|icon|icons|link|links|to the sidebar|to sidebar|in sidebar|from sidebar|from the sidebar|in the sidebar|on the sidebar|on sidebar|please|pls)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()

function findPresetByPhrase(phrase: string): SidebarPreset | undefined {
  const p = cleanPhrase(phrase)
  if (!p) return undefined
  for (const preset of SIDEBAR_PRESETS) {
    if (preset.id === p || preset.label.toLowerCase() === p || preset.aliases.includes(p)) return preset
  }
  return undefined
}

function findWorkspaceByPhrase(phrase: string, workspace?: SidebarWorkspaceContext): SidebarWorkspaceEntry | undefined {
  if (!workspace) return undefined
  const raw = phrase.trim().replace(/^['"`]|['"`]$/g, "")
  const idMatch = /^(?:room|folder|artifact|thread|doc)?\s*#?(\d+)$/i.exec(raw)
  const all: SidebarWorkspaceEntry[] = [...(workspace.rooms ?? []), ...(workspace.artifacts ?? [])]
  if (idMatch) {
    const id = Number(idMatch[1])
    return all.find((x) => x.id === id)
  }
  const wantRoom = /\b(room|folder)\b/i.test(raw)
  const stripped = cleanPhrase(raw).replace(/\b(room|folder|artifact|thread|doc|page)\b/g, "").trim()
  if (!stripped || stripped.length < 2) return undefined
  const pool = wantRoom ? (workspace.rooms ?? all) : all
  const exact = pool.find((x) => x.title.toLowerCase() === stripped)
  if (exact) return exact
  return pool.find((x) => x.title.toLowerCase().includes(stripped))
}

function findExistingIndex(items: readonly SidebarItem[], phrase: string): number {
  const p = cleanPhrase(phrase)
  if (!p) return -1
  const byLabel = items.findIndex((i) => i.label.toLowerCase() === p || i.id.toLowerCase() === p)
  if (byLabel >= 0) return byLabel
  const preset = findPresetByPhrase(p)
  if (preset) {
    const byTarget = items.findIndex((i) => sameSidebarTarget(i.target, preset.target))
    if (byTarget >= 0) return byTarget
  }
  return items.findIndex((i) => i.label.toLowerCase().includes(p))
}

function splitEntities(raw: string): string[] {
  return raw
    .split(/\s*(?:,|&|\band\b|\bplus\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

function resolveNewItem(phrase: string, items: readonly SidebarItem[], workspace?: SidebarWorkspaceContext): SidebarItem | undefined {
  const urlMatch = /^(https?:\/\/\S+)(?:\s+as\s+(.+))?$/i.exec(phrase.trim())
  if (urlMatch && isSafeHttpUrl(urlMatch[1])) {
    const url = urlMatch[1]
    const label = (urlMatch[2]?.trim() || new URL(url).hostname.replace(/^www\./, "")).slice(0, MAX_SIDEBAR_LABEL)
    return { id: makeUniqueSidebarId(label, items), label, icon: "link", target: { kind: "url", url } }
  }
  const hashMatch = /^(#[a-z][a-z0-9/_:?=&.%~+-]*)(?:\s+as\s+(.+))?$/i.exec(phrase.trim())
  if (hashMatch && SAFE_HASH_RE.test(hashMatch[1])) {
    const hash = hashMatch[1]
    const label = (hashMatch[2]?.trim() || hash.slice(1)).slice(0, MAX_SIDEBAR_LABEL)
    return { id: makeUniqueSidebarId(label, items), label, icon: "compass", target: { kind: "hash", hash } }
  }
  const preset = findPresetByPhrase(phrase)
  if (preset) {
    return { id: preset.id, label: preset.label, icon: preset.icon, target: { ...preset.target } }
  }
  const ws = findWorkspaceByPhrase(phrase, workspace)
  if (ws) {
    const label = ws.title.slice(0, MAX_SIDEBAR_LABEL)
    return {
      id: makeUniqueSidebarId(`${ws.kind}-${ws.id}`, items),
      label,
      icon: ws.kind === "room" ? "folder" : "doc",
      target: { kind: "artifact", id: ws.id },
    }
  }
  return undefined
}

/**
 * Fast, deterministic interpreter for crisp sidebar commands.
 * Complex / open-ended prompts return confidence "partial" or "none" so server/sidebar-ai.ts routes them to the LLM.
 */
export function interpretSidebarCommand(
  prompt: string,
  current: readonly SidebarItem[],
  workspace?: SidebarWorkspaceContext,
): SidebarCommandResult {
  const raw = prompt.trim()
  if (!raw) return { items: cloneSidebarItems(current), summary: "Nothing to change", changed: false, confidence: "none" }

  if (/^(?:reset|restore|back to|default)(?:\s+(?:sidebar|to))?(?:\s+the)?(?:\s+defaults?)?$/i.test(raw) || /^defaults?$/i.test(raw)) {
    const next = cloneSidebarItems(DEFAULT_SIDEBAR_ITEMS)
    return {
      items: next,
      summary: "Reset sidebar to the default surfaces",
      changed: serializeSidebarConfig(next) !== serializeSidebarConfig(current),
      confidence: "exact",
    }
  }

  // Split chained clauses separated by ";" or " then "
  const clauses = raw.split(/\s*(?:;|\bthen\b)\s*/i).map((c) => c.trim()).filter(Boolean)
  let next = cloneSidebarItems(current)
  const actions: string[] = []
  let matchedClauses = 0

  for (const clause of clauses) {
    // 1. "only X, Y, Z" / "keep only X and Y"
    const onlyMatch = /^(?:keep\s+)?only\s+(.+)$/i.exec(clause)
    if (onlyMatch) {
      const wanted = splitEntities(onlyMatch[1])
      const built: SidebarItem[] = []
      let ok = wanted.length > 0
      for (const w of wanted) {
        const existingIdx = findExistingIndex(next, w)
        if (existingIdx >= 0) {
          const item = { ...next[existingIdx], hidden: undefined }
          delete item.hidden
          if (!built.some((b) => b.id === item.id)) built.push(item)
        } else {
          const created = resolveNewItem(w, built, workspace)
          if (created) built.push(created)
          else ok = false
        }
      }
      if (ok && built.length > 0 && built.length <= MAX_SIDEBAR_ITEMS) {
        next = built
        actions.push(`Set sidebar to ${built.map((b) => b.label).join(", ")}`)
        matchedClauses++
        continue
      }
    }

    // 2. "rename X to Y" / "call X Y"
    const renameMatch = /^(?:rename|relabel)\s+(.+?)\s+to\s+(.+)$/i.exec(clause)
    if (renameMatch) {
      const idx = findExistingIndex(next, renameMatch[1])
      const newLabel = renameMatch[2].trim().replace(/^['"`]|['"`]$/g, "").slice(0, MAX_SIDEBAR_LABEL)
      if (idx >= 0 && newLabel) {
        const prev = next[idx].label
        next[idx] = { ...next[idx], label: newLabel }
        actions.push(`Renamed ${prev} to ${newLabel}`)
        matchedClauses++
        continue
      }
    }

    // 3. "swap X and Y"
    const swapMatch = /^swap\s+(.+?)\s+(?:and|with)\s+(.+)$/i.exec(clause)
    if (swapMatch) {
      const a = findExistingIndex(next, swapMatch[1])
      const b = findExistingIndex(next, swapMatch[2])
      if (a >= 0 && b >= 0 && a !== b) {
        const tmp = next[a]
        next[a] = next[b]
        next[b] = tmp
        actions.push(`Swapped ${next[b].label} and ${next[a].label}`)
        matchedClauses++
        continue
      }
    }

    // 4. "move X to top/bottom/first/last" or "move X before/after Y"
    const movePosMatch = /^(?:move|put)\s+(.+?)\s+(?:to\s+(?:the\s+)?|at\s+(?:the\s+)?)(top|first|start|beginning|bottom|last|end)$/i.exec(clause)
    if (movePosMatch) {
      const idx = findExistingIndex(next, movePosMatch[1])
      const pos = movePosMatch[2].toLowerCase()
      const toTop = pos === "top" || pos === "first" || pos === "start" || pos === "beginning"
      if (idx >= 0) {
        const [item] = next.splice(idx, 1)
        if (toTop) next.unshift(item)
        else next.push(item)
        actions.push(`Moved ${item.label} to the ${toTop ? "top" : "bottom"}`)
        matchedClauses++
        continue
      }
    }

    const moveRelMatch = /^(?:move|put)\s+(.+?)\s+(before|after)\s+(.+)$/i.exec(clause)
    if (moveRelMatch) {
      const idx = findExistingIndex(next, moveRelMatch[1])
      const anchor = findExistingIndex(next, moveRelMatch[3])
      if (idx >= 0 && anchor >= 0 && idx !== anchor) {
        const [item] = next.splice(idx, 1)
        const targetIdx = findExistingIndex(next, moveRelMatch[3])
        const insertAt = moveRelMatch[2].toLowerCase() === "before" ? targetIdx : targetIdx + 1
        next.splice(insertAt, 0, item)
        actions.push(`Moved ${item.label} ${moveRelMatch[2].toLowerCase()} ${next[moveRelMatch[2].toLowerCase() === "before" ? insertAt + 1 : insertAt - 1].label}`)
        matchedClauses++
        continue
      }
    }

    // 5. "remove / delete / unpin X"
    const removeMatch = /^(?:remove|delete|drop|unpin)\s+(.+)$/i.exec(clause)
    if (removeMatch) {
      const targets = splitEntities(removeMatch[1])
      const removed: string[] = []
      let ok = targets.length > 0
      for (const t of targets) {
        const idx = findExistingIndex(next, t)
        if (idx >= 0 && next.filter((i) => !i.hidden).length > (next[idx].hidden ? 0 : 1)) {
          removed.push(next[idx].label)
          next.splice(idx, 1)
        } else {
          ok = false
        }
      }
      if (ok && removed.length) {
        actions.push(`Removed ${removed.join(", ")}`)
        matchedClauses++
        continue
      }
    }

    // 6. "hide / show X"
    const visMatch = /^(hide|show|unhide)\s+(.+)$/i.exec(clause)
    if (visMatch) {
      const hide = visMatch[1].toLowerCase() === "hide"
      const targets = splitEntities(visMatch[2])
      const touched: string[] = []
      let ok = targets.length > 0
      for (const t of targets) {
        const idx = findExistingIndex(next, t)
        if (idx >= 0) {
          if (hide && !next[idx].hidden && next.filter((i) => !i.hidden).length <= 1) {
            ok = false
            continue
          }
          if (hide) next[idx] = { ...next[idx], hidden: true }
          else {
            const copy = { ...next[idx] }
            delete copy.hidden
            next[idx] = copy
          }
          touched.push(next[idx].label)
        } else {
          ok = false
        }
      }
      if (ok && touched.length) {
        actions.push(`${hide ? "Hid" : "Showed"} ${touched.join(", ")}`)
        matchedClauses++
        continue
      }
    }

    // 7. "add / pin / include / put X [at the top | at the bottom | before Y | after Y]"
    const addMatch = /^(?:add|pin|include|put)\s+(.+?)(?:\s+(?:at\s+the\s+|to\s+the\s+|at\s+)?(top|first|bottom|last|end)|\s+(before|after)\s+(.+))?$/i.exec(clause)
    if (addMatch) {
      const entities = splitEntities(addMatch[1])
      const pos = addMatch[2]?.toLowerCase()
      const rel = addMatch[3]?.toLowerCase()
      const relTarget = addMatch[4]
      const added: string[] = []
      const toInsert: SidebarItem[] = []
      let ok = entities.length > 0

      for (const ent of entities) {
        const resolved = resolveNewItem(ent, [...next, ...toInsert], workspace)
        if (!resolved) {
          ok = false
          break
        }
        const existingIdx = next.findIndex((i) => sameSidebarTarget(i.target, resolved.target) || i.id === resolved.id)
        if (existingIdx >= 0) {
          // Unhide and optionally reposition
          const existing = { ...next[existingIdx] }
          delete existing.hidden
          if (pos || rel) {
            next.splice(existingIdx, 1)
            toInsert.push(existing)
          } else {
            next[existingIdx] = existing
          }
          added.push(existing.label)
        } else {
          const item: SidebarItem = {
            ...resolved,
            id: makeUniqueSidebarId(resolved.id, [...next, ...toInsert]),
          }
          toInsert.push(item)
          added.push(item.label)
        }
      }

      if (ok && added.length && next.length + toInsert.length <= MAX_SIDEBAR_ITEMS) {
        if (toInsert.length) {
          if (pos === "top" || pos === "first") {
            next = [...toInsert, ...next]
          } else if (rel && relTarget) {
            const anchorIdx = findExistingIndex(next, relTarget)
            if (anchorIdx >= 0) {
              const at = rel === "before" ? anchorIdx : anchorIdx + 1
              next.splice(at, 0, ...toInsert)
            } else {
              next = [...next, ...toInsert]
            }
          } else {
            next = [...next, ...toInsert]
          }
        }
        const where = pos === "top" || pos === "first" ? " at the top" : rel && relTarget ? ` ${rel} ${relTarget}` : ""
        actions.push(`Added ${added.join(" and ")}${where}`)
        matchedClauses++
        continue
      }
    }
  }

  const changed = serializeSidebarConfig(next) !== serializeSidebarConfig(current)
  if (matchedClauses === clauses.length && actions.length > 0) {
    return { items: next, summary: actions.join("; "), changed, confidence: "exact" }
  }
  if (matchedClauses > 0 && actions.length > 0) {
    return { items: next, summary: actions.join("; "), changed, confidence: "partial" }
  }
  return { items: cloneSidebarItems(current), summary: "", changed: false, confidence: "none" }
}
