// The registered plugins as the contact card shows them (PluginsView.tsx), worked out from GET /api/config: the
// manifests, how each one's setup went, whether system.plugins turns it on, and its declared settings. Pure, so it
// is tested without a DOM (plugins-view.test.ts).
import type { Config, PluginKind, PluginSettingDef, Setting } from "./config"

export type PluginRow = {
  name: string
  label: string
  kind?: PluginKind
  description?: string
  version?: string
  required: boolean
  // What system.plugins says (required plugins are always on).
  on: boolean
  // Only optional plugins that system.plugins can name get a switch; the rest are always on while registered.
  toggleable: boolean
  // How setup went on this start, when the server says.
  status?: { ok: boolean; error?: string }
  // `#artifact/<id>` when the documenting thread is a number.
  doc?: string
  settings: string[]
}

export type PluginSetting =
  | { path: string; live: Setting }
  | { path: string; declared: { label: string; help: string; type: string; default: string; applies?: "restart" } }

const pluginsSetting = (c: Config) => c.settings.find((s) => s.path === "system.plugins") as Extract<Setting, { type: "list" }> | undefined

// A numeric docThread (42 or "42") is a thread to jump to; a name is not linkable here.
export const docLink = (docThread: number | string | undefined): string | undefined => {
  const id = typeof docThread === "number" ? docThread : typeof docThread === "string" && /^\d+$/.test(docThread.trim()) ? Number(docThread) : NaN
  return Number.isInteger(id) && id > 0 ? `#artifact/${id}` : undefined
}

export const pluginRows = (c: Config): PluginRow[] => {
  const listed = pluginsSetting(c)
  const options = listed?.options ?? {}
  const act = new Map((c.activity?.plugins ?? []).map((p) => [p.id, p]))
  const status = new Map((c.pluginStatuses ?? []).map((s) => [s.name, s]))
  const toggleable = (name: string, required: boolean) => !required && !!listed && Object.hasOwn(options, name)
  if (c.plugins) {
    return c.plugins.map((m) => {
      const s = status.get(m.name)
      return {
        name: m.name,
        label: m.ui?.label || m.name,
        kind: m.kind ?? s?.kind,
        description: m.description ?? s?.description,
        version: m.version,
        required: m.required,
        on: m.required || (act.get(m.name)?.on ?? true),
        toggleable: toggleable(m.name, m.required),
        ...(s && { status: { ok: s.ok, ...(s.error && { error: s.error }) } }),
        doc: docLink(m.docThread),
        settings: [...new Set([...m.settings, ...Object.keys(c.pluginSchemas?.[m.name] ?? {})])],
      }
    })
  }
  return (c.activity?.plugins ?? []).map((p) => {
    const s = status.get(p.id)
    const required = !!p.required
    return {
      name: p.id,
      label: p.label || p.id,
      kind: p.kind ?? s?.kind,
      description: s?.description,
      required,
      on: required || p.on,
      toggleable: toggleable(p.id, required),
      ...(s && { status: { ok: s.ok, ...(s.error && { error: s.error }) } }),
      settings: Object.keys(c.pluginSchemas?.[p.id] ?? {}),
    }
  })
}

// The system.plugins list after turning one plugin on or off, kept to the names it accepts.
export const nextPluginList = (c: Config, name: string, on: boolean): string[] | undefined => {
  const listed = pluginsSetting(c)
  if (!listed || !Object.hasOwn(listed.options, name)) return undefined
  const cur = listed.value.filter((x) => Object.hasOwn(listed.options, x))
  return on ? Object.keys(listed.options).filter((k) => k === name || cur.includes(k)) : cur.filter((x) => x !== name)
}

const shown = (v: unknown): string => {
  if (v === undefined || v === null || v === "") return "Not set"
  if (typeof v === "boolean") return v ? "On" : "Off"
  if (Array.isArray(v)) return v.length ? v.join(", ") : "None"
  return typeof v === "object" ? JSON.stringify(v) : String(v)
}

// A plugin's declared settings: the live control when GET /api/config lists the path in settings (core settings and
// every plugin setting config.ts registered), otherwise the declaration only (nothing to POST: the config refused it).
export const pluginSettings = (c: Config, name: string): PluginSetting[] => {
  const declared: Record<string, PluginSettingDef> = c.pluginSchemas?.[name] ?? {}
  const fromManifest = c.plugins?.find((m) => m.name === name)?.settings ?? []
  const paths = [...new Set([...Object.keys(declared), ...fromManifest])]
  return paths.map((path): PluginSetting => {
    const live = c.settings.find((s) => s.path === path)
    if (live) return { path, live }
    const d = declared[path]
    return {
      path,
      declared: {
        label: d?.label || path,
        help: d?.help ?? "",
        type: d?.type ?? "unknown",
        default: shown(d?.type === "choice" && typeof d.default === "string" ? (d.options?.[d.default] ?? d.default) : d?.default),
        ...(d?.applies && { applies: d.applies }),
      },
    }
  })
}

// One line for the card: how many are registered, how many run (or are on, when no statuses came), how many failed.
export const pluginCounts = (c: Config): { registered: number; active: number; failed: number } => {
  const rows = pluginRows(c)
  const failed = rows.filter((r) => r.status && !r.status.ok).length
  const active = rows.filter((r) => (r.status ? r.status.ok : r.on)).length
  return { registered: rows.length, active, failed }
}

export const pluginSummary = (c: Config): string => {
  const { registered, active, failed } = pluginCounts(c)
  if (!registered) return "None registered"
  return [`${active}/${registered} active`, failed > 0 && `${failed} failed`].filter(Boolean).join(" · ")
}
