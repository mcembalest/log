// Global Activity Control: declarative room/thread muting (config.json generations + Undo), per-watcher overrides,
// Pi-Roam style plugin switches, and nightly routine control in one progressive hierarchical view.
import { useState } from "react"
import { ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Section } from "@/components/InfoModal"
import { type ActivityNode, change, clock, type Config, every, watch, when } from "@/components/settings/config"
import { nextPluginList, pluginRows, pluginSummary } from "@/components/settings/plugins"
import { cn } from "@/lib/utils"

declare const __FOCUS_ROOMS__: string[]

const toggleId = (list: number[], id: number, mute: boolean) =>
  mute ? [...new Set([...list, id])].sort((a, b) => a - b) : list.filter((x) => x !== id)

function NodeRow({
  node,
  depth,
  mutedRooms,
  mutedThreads,
}: {
  node: ActivityNode
  depth: number
  mutedRooms: number[]
  mutedThreads: number[]
}) {
  const [open, setOpen] = useState(depth === 0 && node.activeWatchers > 0 && node.kind !== "main")
  const expandable = node.children.length > 0 || node.watchers.length > 0
  const inherited = node.mutedBy !== null
  const active = !node.mutedSelf && !inherited

  const flip = (on: boolean) => {
    if (node.kind === "room") {
      void change({ "activity.mutedRooms": toggleId(mutedRooms, node.id, !on) })
    } else {
      void change({ "activity.mutedThreads": toggleId(mutedThreads, node.id, !on) })
    }
  }

  const meta = [
    inherited
      ? `muted by ${node.mutedByTitle}`
      : node.mutedSelf
        ? "muted"
        : node.totalWatchers
          ? `${node.activeWatchers}/${node.totalWatchers} on`
          : "no schedules",
    node.runs7d > 0 && `${node.runs7d}w / 7d`,
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <div className="flex flex-col">
      <div
        className={cn("flex min-h-9 items-center gap-2 py-1", depth > 0 && "border-l border-border/50")}
        style={{ paddingLeft: depth * 12 }}
      >
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground/70 transition-transform", open && "rotate-90")} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={cn("truncate text-sm", !active && "text-muted-foreground", node.kind === "room" && "font-medium")}>
                {node.title}
              </span>
              <span className="truncate text-xs text-muted-foreground">{meta}</span>
            </span>
          </button>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col pl-5">
            <span className={cn("truncate text-sm", !active && "text-muted-foreground", node.kind === "room" && "font-medium")}>
              {node.title}
            </span>
            <span className="truncate text-xs text-muted-foreground">{meta}</span>
          </span>
        )}
        <Switch
          checked={active}
          disabled={inherited}
          onCheckedChange={flip}
          aria-label={`${node.title} scheduled activity`}
        />
      </div>

      {open && (
        <div className="flex flex-col">
          {node.watchers.map((w) => (
            <label
              key={w.id}
              className="flex min-h-8 items-center gap-2 border-l border-border/40 py-1"
              style={{ paddingLeft: (depth + 1) * 12 + 8 }}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn("truncate text-xs font-mono", !w.effective && "text-muted-foreground")}>
                  {w.name}
                  <span className="ml-1.5 font-sans text-muted-foreground">({w.source})</span>
                </span>
                <span className="truncate text-[11px] text-muted-foreground">
                  {[
                    w.name !== "daily-round" && `every ${every(w.every)}`,
                    w.runs7d > 0 && `${w.runs7d} fires / 7d`,
                    w.capped ? `capped ${w.cap}/d` : w.last && `last ${when(w.last)}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <Switch
                checked={w.on}
                disabled={!active}
                onCheckedChange={(on) => watch(w.id, on)}
                aria-label={`${node.title} ${w.name}`}
              />
            </label>
          ))}
          {node.children.map((child) => (
            <NodeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              mutedRooms={mutedRooms}
              mutedThreads={mutedThreads}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function ActivityView({ c, go }: { c: Config; go: (page: string) => void }) {
  const act = c.activity
  if (!act) return <p className="text-sm text-muted-foreground">Activity tree unavailable.</p>

  const allRooms = act.tree.filter((n) => n.kind === "room")
  const logRoom = allRooms.find((n) => n.title.toLowerCase().includes("log"))
  const preferred = new Set((act.focusRooms ?? c.ui?.focusRooms ?? __FOCUS_ROOMS__).map(name => name.toLowerCase()))
  const keepFocus = new Set(allRooms.filter(r => preferred.size ? preferred.has(r.title.toLowerCase()) : r.runs7d > 0).map(r => r.id))
  const applyLogOnly = () => {
    const mute = allRooms.filter((r) => !logRoom || r.id !== logRoom.id).map((r) => r.id)
    void change({ "activity.mutedRooms": mute })
  }
  const applyFocus = () => {
    const mute = allRooms.filter((r) => !keepFocus.has(r.id)).map((r) => r.id)
    void change({ "activity.mutedRooms": mute })
  }
  const unmuteAll = () => void change({ "activity.mutedRooms": [], "activity.mutedThreads": [] })

  // Only names system.plugins accepts are switched here; the rest (required, or outside its options) say so instead.
  const togglePlugin = (id: string, on: boolean) => {
    const next = nextPluginList(c, id, on)
    if (next) void change({ "system.plugins": next })
  }
  const plugins = pluginRows(c)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          {act.activeWatchers} of {act.totalWatchers} scheduled watchers active · {act.runs7d} fires in 7d. Muting a folder pauses scheduled wakes inside it while keeping manual messages working.
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="outline" disabled={!keepFocus.size} onClick={applyFocus}>
            {preferred.size ? "Focus folders" : "Active in the last week"}
          </Button>
          <Button size="xs" variant="outline" disabled={!logRoom} onClick={applyLogOnly}>
            Log folder only
          </Button>
          {(act.mutedRooms.length > 0 || act.mutedThreads.length > 0) && (
            <Button size="xs" variant="ghost" onClick={unmuteAll}>
              Unmute all
            </Button>
          )}
        </div>
      </div>

      <Section label="Folders & scheduled wakes">
        <div className="flex flex-col divide-y divide-border/40">
          {act.tree.map((node) => (
            <NodeRow
              key={node.id}
              node={node}
              depth={0}
              mutedRooms={act.mutedRooms}
              mutedThreads={act.mutedThreads}
            />
          ))}
        </div>
      </Section>

      <Section label="Plugins" detail={<span className="normal-case">restart to apply</span>}>
        <div className="flex flex-col divide-y">
          {plugins.map((p) => (
            <label key={p.name} className="flex min-h-9 min-w-0 items-center justify-between gap-3 py-1">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm">{p.label}</span>
                {(p.required || p.kind === "local" || (p.status && !p.status.ok)) && (
                  <span className={cn("truncate text-xs", p.status && !p.status.ok ? "text-destructive" : "text-muted-foreground")}>
                    {[p.kind === "local" && "local", p.required && "required", p.status && !p.status.ok && "failed"].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
              {p.toggleable ? (
                <Switch checked={p.on} onCheckedChange={(on) => togglePlugin(p.name, on)} aria-label={`Plugin ${p.label}`} />
              ) : (
                <span className="shrink-0 text-xs text-muted-foreground">always on</span>
              )}
            </label>
          ))}
        </div>
        <button
          type="button"
          onClick={() => go("plugins")}
          className="flex min-h-9 w-full min-w-0 items-center gap-2 text-left text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <span className="min-w-0 flex-1 truncate">Every plugin and its settings</span>
          <span className="shrink-0 text-xs text-muted-foreground">{pluginSummary(c)}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
        </button>
      </Section>

      <Section label="Nightly routine">
        <div className="flex min-h-9 items-center justify-between gap-3 py-1">
          <button type="button" onClick={() => go("nightly")} className="flex min-w-0 flex-1 flex-col text-left">
            <span className="text-sm">Run every night</span>
            <span className="text-xs text-muted-foreground">
              {act.nightly.on ? `${clock(act.nightly.time)} · ${act.nightly.model}:${act.nightly.account} · ${act.nightly.jobs.length} jobs` : "Paused"}
            </span>
          </button>
          <Switch checked={act.nightly.on} onCheckedChange={(on) => void change({ "nightly.on": on })} aria-label="Nightly routine" />
        </div>
      </Section>
    </div>
  )
}
