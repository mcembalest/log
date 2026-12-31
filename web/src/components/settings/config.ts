// The one config (server/config.ts) as the contact card sees it: GET /api/config, and every change through POST. The
// server says when it changed elsewhere (App's stream: {type: "config"}), and every open view follows.
import { useEffect, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { visualChanged } from "@/lib/visual"
import { sidebarChanged } from "@/lib/sidebar"

type Common = { path: string; group: string; label: string; help: string; pick?: string; applies?: "restart"; waiting?: boolean; last?: { n: number; at: number; by: string }; plugin?: string }
export type Setting = Common &
  (
    | { type: "switch"; value: boolean; default: boolean }
    | { type: "choice"; value: string; default: string; options: Record<string, string> }
    | { type: "time"; value: string; default: string }
    | { type: "number"; value: number; default: number; min: number; max: number; step?: number; unit?: string }
    | { type: "text"; value: string; default: string }
    | { type: "list"; value: string[]; default: string[]; options: Record<string, string>; ordered?: boolean }
    | { type: "ids"; value: number[]; default: number[] }
  )
export type Change = { path: string; from: unknown; to: unknown }
export type Generation = { n: number; at: number; by: string; why?: string; changes: Change[] }
export type Watcher = { id: number; thread: number; title?: string; name: string; source: string; every: number; cap: number; on: boolean; capped: boolean; last: number | null }
export type ActivityWatcher = { id: number; thread: number; name: string; source: string; every: number; cap: number; on: boolean; effective: boolean; capped: boolean; last: number | null; runs7d: number }
export type ActivityNode = {
  id: number
  title: string
  kind: "main" | "room" | "artifact"
  parent: number | null
  mutedSelf: boolean
  mutedBy: number | null
  mutedByTitle: string | null
  watchers: ActivityWatcher[]
  activeWatchers: number
  totalWatchers: number
  runs7d: number
  children: ActivityNode[]
}
export type PluginKind = "standard" | "local"
// One plugin in the activity snapshot; kind and required come with a registered manifest (server/activity.ts).
export type ActivityPlugin = { id: string; label: string; on: boolean; kind?: PluginKind; required?: boolean }
// A registered plugin's public metadata (server/plugins.ts PluginManifest): no handlers, no secrets.
export type PluginManifest = {
  name: string
  required: boolean
  kind?: PluginKind
  description?: string
  version?: string
  ui?: { sidebarId?: string; label?: string; hash?: string }
  docThread?: number | string
  settings: string[]
}
// How a plugin's setup went on this start (server/plugins.ts PluginStatus).
export type PluginStatus = { name: string; ok: boolean; error?: string; extensions: string[]; kind?: PluginKind; description?: string }
// A setting a plugin declares in its configSchema: the same shape as the core schema, as plain JSON (a text
// setting's match arrives as its source string).
export type PluginSettingDef = {
  group?: string
  type: Setting["type"]
  label: string
  help: string
  default: unknown
  applies?: "restart"
  options?: Record<string, string>
  min?: number
  max?: number
  step?: number
  unit?: string
}
export type ActivitySnapshot = {
  mutedRooms: number[]
  mutedThreads: number[]
  focusRooms?: string[]
  activeWatchers: number
  totalWatchers: number
  runs7d: number
  plugins: ActivityPlugin[]
  nightly: { on: boolean; time: string; model: string; account: string; jobs: string[] }
  tree: ActivityNode[]
}
export type PickOption = { id: string; label: string; set: Record<string, unknown>; plan?: string; account?: "ap" | "personal"; quota?: string; who?: string; email?: string; how?: string; warning?: string; ready?: boolean }
export type Pick = { label: string; current: string; options: PickOption[]; unlisted?: string; instead?: { label: string; model: string } }
export type Config = {
  file?: string
  declarative?: Record<string, unknown>
  ui?: { focusRooms: string[] }
  groups: { id: string; label: string; help: string }[]
  settings: Setting[]
  generations: Generation[]
  watchers: Watcher[]
  activity?: ActivitySnapshot
  picks: { threads: Pick; workers: Pick; nightly: Pick }
  plugins?: PluginManifest[]
  pluginSchemas?: Record<string, Record<string, PluginSettingDef>>
  pluginStatuses?: PluginStatus[]
}

let config: Config | undefined
const subs = new Set<() => void>()
const put = (c: Config) => {
  config = c
  subs.forEach((f) => f())
  visualChanged()
  sidebarChanged()
}
export const refreshConfig = () =>
  fetch("/api/config")
    .then((r) => (r.ok ? r.json() : undefined))
    .then((c) => { if (c) put(c); return !!c }, () => false)
// The stream said something changed: refetch, and always refresh visual tokens and sidebar for open views.
export const configChanged = () => {
  visualChanged()
  sidebarChanged()
  if (subs.size) void refreshConfig()
}

const post = async (url: string, body: object): Promise<boolean> => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined)
  const d = await r?.json().catch(() => undefined)
  if (r?.ok) put(d)
  else toast.error(d?.error ?? "Not changed: Log didn't answer")
  return !!r?.ok
}
const undo = (n: number) => void post("/api/config", { to: n })
// A change, with its way back. A setting put to null goes back to its default.
export const change = async (set: Record<string, unknown>) => {
  const before = config?.generations[0]
  if (!(await post("/api/config", { set })) || !before || config?.generations[0]?.n === before.n) return
  toast(describe(config!.generations[0].changes, config!), { action: { label: "Undo", onClick: () => undo(before.n) } })
}
// Replace the entire declarative config atomically (omitted keys reset to defaults), with Undo.
export const replaceConfig = async (replace: Record<string, unknown>, why?: string): Promise<boolean> => {
  const before = config?.generations[0]
  if (!(await post("/api/config", { replace, ...(why && { why }) }))) return false
  if (before && config?.generations[0]?.n !== before.n) {
    toast(describe(config!.generations[0].changes, config!) || "Config updated", { action: { label: "Undo", onClick: () => undo(before.n) } })
  }
  return true
}
export const goBackTo = undo
export const watch = (id: number, on: boolean) => void post("/api/watchers", { id, on })

export function useConfig(): Config | undefined {
  useEffect(() => void refreshConfig(), [])
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => config,
  )
}

// ---- In words ----

export const isDefault = (s: Setting) => JSON.stringify(s.value) === JSON.stringify(s.default)
export const clock = (t: string) => {
  const [h, m] = t.split(":").map(Number)
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
}
export const show = (s: Setting, v: unknown = s.value): string => {
  switch (s.type) {
    case "switch":
      return v ? "On" : "Off"
    case "choice":
      return s.options[String(v)] ?? String(v)
    case "time":
      return clock(String(v))
    case "number":
      return s.unit === "dollars" ? `$${Number(v).toLocaleString()}` : `${Number(v).toLocaleString()}${s.unit ? ` ${s.unit}` : ""}`
    case "text":
      return String(v) || "Not set"
    case "list": {
      const l = v as string[]
      if (s.ordered) return l.map((x) => s.options[x] ?? x).join(", then ") || "None"
      return l.length === Object.keys(s.options).length ? "All" : l.map((x) => s.options[x] ?? x).join(", ") || "None"
    }
    case "ids": {
      const l = (v as number[]) ?? []
      return l.length ? `${l.length} muted` : "None"
    }
  }
}
export const describe = (changes: Change[], c: Config): string =>
  changes
    .map((x) => {
      const s = c.settings.find((y) => y.path === x.path)
      const group = c.groups.find((g) => g.id === s?.group)?.label
      return s ? `${group}: ${s.label.toLowerCase()} ${show(s, x.to)}` : x.path
    })
    .join("; ")
const DAY = 86_400_000
export const when = (at: number) => {
  const d = new Date(at)
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  return Date.now() - at < DAY && d.getDate() === new Date().getDate() ? time : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`
}
export const every = (ms: number) => (ms >= DAY ? (ms === DAY ? "daily" : `every ${ms / DAY} days`) : ms >= 3_600_000 ? `every ${ms / 3_600_000} h` : `every ${Math.round(ms / 60_000)} min`)
