// In-place Timewire details for a device, an account or Log web, the bar that names whatever filter is on, and the strip
// of every device and account under the canvas. Paths read as in Organigram: Devices -> Log web / Accounts -> Log.
import { ArrowLeftRight, ArrowUpRight, X } from "lucide-react"
import {
  formatIsoDay,
  groupHueRgb,
  nodeRole,
  rawCountAt,
  sharesOf,
  type CableGeometry,
  type DayBond,
  type PlacedFiber,
  type SourceNode,
  type SourceTopology,
} from "@/components/explorer/timewire-model"
import { cn } from "@/lib/utils"

const STATUS_TEXT = { gateway: "built-in gateway", active: "connected", host: "serves the models", unconnected: "not connected", past: "no longer connected" } as const
const KIND_TEXT = { web: "Log web", account: "Account", device: "Device" } as const
const nodeColor = (n: SourceNode) => (n.kind === "device" ? "var(--mesh-scope)" : "var(--mesh-accent)")
const ACTIVE = "border-foreground/50 bg-muted/70 ring-1 ring-foreground/25 text-foreground"

export type FilterItem = { kind: string; label: string }

/** Names every filter that is on, right above the canvas, with one button that clears them all. */
export function TimewireFilterBar({ items, onClear }: { items: FilterItem[]; onClear: () => void }) {
  if (!items.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1 text-meta" data-timewire-filter-bar>
      <span className="text-muted-foreground">Showing</span>
      {items.map((it) => (
        <span key={`${it.kind}:${it.label}`} className="inline-flex max-w-[260px] items-center gap-1 rounded border border-border/80 bg-background px-1.5 py-0.5">
          <span className="shrink-0 text-muted-foreground">{it.kind}:</span>
          <span className="truncate font-medium text-foreground">{it.label}</span>
        </span>
      ))}
      <button
        type="button"
        onClick={onClear}
        data-timewire-clear
        className="ml-auto inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-border bg-background px-2 font-medium text-foreground hover:bg-muted"
        title="Clear every filter (Esc)"
      >
        <X className="size-3" />
        <span>Clear</span>
      </button>
    </div>
  )
}

/** Each thread a node wrote to, most first: over the whole history, and on one day. */
function rankThreads(node: SourceNode, day: number | null): Array<{ id: number; count: number }> {
  const out = new Map<number, number>()
  for (const [d, list] of node.byDay) {
    if (day != null && d !== day) continue
    for (const { to, count } of list) out.set(to, (out.get(to) ?? 0) + count)
  }
  return [...out].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id - b.id)
}

export function TimewireSourceDrilldown({
  node,
  topo,
  geom,
  days,
  activeDay,
  isDark,
  onSelectNode,
  onJumpDay,
  onSelectThread,
  onOpenThread,
  onClose,
}: {
  node: SourceNode
  topo: SourceTopology
  geom: CableGeometry
  days: string[]
  activeDay: number
  isDark: boolean
  onSelectNode: (key: string) => void
  onJumpDay: (day: number) => void
  onSelectThread: (id: number) => void
  onOpenThread: (id: number) => void
  onClose: () => void
}) {
  const hops =
    node.kind === "device"
      ? topo.deviceLinks.filter((l) => l.from === node.key).map((l) => topo.byKey.get(l.to))
      : topo.deviceLinks.filter((l) => l.to === node.key).map((l) => topo.byKey.get(l.from))
  const hopNodes = hops.filter((n): n is SourceNode => !!n)
  const host = topo.hostLinks.some((h) => h.from === node.key)
  const D = Math.max(1, days.length)
  const width = Math.max(D * 8, 120)
  const stepW = width / D
  const max = Math.max(1, ...node.counts)
  const peak = node.total ? node.counts.indexOf(Math.max(...node.counts)) : null
  const overall = rankThreads(node, null)
  const today = rankThreads(node, activeDay)
  const dayLabel = formatIsoDay(days[activeDay])
  const titleOf = (id: number) => geom.fiberById.get(id)?.thread.title ?? `#${id}`
  const colorOf = (id: number) => {
    const f = geom.fiberById.get(id)
    const g = f ? geom.groups[f.groupIndex] : undefined
    const rgb = groupHueRgb(g ?? { id: 0, title: "", kind: "other", hue: 0, threadCount: 0 }, isDark)
    return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`
  }

  const threadList = (rows: Array<{ id: number; count: number }>, empty: string) =>
    rows.length === 0 ? (
      <p className="text-meta text-muted-foreground">{empty}</p>
    ) : (
      <div className="flex max-h-36 flex-col gap-0.5 overflow-y-auto pr-0.5">
        {rows.slice(0, 12).map((r) => (
          <div key={r.id} className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-muted/60">
            <button
              type="button"
              onClick={() => onSelectThread(r.id)}
              disabled={!geom.fiberById.has(r.id)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-foreground/90 disabled:cursor-default"
              title={`Show ${titleOf(r.id)} here`}
            >
              <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: colorOf(r.id) }} />
              <span className="truncate">{titleOf(r.id)}</span>
            </button>
            <span className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">{r.count}</span>
            <button
              type="button"
              onClick={() => onOpenThread(r.id)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-meta text-muted-foreground hover:bg-muted hover:text-foreground"
              title={`Leave Topos and open ${titleOf(r.id)}`}
            >
              <span>Open thread</span>
              <ArrowUpRight className="size-3" />
            </button>
          </div>
        ))}
      </div>
    )

  return (
    <section className="rounded-lg border border-border/80 bg-muted/20 px-3 py-2.5 text-xs" data-timewire-source-drilldown aria-label={`Activity for ${node.label}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: nodeColor(node) }} />
          <span className="truncate font-medium text-foreground">{node.label}</span>
          <span className="shrink-0 text-meta text-muted-foreground">
            {node.kind === "web" ? "Built-in gateway" : KIND_TEXT[node.kind]} · {node.kind === "web" ? nodeRole(node, topo) : STATUS_TEXT[node.status]}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="flex size-6 cursor-pointer items-center justify-center rounded border border-border text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-meta" data-timewire-source-hops>
        <span className="text-muted-foreground">{node.kind === "device" ? "Routes through" : "Connected devices"}</span>
        {hopNodes.length === 0 ? (
          <span className="text-muted-foreground">none</span>
        ) : (
          hopNodes.map((n) => (
            <button
              key={n.key}
              type="button"
              onClick={() => onSelectNode(n.key)}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-foreground hover:bg-muted"
            >
              <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: nodeColor(n) }} />
              <span>{n.label}</span>
            </button>
          ))
        )}
        <span className="text-muted-foreground">{node.kind === "device" ? "then into Log" : host ? "· also serves Main" : "→ Log"}</span>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-meta text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
          <span>
            <strong className="font-medium text-foreground">{node.total.toLocaleString("en-US")}</strong> messages
          </span>
          <span>
            <strong className="font-medium text-foreground">{rawCountAt(node, activeDay)}</strong> on {dayLabel}
          </span>
          <span>
            <strong className="font-medium text-foreground">{node.threads.size}</strong> threads
          </span>
        </div>
        {peak != null && (
          <button
            type="button"
            onClick={() => onJumpDay(peak)}
            className="cursor-pointer rounded border border-border/80 px-1.5 py-0.5 text-meta text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Peak: {formatIsoDay(days[peak])}
          </button>
        )}
      </div>

      {/* Messages each day; click a day to go there. */}
      <svg
        viewBox={`0 0 ${width} 40`}
        preserveAspectRatio="none"
        className="mt-1.5 h-10 w-full cursor-pointer rounded border border-border/50 bg-background/60"
        role="img"
        aria-label={`Messages from ${node.label} each day; click a day to jump`}
        data-timewire-source-chart
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          onJumpDay(Math.floor(Math.max(0, Math.min(0.999, (e.clientX - rect.left) / Math.max(1, rect.width))) * D))
        }}
      >
        <line x1={0} y1={38} x2={width} y2={38} stroke="currentColor" strokeOpacity={0.18} strokeWidth={0.8} />
        {node.counts.map((n, i) => {
          if (!n) return null
          const h = Math.max(2, (Math.sqrt(n) / Math.sqrt(max)) * 34)
          const w = Math.max(1.5, Math.min(5, stepW * 0.65))
          return <rect key={i} x={(i + 0.5) * stepW - w / 2} y={38 - h} width={w} height={h} rx={1} fill={nodeColor(node)} fillOpacity={i === activeDay ? 1 : 0.7} />
        })}
        <line x1={(activeDay + 0.5) * stepW} y1={2} x2={(activeDay + 0.5) * stepW} y2={38} stroke="currentColor" strokeOpacity={0.75} strokeWidth={1.2} />
      </svg>
      <div className="mt-0.5 flex items-center justify-between text-meta text-muted-foreground">
        <span>{formatIsoDay(days[0])}</span>
        <span>Click the chart to pick a day</span>
        <span>{formatIsoDay(days[days.length - 1])}</span>
      </div>

      <div className="mt-2.5 grid grid-cols-1 gap-3 border-t border-border/60 pt-2.5 sm:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-1.5 flex items-center justify-between text-meta font-medium text-muted-foreground">
            <span>Threads written to</span>
            <span className="font-normal">{overall.length} in all</span>
          </div>
          {threadList(overall, "No messages yet.")}
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 flex items-center justify-between text-meta font-medium text-muted-foreground">
            <span>On {dayLabel}</span>
            <span className="font-normal">{today.length} threads</span>
          </div>
          {threadList(today, `Nothing on ${dayLabel}.`)}
        </div>
      </div>
    </section>
  )
}

/** Every device and account, in Organigram's order, each clickable, with its share of that day's and all messages. */
export function TimewireSourceStrip({
  topo,
  activeDay,
  dayLabel,
  chosen,
  onChoose,
}: {
  topo: SourceTopology
  activeDay: number
  dayLabel: string
  chosen: string | null
  onChoose: (key: string) => void
}) {
  // Log web passes the devices' messages on, so shares count each message once: devices and accounts, not Log web.
  const senders = topo.nodes.filter((n) => n.kind !== "web")
  const dayPct = sharesOf(senders.map((s) => rawCountAt(s, activeDay)))
  const allPct = sharesOf(senders.map((s) => s.total))
  const dayShares = new Map(senders.map((n, i) => [n.key, dayPct[i]]))
  const allShares = new Map(senders.map((n, i) => [n.key, allPct[i]]))
  const group = (title: string, list: SourceNode[]) =>
    list.length > 0 && (
      <div className="min-w-0">
        <p className="mb-1 font-medium">{title}</p>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-1.5">
          {list.map((n) => {
            const on = chosen === n.key
            const shares = n.kind === "web" ? [] : [dayShares.get(n.key) ?? 0, allShares.get(n.key) ?? 0]
            return (
              <button
                key={n.key}
                type="button"
                onClick={() => onChoose(n.key)}
                aria-pressed={on}
                data-timewire-source={n.key}
                className={cn(
                  "min-w-0 cursor-pointer rounded-md border px-1.5 py-1 text-left transition-colors",
                  on ? ACTIVE : "border-transparent hover:border-border hover:bg-muted/40 hover:text-foreground",
                  n.idle && !on && "opacity-70",
                )}
              >
                <span className="flex items-baseline justify-between gap-1.5">
                  <span className="truncate font-medium text-foreground">{n.label}</span>
                  <span className="shrink-0 font-mono tabular-nums">
                    {rawCountAt(n, activeDay)} / {n.total.toLocaleString("en-US")}
                  </span>
                </span>
                <span className="block truncate">{nodeRole(n, topo)}</span>
                {shares.map((share, k) => (
                  <span key={k} className="mt-0.5 flex items-center gap-1.5">
                    <span className="h-[3px] min-w-0 flex-1 bg-muted">
                      <span className="block h-full" style={{ width: `${share}%`, background: nodeColor(n), opacity: k ? 0.45 : 1 }} />
                    </span>
                    <span className="w-7 shrink-0 text-right font-mono leading-none tabular-nums">{share}%</span>
                  </span>
                ))}
              </button>
            )
          })}
        </div>
      </div>
    )
  if (!topo.nodes.length) return null
  return (
    <div className="flex flex-col gap-2 text-meta text-muted-foreground" data-timewire-shares>
      <p>
        Devices reach Log through Log web and their accounts. Messages on {dayLabel} / in all; bars show each one's share of
        that day (top) and of the whole history (lower). Click one to follow its path.
      </p>
      {group("Accounts", topo.accounts)}
      {group("Devices", topo.devices)}
    </div>
  )
}

const PILL =
  "pointer-events-none absolute top-2 right-2 inline-flex max-w-[min(320px,88%)] items-center gap-1.5 rounded-md border bg-background/90 px-2.5 py-1 text-xs text-foreground shadow-xs backdrop-blur-xs"

/** What the pointer is over, as a preview only: clicking picks it, and the filter bar names what is picked. */
export function TimewireHoverPill({
  topo,
  geom,
  days,
  activeDay,
  node,
  fiber,
  bond,
}: {
  topo: SourceTopology
  geom: CableGeometry
  days: string[]
  activeDay: number
  node: SourceNode | null
  fiber: PlacedFiber | null
  bond: DayBond | null
}) {
  const day = formatIsoDay(days[activeDay])
  const nums = "shrink-0 font-mono text-meta text-muted-foreground tabular-nums"
  if (node)
    return (
      <div className={PILL} data-timewire-source-pill>
        <span className="truncate font-medium">{node.label}</span>
        <span className="shrink-0 text-meta text-muted-foreground">{nodeRole(node, topo)}</span>
        <span className={nums}>
          {rawCountAt(node, activeDay)} on {day}, {node.total.toLocaleString("en-US")} in all
        </span>
      </div>
    )
  if (fiber) {
    const room = geom.groups[fiber.groupIndex]?.title
    return (
      <div className={PILL} data-timewire-hover-pill>
        <span className="truncate font-medium">{fiber.thread.title}</span>
        {room && <span className="shrink-0 text-meta text-muted-foreground">{room}</span>}
        <span className={nums}>
          {rawCountAt(fiber.thread, activeDay)} on {day}
        </span>
      </div>
    )
  }
  if (bond)
    return (
      <div className={PILL} data-timewire-bond-pill>
        <ArrowLeftRight className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate font-medium">
          {geom.fiberById.get(bond.a)?.thread.title ?? `#${bond.a}`} ⇄ {geom.fiberById.get(bond.b)?.thread.title ?? `#${bond.b}`}
        </span>
        <span className={nums}>
          {bond.total} on {formatIsoDay(days[bond.day])}
        </span>
      </div>
    )
  return null
}
