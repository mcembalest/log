// Pulse: Log's live system bus and inner movements over the week, from GET /api/explorer (lib/explorer).
// Minds (the user and the threads) hang on the bus's left, top to bottom by purpose; things (clock, listeners, cels,
// stores) on its right, laid out by ELK at run time. On desktop, a persistent live Inspector sits beside the bus:
// showing the exact moves flowing at cursor t, or a clicked node's inbound/outbound partners and recent activity.
import { ArrowUpRight, Pause, Play, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { buckets, explorerData, origins, talk, type Origin, type XData, type XNode } from "@/lib/explorer"
import { openModal } from "@/lib/modals"
import { cn } from "@/lib/utils"

const FONT = 12
const ROW = 23
const SPARK = 56
const BINS = 28
const REPLAY = 30e3 // the week, replayed
const FLIGHT = 900 // one dot's flight, in replay time

type Pt = [number, number]
type Laid = {
  w: number
  h: number
  bus: { x: number; y0: number; y1: number }
  nodes: Map<string, { x: number; y: number; w: number; port: Pt; stub: Pt[] }>
}

let measureCtx: CanvasRenderingContext2D | null = null
const textWidth = (s: string, mono?: boolean) => {
  measureCtx ??= document.createElement("canvas").getContext("2d")
  if (!measureCtx) return s.length * 7
  measureCtx.font = `${mono ? FONT - 1 : FONT}px ${mono ? "ui-monospace, Menlo, monospace" : "system-ui, -apple-system, sans-serif"}`
  return Math.ceil(measureCtx.measureText(s).width) + 4
}

// Minds, then things, each in its order (up = purpose), the rest busiest first.
export function ordered(data: XData) {
  const volume = new Map<string, number>()
  for (const m of data.moves) for (const x of [m.from, m.to]) volume.set(x, (volume.get(x) ?? 0) + 1)
  const rank = (a: XNode, b: XNode) => (a.order ?? 1e9) - (b.order ?? 1e9) || (volume.get(b.id) ?? 0) - (volume.get(a.id) ?? 0)
  const minds = data.nodes.filter((n) => n.kind === "mind").sort(rank)
  const things = data.nodes.filter((n) => n.kind === "thing" && volume.get(n.id)).sort(rank)
  return { minds, things, volume }
}

async function layout(minds: XNode[], things: XNode[]): Promise<Laid> {
  const { default: ELK } = await import("elkjs/lib/elk.bundled.js")
  const child = (n: XNode, part: number) => ({ id: n.id, width: textWidth(n.name, n.mono), height: ROW - 4, layoutOptions: { "elk.partitioning.partition": String(part) } })
  const graph = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.partitioning.activate": "true",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.spacing.nodeNode": "4",
      "elk.layered.spacing.nodeNodeBetweenLayers": "32",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.nodePlacement.favorStraightEdges": "true",
      "elk.padding": "[top=4,left=0,bottom=4,right=0]",
    },
    children: [
      ...minds.map((n) => child(n, 0)),
      {
        id: "bus",
        width: 2,
        height: (minds.length + 1) * ROW,
        layoutOptions: { "elk.partitioning.partition": "1", "elk.portConstraints": "FIXED_ORDER", "elk.spacing.portPort": "4" },
        ports: [
          ...minds.map((n, i) => ({ id: `bus:${n.id}`, layoutOptions: { "elk.port.side": "WEST", "elk.port.index": String(minds.length - i) } })),
          ...things.map((n, i) => ({ id: `bus:${n.id}`, layoutOptions: { "elk.port.side": "EAST", "elk.port.index": String(i) } })),
        ],
      },
      ...things.map((n) => child(n, 2)),
    ],
    edges: [
      ...minds.map((n) => ({ id: `e:${n.id}`, sources: [n.id], targets: [`bus:${n.id}`] })),
      ...things.map((n) => ({ id: `e:${n.id}`, sources: [`bus:${n.id}`], targets: [n.id] })),
    ],
  }
  type Out = {
    width?: number
    height?: number
    children?: { id: string; x?: number; y?: number; width?: number; height?: number }[]
    edges?: { id: string; sections?: { startPoint: { x: number; y: number }; endPoint: { x: number; y: number }; bendPoints?: { x: number; y: number }[] }[] }[]
  }
  const out = (await new ELK().layout(graph)) as unknown as Out
  const bus = out.children!.find((c) => c.id === "bus")!
  const nodes: Laid["nodes"] = new Map()
  for (const e of out.edges ?? []) {
    const id = e.id.slice(2)
    const s = e.sections![0]
    const pts: Pt[] = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => [p.x, p.y])
    const c = out.children!.find((x) => x.id === id)!
    const stub = c.x! < bus.x! ? pts : pts.reverse()
    nodes.set(id, { x: c.x!, y: c.y!, w: c.width!, port: [bus.x! + 1, stub.at(-1)![1]], stub })
  }
  return { w: out.width!, h: out.height!, bus: { x: bus.x! + 1, y0: bus.y!, y1: bus.y! + bus.height! }, nodes }
}

function along(pts: Pt[], f: number): Pt {
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]))
  let d = f * seg.reduce((a, b) => a + b, 0)
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) {
      const t = seg[i] ? Math.min(1, d / seg[i]) : 0
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]
    }
    d -= seg[i]
  }
  return pts.at(-1)!
}

const when = (t: number) => new Date(t).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })

export function ExplorerPicture({ onWorldline }: { onWorldline?: (id: string) => void } = {}) {
  const [data, setData] = useState<XData>()
  const [laid, setLaid] = useState<Laid>()
  const [failed, setFailed] = useState(false)
  const [t, setT] = useState<number>() // undefined: now, live
  const [playing, setPlaying] = useState(false)
  const [live, setLive] = useState<{ m: XData["moves"][number]; start: number }[]>([])
  const [focus, setFocus] = useState<string>()
  const [originFilter, setOriginFilter] = useState<"all" | "max" | "own">("all")
  const [, tick] = useState(0)

  useEffect(() => {
    let last = 0
    let alive = true
    const load = (fresh: boolean) =>
      explorerData(fresh).then(
        (d) => {
          if (!alive) return
          if (last) {
            const added = d.moves.filter((m) => m.at > last)
            if (added.length) setLive((q) => [...q, ...added.map((m, i) => ({ m, start: performance.now() + i * 160 }))])
          }
          last = d.moves.at(-1)?.at ?? d.now
          setData(d)
        },
        () => alive && setFailed(true),
      )
    load(false)
    const iv = setInterval(() => load(true), 20e3)
    return () => {
      alive = false
      clearInterval(iv)
    }
  }, [])

  const order = useMemo(() => data && ordered(data), [data])
  const traced = useMemo(() => (data ? origins(data) : []), [data])
  const shape = order && [...order.minds, ...order.things].map((n) => n.id).join(",")
  useEffect(() => {
    if (order) layout(order.minds, order.things).then(setLaid, () => setFailed(true))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape])

  const span = data ? data.now - data.since : 1
  useEffect(() => {
    if (!playing || !data) return
    let raf = 0
    let prev = performance.now()
    const step = (now: number) => {
      const dt = now - prev
      prev = now
      setT((cur) => {
        const next = (cur ?? data.since) + (dt * span) / REPLAY
        if (next >= data.now) {
          setPlaying(false)
          return undefined
        }
        return next
      })
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [playing, data, span])

  useEffect(() => {
    if (!live.length) return
    let raf = 0
    const step = () => {
      const now = performance.now()
      setLive((q) => q.filter((d) => now - d.start < FLIGHT * 2))
      tick((x) => x + 1)
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [live.length])

  if (failed) return <p className="text-meta text-muted-foreground">The explorer couldn't load Log's movements.</p>
  if (!data || !laid || !order) return <div className="h-96 animate-pulse rounded-md bg-muted/30" />

  const top = Math.max(1, ...order.volume.values())
  const dark = (n: XNode) => n.kind === "mind" && n.id !== "max" && !data.woke[n.id]
  const minds = new Set(order.minds.map((n) => n.id))
  const all = [...order.minds, ...order.things]
  const byId = new Map(all.map((n) => [n.id, n]))
  const nameOf = (id: string) => byId.get(id)?.name ?? id
  const spark = (n: XNode) => buckets(data, n.id, BINS)
  const peak = Math.max(1, ...all.flatMap(spark))
  const LX = Math.min(...order.minds.map((n) => laid.nodes.get(n.id)?.x ?? 0)) - SPARK - 10
  const RX = Math.max(...order.things.map((n) => (laid.nodes.get(n.id)?.x ?? 0) + (laid.nodes.get(n.id)?.w ?? 0))) + 10
  const x0 = Math.min(LX, 0) - 2
  const x1 = Math.max(RX + SPARK, laid.w) + 2
  const at = t ?? data.now
  const cursor = (at - data.since) / span

  const keepOrigin = (o: Origin) => originFilter === "all" || o === originFilter
  const focusTalk = focus ? talk(data, focus) : []
  const partners = new Set(focusTalk.map(([id]) => id))

  const route = (from: string, to: string): Pt[] | undefined => {
    const a = laid.nodes.get(from)
    const b = laid.nodes.get(to)
    if (!a || !b) return
    return [...a.stub, [laid.bus.x, a.port[1]], [laid.bus.x, b.port[1]], ...[...b.stub].reverse()]
  }
  const flight = (FLIGHT * span) / REPLAY
  const dots: { pt: Pt; o: Origin }[] = []
  if (t !== undefined) {
    for (let i = 0; i < data.moves.length; i++) {
      const m = data.moves[i]
      const o = traced[i] ?? "unknown"
      if (!keepOrigin(o)) continue
      if (focus && m.from !== focus && m.to !== focus) continue
      if (m.at <= t && m.at > t - flight) {
        const r = route(m.from, m.to)
        if (r) dots.push({ pt: along(r, (t - m.at) / flight), o })
      }
    }
  }
  const now = performance.now()
  if (t === undefined) {
    for (const d of live) {
      const f = (now - d.start) / FLIGHT
      const r = route(d.m.from, d.m.to)
      if (r && f >= 0 && f <= 1) dots.push({ pt: along(r, f), o: "max" })
    }
  }

  // Recent moves around cursor t (filtered by origin and optional focused node)
  const feed: { m: XData["moves"][number]; o: Origin }[] = []
  for (let i = data.moves.length - 1; i >= 0 && feed.length < 18; i--) {
    const m = data.moves[i]
    if (m.at > at) continue
    const o = traced[i] ?? "unknown"
    if (!keepOrigin(o)) continue
    if (focus && m.from !== focus && m.to !== focus) continue
    feed.push({ m, o })
  }

  const focusNode = focus ? byId.get(focus) : undefined
  const focusCounts = focus
    ? data.moves.reduce(
        (acc, m, i) => {
          if (m.from !== focus && m.to !== focus) return acc
          const o = traced[i] ?? "unknown"
          acc.total++
          acc[o]++
          return acc
        },
        { total: 0, max: 0, own: 0, unknown: 0 },
      )
    : undefined

  return (
    <div className="flex flex-col gap-3" data-explorer data-dots={dots.length}>
      {/* Playback + origin filter bar */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 pb-2.5">
        <Button
          variant="outline"
          size="icon"
          className="size-8 shrink-0 rounded-full"
          aria-label={playing ? "Pause" : "Replay the week"}
          onClick={() => {
            if (!playing && t === undefined) setT(data.since)
            setPlaying(!playing)
          }}
        >
          {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        </Button>
        <Slider
          aria-label="When"
          min={data.since}
          max={data.now}
          step={span / 2000}
          value={[at]}
          onValueChange={([v]) => {
            setPlaying(false)
            setT(v >= data.now - span / 400 ? undefined : v)
          }}
          className="min-w-[140px] flex-1"
        />
        <span className="w-24 shrink-0 text-right text-note text-muted-foreground tabular-nums">{t === undefined ? "now · live" : when(t)}</span>
        <ToggleGroup type="single" variant="outline" size="sm" value={originFilter} onValueChange={(v) => v && setOriginFilter(v as "all" | "max" | "own")} aria-label="Filter by origin">
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="max">the user</ToggleGroupItem>
          <ToggleGroupItem value="own">Log's own</ToggleGroupItem>
        </ToggleGroup>
      </div>

      {/* Responsive 2-column living bus + live moment/node inspector */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(290px,0.85fr)] lg:items-start">
        <div className="flex flex-col items-center">
          <svg
            viewBox={`${x0} 0 ${x1 - x0} ${laid.h + 18}`}
            width="100%"
            style={{ maxWidth: Math.max(520, (x1 - x0) * 1.25) }}
            className="overflow-visible"
            role="img"
            aria-label="Log's threads and stores, and the week's moves between them"
          >
            <line x1={laid.bus.x} x2={laid.bus.x} y1={laid.bus.y0} y2={laid.bus.y1} strokeWidth={2} className="stroke-muted-foreground/80" />
            {all.map((n) => {
              const p = laid.nodes.get(n.id)
              if (!p) return null
              const w = 0.7 + 3.2 * Math.sqrt((order.volume.get(n.id) ?? 0) / top)
              const lit = focus === n.id
              const near = partners.has(n.id)
              const dim = focus && !lit && !near
              return (
                <polyline
                  key={`s${n.id}`}
                  points={p.stub.map((q) => q.join(",")).join(" ")}
                  fill="none"
                  strokeWidth={lit ? Math.max(w, 2.4) : w}
                  className={cn(
                    "transition-opacity duration-150",
                    lit ? "stroke-brand" : dim ? "stroke-muted-foreground/15" : near ? "stroke-foreground/75" : dark(n) ? "stroke-muted-foreground/20" : "stroke-muted-foreground/55",
                  )}
                />
              )
            })}
            {all.map((n) => {
              const p = laid.nodes.get(n.id)
              if (!p) return null
              const sx = minds.has(n.id) ? LX : RX
              const y = p.y + ROW / 2 - 2
              const pts = spark(n).map((v, i) => `${(sx + (i * SPARK) / (BINS - 1)).toFixed(1)},${(y + 5 - 11 * Math.sqrt(v / peak)).toFixed(1)}`)
              const lit = focus === n.id
              const near = partners.has(n.id)
              const dim = focus && !lit && !near
              return (
                <g key={`n${n.id}`} className={cn("transition-opacity duration-150", dim && "opacity-30")}>
                  <polyline points={pts.join(" ")} fill="none" strokeWidth={0.9} className={lit ? "stroke-brand" : dark(n) ? "stroke-muted-foreground/25" : "stroke-muted-foreground"} />
                  <line x1={sx + cursor * SPARK} x2={sx + cursor * SPARK} y1={y - 7} y2={y + 6} strokeWidth={0.8} className="stroke-brand/45" />
                  <text
                    x={minds.has(n.id) ? p.x + p.w - 2 : p.x + 2}
                    y={y + 4}
                    fontSize={n.mono ? FONT - 1 : FONT}
                    textAnchor={minds.has(n.id) ? "end" : "start"}
                    fontFamily={n.mono ? "ui-monospace, Menlo, monospace" : undefined}
                    className={cn(
                      "cursor-pointer",
                      lit ? "fill-brand-text font-semibold" : n.id === "max" ? "fill-brand-text font-semibold" : dark(n) ? "fill-muted-foreground/50" : "fill-foreground",
                    )}
                    onClick={() => setFocus((cur) => (cur === n.id ? undefined : n.id))}
                    data-explore={n.id}
                  >
                    {n.name}
                  </text>
                </g>
              )
            })}
            <text x={laid.bus.x} y={laid.bus.y1 + 14} fontSize={11} textAnchor="middle" className="fill-muted-foreground">
              log server · {data.moves.length.toLocaleString()} moves
            </text>
            {dots.map((d, i) => (
              <circle key={i} cx={d.pt[0]} cy={d.pt[1]} r={2.8} className={cn("pointer-events-none", d.o === "max" ? "fill-brand" : "fill-foreground")} />
            ))}
          </svg>
        </div>

        {/* Live Moment / Node Inspector */}
        <aside className="flex flex-col gap-3 border-t border-border/60 pt-3 lg:sticky lg:top-2 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5" data-pulse-inspector>
          {focusNode && focusCounts ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-chat font-semibold">{focusNode.name}</h3>
                  <p className="text-note text-muted-foreground tabular-nums">
                    {focusCounts.total.toLocaleString()} moves · {Math.round((100 * focusCounts.max) / Math.max(1, focusCounts.total))}% the user ·{" "}
                    {Math.round((100 * focusCounts.own) / Math.max(1, focusCounts.total))}% Log's own
                  </p>
                </div>
                <button type="button" onClick={() => setFocus(undefined)} aria-label="Clear focus" className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                  <X className="size-4" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-note">
                <button type="button" onClick={() => openModal({ kind: "explore", id: focusNode.id })} className="inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 hover:bg-muted">
                  Full sheet <ArrowUpRight className="size-3" />
                </button>
                {onWorldline && (/^\d+$/.test(focusNode.id) || focusNode.id === "cels") && (
                  <button type="button" onClick={() => onWorldline(focusNode.id)} className="rounded-sm border px-2 py-0.5 hover:bg-muted">
                    Worldline →
                  </button>
                )}
              </div>
              {focusTalk.length > 0 && (
                <section className="flex flex-col gap-1">
                  <h4 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Connected nodes ({focusTalk.length})</h4>
                  <ul className="flex flex-col gap-0.5 text-note tabular-nums">
                    {focusTalk.slice(0, 7).map(([other, r]) => (
                      <li key={other} className="flex items-center justify-between gap-2">
                        <button type="button" onClick={() => setFocus(other)} className="truncate text-left underline decoration-dotted underline-offset-2 hover:text-brand-text">
                          {nameOf(other)}
                        </button>
                        <span className="shrink-0 text-muted-foreground">
                          {r.in ? `${r.in} in` : ""}
                          {r.in && r.out ? " · " : ""}
                          {r.out ? `${r.out} out` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          ) : (
            <div className="flex flex-col gap-0.5">
              <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                {t === undefined ? "Latest movements" : `Movements at ${when(at)}`}
              </h3>
              <p className="text-note text-muted-foreground">Tap any thread or store on the bus to isolate its flows.</p>
            </div>
          )}

          <section className="flex flex-col gap-1">
            {focusNode && <h4 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Recent movements</h4>}
            {feed.length === 0 ? (
              <p className="text-note text-muted-foreground">No movements at this moment.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border/40 text-note">
                {feed.slice(0, focusNode ? 10 : 14).map(({ m, o }, i) => (
                  <li key={`${m.at}-${i}`} className="flex items-baseline justify-between gap-2 py-1">
                    <span className="flex min-w-0 items-baseline gap-1.5">
                      <span
                        className={cn("mt-1 size-1.5 shrink-0 rounded-full", o === "max" ? "bg-brand" : o === "own" ? "bg-foreground/70" : "bg-muted-foreground/40")}
                        title={o === "max" ? "Traced to the user" : o === "own" ? "Log's own" : "Untraced"}
                      />
                      <span className="truncate">
                        <button type="button" onClick={() => setFocus(m.from)} className="hover:text-brand-text">
                          {nameOf(m.from)}
                        </button>
                        <span className="mx-1 text-muted-foreground">→</span>
                        <button type="button" onClick={() => setFocus(m.to)} className="hover:text-brand-text">
                          {nameOf(m.to)}
                        </button>
                        <span className="ml-1.5 text-muted-foreground">{m.kind}</span>
                      </span>
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{when(m.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  )
}
