// The contact card's inside: a view of Log's one config (server/config.ts). Three depths, one tap apart: what the user
// changes often; every group with what it is set to; one group's settings, each opening to its own detail. Beside the
// config it reaches the rest of what decides how Log behaves: threads' watchers, this device's own switches, the
// secrets' names, the background services, and every change ever made, each with its way back.
import { type ReactNode, useEffect, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "sonner"
import type { Step } from "@/components/ChatChrome"
import { Section } from "@/components/InfoModal"
import { Notifications } from "@/components/Notifications"
import { type Config, describe, every, goBackTo, isDefault, replaceConfig, type Setting, show, useConfig, watch, type Watcher, when } from "@/components/settings/config"
import { ActivityView } from "@/components/settings/ActivityView"
import { Field } from "@/components/settings/Field"
import { ModelPick, usePlans } from "@/components/settings/ModelPick"
import { pluginSummary } from "@/components/settings/plugins"
import { PluginsView } from "@/components/settings/PluginsView"
import { Restart, ServerRow } from "@/components/settings/ServerPart"
import { useMobile } from "@/lib/mobile"
import { openModal } from "@/lib/modals"
import { cn } from "@/lib/utils"
import { useView } from "@/lib/view"

type Props = { connected: boolean; busy: boolean; step?: Step; short?: boolean; inSystem?: boolean }
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

function Row({ label, value, onClick }: { label: string; value?: ReactNode; onClick: () => void }) {
  const mobile = useMobile()
  return (
    <button
      onClick={onClick}
      className={cn("flex w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50", mobile ? "min-h-12 py-1.5" : "min-h-9 py-1.5")}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm">{label}</span>
        {value && <span className="truncate text-xs text-muted-foreground">{value}</span>}
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
    </button>
  )
}

function Head({ title, help, back }: { title: string; help?: string; back: () => void }) {
  return (
    <div className="flex items-start gap-1">
      <Button variant="ghost" size="icon" className="-ml-2 shrink-0 rounded-full text-muted-foreground" aria-label="Back" onClick={back}>
        <ChevronLeft className="size-5" />
      </Button>
      <div className="min-w-0 pt-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {help && <p className="text-xs text-pretty text-muted-foreground">{help}</p>}
      </div>
    </div>
  )
}

// What a group is set to, in one line: the model and account first, then what isn't at its default.
const summary = (c: Config, group: string): string => {
  const mine = c.settings.filter((s) => s.group === group)
  const pick = c.picks[group as keyof Config["picks"]], cur = pick?.options.find((o) => o.id === pick.current)
  const main = mine.find((s) => s.type === "switch" && s.path.endsWith(".on")) ?? mine.find((s) => s.path === "nightly.time")
  const own = [cur && [cur.label, cur.who].filter(Boolean).join(" · "), main && main.value === false && "Off", group === "nightly" && main?.value !== false && show(mine.find((s) => s.path === "nightly.time")!)]
  const changed = mine.filter((s) => !s.pick && !isDefault(s) && s.path !== "nightly.time" && s !== main).length
  const line = [...own, changed > 0 && (mine.every((s) => s.type === "text") ? `${changed} set` : `${changed} changed`)].filter(Boolean).join(" · ")
  if (line) return line
  const first = mine.find((s) => !s.pick)!
  return first.type === "text" ? "Not set" : `${first.label}: ${show(first).toLowerCase()}`
}

function Group({ c, id }: { c: Config; id: string }) {
  const plans = usePlans()
  const pick = c.picks[id as keyof Config["picks"]]
  return (
    <div className="flex flex-col">
      {pick && (
        <div className="pb-2">
          <ModelPick row={{ ...pick, label: "Model and account" }} plans={plans} />
        </div>
      )}
      <div className="flex flex-col divide-y">
        {c.settings
          .filter((s) => s.group === id && !s.pick)
          .map((s) => (
            <Field key={s.path} s={s} />
          ))}
      </div>
    </div>
  )
}

// What threads watch or wake themselves for. Theirs, not the config's, but the user can stop any of them here.
function Watchers({ c }: { c: Config }) {
  const round = (w: Watcher) => w.name === "daily-round"
  const kinds: [string, Watcher[]][] = [
    ["Something specific", c.watchers.filter((w) => !round(w))],
    ["A round each day", c.watchers.filter(round)],
  ]
  return (
    <div className="flex flex-col gap-4">
      {kinds.map(([kind, list]) => (
        <Section key={kind} label={kind}>
          <div className="flex flex-col divide-y">
            {list.map((w) => (
              <label key={w.id} className="flex min-h-10 items-center gap-3 py-1.5">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">{w.title ?? `Thread ${w.thread}`}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {[!round(w) && w.name, !round(w) && `checks ${every(w.every)}`, w.capped ? `stopped at its ${w.cap} a day` : w.last && w.every >= 3_600_000 && `looked ${when(w.last)}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Switch checked={w.on} onCheckedChange={(on) => watch(w.id, on)} aria-label={`${w.title ?? w.thread}: ${w.name}`} />
              </label>
            ))}
          </div>
        </Section>
      ))}
    </div>
  )
}

function History({ c }: { c: Config }) {
  return (
    <ol className="flex flex-col divide-y">
      {c.generations.map((g, i) => {
        const before = c.generations[i + 1]
        return (
          <li key={g.n} className="flex flex-col gap-0.5 py-2">
            <span className="text-sm text-pretty">{g.why && !before ? "Where the config began" : describe(g.changes, c)}</span>
            <span className="flex items-center gap-3 text-xs text-muted-foreground">
              {when(g.at)}, {g.by}
              {i > 0 && (
                <Button variant="link" className="ml-auto h-auto p-0 text-xs" onClick={() => goBackTo(g.n)}>
                  Go back to this
                </Button>
              )}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function Toggle({ label, help, on, set }: { label: string; help: string; on: boolean; set: (on: boolean) => void }) {
  return (
    <label className="flex min-h-10 items-center gap-3 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm">{label}</span>
        <span className="text-xs text-pretty text-muted-foreground">{help}</span>
      </span>
      <Switch checked={on} onCheckedChange={set} aria-label={label} />
    </label>
  )
}
function Screen() {
  const [thinking, setThinking] = useView<boolean>("thinking", true)
  const [raw, setRaw] = useView<boolean>("raw", false)
  return (
    <div className="flex flex-col divide-y">
      <Toggle label="Show thinking" help="What a model thinks, above its answers." on={thinking} set={setThinking} />
      <Toggle label="Raw messages" help="The main chat exactly as it is stored." on={raw} set={setRaw} />
      <div className="py-3">
        <Notifications />
      </div>
    </div>
  )
}

type Service = { name: string; state: string; interval?: number; health?: { ok?: boolean }; keepAlive?: boolean; lastExit?: number }
function Services() {
  const [list, setList] = useState<Service[]>()
  useEffect(() => {
    fetch("/api/services")
      .then((r) => r.json())
      .then((d) => setList(d.services))
      .catch(() => setList([]))
  }, [])
  if (!list) return <Skeleton className="h-24 rounded-lg" />
  return (
    <div className="flex flex-col divide-y">
      {list.map((s) => {
        const up = s.state === "running" || !!s.interval
        const bad = !up || s.health?.ok === false
        return (
          <div key={s.name} className="flex min-h-9 items-center gap-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            <span className={cn("text-xs", bad ? "text-destructive" : "text-muted-foreground")}>{!up ? "stopped" : s.health?.ok === false ? "not answering" : s.interval ? "runs on a timer" : "running"}</span>
          </div>
        )
      })}
    </div>
  )
}

function ConfigFile({ c }: { c: Config }) {
  const current = JSON.stringify(c.declarative ?? {}, null, 2)
  const [draft, setDraft] = useState(current)
  const [busy, setBusy] = useState(false)
  useEffect(() => setDraft(current), [current])
  const dirty = draft.trim() !== current.trim()
  const apply = async () => {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(draft)
    } catch {
      toast.error("Invalid JSON")
      return
    }
    setBusy(true)
    try {
      await replaceConfig(parsed, "edited in contact card")
    } finally {
      setBusy(false)
    }
  }
  const copy = () => navigator.clipboard.writeText(current).then(() => toast("Copied config.json"))
  return (
    <div className="flex flex-col gap-3">
      {c.file && <p className="truncate font-mono text-xs text-muted-foreground">{c.file}</p>}
      <Textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        spellCheck={false}
        rows={12}
        aria-label="Declarative config JSON"
        className="font-mono text-xs leading-relaxed"
      />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!dirty || busy} onClick={apply}>
          Apply
        </Button>
        {dirty && (
          <Button size="sm" variant="ghost" onClick={() => setDraft(current)}>
            Reset
          </Button>
        )}
        <Button size="sm" variant="outline" className="ml-auto" onClick={copy}>
          Copy JSON
        </Button>
      </div>
    </div>
  )
}

function All({ c, go }: { c: Config; go: (page: string) => void }) {
  const [find, setFind] = useState("")
  const words = find.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = (s: Setting) => words.every((w) => `${s.label} ${s.help} ${s.path} ${c.groups.find((g) => g.id === s.group)?.label}`.toLowerCase().includes(w))
  const on = c.watchers.filter((w) => w.on).length
  return (
    <div className="flex flex-col gap-3">
      <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a setting" aria-label="Find a setting" type="search" />
      {words.length ? (
        <div className="flex flex-col divide-y">
          {c.settings.filter(hits).map((s) => (s.pick ? <Row key={s.path} label={`${c.groups.find((g) => g.id === s.group)?.label}: ${s.label.toLowerCase()}`} value={show(s)} onClick={() => go(s.group)} /> : <Field key={s.path} s={s} />))}
          {!c.settings.some(hits) && <p className="py-3 text-sm text-muted-foreground">No setting matches.</p>}
        </div>
      ) : (
        <div className="-mx-2 flex flex-col">
          {c.groups.map((g) => (
            <Row key={g.id} label={g.label} value={summary(c, g.id)} onClick={() => go(g.id)} />
          ))}
          <Row label="Global activity" value={c.activity ? `${c.activity.activeWatchers}/${c.activity.totalWatchers} active · ${c.activity.mutedRooms.length} muted` : `${on} on, ${c.watchers.length - on} paused`} onClick={() => go("activity")} />
          <Row label="Plugins" value={pluginSummary(c)} onClick={() => go("plugins")} />
          <Row label="This screen" value="Thinking, notifications" onClick={() => go("screen")} />
          <Row label="Secrets" value="Keys Log may use, by name" onClick={() => openModal({ kind: "secrets" })} />
          <Row label="Background services" value="What keeps running on the mini" onClick={() => go("services")} />
          <Row label="Config file" value={c.file ? c.file.replace(/^\/Users\/[^/]+/, "~") : "config.json"} onClick={() => go("file")} />
        </div>
      )}
    </div>
  )
}

const PAGES: Record<string, { label: string; help?: string }> = {
  all: { label: "All settings" },
  activity: { label: "Global activity", help: "Folder and thread schedules, plugins, and nightly routine — all versioned in config.json." },
  plugins: { label: "Plugins", help: "What each registered plugin is, whether it runs, and the settings it declares." },
  history: { label: "Changes", help: "Each one kept. Going back adds a new one, so nothing is lost." },
  watchers: { label: "What threads watch", help: "Each belongs to its thread; off, that thread isn't woken for it." },
  screen: { label: "This screen" },
  services: { label: "Background services" },
  file: { label: "Config file", help: "Declarative overrides (omitted keys use defaults). Applying creates one new generation." },
}

export function CardBody({ connected, busy, step, short, inSystem }: Props) {
  const c = useConfig()
  const plans = usePlans()
  const [trail, setTrail] = useState<string[]>([])
  const page = trail.at(-1)
  if (page && c) {
    const g = PAGES[page] ?? c.groups.find((x) => x.id === page)
    return (
      <div className="flex min-w-0 flex-col gap-3" data-settings-page={page}>
        <Head title={g.label} help={g.help} back={() => setTrail((t) => t.slice(0, -1))} />
        {page === "all" ? (
          <All c={c} go={(p) => setTrail((t) => [...t, p])} />
        ) : page === "activity" ? (
          <ActivityView c={c} go={(p) => setTrail((t) => [...t, p])} />
        ) : page === "plugins" ? (
          <PluginsView c={c} />
        ) : page === "history" ? (
          <History c={c} />
        ) : page === "watchers" ? (
          <Watchers c={c} />
        ) : page === "screen" ? (
          <Screen />
        ) : page === "services" ? (
          <Services />
        ) : page === "file" ? (
          <ConfigFile c={c} />
        ) : (
          <Group c={c} id={page} />
        )}
      </div>
    )
  }
  const changed = c?.settings.filter((s) => !isDefault(s)).length ?? 0
  const waiting = c?.settings.some((s) => s.waiting)
  const last = c?.generations[0]
  return (
    // Short and wide (a phone on its side): two columns. Only with room for both, since large text zoom also makes the
    // view short.
    <div className={cn("flex flex-col gap-5", short && "min-[560px]:grid min-[560px]:grid-cols-2 min-[560px]:items-start min-[560px]:gap-x-8")}>
      <Section label="Runs on">
        {c ? (
          <div className="flex min-w-0 flex-col gap-2">
            <ModelPick row={c.picks.threads} plans={plans} />
            <ModelPick row={c.picks.workers} plans={plans} />
            <ModelPick row={c.picks.nightly} plans={plans} />
          </div>
        ) : (
          <Skeleton className="h-44 rounded-lg" />
        )}
      </Section>
      <Section label="Notifications">
        <Notifications />
      </Section>
      {c && (
        <div className="-mx-2 flex flex-col">
          <Row
            label="Global activity"
            value={
              c.activity
                ? `${c.activity.activeWatchers} active · ${c.activity.mutedRooms.length} folders muted`
                : `${c.watchers.filter((w) => w.on).length} watchers on`
            }
            onClick={() => setTrail(["activity"])}
          />
          <Row label="Plugins" value={pluginSummary(c)} onClick={() => setTrail(["plugins"])} />
          <Row label="All settings" value={changed ? `${plural(changed, "setting")} changed from the default` : "All at their defaults"} onClick={() => setTrail(["all"])} />
          <Row label="Changes" value={last && `${when(last.at)}, ${last.by}`} onClick={() => setTrail(["history"])} />
        </div>
      )}
      <Section label="Server" detail={<span className="normal-case">{connected ? (busy ? "working" : "idle") : "down"}</span>}>
        <ServerRow busy={busy} step={step} />
        {waiting && <p className="text-xs text-amber-700 dark:text-amber-400">A changed setting starts after a restart.</p>}
        <Restart connected={connected} step={step} />
      </Section>
      {!inSystem && (
        <div className="-mx-2 border-t pt-2">
          <Row
            label="Open System"
            value="Full settings, Memory & Context, Workers, Design Kit"
            onClick={() => openModal({ kind: "system" })}
          />
        </div>
      )}
    </div>
  )
}
