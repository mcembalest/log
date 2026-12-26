// Interactive Topos Sheaf view: brings web/src/components/teach/thread-map.svg to life on live Log data.
// Left spine = base space X (Main -> nested rooms as open squares -> artifacts as solid sheets, collapsible).
// Right field = conversation stalks/fibers (turns above/below axis), temporary worker spurs (dashed out, solid return),
// and cross-branch overlap curves styled by multi-valued Omega truth states (incorporated | read | submitted | queued).
import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRight, ChevronDown, ChevronRight, RefreshCw, Search, X } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { fmtClock, fmtRel, fmtUsd, openThread } from "@/components/explorer/types"
import {
  buildSheafLayout,
  fmtDur,
  STATE_META,
  trunc,
  TRUTH_META,
  useSheaf,
  type OmegaTruth,
  type SheafClient,
  type SheafEdge,
  type SheafState,
  type SheafWorker,
} from "@/components/explorer/sheaf-layout"
import { openModal } from "@/lib/modals"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

type Span = "1" | "7" | "30"
type HoverTarget =
  | { kind: "node"; id: number }
  | { kind: "edge"; edge: SheafEdge }
  | { kind: "worker"; worker: SheafWorker }
  | { kind: "client"; id: string }
  | null

export function SheafView() {
  const [savedSpan, setSpan] = useView<string>("sheaf.days", "1")
  const [showAll, setShowAll] = useState(false)
  const [stateFilter, setStateFilter] = useState<SheafState | null>(null)
  const [truthFilter, setTruthFilter] = useState<OmegaTruth | null>(null)
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set())
  const [query, setQuery] = useState("")
  const [nonce, setNonce] = useState(0)
  const [hovered, setHovered] = useState<HoverTarget>(null)
  const [pinned, setPinned] = useState<HoverTarget>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const span: Span = savedSpan === "1" || savedSpan === "30" ? savedSpan : "7"
  const days = Number(span)
  const { data, loading, failed } = useSheaf(days, nonce)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement | null)?.isContentEditable) return
      e.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const toggleCollapse = (id: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const byId = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data])
  const clientById = useMemo(() => new Map<string, SheafClient>((data?.clients ?? []).map((c) => [c.id, c])), [data])

  const layout = useMemo(
    () => (data ? buildSheafLayout({ data, byId, query, stateFilter, truthFilter, showAll, collapsed, days }) : null),
    [data, byId, query, stateFilter, truthFilter, showAll, collapsed, days],
  )

  const activeTarget = hovered ?? pinned
  const focusNodeId =
    activeTarget?.kind === "node"
      ? activeTarget.id
      : activeTarget?.kind === "worker"
        ? activeTarget.worker.thread
        : null
  const focusEdgeId = activeTarget?.kind === "edge" ? activeTarget.edge.id : null
  const focusWorkerId = activeTarget?.kind === "worker" ? activeTarget.worker.id : null
  const focusClientId = activeTarget?.kind === "client" ? activeTarget.id : null
  const focusedClientTargets = useMemo(() => {
    if (!focusClientId || !layout) return null
    const pc = layout.placedClients.find((c) => c.client.id === focusClientId)
    if (!pc) return null
    return new Set(pc.edges.map((e) => e.targetRow.node.id))
  }, [focusClientId, layout])

  const openWorker = (w: SheafWorker) => {
    openModal({ kind: "sheet", cel: w.cel ? { label: w.cel } : { worker: w.name } })
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col [--sheaf-inc:#c04a22] [--sheaf-read:#475569] [--sheaf-sub:#0284c7] [--sheaf-que:#d97706] [--sheaf-unk:#94a3b8] [--sheaf-teal:#0d6e66] [--sheaf-client:#2b5c8f] [--sheaf-ink:#24303a] [--sheaf-axis:#cbd5e1] dark:[--sheaf-inc:#ea7043] dark:[--sheaf-read:#94a3b8] dark:[--sheaf-sub:#38bdf8] dark:[--sheaf-que:#f59e0b] dark:[--sheaf-unk:#64748b] dark:[--sheaf-teal:#2dd4bf] dark:[--sheaf-client:#60a5fa] dark:[--sheaf-ink:#e2e8f0] dark:[--sheaf-axis:#334155]"
      data-sheaf
    >
      {/* Top control bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={span}
            onValueChange={(v) => v && setSpan(v as Span)}
            className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:font-mono [&_button]:text-xs"
            data-sheaf-span
          >
            <ToggleGroupItem value="1">24h</ToggleGroupItem>
            <ToggleGroupItem value="7">7d</ToggleGroupItem>
            <ToggleGroupItem value="30">30d</ToggleGroupItem>
          </ToggleGroup>

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={showAll ? "all" : "active"}
            onValueChange={(v) => v && setShowAll(v === "all")}
            className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:text-xs"
            data-sheaf-scope
          >
            <ToggleGroupItem value="active">Active</ToggleGroupItem>
            <ToggleGroupItem value="all">All{data ? ` (${data.nodes.length})` : ""}</ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="flex flex-1 items-center justify-end gap-1.5 sm:flex-initial">
          <div className="relative flex-1 sm:w-52 sm:flex-initial">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation()
                  if (query) setQuery("")
                  else searchRef.current?.blur()
                }
              }}
              placeholder="Filter rooms or files (/)"
              className="h-7 w-full rounded-md border bg-background pr-7 pl-8 text-xs outline-none placeholder:text-muted-foreground/70 focus:border-foreground/40"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setQuery("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setNonce((n) => n + 1)}
            title="Refresh live sheaf"
            aria-label="Refresh live sheaf"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {/* Tufte legend & clickable state / Omega truth filters */}
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b bg-muted/20 px-3 py-1.5 text-[11px] sm:px-5">
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Nodes</span>
            {(["running", "gated", "blocked", "idle", "muted"] as SheafState[]).map((st) => {
              const n = data.counts.states[st]
              if (st === "muted" && !showAll && stateFilter !== "muted") return null
              const on = stateFilter === st
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStateFilter(on ? null : st)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors",
                    on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <span className={cn("size-2 rounded-full", on ? "bg-background" : STATE_META[st].dot)} />
                  <span>{STATE_META[st].label}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-75">{n}</span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Ω truth</span>
            {(["incorporated", "read", "submitted", "queued"] as OmegaTruth[]).map((tr) => {
              const n = data.counts.truths[tr]
              const on = truthFilter === tr
              const meta = TRUTH_META[tr]
              return (
                <button
                  key={tr}
                  type="button"
                  title={`${meta.label}: ${meta.desc}`}
                  onClick={() => setTruthFilter(on ? null : tr)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors",
                    on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <svg width="16" height="8" viewBox="0 0 16 8" className="shrink-0">
                    <line
                      x1="0"
                      y1="4"
                      x2="11"
                      y2="4"
                      stroke={on ? "currentColor" : meta.stroke}
                      strokeWidth="1.75"
                      strokeDasharray={meta.dash}
                    />
                    {meta.capDot ? (
                      <circle cx="13" cy="4" r="2" fill="var(--background)" stroke={on ? "currentColor" : meta.stroke} strokeWidth="1.5" />
                    ) : meta.filledHead ? (
                      <path d="M15.5 4L10 1.2v5.6z" fill={on ? "currentColor" : meta.stroke} />
                    ) : (
                      <path d="M10.5 1.5L14.5 4L10.5 6.5" fill="none" stroke={on ? "currentColor" : meta.stroke} strokeWidth="1.5" />
                    )}
                  </svg>
                  <span>{meta.label}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-75">{n}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Interactive SVG Sheaf canvas */}
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-background">
        {failed ? (
          <div className="p-8 text-center text-sm text-muted-foreground">Couldn't load live Sheaf data.</div>
        ) : !layout ? (
          <div className="flex flex-col gap-2.5 p-4 sm:p-6">
            <Skeleton className="h-8 w-full rounded-md bg-muted/40" />
            <Skeleton className="h-[420px] w-full rounded-md bg-muted/40" />
          </div>
        ) : layout.rows.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted-foreground">No threads match that filter.</div>
        ) : (
          <div className="min-w-[760px] px-2 py-2 sm:px-4">
            <svg
              viewBox={`0 0 ${layout.SVG_W} ${layout.totalH}`}
              className="block h-auto w-full select-none"
              role="img"
              aria-label="Live Topos Sheaf: base space hierarchy, conversation stalks, worker spurs, and cross-branch truth curves"
              onClick={() => setPinned(null)}
            >
              {/* Time-axis ticks and faint vertical gridlines */}
              <g>
                {layout.ticks.map((tk, i) => (
                  <g key={i}>
                    <line
                      x1={tk.x}
                      y1={24}
                      x2={tk.x}
                      y2={layout.totalH - 12}
                      stroke="currentColor"
                      strokeOpacity={i === layout.ticks.length - 1 ? 0.16 : 0.06}
                      strokeWidth={1}
                    />
                    <text
                      x={tk.x}
                      y={16}
                      textAnchor={i === 0 ? "start" : i === layout.ticks.length - 1 ? "end" : "middle"}
                      className="fill-muted-foreground font-mono text-[10px]"
                    >
                      {tk.label}
                    </text>
                  </g>
                ))}
                {layout.hasClients && (
                  <>
                    <text x={12} y={16} className="fill-muted-foreground font-mono text-[10px] tracking-wider uppercase">
                      clients
                    </text>
                    <line
                      x1={layout.BOUNDARY_X}
                      y1={24}
                      x2={layout.BOUNDARY_X}
                      y2={layout.totalH - 12}
                      stroke="var(--sheaf-axis)"
                      strokeWidth={1.25}
                      strokeDasharray="3 4"
                    />
                  </>
                )}
                <text x={layout.NODE_X0 - 8} y={16} className="fill-muted-foreground font-mono text-[10px] tracking-wider uppercase">
                  base space X
                </text>
              </g>

              {/* Layer 0b: Boundary clients (Log web / PWA + real scoped MCP grants & provenance) */}
              {layout.hasClients && (
                <g data-sheaf-clients>
                  {layout.placedClients.map((pc) => {
                    const c = pc.client
                    const isWeb = c.kind === "web"
                    const isHistorical = c.status === "historical"
                    const isConnected = c.status === "connected"
                    const isClientFocused = focusClientId === c.id
                    const touchesFocusedNode = focusNodeId != null && pc.edges.some((e) => e.targetRow.node.id === focusNodeId)
                    const anyFocus = focusClientId != null || focusNodeId != null || focusEdgeId != null || focusWorkerId != null
                    const opacity = anyFocus ? (isClientFocused || touchesFocusedNode ? 1 : 0.18) : isHistorical ? 0.62 : 0.96
                    const baseStroke = isWeb ? "var(--sheaf-ink)" : isHistorical ? "var(--sheaf-unk)" : "var(--sheaf-client)"

                    return (
                      <g
                        key={`client-${c.id}`}
                        data-sheaf-client={c.id}
                        opacity={opacity}
                        className="cursor-pointer transition-opacity duration-150"
                        onMouseEnter={() => setHovered({ kind: "client", id: c.id })}
                        onMouseLeave={() => setHovered((h) => (h?.kind === "client" && h.id === c.id ? null : h))}
                        onClick={(e) => {
                          e.stopPropagation()
                          setPinned((p) => (p?.kind === "client" && p.id === c.id ? null : { kind: "client", id: c.id }))
                        }}
                      >
                        <rect x={4} y={pc.y - 12} width={layout.CLIENT_X + 6} height={24} fill="transparent" />
                        {pc.edges.map((ce) => {
                          const targetX = layout.NODE_X0 + Math.min(ce.targetRow.depth, 5) * layout.STEP_X - (ce.targetRow.node.id === data?.root ? 12 : 9)
                          const x1 = layout.CLIENT_X + 6
                          const y1 = pc.y
                          const x2 = targetX
                          const y2 = ce.targetRow.y
                          const cx1 = layout.BOUNDARY_X + 2
                          const cx2 = Math.max(layout.BOUNDARY_X + 6, x2 - 22)
                          const d = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`
                          // Solid active packet edge requires local web or observed activity on a currently granted thread.
                          // Current grant without observed packets uses dashed client stroke (scoped); historical-only uses dotted neutral.
                          const isEdgeHist = ce.edgeKind === "historical"
                          const isEdgeSolid = ce.edgeKind === "web" || ce.edgeKind === "active"
                          const edgeStroke = isEdgeHist ? "var(--sheaf-unk)" : baseStroke
                          const edgeDash = isEdgeSolid ? undefined : isEdgeHist ? "2 3.5" : "5 3.5"
                          const edgeHighlight = isClientFocused || focusNodeId === ce.targetRow.node.id
                          return (
                            <g key={`ce-${c.id}-${ce.targetRow.node.id}`}>
                              <path
                                d={d}
                                fill="none"
                                stroke={edgeStroke}
                                strokeWidth={edgeHighlight ? 2.2 : isEdgeSolid ? 1.7 : isEdgeHist ? 1.25 : 1.45}
                                strokeDasharray={edgeDash}
                                strokeOpacity={isEdgeSolid ? (edgeHighlight ? 1 : 0.84) : isEdgeHist ? 0.6 : 0.78}
                              />
                              {isEdgeSolid ? (
                                <path d={`M ${x2 + 2} ${y2} L ${x2 - 5} ${y2 - 3.2} V ${y2 + 3.2} Z`} fill={edgeStroke} fillOpacity={edgeHighlight ? 1 : 0.88} />
                              ) : isEdgeHist ? (
                                <circle cx={x2 - 1} cy={y2} r={2.4} fill="var(--background)" stroke={edgeStroke} strokeWidth={1.35} />
                              ) : (
                                <path d={`M ${x2 - 4.5} ${y2 - 3} L ${x2 + 1} ${y2} L ${x2 - 4.5} ${y2 + 3}`} fill="none" stroke={edgeStroke} strokeWidth={1.45} />
                              )}
                            </g>
                          )
                        })}

                        {isWeb ? (
                          <rect
                            x={layout.CLIENT_X - 4.5}
                            y={pc.y - 4.5}
                            width={9}
                            height={9}
                            rx={2}
                            fill={baseStroke}
                          />
                        ) : (
                          <circle
                            cx={layout.CLIENT_X}
                            cy={pc.y}
                            r={4.5}
                            fill={isConnected ? baseStroke : "var(--background)"}
                            stroke={baseStroke}
                            strokeWidth={1.85}
                            strokeDasharray={isHistorical ? "2 2" : undefined}
                          />
                        )}

                        <text
                          x={layout.CLIENT_X - 10}
                          y={pc.y + 3.5}
                          textAnchor="end"
                          className={cn(
                            "text-[11px]",
                            isWeb ? "font-semibold" : "font-medium",
                            isClientFocused ? "fill-foreground underline" : isHistorical ? "fill-muted-foreground italic" : "fill-foreground/90",
                          )}
                        >
                          {trunc(c.label, 14)}
                        </text>
                      </g>
                    )
                  })}
                </g>
              )}

              {/* Layer 1: Conversation stalk axes & turn ticks */}
              <g>
                {layout.rows.map((r) => {
                  const n = r.node
                  const isFocused = focusNodeId === n.id || Boolean(focusedClientTargets?.has(n.id))
                  const isDimmed =
                    (focusClientId != null && !focusedClientTargets?.has(n.id)) ||
                    (focusNodeId != null &&
                      !isFocused &&
                      !layout.visEdges.some(
                        (ve) =>
                          (ve.fromRow.node.id === focusNodeId && ve.toRow.node.id === n.id) ||
                          (ve.toRow.node.id === focusNodeId && ve.fromRow.node.id === n.id),
                      )) ||
                    (focusEdgeId != null &&
                      !layout.visEdges.some((ve) => ve.edge.id === focusEdgeId && (ve.fromRow.node.id === n.id || ve.toRow.node.id === n.id)))
                  const teal = n.state === "running" || isFocused
                  const muted = n.state === "muted"
                  const opacity = isDimmed ? 0.22 : muted ? 0.45 : 1

                  return (
                    <g key={`stalk-${n.id}`} opacity={opacity} className="transition-opacity duration-150">
                      {isFocused && (
                        <rect
                          x={layout.hasClients ? layout.BOUNDARY_X + 4 : 4}
                          y={r.y - 16}
                          width={layout.SVG_W - (layout.hasClients ? layout.BOUNDARY_X + 8 : 8)}
                          height={32}
                          rx={6}
                          className="fill-muted/45"
                        />
                      )}
                      <line
                        x1={layout.TRACK_X0}
                        y1={r.y}
                        x2={layout.TRACK_X1}
                        y2={r.y}
                        stroke={teal ? "var(--sheaf-teal)" : "var(--sheaf-axis)"}
                        strokeWidth={teal ? 2.25 : 1.25}
                        strokeDasharray={muted ? "2 4" : undefined}
                      />
                      {n.turns.map((t, idx) => {
                        const x = layout.timeToX(t.at)
                        const len = t.side === "in" ? 4 + t.w * 3.5 : 6 + t.w * 5.5
                        const clampedLen = Math.min(len, Math.max(3, layout.TRACK_X1 - x))
                        const ty = t.side === "in" ? r.y - 5.5 : r.y + 5.5
                        return (
                          <line
                            key={idx}
                            x1={x}
                            y1={ty}
                            x2={x + clampedLen}
                            y2={ty}
                            stroke={teal ? "var(--sheaf-teal)" : "var(--sheaf-ink)"}
                            strokeOpacity={t.side === "in" ? (teal ? 0.92 : 0.55) : teal ? 0.42 : 0.24}
                            strokeWidth={3.5}
                            strokeLinecap="butt"
                          />
                        )
                      })}
                    </g>
                  )
                })}
              </g>

              {/* Layer 2: Base space hierarchy stems */}
              <g fill="none" stroke="var(--sheaf-ink)" strokeOpacity={0.22} strokeWidth={1.5}>
                {layout.rows.map((r) => {
                  if (r.node.home == null) return null
                  const parent = layout.rowById.get(r.node.home)
                  if (!parent) return null
                  const x1 = layout.NODE_X0 + Math.min(parent.depth, 5) * layout.STEP_X
                  const x2 = layout.NODE_X0 + Math.min(r.depth, 5) * layout.STEP_X - 8
                  const mx = x1 + (x2 - x1) * 0.55
                  return <path key={`stem-${r.node.id}`} d={`M ${x1} ${parent.y + 7} C ${x1} ${r.y}, ${mx} ${r.y}, ${x2} ${r.y}`} />
                })}
              </g>

              {/* Layer 3: Temporary worker spurs */}
              <g>
                {layout.rows.map((r) =>
                  r.workers.map((w) => {
                    const running = w.ended == null && (w.status === "running" || w.status === "queued" || w.status === "active")
                    const rawStart = layout.timeToX(w.started)
                    const rawEnd = w.ended != null ? layout.timeToX(w.ended) : layout.TRACK_X1 - 6
                    const minSpan = running ? 28 : 42
                    const xEnd = Math.min(layout.TRACK_X1 - 4, Math.max(rawStart + minSpan, rawEnd))
                    const xStart = Math.max(layout.TRACK_X0 + 8, Math.min(rawStart, xEnd - minSpan))
                    const ySpur = r.y - 12 - w.lane * layout.SPUR_STEP
                    const failedW = w.status === "failed" || w.status === "error"
                    const xMid = running ? xEnd - 4 : xStart + (xEnd - xStart) * 0.5
                    const xShoulderL = Math.min(xMid - 4, xStart + 14)
                    const xShoulderR = Math.max(xMid + 4, xEnd - 14)
                    const isFocused = focusWorkerId === w.id || focusNodeId === r.node.id
                    const isDimmed = (focusNodeId != null || focusEdgeId != null || focusWorkerId != null || focusClientId != null) && !isFocused
                    const color = failedW ? "#dc2626" : "var(--sheaf-teal)"
                    return (
                      <g
                        key={`w-${w.id}`}
                        opacity={isDimmed ? 0.14 : 0.92}
                        className="cursor-pointer transition-opacity duration-150"
                        onMouseEnter={() => setHovered({ kind: "worker", worker: w })}
                        onMouseLeave={() => setHovered((h) => (h?.kind === "worker" && h.worker.id === w.id ? null : h))}
                        onClick={(e) => {
                          e.stopPropagation()
                          openWorker(w)
                        }}
                      >
                        <path
                          d={`M ${xStart} ${r.y} C ${xStart + 9} ${r.y}, ${xStart + 5} ${ySpur}, ${xShoulderL} ${ySpur} H ${xMid}`}
                          fill="none"
                          stroke={color}
                          strokeWidth={1.5}
                          strokeDasharray="2.5 3.5"
                        />
                        {!running && (
                          <>
                            <path
                              d={`M ${xMid} ${ySpur} H ${xShoulderR} C ${xEnd - 5} ${ySpur}, ${xEnd - 9} ${r.y}, ${xEnd} ${r.y}`}
                              fill="none"
                              stroke={color}
                              strokeWidth={1.75}
                            />
                            <circle cx={xEnd} cy={r.y} r={2.8} fill={color} />
                          </>
                        )}
                        <circle cx={xStart} cy={r.y} r={2.6} fill="var(--background)" stroke={color} strokeWidth={1.5} />
                        {running && <circle cx={xMid} cy={ySpur} r={7} fill="none" stroke={color} strokeOpacity={0.35} strokeWidth={1.4} className="animate-pulse" />}
                        <circle cx={xMid} cy={ySpur} r={3.6} fill="var(--background)" stroke={color} strokeWidth={1.75} />
                        <path d={`M ${xStart} ${r.y} L ${xMid} ${ySpur} L ${xEnd} ${r.y}`} fill="none" stroke="transparent" strokeWidth={12} />
                      </g>
                    )
                  }),
                )}
              </g>

              {/* Layer 4: Cross-branch overlap curves with Omega multi-valued truth states */}
              <g>
                {layout.visEdges.map(({ edge, fromRow, toRow, count }, idx) => {
                  const meta = TRUTH_META[edge.truth]
                  const xBase = layout.timeToX(edge.at)
                  const x1 = Math.min(layout.TRACK_X1 - 28, xBase)
                  const dx = Math.min(36, Math.max(18, Math.abs(toRow.y - fromRow.y) * 0.14))
                  const x2 = Math.min(layout.TRACK_X1 - 6, x1 + dx)
                  const y1 = fromRow.y
                  const y2 = toRow.y
                  const cx1 = x1 + (x2 - x1) * 0.65
                  const cx2 = x1 + (x2 - x1) * 0.35
                  const d = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`

                  const incident = focusNodeId != null && (fromRow.node.id === focusNodeId || toRow.node.id === focusNodeId)
                  const exact = focusEdgeId === edge.id
                  const anyFocus = focusNodeId != null || focusEdgeId != null || focusWorkerId != null || focusClientId != null
                  const isOlder = idx < layout.visEdges.length - 36
                  const baseOpacity =
                    edge.truth === "queued" || edge.truth === "submitted"
                      ? 0.92
                      : edge.truth === "incorporated"
                        ? isOlder
                          ? 0.28
                          : 0.72
                        : isOlder
                          ? 0.2
                          : 0.5
                  const opacity = anyFocus ? (exact || incident ? 1 : 0.08) : baseOpacity
                  const strokeW = exact || incident ? 2.4 : count > 2 ? 2.15 : edge.truth === "incorporated" ? 1.85 : 1.55

                  return (
                    <g
                      key={edge.id}
                      opacity={opacity}
                      className="cursor-pointer transition-opacity duration-150"
                      onMouseEnter={() => setHovered({ kind: "edge", edge })}
                      onMouseLeave={() => setHovered((h) => (h?.kind === "edge" && h.edge.id === edge.id ? null : h))}
                      onClick={(e) => {
                        e.stopPropagation()
                        setPinned((p) => (p?.kind === "edge" && p.edge.id === edge.id ? null : { kind: "edge", edge }))
                      }}
                    >
                      <path d={d} fill="none" stroke="var(--background)" strokeWidth={strokeW + 4} pathLength={100} strokeDasharray="0 12 76 100" />
                      <path d={d} fill="none" stroke={meta.stroke} strokeWidth={strokeW} strokeDasharray={meta.dash} />
                      <circle cx={x1} cy={y1} r={2.8} fill={meta.stroke} />
                      {meta.capDot ? (
                        <circle cx={x2} cy={y2} r={3.3} fill="var(--background)" stroke={meta.stroke} strokeWidth={1.7} />
                      ) : meta.filledHead ? (
                        <path d={`M ${x2 + 4} ${y2} L ${x2 - 4.5} ${y2 - 3.6} V ${y2 + 3.6} Z`} fill={meta.stroke} />
                      ) : (
                        <path d={`M ${x2 - 4.5} ${y2 - 3.6} L ${x2 + 2} ${y2} L ${x2 - 4.5} ${y2 + 3.6}`} fill="none" stroke={meta.stroke} strokeWidth={1.65} />
                      )}
                      {count > 1 && (exact || incident) && (
                        <text x={(x1 + x2) / 2 + 5} y={(y1 + y2) / 2} className="fill-foreground font-mono text-[9px] font-semibold">
                          ×{count}
                        </text>
                      )}
                      <path d={d} fill="none" stroke="transparent" strokeWidth={12} />
                    </g>
                  )
                })}
              </g>

              {/* Layer 5: Base space nodes */}
              <g>
                {layout.rows.map((r) => {
                  const n = r.node
                  const nx = layout.NODE_X0 + Math.min(r.depth, 5) * layout.STEP_X
                  const isRoot = n.id === data?.root
                  const isFocused = focusNodeId === n.id || Boolean(focusedClientTargets?.has(n.id))
                  const isClientDimmed = focusClientId != null && !focusedClientTargets?.has(n.id)
                  const isRunning = n.state === "running"
                  const isGated = n.state === "gated"
                  const isBlocked = n.state === "blocked"
                  const isMuted = n.state === "muted"
                  const labelX = nx + (isRoot ? 15 : 13)
                  const maxChars = Math.max(9, Math.floor((layout.TRACK_X0 - labelX - 18) / 6.3))
                  const strokeColor = isRunning ? "var(--sheaf-teal)" : isGated ? "#d97706" : "var(--sheaf-ink)"

                  return (
                    <g
                      key={`node-${n.id}`}
                      opacity={isClientDimmed ? 0.25 : isMuted && !isFocused ? 0.52 : 1}
                      onMouseEnter={() => setHovered({ kind: "node", id: n.id })}
                      onMouseLeave={() => setHovered((h) => (h?.kind === "node" && h.id === n.id ? null : h))}
                    >
                      {r.hasChildren && (
                        <g
                          className="cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleCollapse(n.id)
                          }}
                        >
                          <rect x={nx - 22} y={r.y - 9} width={14} height={18} fill="transparent" />
                          {r.hiddenChildren > 0 ? (
                            <ChevronRight x={nx - 21} y={r.y - 6} width={12} height={12} className="text-muted-foreground" />
                          ) : (
                            <ChevronDown x={nx - 21} y={r.y - 6} width={12} height={12} className="text-muted-foreground" />
                          )}
                        </g>
                      )}

                      <g
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation()
                          openThread(n.id)
                        }}
                      >
                        {isRunning && (
                          <circle cx={nx} cy={r.y} r={12.5} fill="none" stroke="var(--sheaf-teal)" strokeOpacity={0.35} strokeWidth={1.5} className="animate-pulse" />
                        )}

                        {isRoot ? (
                          <>
                            <rect x={nx - 9} y={r.y - 9} width={18} height={18} fill="var(--background)" stroke={strokeColor} strokeWidth={2.2} />
                            <rect x={nx - 3.5} y={r.y - 3.5} width={7} height={7} fill={strokeColor} />
                          </>
                        ) : n.room ? (
                          <rect
                            x={nx - 6.5}
                            y={r.y - 6.5}
                            width={13}
                            height={13}
                            fill="var(--background)"
                            stroke={strokeColor}
                            strokeWidth={isFocused ? 2.4 : 1.9}
                          />
                        ) : (
                          <path
                            d={`M ${nx - 5.5} ${r.y - 7} h 6.5 l 4.5 4.5 v 9.5 h -11 z`}
                            fill={isMuted ? "var(--background)" : strokeColor}
                            stroke={isMuted ? strokeColor : "var(--background)"}
                            strokeWidth={isMuted ? 1.5 : 1.8}
                            paintOrder="stroke"
                          />
                        )}

                        {(isGated || isBlocked) && (
                          <circle cx={nx + 7.5} cy={r.y - 7} r={3} fill={isGated ? "#f59e0b" : "#0284c7"} stroke="var(--background)" strokeWidth={1.2} />
                        )}

                        <text
                          x={labelX}
                          y={r.y + 3.5}
                          className={cn("text-[11px]", isRoot || n.room ? "font-semibold" : "font-normal", isFocused ? "fill-foreground underline" : "fill-foreground/90")}
                        >
                          {trunc(n.title, maxChars)}
                        </text>

                        {r.hiddenChildren > 0 && (
                          <text x={layout.TRACK_X0 - 6} y={r.y + 3.5} textAnchor="end" className="fill-muted-foreground font-mono text-[10px]">
                            +{r.hiddenChildren}
                          </text>
                        )}
                      </g>
                    </g>
                  )
                })}
              </g>
            </svg>
          </div>
        )}
      </div>

      {/* Concise local detail bar (Tufte footer HUD) */}
      <div className="shrink-0 border-t bg-muted/25 px-3 py-2 text-xs sm:px-5" data-sheaf-detail>
        {activeTarget?.kind === "client" ? (() => {
          const c = clientById.get(activeTarget.id)
          if (!c) return null
          const pc = layout?.placedClients.find((x) => x.client.id === c.id)
          const latestEv = c.evidence[0]
          const historicalIds = c.historicalThreads ?? []
          const scopeBadge =
            c.kind === "web"
              ? "local web"
              : c.status === "historical"
                ? "historical · no active grant"
                : c.readOnly
                  ? "MCP read-only"
                  : "MCP read + send"
          return (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{c.label}</span>
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-[10px] font-medium",
                    c.status === "historical"
                      ? "bg-muted text-muted-foreground"
                      : "bg-sky-500/12 text-sky-700 dark:text-sky-300",
                  )}
                >
                  {scopeBadge}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {c.threads.length > 0 ? `${c.threads.length} granted` : "0 granted"}
                  {historicalIds.length > 0 ? ` · ${historicalIds.length} historical` : ""}
                  {c.eventCount > 0 ? ` · ${c.eventCount} ${c.kind === "web" ? "turns" : "MCP msgs"}` : " · no msgs in window"}
                  {c.lastAt ? ` · ${fmtRel(c.lastAt, data?.now)}` : ""}
                  {pc && pc.hiddenTargets > 0 ? ` · +${pc.hiddenTargets} muted` : ""}
                </span>
                {latestEv?.preview && <span className="max-w-sm truncate text-muted-foreground">{latestEv.preview}</span>}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {c.threads.slice(0, 4).map((tid) => {
                  const tn = byId.get(tid)
                  const canSend = c.kind === "web" || c.send.includes(tid)
                  return (
                    <button
                      key={`cur-${tid}`}
                      type="button"
                      onClick={() => openThread(tid)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
                    >
                      <span>{tn?.title ?? `#${tid}`}</span>
                      {c.kind === "mcp" && <span className="font-mono text-[9.5px] text-muted-foreground">{canSend ? "rw" : "r"}</span>}
                      <ArrowUpRight className="size-3" />
                    </button>
                  )
                })}
                {historicalIds.slice(0, 3).map((tid) => {
                  const tn = byId.get(tid)
                  return (
                    <button
                      key={`hist-${tid}`}
                      type="button"
                      onClick={() => openThread(tid)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-dashed bg-background/60 px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <span>{tn?.title ?? `#${tid}`}</span>
                      <span className="font-mono text-[9.5px]">past</span>
                      <ArrowUpRight className="size-3" />
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })() : activeTarget?.kind === "node" ? (() => {
          const n = byId.get(activeTarget.id)
          if (!n) return null
          const inc = data?.edges.filter((e) => e.from === n.id || e.to === n.id).length ?? 0
          const parent = n.home != null ? byId.get(n.home) : undefined
          return (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{n.title}</span>
                {parent && <span className="text-muted-foreground">in {parent.title}</span>}
                <span className={cn("rounded px-1.5 py-0.5 font-mono text-[10px] font-medium", STATE_META[n.state].badge)}>
                  {n.state}
                  {n.stateReason ? ` · ${n.stateReason}` : ""}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {n.turnCount} turns · {fmtUsd(n.usd)} · {inc} edges{n.openTodos ? ` · ${n.openTodos} open todos` : ""} · {fmtRel(n.lastAt, data?.now)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => openThread(n.id)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
              >
                Open {n.room ? "room" : "thread"}
                <ArrowUpRight className="size-3" />
              </button>
            </div>
          )
        })() : activeTarget?.kind === "worker" ? (() => {
          const w = activeTarget.worker
          const owner = byId.get(w.thread)
          const dur = fmtDur((w.ended ?? data?.now ?? Date.now()) - w.started)
          return (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{w.name}</span>
                {owner && <span className="text-muted-foreground">from {owner.title}</span>}
                <span className="rounded bg-teal-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-teal-700 dark:text-teal-300">
                  {w.status}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {dur} · {fmtUsd(w.cost)}
                  {w.cel ? ` · cel ${w.cel}` : ""}
                </span>
              </div>
              <button
                type="button"
                onClick={() => openWorker(w)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
              >
                Open worker
                <ArrowUpRight className="size-3" />
              </button>
            </div>
          )
        })() : activeTarget?.kind === "edge" ? (() => {
          const e = activeTarget.edge
          const fromN = byId.get(e.from)
          const toN = byId.get(e.to)
          const meta = TRUTH_META[e.truth]
          return (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <button type="button" onClick={() => openThread(e.from)} className="cursor-pointer font-medium text-foreground hover:underline">
                  {fromN?.title ?? `#${e.from}`}
                </button>
                <span className="text-muted-foreground">→</span>
                <button type="button" onClick={() => openThread(e.to)} className="cursor-pointer font-medium text-foreground hover:underline">
                  {toN?.title ?? `#${e.to}`}
                </button>
                <span className={cn("rounded px-1.5 py-0.5 font-mono text-[10px] font-medium", meta.badge)}>
                  Ω {meta.label}
                </span>
                {e.applied && <span className="font-mono text-[11px] text-foreground/80">{e.applied}</span>}
                <span className="font-mono text-[10px] text-muted-foreground">{e.kind} · {fmtClock(e.at)}</span>
                {Boolean(e.refsOk || e.refsBad) && (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {e.refsOk ? `✓${e.refsOk}` : ""}{e.refsBad ? ` ✗${e.refsBad}` : ""}
                  </span>
                )}
                {e.preview && <span className="max-w-md truncate text-muted-foreground">{e.preview}</span>}
              </div>
            </div>
          )
        })() : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
            <span>
              <span className="font-medium text-foreground">Sheaf</span> — click any client, room, artifact, or worker to inspect or open it; hover or click a curve for its Ω truth state.
            </span>
            {data && (
              <span className="font-mono text-[11px] tabular-nums">
                {data.clients?.length ? `${data.clients.length} clients · ` : ""}{layout?.rows.length ?? 0}/{data.nodes.length} nodes · {data.workers.length} workers · {data.edges.length} cross-branch edges
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
