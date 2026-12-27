// Tape: polyphonic chronophotographic score (multi-track time lanes, Solo/Mute, vertical patch-cord routing arcs,
// scrubbable playhead) paired with a Bertin permutable routing matrix (zero overlapping edges).
import { useMemo, useRef, useState } from "react"
import { ArrowUpRight } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"
import { fmtClock, fmtCount, moveStyle, openThread, type ExplorerData, type MovesData, type RawMove } from "./types"

type Mode = "score" | "matrix"
type MatrixOrder = "seriate" | "volume" | "alpha"

type Props = {
  data: ExplorerData
  moves?: MovesData
  query: string
  focusThread?: number
  onClearFocus?: () => void
}

type Track = { id: string; numId?: number; name: string; group: "max" | "thread" | "store"; count: number }

const STORE_IDS = new Set(["cels", "code", "memory", "artifacts", "clock", "listener", "server"])

function formatSpanTick(ts: number, days: number): string {
  const d = new Date(ts)
  if (days <= 1) return d.toLocaleTimeString([], { hour: "numeric" })
  return d.toLocaleDateString([], { weekday: "short", day: "numeric" })
}

export function TapeView({ data, moves, query, focusThread, onClearFocus }: Props) {
  const [mode, setMode] = useView<Mode>("explorer.tape.mode", "score")
  const [matrixOrder, setMatrixOrder] = useView<MatrixOrder>("explorer.tape.matrixOrder", "seriate")
  const [solo, setSolo] = useState<Set<string>>(() => (focusThread ? new Set([String(focusThread)]) : new Set()))
  const [muted, setMuted] = useState<Set<string>>(() => new Set())
  const [playhead, setPlayhead] = useState<number>(0.88)
  const [dragging, setDragging] = useState(false)
  const [hoveredMove, setHoveredMove] = useState<RawMove | null>(null)
  const [hoveredCell, setHoveredCell] = useState<{ r: string; c: string } | null>(null)
  const trackAreaRef = useRef<HTMLDivElement>(null)

  const nodeName = useMemo(() => {
    const m = new Map<string, string>()
    for (const t of data.threads) m.set(String(t.id), t.title)
    if (moves?.nodes) for (const n of moves.nodes) m.set(String(n.id), n.name)
    m.set("max", "User")
    m.set("cels", "Job cels")
    m.set("code", "~/Code")
    m.set("memory", "Memory")
    m.set("artifacts", "~/Artifacts")
    m.set("clock", "Daily rounds")
    m.set("listener", "Listeners")
    return m
  }, [data.threads, moves])

  // Build ordered polyphonic tracks from live moves + thread activity.
  const { tracks, spanMoves, since, now } = useMemo(() => {
    const allMoves = moves?.moves ?? []
    const s = moves?.since ?? data.since
    const e = moves?.now ?? data.now ?? Date.now()
    const q = query.trim().toLowerCase()

    const counts = new Map<string, number>()
    for (const mv of allMoves) {
      const f = String(mv.from)
      const t = String(mv.to)
      counts.set(f, (counts.get(f) ?? 0) + 1)
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }

    const threadIds = new Map<string, number>()
    for (const t of data.threads) {
      const idStr = String(t.id)
      const score = (counts.get(idStr) ?? 0) * 3 + t.turns * 0.25 + (focusThread === t.id ? 100_000 : 0)
      if (score <= 0) continue
      if (q && !t.title.toLowerCase().includes(q) && focusThread !== t.id) continue
      threadIds.set(idStr, score)
    }

    const topThreads: Track[] = [...threadIds.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([id]) => ({
        id,
        numId: Number(id),
        name: nodeName.get(id) ?? `#${id}`,
        group: "thread",
        count: counts.get(id) ?? 0,
      }))

    const activeStores: Track[] = [...STORE_IDS]
      .filter((id) => (counts.get(id) ?? 0) > 0 && (!q || (nodeName.get(id) ?? id).toLowerCase().includes(q)))
      .sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))
      .slice(0, 4)
      .map((id) => ({
        id,
        name: nodeName.get(id) ?? id,
        group: "store",
        count: counts.get(id) ?? 0,
      }))

    const list: Track[] = []
    if ((counts.get("max") ?? 0) > 0 || !q) {
      list.push({ id: "max", name: "User", group: "max", count: counts.get("max") ?? 0 })
    }
    list.push(...topThreads, ...activeStores)

    const allowed = new Set(list.map((t) => t.id))
    const filtered = allMoves.filter((mv) => allowed.has(String(mv.from)) || allowed.has(String(mv.to)))
    return { tracks: list, spanMoves: filtered, since: s, now: e }
  }, [moves, data, query, focusThread, nodeName])

  // Solo / Mute effective active tracks.
  const isTrackAudible = (id: string) => {
    if (solo.size > 0) return solo.has(id)
    return !muted.has(id)
  }

  const toggleSolo = (id: string) => {
    setSolo((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleMute = (id: string) => {
    setMuted((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Chronophotographic bins per track + aggregate mixdown.
  const BINS = 64
  const { mixdown, mixMax, trackBins, arcs } = useMemo(() => {
    const dur = Math.max(1, now - since)
    const mix = Array(BINS).fill(0)
    const tb = new Map<string, number[]>()
    for (const tr of tracks) tb.set(tr.id, Array(BINS).fill(0))

    const idxMap = new Map(tracks.map((tr, i) => [tr.id, i]))
    const arcList: { mv: RawMove; x: number; y1: number; y2: number; audible: boolean }[] = []

    for (const mv of spanMoves) {
      const frac = Math.min(0.999, Math.max(0, (mv.at - since) / dur))
      const b = Math.min(BINS - 1, Math.floor(frac * BINS))
      const f = String(mv.from)
      const t = String(mv.to)
      const fi = idxMap.get(f)
      const ti = idxMap.get(t)
      const audible = (fi !== undefined && isTrackAudible(f)) || (ti !== undefined && isTrackAudible(t))
      if (audible) mix[b]++
      if (fi !== undefined) tb.get(f)![b]++
      if (ti !== undefined && ti !== fi) tb.get(t)![b]++
      if (fi !== undefined && ti !== undefined && fi !== ti) {
        arcList.push({ mv, x: frac, y1: fi, y2: ti, audible })
      }
    }

    // Thin arcs cleanly if huge, prioritizing audible & recent/diverse moves so SVG stays crisp and fast.
    let keptArcs = arcList.filter((a) => a.audible)
    if (keptArcs.length > 180) {
      const step = keptArcs.length / 180
      const sampled: typeof keptArcs = []
      for (let i = 0; i < 180; i++) sampled.push(keptArcs[Math.floor(i * step)])
      keptArcs = sampled
    }

    return { mixdown: mix, mixMax: Math.max(1, ...mix), trackBins: tb, arcs: keptArcs }
  }, [tracks, spanMoves, since, now, solo, muted])

  // Playhead inspection slice (+/- 3% of window around cursor).
  const cursorTime = since + playhead * (now - since)
  const sliceHalf = Math.max(10 * 60_000, (now - since) * 0.03)
  const sliceMoves = useMemo(() => {
    return spanMoves
      .filter((m) => Math.abs(m.at - cursorTime) <= sliceHalf && (isTrackAudible(String(m.from)) || isTrackAudible(String(m.to))))
      .sort((a, b) => Math.abs(a.at - cursorTime) - Math.abs(b.at - cursorTime))
      .slice(0, 14)
  }, [spanMoves, cursorTime, sliceHalf, solo, muted])

  const updatePlayheadFromClientX = (clientX: number) => {
    const el = trackAreaRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)))
    setPlayhead(frac)
  }

  // Bertin Permutable Matrix data (Sender -> Receiver).
  const matrix = useMemo(() => {
    const cellCounts = new Map<string, { total: number; byKind: Record<string, number> }>()
    const rowSum = new Map<string, number>()
    const colSum = new Map<string, number>()
    const activeIds = new Set(tracks.map((t) => t.id))

    for (const mv of spanMoves) {
      const f = String(mv.from)
      const t = String(mv.to)
      if (!activeIds.has(f) || !activeIds.has(t) || f === t) continue
      const k = `${f}>${t}`
      const cur = cellCounts.get(k) ?? { total: 0, byKind: {} }
      cur.total++
      cur.byKind[mv.kind] = (cur.byKind[mv.kind] ?? 0) + 1
      cellCounts.set(k, cur)
      rowSum.set(f, (rowSum.get(f) ?? 0) + 1)
      colSum.set(t, (colSum.get(t) ?? 0) + 1)
    }

    let ordered = tracks.filter((tr) => (rowSum.get(tr.id) ?? 0) + (colSum.get(tr.id) ?? 0) > 0)
    if (matrixOrder === "alpha") {
      ordered = [...ordered].sort((a, b) => a.name.localeCompare(b.name))
    } else if (matrixOrder === "volume") {
      ordered = [...ordered].sort((a, b) => (rowSum.get(b.id) ?? 0) + (colSum.get(b.id) ?? 0) - ((rowSum.get(a.id) ?? 0) + (colSum.get(a.id) ?? 0)))
    } else {
      // Barycenter seriation (3 sweeps) to pull tightly communicating organs onto the diagonal.
      let list = [...ordered]
      for (let pass = 0; pass < 3; pass++) {
        const pos = new Map(list.map((t, i) => [t.id, i]))
        list.sort((a, b) => {
          const bary = (id: string) => {
            let num = 0
            let den = 0
            for (const other of list) {
              const w = (cellCounts.get(`${id}>${other.id}`)?.total ?? 0) + (cellCounts.get(`${other.id}>${id}`)?.total ?? 0)
              if (w > 0) {
                num += w * (pos.get(other.id) ?? 0)
                den += w
              }
            }
            return den > 0 ? num / den : (pos.get(id) ?? 0)
          }
          return bary(a.id) - bary(b.id)
        })
      }
      ordered = list
    }

    let maxCell = 1
    for (const v of cellCounts.values()) if (v.total > maxCell) maxCell = v.total
    return { ordered, cellCounts, rowSum, colSum, maxCell }
  }, [tracks, spanMoves, matrixOrder])

  const ROW_H = 30
  const svgH = Math.max(1, tracks.length * ROW_H)
  const spanDays = Math.max(1, Math.round((now - since) / 86_400_000))
  const ticks = [0, 0.25, 0.5, 0.75, 1]

  return (
    <div className="flex flex-col gap-3" data-explorer-tape>
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={mode}
            onValueChange={(v) => v && setMode(v as Mode)}
            className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:text-xs"
          >
            <ToggleGroupItem value="score">Score</ToggleGroupItem>
            <ToggleGroupItem value="matrix">Routing matrix</ToggleGroupItem>
          </ToggleGroup>

          {mode === "matrix" && (
            <div className="flex items-center gap-1 text-[11px]">
              <span className="text-muted-foreground">Order:</span>
              {(
                [
                  ["seriate", "Seriate"],
                  ["volume", "Volume"],
                  ["alpha", "Name"],
                ] as [MatrixOrder, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setMatrixOrder(k)}
                  className={cn(
                    "rounded px-1.5 py-0.5 transition-colors",
                    matrixOrder === k ? "bg-foreground font-medium text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {(solo.size > 0 || muted.size > 0) && mode === "score" && (
            <button
              type="button"
              onClick={() => {
                setSolo(new Set())
                setMuted(new Set())
                onClearFocus?.()
              }}
              className="rounded border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Reset S/M
            </button>
          )}
        </div>

        {/* Compact color legend */}
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-amber-500" /> ask
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-sky-500" /> mail
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-emerald-500" /> job
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-violet-500" /> write
          </span>
        </div>
      </div>

      {!moves ? (
        <div className="h-64 animate-pulse rounded-lg border bg-muted/30" />
      ) : mode === "score" ? (
        <>
          {/* Polyphonic Score Surface */}
          <div className="overflow-hidden rounded-lg border bg-card/50">
            {/* Mixdown strip + time axis */}
            <div className="grid grid-cols-[150px_1fr] border-b bg-muted/20 sm:grid-cols-[190px_1fr]">
              <div className="flex flex-col justify-between border-r px-2.5 py-2">
                <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Mixdown</span>
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground">{spanMoves.length.toLocaleString()} moves</span>
              </div>
              <div
                ref={trackAreaRef}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  setDragging(true)
                  updatePlayheadFromClientX(e.clientX)
                }}
                onPointerMove={(e) => {
                  if (dragging) updatePlayheadFromClientX(e.clientX)
                }}
                onPointerUp={() => setDragging(false)}
                className="relative cursor-ew-resize select-none px-2 py-2"
              >
                <div className="flex h-9 items-end gap-[2px]">
                  {mixdown.map((v, i) => {
                    const pct = v > 0 ? Math.max(10, Math.round((v / mixMax) * 100)) : 2
                    return (
                      <div key={i} className="flex h-full flex-1 items-end">
                        <div style={{ height: `${pct}%` }} className={cn("w-full rounded-t-[1px]", v > 0 ? "bg-foreground/60" : "bg-muted")} />
                      </div>
                    )
                  })}
                </div>
                <div className="mt-1 flex justify-between font-mono text-[9.5px] text-muted-foreground tabular-nums">
                  {ticks.map((f) => (
                    <span key={f}>{formatSpanTick(since + f * (now - since), spanDays)}</span>
                  ))}
                </div>
                {/* Playhead marker in mixdown */}
                <div
                  style={{ left: `calc(${playhead * 100}% )` }}
                  className="pointer-events-none absolute inset-y-0 z-20 w-[1.5px] bg-brand"
                >
                  <div className="absolute -top-0.5 -left-1.5 size-3 rounded-full border-2 border-background bg-brand" />
                </div>
              </div>
            </div>

            {/* Synchronized tracks + vertical patch-cord overlay */}
            <div className="grid grid-cols-[150px_1fr] sm:grid-cols-[190px_1fr]">
              {/* Left track headers with Solo/Mute */}
              <div className="divide-y divide-border/50 border-r">
                {tracks.map((tr) => {
                  const audible = isTrackAudible(tr.id)
                  const isSolo = solo.has(tr.id)
                  const isMuted = muted.has(tr.id)
                  return (
                    <div
                      key={tr.id}
                      style={{ height: ROW_H }}
                      className={cn(
                        "flex items-center justify-between gap-1 px-2 text-xs transition-opacity",
                        !audible && "opacity-35",
                        tr.group === "max" && "bg-amber-500/[0.04]",
                        tr.group === "store" && "bg-muted/20",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => tr.numId && openThread(tr.numId)}
                        className={cn(
                          "min-w-0 flex-1 truncate text-left text-[11.5px]",
                          tr.numId ? "font-medium hover:underline" : "font-mono text-[10.5px] text-muted-foreground",
                        )}
                      >
                        {tr.name}
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => toggleSolo(tr.id)}
                          title="Solo track"
                          className={cn(
                            "flex size-4 items-center justify-center rounded text-[9.5px] font-semibold",
                            isSolo ? "bg-amber-500 text-black" : "text-muted-foreground hover:bg-muted",
                          )}
                        >
                          S
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleMute(tr.id)}
                          title="Mute track"
                          className={cn(
                            "flex size-4 items-center justify-center rounded text-[9.5px] font-semibold",
                            isMuted ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted",
                          )}
                        >
                          M
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* Right synchronized lanes + routing arcs + playhead hairline */}
              <div
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  setPlayhead(Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width))))
                }}
                className="relative cursor-crosshair overflow-hidden"
                style={{ height: svgH }}
              >
                {/* Track horizontal density bars */}
                <div className="divide-y divide-border/50">
                  {tracks.map((tr) => {
                    const bins = trackBins.get(tr.id) ?? []
                    const rowMax = Math.max(1, ...bins)
                    const audible = isTrackAudible(tr.id)
                    return (
                      <div
                        key={tr.id}
                        style={{ height: ROW_H }}
                        className={cn("flex items-center gap-[2px] px-2 transition-opacity", !audible && "opacity-20")}
                      >
                        {bins.map((v, i) => {
                          const h = v > 0 ? Math.max(4, Math.round((v / rowMax) * (ROW_H - 10))) : 0
                          return (
                            <div key={i} className="flex h-full flex-1 items-center justify-center">
                              {h > 0 ? (
                                <div
                                  style={{ height: h }}
                                  className={cn(
                                    "w-full rounded-[1px]",
                                    tr.group === "max"
                                      ? "bg-amber-500/75"
                                      : tr.group === "store"
                                        ? "bg-violet-500/60"
                                        : "bg-foreground/50",
                                  )}
                                />
                              ) : (
                                <div className="h-px w-full bg-border/40" />
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>

                {/* Vertical patch-cord routing arcs */}
                <svg viewBox={`0 0 1000 ${svgH}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
                  {arcs.map((a, i) => {
                    const x = 8 + a.x * 984
                    const y1 = a.y1 * ROW_H + ROW_H / 2
                    const y2 = a.y2 * ROW_H + ROW_H / 2
                    const bend = Math.min(28, Math.abs(y2 - y1) * 0.22) * (y2 > y1 ? 1 : -1)
                    const st = moveStyle(a.mv.kind)
                    const isHot = hoveredMove === a.mv
                    return (
                      <g key={`${a.mv.e}-${i}`} className="pointer-events-auto" onMouseEnter={() => setHoveredMove(a.mv)} onMouseLeave={() => setHoveredMove(null)}>
                        <path
                          d={`M ${x} ${y1} Q ${x + bend} ${(y1 + y2) / 2} ${x} ${y2}`}
                          fill="none"
                          stroke={st.stroke}
                          strokeWidth={isHot ? 2.4 : 1.15}
                          strokeOpacity={isHot ? 1 : 0.48}
                        />
                        <circle cx={x} cy={y2} r={isHot ? 3.2 : 2} fill={st.stroke} fillOpacity={isHot ? 1 : 0.72} />
                      </g>
                    )
                  })}
                </svg>

                {/* Playhead hairline */}
                <div style={{ left: `${playhead * 100}%` }} className="pointer-events-none absolute inset-y-0 z-20 w-[1.5px] bg-brand/85" />
              </div>
            </div>
          </div>

          {/* Playhead & Hover Readout Strip */}
          <div className="grid grid-cols-1 gap-3 rounded-lg border bg-card/40 p-3 sm:grid-cols-12">
            <div className="flex flex-col gap-1 sm:col-span-4">
              <div className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Playhead</div>
              <div className="font-mono text-sm font-semibold tabular-nums">
                {new Date(cursorTime).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {sliceMoves.length} moves in ±{Math.round(sliceHalf / 60_000)}m slice
              </div>
              {hoveredMove && (
                <div className="mt-1 rounded border bg-background/80 px-2 py-1 text-[11px]">
                  <span className="font-medium">{nodeName.get(String(hoveredMove.from)) ?? hoveredMove.from}</span>
                  <span className="mx-1 text-muted-foreground">→</span>
                  <span className="font-medium">{nodeName.get(String(hoveredMove.to)) ?? hoveredMove.to}</span>
                  <span className="ml-1.5 text-muted-foreground">
                    ({hoveredMove.kind} · {fmtClock(hoveredMove.at)})
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1 sm:col-span-8">
              <div className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Moves at cursor</div>
              {sliceMoves.length === 0 ? (
                <p className="text-xs text-muted-foreground">Quiet slice — drag the playhead over any burst in the mixdown.</p>
              ) : (
                <div className="grid max-h-32 grid-cols-1 gap-1 overflow-y-auto pr-1 text-[11.5px] sm:grid-cols-2">
                  {sliceMoves.map((m, i) => {
                    const st = moveStyle(m.kind)
                    const fn = nodeName.get(String(m.from)) ?? String(m.from)
                    const tn = nodeName.get(String(m.to)) ?? String(m.to)
                    return (
                      <div key={`${m.e}-${i}`} className="flex items-center justify-between gap-2 rounded bg-muted/30 px-2 py-1">
                        <span className="truncate">
                          <span className="font-medium">{fn}</span>
                          <span className="mx-1 text-muted-foreground">→</span>
                          <span className="font-medium">{tn}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
                          <span className={cn("rounded px-1 py-px", st.badge)}>{st.label}</span>
                          <span className="text-muted-foreground">{fmtClock(m.at)}</span>
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        /* Bertin Permutable Routing Matrix */
        <div className="flex flex-col gap-3 rounded-lg border bg-card/50 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              Rows send → columns receive ({matrix.ordered.length} active nodes · sorted by <span className="font-medium text-foreground">{matrixOrder}</span>)
            </span>
            {hoveredCell && (
              <span className="font-mono text-[11px] tabular-nums">
                {nodeName.get(hoveredCell.r)} → {nodeName.get(hoveredCell.c)}:{" "}
                <strong>{matrix.cellCounts.get(`${hoveredCell.r}>${hoveredCell.c}`)?.total ?? 0}</strong>
              </span>
            )}
          </div>

          {matrix.ordered.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">No cross-node routing in this window.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="border-collapse text-[11px] tabular-nums">
                <thead>
                  <tr>
                    <th className="w-36 pb-2 pr-2 text-left text-[10px] font-medium text-muted-foreground">From \ To</th>
                    {matrix.ordered.map((col) => (
                      <th
                        key={col.id}
                        className={cn(
                          "h-24 w-8 align-bottom pb-1.5 text-center font-normal transition-colors",
                          hoveredCell?.c === col.id ? "font-semibold text-foreground" : "text-muted-foreground",
                        )}
                      >
                        <div className="mx-auto w-5 -rotate-45 origin-bottom-left whitespace-nowrap text-left text-[10px]">
                          {col.name.slice(0, 14)}
                        </div>
                      </th>
                    ))}
                    <th className="pb-2 pl-6 text-right text-[10px] font-medium text-muted-foreground">Out</th>
                  </tr>
                </thead>
                <tbody>
                  {matrix.ordered.map((row) => (
                    <tr key={row.id}>
                      <td
                        className={cn(
                          "max-w-[144px] truncate py-0.5 pr-2 transition-colors",
                          hoveredCell?.r === row.id ? "font-semibold text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {row.numId ? (
                          <button type="button" onClick={() => openThread(row.numId!)} className="inline-flex items-center gap-1 hover:underline">
                            <span className="truncate">{row.name}</span>
                            <ArrowUpRight className="size-2.5 opacity-50" />
                          </button>
                        ) : (
                          row.name
                        )}
                      </td>
                      {matrix.ordered.map((col) => {
                        const cell = matrix.cellCounts.get(`${row.id}>${col.id}`)
                        const diag = row.id === col.id
                        const intensity = cell ? Math.max(0.16, Math.pow(cell.total / matrix.maxCell, 0.55)) : 0
                        const hot = hoveredCell?.r === row.id || hoveredCell?.c === col.id
                        return (
                          <td
                            key={col.id}
                            onMouseEnter={() => setHoveredCell({ r: row.id, c: col.id })}
                            onMouseLeave={() => setHoveredCell(null)}
                            title={cell ? `${row.name} → ${col.name}: ${cell.total}` : undefined}
                            className={cn("p-0.5 text-center", hot && "bg-muted/35")}
                          >
                            <div
                              style={
                                cell
                                  ? { backgroundColor: `color-mix(in oklab, var(--brand, #0284c7) ${Math.round(intensity * 85)}%, transparent)` }
                                  : undefined
                              }
                              className={cn(
                                "mx-auto flex size-6 items-center justify-center rounded-[3px] font-mono text-[10px]",
                                diag && "bg-muted/40",
                                cell ? "font-medium text-foreground" : "text-muted-foreground/25",
                              )}
                            >
                              {cell ? fmtCount(cell.total) : diag ? "·" : ""}
                            </div>
                          </td>
                        )
                      })}
                      <td className="pl-2 text-right font-mono text-[10.5px] text-muted-foreground">{matrix.rowSum.get(row.id) ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
