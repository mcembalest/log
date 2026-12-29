// Universe: continuous semantic-zoom spatial floorplan of Log (rooms -> threads),
// sized by live gravity (activity, spend, or open work), with on-demand routing arcs and inspector.
import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRight, ChevronRight, Layers, Minus, Plus, Radio } from "lucide-react"
import { Num } from "@/components/Num"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { openModal } from "@/lib/modals"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"
import {
  fmtClock,
  fmtCount,
  fmtRel,
  fmtUsd,
  matchesQuery,
  moveStyle,
  openThread,
  squarify,
  topRoomOf,
  type ExplorerData,
  type ExplorerThread,
  type MovesData,
  type Rect,
} from "./types"

type Metric = "activity" | "spend" | "work"

type Props = {
  data: ExplorerData
  moves?: MovesData
  query: string
  topicFilter?: string
  onTopicFilter: (topic?: string) => void
  onJumpTape: (threadId: number) => void
}

function Spark({ values, className }: { values: number[]; className?: string }) {
  if (!values.length) return null
  const max = Math.max(1, ...values)
  const w = 100
  const h = 18
  const step = values.length > 1 ? w / (values.length - 1) : w
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(" ")
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={cn("h-4 w-full overflow-visible", className)} aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function gravityOf(t: ExplorerThread, metric: Metric): number {
  if (metric === "spend") {
    const u = t.usd + t.jobs.usd
    return u > 0 ? Math.pow(u, 0.72) : t.turns > 0 ? 0.15 : 0
  }
  if (metric === "work") {
    const w = t.todos.length * 4 + t.todos.filter((x) => x.gate).length * 4 + t.knows.length * 1.5 + t.asks * 0.6
    return w > 0 ? Math.pow(w, 0.82) : t.turns > 0 ? 0.4 : 0
  }
  const a = t.turns + t.said * 2 + t.jobs.n * 3 + t.todos.length * 1.5
  return a > 0 ? Math.pow(a, 0.62) : 0
}

type PlacedTile = { thread: ExplorerThread; roomId: number; rect: Rect }
type PlacedRoom = { id: number; title: string; rect: Rect; tiles: PlacedTile[]; turns: number; usd: number; gates: number }

export function UniverseView({ data, moves, query, topicFilter, onTopicFilter, onJumpTape }: Props) {
  const [metric, setMetric] = useView<Metric>("explorer.universe.metric", "activity")
  const [zoom, setZoom] = useView<number>("explorer.universe.zoom", 50)
  const [focusRoom, setFocusRoom] = useState<number | null>(null)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [hoveredId, setHoveredId] = useState<number | null>(null)
  const [showQuiet, setShowQuiet] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageW, setStageW] = useState(800)

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => setStageW(Math.max(300, el.clientWidth))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const now = data.now ?? Date.now()
  const byId = useMemo(() => new Map(data.threads.map((t) => [t.id, t])), [data.threads])

  // Group threads into top-level rooms (or inside the focused room).
  const { rooms, tiles, tileMap, hiddenQuiet } = useMemo(() => {
    const q = query.trim()
    const matching = data.threads.filter((t) => {
      if (topicFilter && !t.knows.includes(topicFilter)) return false
      const topId = topRoomOf(t, byId)
      const roomName = byId.get(topId)?.title
      if (q && !matchesQuery(t, q, roomName)) return false
      if (focusRoom !== null) {
        if (focusRoom === 1) return topId === 1
        return topId === focusRoom
      }
      return true
    })

    let quietCount = 0
    const visible = matching.filter((t) => {
      const active = t.turns > 0 || t.usd > 0 || t.jobs.n > 0 || t.todos.length > 0 || t.said > 0
      if (!active && !showQuiet && !q && !topicFilter && focusRoom === null) {
        quietCount++
        return false
      }
      return true
    })

    const groups = new Map<number, ExplorerThread[]>()
    for (const t of visible) {
      const topId = focusRoom !== null ? focusRoom : t.id === 1 ? 1 : topRoomOf(t, byId)
      const list = groups.get(topId) ?? []
      list.push(t)
      groups.set(topId, list)
    }

    const roomEntries = [...groups.entries()].map(([id, list]) => {
      const totalVal = list.reduce((s, t) => s + Math.max(0.18, gravityOf(t, metric)), 0)
      return { id, list, value: totalVal }
    })

    // Layout in normalized 1000 x 620 space.
    const W = 1000
    const H = 620
    const placedRooms: PlacedRoom[] = []
    const allTiles: PlacedTile[] = []
    const map = new Map<number, PlacedTile>()

    if (focusRoom !== null) {
      const list = groups.get(focusRoom) ?? []
      const roomObj = byId.get(focusRoom)
      const laid = squarify(
        list.map((t) => ({ item: t, value: Math.max(0.25, gravityOf(t, metric)) })),
        W,
        H,
      )
      const rt: PlacedTile[] = laid.map((l) => ({ thread: l.item, roomId: focusRoom, rect: l.rect }))
      for (const pt of rt) {
        allTiles.push(pt)
        map.set(pt.thread.id, pt)
      }
      placedRooms.push({
        id: focusRoom,
        title: roomObj?.title ?? `#${focusRoom}`,
        rect: { x: 0, y: 0, w: W, h: H },
        tiles: rt,
        turns: list.reduce((s, t) => s + t.turns, 0),
        usd: list.reduce((s, t) => s + t.usd + t.jobs.usd, 0),
        gates: list.reduce((s, t) => s + t.todos.filter((x) => x.gate).length, 0),
      })
    } else {
      const outer = squarify(
        roomEntries.map((r) => ({ item: r, value: r.value })),
        W,
        H,
      )
      for (const o of outer) {
        const { id, list } = o.item
        const pad = 3
        const headerH = o.rect.h > 70 && list.length > 1 ? 22 : 0
        const innerX = o.rect.x + pad
        const innerY = o.rect.y + pad + headerH
        const innerW = Math.max(1, o.rect.w - pad * 2)
        const innerH = Math.max(1, o.rect.h - pad * 2 - headerH)
        const laid = squarify(
          list.map((t) => ({ item: t, value: Math.max(0.22, gravityOf(t, metric)) })),
          innerW,
          innerH,
        )
        const rt: PlacedTile[] = laid.map((l) => ({
          thread: l.item,
          roomId: id,
          rect: { x: innerX + l.rect.x, y: innerY + l.rect.y, w: l.rect.w, h: l.rect.h },
        }))
        for (const pt of rt) {
          allTiles.push(pt)
          map.set(pt.thread.id, pt)
        }
        placedRooms.push({
          id,
          title: byId.get(id)?.title ?? (id === 1 ? "Main" : `#${id}`),
          rect: o.rect,
          tiles: rt,
          turns: list.reduce((s, t) => s + t.turns, 0),
          usd: list.reduce((s, t) => s + t.usd + t.jobs.usd, 0),
          gates: list.reduce((s, t) => s + t.todos.filter((x) => x.gate).length, 0),
        })
      }
    }

    return { rooms: placedRooms, tiles: allTiles, tileMap: map, hiddenQuiet: quietCount }
  }, [data.threads, byId, query, topicFilter, focusRoom, showQuiet, metric])

  const activeId = hoveredId ?? selectedId
  const selectedThread = selectedId !== null ? byId.get(selectedId) : tiles[0]?.thread

  // Edges incident to hovered/selected tile for clean on-demand routing curves.
  const activeEdges = useMemo(() => {
    if (activeId === null) return []
    return data.edges.filter((e) => (e.from === activeId || e.to === activeId) && tileMap.has(e.from) && tileMap.has(e.to))
  }, [activeId, data.edges, tileMap])

  const connectedSet = useMemo(() => {
    const s = new Set<number>()
    if (activeId !== null) s.add(activeId)
    for (const e of activeEdges) {
      s.add(e.from)
      s.add(e.to)
    }
    return s
  }, [activeId, activeEdges])

  const selectedPartners = useMemo(() => {
    if (!selectedThread) return []
    const m = new Map<number, { id: number; title: string; sent: number; recv: number }>()
    for (const e of data.edges) {
      if (e.from === selectedThread.id) {
        const cur = m.get(e.to) ?? { id: e.to, title: byId.get(e.to)?.title ?? `#${e.to}`, sent: 0, recv: 0 }
        cur.sent += e.n
        m.set(e.to, cur)
      } else if (e.to === selectedThread.id) {
        const cur = m.get(e.from) ?? { id: e.from, title: byId.get(e.from)?.title ?? `#${e.from}`, sent: 0, recv: 0 }
        cur.recv += e.n
        m.set(e.from, cur)
      }
    }
    return [...m.values()].sort((a, b) => b.sent + b.recv - (a.sent + a.recv)).slice(0, 8)
  }, [selectedThread, data.edges, byId])

  const selectedRecentMoves = useMemo(() => {
    if (!selectedThread || !moves?.moves?.length) return []
    const id = selectedThread.id
    return moves.moves
      .filter((m) => Number(m.from) === id || Number(m.to) === id)
      .slice(-8)
      .reverse()
  }, [selectedThread, moves])

  const semanticLevel = zoom < 34 ? "overview" : zoom < 67 ? "detail" : "deep"
  const stageHeight = Math.round(440 + (zoom / 100) * 260)

  const handleWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    setZoom((z) => Math.max(0, Math.min(100, z + (e.deltaY < 0 ? 12 : -12))))
  }

  return (
    <div className="flex flex-col gap-3" data-explorer-universe>
      {/* Instrument strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={metric}
            onValueChange={(v) => v && setMetric(v as Metric)}
            className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:text-xs"
          >
            <ToggleGroupItem value="activity">Activity</ToggleGroupItem>
            <ToggleGroupItem value="spend">Spend</ToggleGroupItem>
            <ToggleGroupItem value="work">Work &amp; Knowledge</ToggleGroupItem>
          </ToggleGroup>

          {focusRoom !== null && (
            <div className="flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-1 text-xs">
              <button type="button" onClick={() => setFocusRoom(null)} className="text-muted-foreground hover:text-foreground">
                Universe
              </button>
              <ChevronRight className="size-3 text-muted-foreground" />
              <span className="font-medium">{byId.get(focusRoom)?.title ?? `#${focusRoom}`}</span>
            </div>
          )}

          {topicFilter && (
            <button
              type="button"
              onClick={() => onTopicFilter(undefined)}
              className="rounded-md border border-brand/40 bg-brand/10 px-2 py-0.5 text-xs font-medium text-brand hover:bg-brand/15"
            >
              topic: {topicFilter} ×
            </button>
          )}
        </div>

        {/* Continuous semantic zoom control */}
        <div className="flex items-center gap-2">
          <span className="hidden text-[11px] text-muted-foreground sm:inline">Zoom</span>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setZoom(Math.max(0, zoom - 25))}
            className="flex size-6 items-center justify-center rounded border text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Minus className="size-3" />
          </button>
          <input
            type="range"
            min={0}
            max={100}
            value={zoom}
            aria-label="Semantic detail level"
            onChange={(e) => setZoom(Number(e.target.value))}
            className="h-1.5 w-24 accent-foreground sm:w-28"
          />
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setZoom(Math.min(100, zoom + 25))}
            className="flex size-6 items-center justify-center rounded border text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Plus className="size-3" />
          </button>
          <span className="w-14 text-[11px] font-medium text-muted-foreground capitalize">{semanticLevel}</span>

          {hiddenQuiet > 0 && (
            <button
              type="button"
              onClick={() => setShowQuiet((v) => !v)}
              className="rounded border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {showQuiet ? "Hide quiet" : `+${hiddenQuiet} quiet`}
            </button>
          )}
        </div>
      </div>

      {/* Main spatial floorplan + side inspector */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Floorplan canvas */}
        <div
          ref={stageRef}
          onWheel={handleWheel}
          className="relative overflow-hidden rounded-lg border bg-card/50 lg:col-span-8"
          style={{ height: stageHeight }}
        >
          {tiles.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">No threads match this filter.</div>
          ) : (
            <>
              {/* Room shells */}
              {rooms.map((rm) => {
                const showHeader = focusRoom === null && rm.rect.h > 70 && rm.tiles.length > 1
                return (
                  <div
                    key={rm.id}
                    style={{
                      left: `${(rm.rect.x / 1000) * 100}%`,
                      top: `${(rm.rect.y / 620) * 100}%`,
                      width: `${(rm.rect.w / 1000) * 100}%`,
                      height: `${(rm.rect.h / 620) * 100}%`,
                    }}
                    className="pointer-events-none absolute border border-border/60 bg-muted/15"
                  >
                    {showHeader && (
                      <button
                        type="button"
                        onClick={() => setFocusRoom(rm.id)}
                        title={`Zoom into ${rm.title}`}
                        className="pointer-events-auto flex h-[22px] w-full items-center justify-between gap-1 px-2 text-left text-[10px] font-medium tracking-wide text-muted-foreground uppercase transition-colors hover:bg-muted/50 hover:text-foreground"
                      >
                        <span className="truncate">{rm.title}</span>
                        <span className="shrink-0 font-mono tabular-nums opacity-75">
                          {rm.turns > 0 ? `${fmtCount(rm.turns)}` : ""}
                          {rm.usd >= 1 ? ` · ${fmtUsd(rm.usd)}` : ""}
                        </span>
                      </button>
                    )}
                  </div>
                )
              })}

              {/* Thread tiles */}
              {tiles.map(({ thread: t, rect }) => {
                const isSelected = selectedThread?.id === t.id
                const isHovered = hoveredId === t.id
                const dimmed = activeId !== null && !connectedSet.has(t.id)
                const hot = t.lastAt != null && now - t.lastAt < 6 * 3_600_000
                const recent = t.lastAt != null && now - t.lastAt < 24 * 3_600_000
                const gated = t.todos.filter((x) => x.gate).length
                const pxW = (rect.w / 1000) * stageW
                const pxH = (rect.h / 620) * stageHeight
                const canSpark = semanticLevel !== "overview" && pxW > 110 && pxH > 72 && t.spark.some((v) => v > 0)
                const canDeep = semanticLevel === "deep" && pxW > 150 && pxH > 110
                const cmPct = t.tools && t.tools > 0 ? Math.round(((t.codemode ?? 0) / t.tools) * 100) : 0
                const totalUsd = t.usd

                return (
                  <button
                    key={t.id}
                    type="button"
                    data-universe-tile={t.id}
                    onMouseEnter={() => setHoveredId(t.id)}
                    onMouseLeave={() => setHoveredId((cur) => (cur === t.id ? null : cur))}
                    onClick={() => setSelectedId(t.id)}
                    onDoubleClick={() => openThread(t.id)}
                    style={{
                      left: `${((rect.x + 1.5) / 1000) * 100}%`,
                      top: `${((rect.y + 1.5) / 620) * 100}%`,
                      width: `${Math.max(0.5, ((rect.w - 3) / 1000) * 100)}%`,
                      height: `${Math.max(0.5, ((rect.h - 3) / 620) * 100)}%`,
                    }}
                    className={cn(
                      "group absolute flex flex-col justify-between overflow-hidden rounded-[5px] border p-2 text-left transition-all duration-150",
                      isSelected
                        ? "z-20 border-brand bg-brand/[0.08] ring-1 ring-brand/40"
                        : isHovered
                          ? "z-20 border-foreground/45 bg-card"
                          : hot
                            ? "border-border/90 bg-card/95 hover:border-foreground/40"
                            : recent
                              ? "border-border/75 bg-card/75 hover:border-foreground/35"
                              : "border-border/50 bg-muted/25 hover:border-foreground/30",
                      dimmed && "opacity-30",
                    )}
                  >
                    {/* Header line */}
                    <div className="flex min-w-0 items-start justify-between gap-1">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {hot && <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" title="Active in last 6h" />}
                          {gated > 0 && <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title={`${gated} waiting on you`} />}
                          <span className={cn("truncate font-medium leading-tight", pxW > 130 ? "text-[12px]" : "text-[10.5px]")}>{t.title}</span>
                        </div>
                        {pxH > 46 && pxW > 80 && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] tabular-nums text-muted-foreground">
                            {t.turns > 0 && <span>{fmtCount(t.turns)}t</span>}
                            {totalUsd >= 0.01 && <span>{fmtUsd(totalUsd)}</span>}
                            {t.todos.length > 0 && <span>{t.todos.length} todo{t.todos.length === 1 ? "" : "s"}</span>}
                            {pxW > 140 && <span className="opacity-70">{fmtRel(t.lastAt, now)}</span>}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Meso / Deep content */}
                    {canDeep && (
                      <div className="my-1 flex min-h-0 flex-1 flex-col gap-1 overflow-hidden text-[10px] text-muted-foreground">
                        {t.todos.slice(0, 2).map((td) => (
                          <div key={td.id} className="flex items-center gap-1 truncate">
                            <span className={cn("size-1 shrink-0 rounded-full", td.gate ? "bg-amber-500" : "bg-muted-foreground/60")} />
                            <span className="truncate">{td.text}</span>
                          </div>
                        ))}
                        {t.knows.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {t.knows.slice(0, 3).map((k) => (
                              <span key={k} className="truncate rounded bg-muted/70 px-1 py-px font-mono text-[9.5px] text-foreground/80">
                                {k}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Bottom sparkline + codemode bar */}
                    {canSpark && (
                      <div className="mt-auto pt-1">
                        <Spark values={t.spark} className={isSelected ? "text-brand" : hot ? "text-foreground/75" : "text-muted-foreground/65"} />
                        {cmPct > 0 && pxW > 145 && (
                          <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] whitespace-nowrap tabular-nums text-muted-foreground/80">
                            <div className="h-[2px] flex-1 overflow-hidden rounded-full bg-muted">
                              <div className="h-full bg-sky-500/70" style={{ width: `${cmPct}%` }} />
                            </div>
                            <span>{cmPct}% code</span>
                          </div>
                        )}
                      </div>
                    )}
                  </button>
                )
              })}

              {/* On-demand Bezier routing arcs when hovering or selecting a tile */}
              {activeEdges.length > 0 && (
                <svg viewBox="0 0 1000 620" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 z-30 h-full w-full">
                  <defs>
                    <marker id="exp-arrow-out" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                      <path d="M1,1 L7,4 L1,7 Z" className="fill-sky-500/85" />
                    </marker>
                    <marker id="exp-arrow-in" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                      <path d="M1,1 L7,4 L1,7 Z" className="fill-amber-500/85" />
                    </marker>
                  </defs>
                  {activeEdges.map((e) => {
                    const a = tileMap.get(e.from)
                    const b = tileMap.get(e.to)
                    if (!a || !b) return null
                    const x1 = a.rect.x + a.rect.w / 2
                    const y1 = a.rect.y + a.rect.h / 2
                    const x2 = b.rect.x + b.rect.w / 2
                    const y2 = b.rect.y + b.rect.h / 2
                    const mx = (x1 + x2) / 2
                    const my = (y1 + y2) / 2
                    const dx = x2 - x1
                    const dy = y2 - y1
                    const cx = mx - dy * 0.14
                    const cy = my + dx * 0.14
                    const sw = Math.min(4.2, 1.2 + Math.log2(e.n + 1) * 0.9)
                    const outgoing = e.from === activeId
                    return (
                      <path
                        key={`${e.from}-${e.to}`}
                        d={`M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`}
                        fill="none"
                        strokeWidth={sw}
                        markerEnd={outgoing ? "url(#exp-arrow-out)" : "url(#exp-arrow-in)"}
                        className={outgoing ? "stroke-sky-500/80" : "stroke-amber-500/80"}
                      />
                    )
                  })}
                </svg>
              )}
            </>
          )}
        </div>

        {/* Side Inspector */}
        <aside className="flex flex-col gap-3 rounded-lg border bg-card/60 p-3.5 lg:col-span-4" data-universe-inspector>
          {selectedThread ? (
            <>
              <div className="flex items-start justify-between gap-2 border-b pb-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold">{selectedThread.title}</span>
                    {selectedThread.room && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground uppercase">folder</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {selectedThread.home ? `in ${byId.get(selectedThread.home)?.title ?? `#${selectedThread.home}`}` : "root"} · active {fmtRel(selectedThread.lastAt, now)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onJumpTape(selectedThread.id)}
                    title="Inspect on Tape"
                    className="flex items-center gap-1 rounded border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Radio className="size-3" /> Tape
                  </button>
                  <button
                    type="button"
                    onClick={() => openThread(selectedThread.id)}
                    className="flex items-center gap-1 rounded border bg-foreground px-2 py-1 text-[11px] font-medium text-background hover:opacity-90"
                  >
                    Open <ArrowUpRight className="size-3" />
                  </button>
                </div>
              </div>

              {/* Metrics strip */}
              <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div className="rounded-md bg-muted/40 px-2.5 py-1.5">
                  <div className="text-[10px] text-muted-foreground">Turns</div>
                  <div className="font-semibold">{selectedThread.turns.toLocaleString()}</div>
                </div>
                <div className="rounded-md bg-muted/40 px-2.5 py-1.5">
                  <div className="text-[10px] text-muted-foreground">Spend</div>
                  <div className="font-semibold">
                    {selectedThread.usd > 0 ? (
                      <Num q="thread-cost-window" args={{ thread: selectedThread.id, from: data.since, to: now }}>
                        {fmtUsd(selectedThread.usd)}
                      </Num>
                    ) : (
                      "$0"
                    )}
                    {selectedThread.jobs.usd > 0 && (
                      <span className="ml-1 text-[10px] font-normal text-muted-foreground">+{fmtUsd(selectedThread.jobs.usd)} jobs</span>
                    )}
                  </div>
                </div>
                <div className="rounded-md bg-muted/40 px-2.5 py-1.5">
                  <div className="text-[10px] text-muted-foreground">the user / Jobs</div>
                  <div className="font-semibold">
                    {selectedThread.said} / {selectedThread.jobs.n}
                  </div>
                </div>
              </div>

              {/* Sparkline + standing / keys */}
              {selectedThread.spark.some((v) => v > 0) && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                    <span>Activity ({data.days}d)</span>
                    <span>
                      {selectedThread.asks} standing · {selectedThread.keys} keys
                      {selectedThread.tools ? ` · ${Math.round(((selectedThread.codemode ?? 0) / selectedThread.tools) * 100)}% codemode` : ""}
                    </span>
                  </div>
                  <div className="rounded border bg-background/60 px-2 py-1.5">
                    <Spark values={selectedThread.spark} className="h-6 text-foreground/80" />
                  </div>
                </div>
              )}

              {/* Todos */}
              {selectedThread.todos.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                    Open todos ({selectedThread.todos.length})
                  </div>
                  <div className="flex max-h-28 flex-col gap-1 overflow-y-auto">
                    {selectedThread.todos.map((td) => (
                      <button
                        key={td.id}
                        type="button"
                        onClick={() => openModal({ kind: "todo", id: td.id })}
                        className="flex items-start gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-muted/60"
                      >
                        <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", td.gate ? "bg-amber-500" : "bg-muted-foreground/60")} />
                        <span className="line-clamp-2 leading-snug">{td.text}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Knowledge */}
              {selectedThread.knows.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                    Cited knowledge ({selectedThread.knows.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {selectedThread.knows.slice(0, 10).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => onTopicFilter(topicFilter === k ? undefined : k)}
                        className={cn(
                          "rounded border px-1.5 py-0.5 font-mono text-[10.5px] transition-colors",
                          topicFilter === k
                            ? "border-brand bg-brand/15 text-brand"
                            : "bg-muted/40 text-foreground/85 hover:border-foreground/35",
                        )}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Mail partners */}
              {selectedPartners.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                    Thread traffic ({selectedPartners.length})
                  </div>
                  <div className="flex flex-col gap-0.5 text-xs">
                    {selectedPartners.slice(0, 5).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedId(p.id)}
                        className="flex items-center justify-between rounded px-1.5 py-0.5 text-left hover:bg-muted/60"
                      >
                        <span className="truncate">{p.title}</span>
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                          {p.sent > 0 && <span className="text-sky-600 dark:text-sky-400">→{p.sent}</span>}
                          {p.sent > 0 && p.recv > 0 && " "}
                          {p.recv > 0 && <span className="text-amber-600 dark:text-amber-400">←{p.recv}</span>}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Recent moves */}
              {selectedRecentMoves.length > 0 && (
                <div className="flex flex-col gap-1 border-t pt-2">
                  <div className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Latest moves</div>
                  <div className="flex flex-col gap-1 text-[11px]">
                    {selectedRecentMoves.slice(0, 4).map((m, i) => {
                      const st = moveStyle(m.kind)
                      const fromName = typeof m.from === "number" ? byId.get(m.from)?.title ?? `#${m.from}` : String(m.from)
                      const toName = typeof m.to === "number" ? byId.get(m.to)?.title ?? `#${m.to}` : String(m.to)
                      return (
                        <div key={`${m.e}-${i}`} className="flex items-center justify-between gap-2 text-muted-foreground">
                          <span className="truncate">
                            <span className="text-foreground/90">{fromName}</span> → <span className="text-foreground/90">{toName}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                            <span className={cn("rounded px-1 py-px text-[9.5px]", st.badge)}>{st.label}</span>
                            <span>{fmtClock(m.at)}</span>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 py-10 text-center text-xs text-muted-foreground">
              <Layers className="size-4 opacity-50" />
              <span>Select any tile to inspect its operations.</span>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
