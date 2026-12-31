// Plugins, in the contact card: every registered plugin with what it is (standard or local), whether its setup ran on
// this start, and whether system.plugins turns it on. Optional ones have a switch (restart to apply); required ones
// say so. Each opens to the settings it declares: the live control (the config registers plugin settings), or, for a
// declaration the config refused (a core path, a path another plugin owns, a bad declaration), the declaration, read-only. Rows from plugins.ts, so the logic is tested without a DOM.
import { useState } from "react"
import { ChevronRight } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Section } from "@/components/InfoModal"
import { change, type Config } from "@/components/settings/config"
import { Field } from "@/components/settings/Field"
import { nextPluginList, type PluginRow, pluginRows, pluginSettings, pluginSummary } from "@/components/settings/plugins"
import { cn } from "@/lib/utils"

function Declared({ path, d }: { path: string; d: { label: string; help: string; type: string; default: string; applies?: "restart" } }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 py-2" data-plugin-setting={path} data-declared>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 text-sm break-words">{d.label}</span>
        <span className="text-xs text-muted-foreground">declared, not live</span>
      </span>
      {d.help && <span className="text-xs text-pretty text-muted-foreground">{d.help}</span>}
      <span className="text-xs break-words text-muted-foreground">
        {[d.type, `default ${d.default}`, d.applies === "restart" && "applies after a restart"].filter(Boolean).join(" · ")}
      </span>
      <span className="font-mono text-[11px] break-all text-muted-foreground/80">{path}</span>
    </div>
  )
}

function Plugin({ c, p }: { c: Config; p: PluginRow }) {
  const [open, setOpen] = useState(false)
  const settings = open ? pluginSettings(c, p.name) : []
  const failed = p.status && !p.status.ok
  const state = failed ? "failed" : p.status?.ok ? (p.on ? "running" : "running until restart") : p.on ? "on" : "off"
  const flip = (on: boolean) => {
    const next = nextPluginList(c, p.name, on)
    if (next) void change({ "system.plugins": next })
  }
  return (
    <div className="flex min-w-0 flex-col py-2" data-plugin={p.name}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("min-w-0 text-sm font-medium break-words", !p.on && "text-muted-foreground")}>{p.label}</span>
            {p.required && <Badge variant="outline">required</Badge>}
          </span>
          <span className="text-xs text-muted-foreground">
            {[p.kind, p.version && `v${p.version}`].filter(Boolean).join(" · ") || "plugin"}
            {" · "}
            <span className={cn(failed ? "font-medium text-destructive" : "text-foreground")}>{state}</span>
          </span>
          {p.description && <span className="text-xs text-pretty text-muted-foreground">{p.description}</span>}
          {failed && p.status?.error && <span className="text-xs break-words text-destructive">{p.status.error}</span>}
          {(p.settings.length > 0 || p.doc) && (
            <span className="flex flex-wrap items-center gap-x-3 pt-0.5">
              {p.settings.length > 0 && (
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpen((o) => !o)}
                  className="flex items-center gap-1 text-xs text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
                  {p.settings.length === 1 ? "1 setting" : `${p.settings.length} settings`}
                </button>
              )}
              {p.doc && (
                <a href={p.doc} className="text-xs text-foreground underline underline-offset-4">
                  Its thread
                </a>
              )}
            </span>
          )}
        </div>
        {p.toggleable && <Switch checked={p.on} onCheckedChange={flip} aria-label={`Plugin ${p.label}`} />}
      </div>
      {open && (
        <div className="mt-1 flex min-w-0 flex-col divide-y border-l pl-3">
          {settings.map((s) => ("live" in s ? <Field key={s.path} s={s.live} /> : <Declared key={s.path} path={s.path} d={s.declared} />))}
        </div>
      )}
    </div>
  )
}

export function PluginsView({ c }: { c: Config }) {
  const rows = pluginRows(c)
  if (!rows.length) return <p className="text-sm text-muted-foreground">No plugins registered.</p>
  const standard = rows.filter((r) => r.kind !== "local")
  const local = rows.filter((r) => r.kind === "local")
  const groups: [string, PluginRow[]][] = local.length ? [["Standard", standard], ["Local", local]] : [["Registered", rows]]
  return (
    <div className="flex min-w-0 flex-col gap-5" data-plugins-view>
      <p className="text-xs text-muted-foreground">{pluginSummary(c)}. Switching a plugin on or off applies after a restart.</p>
      {groups
        .filter(([, list]) => list.length)
        .map(([label, list]) => (
          <Section key={label} label={label}>
            <div className="flex min-w-0 flex-col divide-y">
              {list.map((p) => (
                <Plugin key={p.name} c={c} p={p} />
              ))}
            </div>
          </Section>
        ))}
    </div>
  )
}
