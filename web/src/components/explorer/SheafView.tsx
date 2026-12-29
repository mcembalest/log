// Topos Timeweave lens (formerly "Timeline" / "Sheaf"): brings web/src/components/teach/thread-map.svg to life on live Log data.
// Left spine = threads (Main -> nested rooms as open squares -> artifacts as solid sheets, collapsible).
// Right field = conversation stalks/fibers (turns above/below axis), temporary worker spurs (dashed out, solid return),
// and cross-branch curves styled by delivery state (incorporated | read | submitted | queued).
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react"
import { ChevronDown, ChevronRight, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { BrandMarkSvg } from "@/components/BrandMarks"
import { openThread } from "@/components/explorer/types"
import { SheafDetailBar, type SheafTarget } from "@/components/explorer/SheafDetailBar"
import type { SharedTimeFocus } from "@/components/explorer/TimewireView"
import {
  buildSheafLayout,
  STATE_META,
  trunc,
  TRUTH_META,
  useExplorerBounds,
  useSheaf,
  type OmegaTruth,
  type SheafClient,
  type SheafMode,
  type SheafState,
  type SheafWorker,
} from "@/components/explorer/sheaf-layout"
import {
  classifyTimelineWheel,
  parseSheafSpan,
  parseTimelineQuery,
  removeQueryChip,
  selectActivityHistogram,
  sheafSpanDurationMs,
  slideTimeWindow,
  toggleQueryToken,
  zoomTimeWindow,
  type SheafSpan,
  type TimeWindow,
} from "@/components/explorer/sheaf-query"
import { TimeBrushBar } from "@/components/explorer/TimeBrushBar"
import { cubicChevrons, EDGE_GRAMMAR } from "@/components/explorer/visual-grammar"
import { VisualGrammarDefs, VisualGrammarLegend } from "@/components/explorer/VisualGrammarSvg"
import "@/components/explorer/mesh-styles.css"
import { openModal } from "@/lib/modals"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

const QUICK_FILTERS: { label: string; key: string; value: string }[] = [
  { label: "Request", key: "kind", value: "request" },
  { label: "Support", key: "kind", value: "support" },
  { label: "Workers", key: "has", value: "workers" },
  { label: "ChatGPT", key: "app", value: "chatgpt" },
  { label: "Claude", key: "app", value: "claude" },
]

const localIsoDay = (ms: number): string => {
  const dt = new Date(ms)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`
}

export function SheafView({
  sharedFocus,
  onFocusChange,
}: {
  sharedFocus?: SharedTimeFocus
  onFocusChange?: (patch: Partial<SharedTimeFocus>) => void
} = {}) {
  const [savedSpan, setSpan] = useView<string>("sheaf.days", "1")
  const [savedMode, setMode] = useView<string>("sheaf.mode", "scroll")
  const [savedWarp, setSavedWarp] = useView<number>("sheaf.warp", 1)
  const initialWarp =
    typeof savedWarp === "number" && Number.isFinite(savedWarp) ? Math.max(0, Math.min(1, savedWarp)) : 1
  const [liveWarp, setLiveWarp] = useState<number>(initialWarp)
  const warpDraggingRef = useRef(false)
  const warpRafRef = useRef<number | null>(null)
  const pendingWarpRef = useRef<number>(initialWarp)
  const [showAll, setShowAll] = useState(false)
  const [stateFilter, setStateFilter] = useState<SheafState | null>(null)
  const [truthFilter, setTruthFilter] = useState<OmegaTruth | null>(null)
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set())
  const [query, setQuery] = useState("")
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [hovered, setHovered] = useState<SheafTarget>(null)
  const [pinned, setPinned] = useState<SheafTarget>(() =>
    sharedFocus?.threadId != null ? { kind: "node", id: sharedFocus.threadId } : null,
  )
  const appliedSharedDayRef = useRef<string | null>(null)
  const [viewport, setViewport] = useState<{ w: number; h: number }>({ w: 1120, h: 620 })
  const [timeWindow, setTimeWindow] = useState<TimeWindow | null>(null)
  const [hydratedRange, setHydratedRange] = useState<TimeWindow | null>(null)
  const [panning, setPanning] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const hydrateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const panRef = useRef<{ pointerId: number; startX: number; orig: TimeWindow; trackPx: number } | null>(null)

  const span: SheafSpan = parseSheafSpan(savedSpan)
  const mode: SheafMode = savedMode === "fit" ? "fit" : "scroll"
  const warp = liveWarp
  const fit = mode === "fit"

  // Sync persisted warp from server/other devices only when not actively dragging the slider.
  useEffect(() => {
    if (warpDraggingRef.current) return
    const next = typeof savedWarp === "number" && Number.isFinite(savedWarp) ? Math.max(0, Math.min(1, savedWarp)) : 1
    setLiveWarp(next)
  }, [savedWarp])

  useEffect(() => () => { if (warpRafRef.current != null) cancelAnimationFrame(warpRafRef.current) }, [])

  const handleWarpChange = useCallback((nextWarp: number) => {
    const clamped = Math.max(0, Math.min(1, Math.round(nextWarp * 100) / 100))
    warpDraggingRef.current = true
    pendingWarpRef.current = clamped
    if (warpRafRef.current != null) return
    warpRafRef.current = requestAnimationFrame(() => {
      warpRafRef.current = null
      setLiveWarp(pendingWarpRef.current)
    })
  }, [])

  const handleWarpCommit = useCallback(
    (nextWarp: number) => {
      if (warpRafRef.current != null) {
        cancelAnimationFrame(warpRafRef.current)
        warpRafRef.current = null
      }
      const clamped = Math.max(0, Math.min(1, Math.round(nextWarp * 100) / 100))
      warpDraggingRef.current = false
      setLiveWarp(clamped)
      setSavedWarp(clamped)
    },
    [setSavedWarp],
  )
  const subDayMs = sheafSpanDurationMs(span)
  const days = span === "all" ? 90 : subDayMs != null ? 1 : Number(span)

  const { bounds: globalBounds, loading: boundsLoading, failed: boundsFailed } = useExplorerBounds(nonce, null, span === "all")
  const subDayRange = useMemo<TimeWindow | null>(() => {
    if (subDayMs == null) return null
    const end = Math.round(Date.now() / 15_000) * 15_000
    return { start: end - subDayMs, end }
  }, [subDayMs, nonce])
  const allRange = useMemo<TimeWindow | null>(
    () => (span === "all" && globalBounds && globalBounds.maxAt > globalBounds.minAt ? { start: globalBounds.minAt, end: globalBounds.maxAt } : null),
    [span, globalBounds],
  )
  const baseRange = subDayRange ?? allRange
  const baseEnabled = span !== "all" || Boolean(allRange) || boundsFailed
  const { data: baseData, loading: baseLoading, failed } = useSheaf(days, nonce, null, baseRange, baseEnabled)
  const { data: sliceData, loading: sliceLoading } = useSheaf(days, 0, null, hydratedRange, Boolean(hydratedRange), true)
  const loading = baseLoading || (span === "all" && boundsLoading && !baseData)

  const data = useMemo(() => {
    if (
      hydratedRange && sliceData && timeWindow &&
      Math.abs(sliceData.since - hydratedRange.start) <= 90_000 &&
      Math.abs(sliceData.now - hydratedRange.end) <= 90_000 &&
      timeWindow.start >= sliceData.since - 60_000 &&
      timeWindow.end <= sliceData.now + 60_000
    ) return sliceData
    return baseData
  }, [baseData, hydratedRange, sliceData, timeWindow])

  const bounds = useMemo<TimeWindow | null>(() => {
    if (baseData) return { start: baseData.since, end: baseData.now }
    return baseRange
  }, [baseData, baseRange])

  const activeWindow = useMemo<TimeWindow | null>(() => {
    if (!bounds) return null
    if (!timeWindow) return bounds
    const start = Math.max(bounds.start, Math.min(bounds.end - 60_000, timeWindow.start))
    const end = Math.min(bounds.end, Math.max(start + 60_000, timeWindow.end))
    return { start, end }
  }, [bounds, timeWindow])

  useEffect(() => {
    setTimeWindow(null)
    setHydratedRange(null)
  }, [span, nonce])

  const parsedQuery = useMemo(() => parseTimelineQuery(query), [query])
  useEffect(() => {
    if (!bounds || !parsedQuery.lastMs) return
    const dur = Math.min(bounds.end - bounds.start, Math.max(60_000, parsedQuery.lastMs))
    const next = { start: Math.round(bounds.end - dur), end: bounds.end }
    setTimeWindow(next)
    if (dur < (bounds.end - bounds.start) * 0.65) setHydratedRange(next)
  }, [bounds, parsedQuery.lastMs])

  const scheduleHydrate = useCallback(
    (next: TimeWindow) => {
      if (hydrateTimerRef.current) clearTimeout(hydrateTimerRef.current)
      if (!bounds) return
      const fullSpan = Math.max(1, bounds.end - bounds.start)
      if (next.end - next.start >= fullSpan * 0.68) {
        setHydratedRange(null)
        return
      }
      hydrateTimerRef.current = setTimeout(() => setHydratedRange(next), 260)
    },
    [bounds],
  )

  useEffect(() => () => { if (hydrateTimerRef.current) clearTimeout(hydrateTimerRef.current) }, [])

  const resetWindow = useCallback(() => {
    if (hydrateTimerRef.current) clearTimeout(hydrateTimerRef.current)
    setTimeWindow(null)
    setHydratedRange(null)
  }, [])

  const histBins = useMemo(() => selectActivityHistogram(baseData, 72), [baseData])
  const effectiveDays = useMemo(
    () => (activeWindow ? Math.max(1, Math.round((activeWindow.end - activeWindow.start) / 86_400_000)) : days),
    [activeWindow, days],
  )

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const w = Math.floor(r.width)
      const h = Math.floor(r.height)
      if (w > 40 && h > 40) {
        setViewport((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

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

  const foldableRoomIds = useMemo(() => {
    if (!data) return []
    const hasChild = new Set<number>()
    for (const n of data.nodes) {
      if (n.home != null) hasChild.add(n.home)
    }
    return data.nodes.filter((n) => n.home === data.root && hasChild.has(n.id)).map((n) => n.id)
  }, [data])
  const allFolded = foldableRoomIds.length > 0 && foldableRoomIds.every((id) => collapsed.has(id))
  const toggleFoldAll = () => {
    setCollapsed(allFolded ? new Set() : new Set(foldableRoomIds))
  }

  const layout = useMemo(
    () =>
      data
        ? buildSheafLayout({
            data,
            byId,
            query,
            stateFilter,
            truthFilter,
            showAll,
            collapsed,
            days: effectiveDays,
            mode,
            viewport,
            timeWindow: activeWindow,
            warp,
          })
        : null,
    [data, byId, query, stateFilter, truthFilter, showAll, collapsed, effectiveDays, mode, viewport, activeWindow, warp],
  )

  // Direct 60fps wheel zoom (anchored under cursor timestamp) + horizontal slide on the SVG timeline tracks.
  const onSvgWheel = useCallback(
    (e: ReactWheelEvent<SVGSVGElement>) => {
      if (!layout || !bounds || !activeWindow || !svgRef.current) return
      const rect = svgRef.current.getBoundingClientRect()
      if (rect.width < 40) return
      const svgX = ((e.clientX - rect.left) / rect.width) * layout.SVG_W
      if (svgX < layout.TRACK_X0 - 10) return

      const action = classifyTimelineWheel({
        fit,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      })
      // Plain vertical wheel in Scroll mode must scroll the thread list natively.
      if (action === "scroll") return
      e.preventDefault()

      const winSpan = activeWindow.end - activeWindow.start
      if (action === "pan") {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
        const trackPx = Math.max(80, (rect.width * (layout.TRACK_X1 - layout.TRACK_X0)) / layout.SVG_W)
        const next = slideTimeWindow(activeWindow, (delta / trackPx) * winSpan, bounds)
        setTimeWindow(next)
        scheduleHydrate(next)
      } else {
        const anchorTime = layout.xToTime(svgX)
        const factor = Math.exp(e.deltaY * 0.0022)
        const next = zoomTimeWindow(activeWindow, anchorTime, factor, bounds)
        setTimeWindow(next)
        scheduleHydrate(next)
      }
    },
    [activeWindow, bounds, fit, layout, scheduleHydrate],
  )

  // Direct pointer-drag pan/slide on the timeline track background (mouse only so touch vertical scroll stays native).
  const onSvgPointerDown = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      if (!layout || !bounds || !activeWindow || !svgRef.current) return
      if (e.pointerType !== "mouse" || e.button !== 0) return
      const rect = svgRef.current.getBoundingClientRect()
      const svgX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * layout.SVG_W
      if (svgX < layout.TRACK_X0) return
      const trackPx = Math.max(80, (rect.width * (layout.TRACK_X1 - layout.TRACK_X0)) / layout.SVG_W)
      svgRef.current.setPointerCapture(e.pointerId)
      panRef.current = { pointerId: e.pointerId, startX: e.clientX, orig: { ...activeWindow }, trackPx }
      setPanning(true)
    },
    [activeWindow, bounds, layout],
  )

  const onSvgPointerMove = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      const p = panRef.current
      if (!p || p.pointerId !== e.pointerId || !bounds) return
      const dx = e.clientX - p.startX
      if (Math.abs(dx) < 3) return
      const spanMs = p.orig.end - p.orig.start
      // Drag right -> pull earlier history into view (natural panning)
      const next = slideTimeWindow(p.orig, (-dx / p.trackPx) * spanMs, bounds)
      setTimeWindow(next)
    },
    [bounds],
  )

  const onSvgPointerUp = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      const p = panRef.current
      if (!p || p.pointerId !== e.pointerId) return
      try {
        svgRef.current?.releasePointerCapture(e.pointerId)
      } catch {
        // ignore
      }
      panRef.current = null
      setPanning(false)
      if (activeWindow) scheduleHydrate(activeWindow)
    },
    [activeWindow, scheduleHydrate],
  )

  // Propagate pinned thread and brushed day to ToposShell so switching Timeweave ⟲ Timewire keeps place.
  useEffect(() => {
    if (!onFocusChange) return
    if (pinned?.kind === "node") onFocusChange({ threadId: pinned.id })
    else if (pinned?.kind === "worker") onFocusChange({ threadId: pinned.worker.thread })
    else if (pinned === null) onFocusChange({ threadId: null })
  }, [pinned, onFocusChange])

  useEffect(() => {
    if (!timeWindow || !onFocusChange) return
    onFocusChange({ dayIso: localIsoDay((timeWindow.start + timeWindow.end) / 2) })
  }, [timeWindow, onFocusChange])

  useEffect(() => {
    const dayIso = sharedFocus?.dayIso
    if (!dayIso || appliedSharedDayRef.current === dayIso || !bounds) return
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayIso)
    if (!m) return
    appliedSharedDayRef.current = dayIso
    const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime()
    const end = start + 86_400_000
    const clampedStart = Math.max(bounds.start, Math.min(bounds.end - 3_600_000, start))
    const clampedEnd = Math.min(bounds.end, Math.max(clampedStart + 3_600_000, end))
    setTimeWindow({ start: clampedStart, end: clampedEnd })
    setHydratedRange({ start: clampedStart, end: clampedEnd })
  }, [sharedFocus?.dayIso, bounds])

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

  const activeMobileFilterCount =
    (query.trim() ? 1 : 0) +
    (stateFilter ? 1 : 0) +
    (truthFilter ? 1 : 0) +
    (showAll ? 1 : 0) +
    (mode === "fit" ? 1 : 0)

  return (
    <div
      className="flex min-h-0 flex-1 flex-col [--sheaf-inc:#c04a22] [--sheaf-read:#475569] [--sheaf-sub:#0284c7] [--sheaf-que:#d97706] [--sheaf-unk:#94a3b8] [--sheaf-teal:#0d6e66] [--sheaf-client:#2b5c8f] [--sheaf-ink:#24303a] [--sheaf-axis:#cbd5e1] dark:[--sheaf-inc:#ea7043] dark:[--sheaf-read:#94a3b8] dark:[--sheaf-sub:#38bdf8] dark:[--sheaf-que:#f59e0b] dark:[--sheaf-unk:#64748b] dark:[--sheaf-teal:#2dd4bf] dark:[--sheaf-client:#60a5fa] dark:[--sheaf-ink:#e2e8f0] dark:[--sheaf-axis:#334155]"
      data-sheaf
    >
      {/* Top control bar — single compact row on mobile, full bar on desktop */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-1 sm:gap-2 sm:px-5 sm:py-1.5">
        <div className="flex w-full min-w-0 items-center justify-between gap-1.5 sm:w-auto sm:flex-initial sm:justify-start sm:gap-2">
          <div className="min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              value={span}
              onValueChange={(v) => v && setSpan(v as SheafSpan)}
              className="flex-nowrap [&_button]:h-7 [&_button]:px-2 [&_button]:font-mono [&_button]:text-[11px] sm:[&_button]:px-2.5 sm:[&_button]:text-xs"
              data-sheaf-span
            >
              <ToggleGroupItem value="1h">1h</ToggleGroupItem>
              <ToggleGroupItem value="7h">7h</ToggleGroupItem>
              <ToggleGroupItem value="1">24h</ToggleGroupItem>
              <ToggleGroupItem value="7">7d</ToggleGroupItem>
              <ToggleGroupItem value="30">30d</ToggleGroupItem>
              <ToggleGroupItem value="90">90d</ToggleGroupItem>
              <ToggleGroupItem value="all">All</ToggleGroupItem>
            </ToggleGroup>
          </div>

          {/* Mobile-only compact Filters toggle + Refresh */}
          <div className="flex shrink-0 items-center gap-1 sm:hidden">
            <button
              type="button"
              onClick={() => setMobileControlsOpen((v) => !v)}
              aria-expanded={mobileControlsOpen}
              data-sheaf-mobile-filters
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors",
                mobileControlsOpen || activeMobileFilterCount > 0
                  ? "border-foreground/50 bg-foreground text-background"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <SlidersHorizontal className="size-3" />
              <span>Filters</span>
              {activeMobileFilterCount > 0 && (
                <span className="rounded-full bg-background/20 px-1 font-mono text-[10px] tabular-nums">
                  {activeMobileFilterCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setNonce((n) => n + 1)}
              title="Refresh live Timeweave"
              aria-label="Refresh live Timeweave"
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            </button>
          </div>
        </div>

        {/* Secondary view controls: always shown on desktop, drops cleanly below row 1 inside Filters drawer on mobile */}
        <div
          className={cn(
            "w-full flex-wrap items-center gap-1.5 pt-0.5 sm:mr-auto sm:w-auto sm:gap-2 sm:pt-0",
            mobileControlsOpen ? "flex" : "hidden sm:flex",
          )}
        >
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

            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              value={mode}
              onValueChange={(v) => v && setMode(v as SheafMode)}
              className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:text-xs"
              data-sheaf-mode
            >
              <ToggleGroupItem value="fit">Fit</ToggleGroupItem>
              <ToggleGroupItem value="scroll">Scroll</ToggleGroupItem>
            </ToggleGroup>

            {foldableRoomIds.length > 0 && (
              <button
                type="button"
                onClick={toggleFoldAll}
                className="h-7 cursor-pointer rounded-md border px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                data-sheaf-fold
              >
                {allFolded ? "Unfold" : "Fold"}
              </button>
            )}
          </div>

        <div
          className={cn(
            "w-full items-center justify-end gap-1.5 sm:w-auto sm:flex-initial",
            mobileControlsOpen ? "flex" : "hidden sm:flex",
          )}
        >
          <div className="relative flex-1 sm:w-64 sm:flex-initial">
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
              placeholder="Query: kind:request app:claude in:log (/)"
              data-timeline-query-input
              className="h-7 w-full rounded-md border bg-background pr-7 pl-8 text-xs outline-none placeholder:text-muted-foreground/70 focus:border-foreground/40"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear query"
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
            title="Refresh live Timeweave"
            aria-label="Refresh live Timeweave"
            className="hidden size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground sm:flex"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {/* General Query quick-filter chips + active parsed query tokens */}
      <div
        className={cn(
          "flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-3 py-1 text-[11px] sm:px-5",
          mobileControlsOpen ? "flex" : "hidden sm:flex",
        )}
        data-timeline-query-bar
      >
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 font-mono text-[9.5px] uppercase tracking-wider text-muted-foreground">Query</span>
          {QUICK_FILTERS.map((qf) => {
            const on = parsedQuery.chips.some((c) => c.key === qf.key && c.value.toLowerCase() === qf.value)
            return (
              <button
                key={`${qf.key}:${qf.value}`}
                type="button"
                data-query-preset={`${qf.key}:${qf.value}`}
                onClick={() => setQuery((prev) => toggleQueryToken(prev, qf.key, qf.value))}
                className={cn(
                  "cursor-pointer rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                  on
                    ? "border-foreground/50 bg-foreground text-background"
                    : "border-border/70 bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground",
                )}
              >
                {qf.label}
              </button>
            )
          })}
          {parsedQuery.chips
            .filter((ch) => !QUICK_FILTERS.some((qf) => qf.key === ch.key && qf.value === ch.value.toLowerCase()))
            .map((ch) => (
              <button
                key={ch.raw}
                type="button"
                onClick={() => setQuery((prev) => removeQueryChip(prev, ch.raw))}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-foreground/40 bg-foreground/10 px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                title="Click to remove filter"
              >
                <span>{ch.key}:{ch.value}</span>
                <X className="size-2.5" />
              </button>
            ))}
        </div>
        <span className="font-mono text-[10px] text-muted-foreground" data-flexible-time-note>
          {warp <= 0.05 ? "time → linear clock" : "time → spacing not to scale"}
        </span>
      </div>

      {/* Smooth 60fps interactive Time Brush Slider + Linear↔Flex squeeze control */}
      {bounds && activeWindow && (
        <TimeBrushBar
          bounds={bounds}
          window={activeWindow}
          bins={histBins}
          warp={warp}
          lod={data?.lod}
          hydrating={Boolean(hydratedRange && sliceLoading)}
          onChange={(next) => setTimeWindow(next)}
          onCommit={scheduleHydrate}
          onWarpChange={handleWarpChange}
          onWarpCommit={handleWarpCommit}
          onReset={resetWindow}
        />
      )}

      {/* Tufte legend & clickable state / delivery filters */}
      {data && (
        <div
          className={cn(
            "flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b bg-muted/20 px-3 py-1.5 text-[11px] sm:px-5",
            mobileControlsOpen ? "flex" : "hidden sm:flex",
          )}
        >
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
            <span className="mr-1 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">delivery</span>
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
      <div
        ref={canvasRef}
        className={cn(
          "min-h-0 flex-1 bg-background",
          fit ? "overflow-hidden" : "overflow-auto overscroll-contain",
        )}
        data-sheaf-canvas={mode}
      >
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
          <div className={cn(fit ? "h-full w-full" : "w-full px-1 pb-2 sm:min-w-[760px] sm:px-4")}>
            {!fit && (
              <div
                className="sticky top-0 z-10 border-b border-border/50 bg-background/95 pt-1 backdrop-blur-xs sm:pt-1.5"
                data-sheaf-sticky-axis
              >
                <svg viewBox={`0 0 ${layout.SVG_W} ${layout.SVG_W < 640 ? 18 : 26}`} className="block h-auto w-full select-none" aria-hidden="true">
                  {layout.ticks.map((tk, i) => (
                    <g key={i}>
                      <text
                        x={tk.x}
                        y={11}
                        textAnchor={i === 0 ? "start" : i === layout.ticks.length - 1 ? "end" : "middle"}
                        className="fill-muted-foreground font-mono text-[9.5px]"
                      >
                        {tk.label}
                      </text>
                      {tk.elapsed && layout.SVG_W >= 640 && (
                        <text
                          x={(tk.x + layout.ticks[i - 1].x) / 2}
                          y={21}
                          textAnchor="middle"
                          className="fill-muted-foreground/75 font-mono text-[8.5px]"
                        >
                          {tk.elapsed}
                        </text>
                      )}
                    </g>
                  ))}
                  {layout.hasClients && layout.SVG_W >= 640 && (
                    <text x={8} y={13} className="fill-muted-foreground font-mono text-[9.5px] tracking-wider uppercase">
                      apps
                    </text>
                  )}
                  <text x={layout.NODE_X0 - 4} y={11} className="fill-muted-foreground font-mono text-[9.5px] tracking-wider uppercase">
                    threads
                  </text>
                </svg>
              </div>
            )}
            <svg
              ref={svgRef}
              viewBox={`0 0 ${layout.SVG_W} ${layout.totalH}`}
              preserveAspectRatio={fit ? "xMidYMid meet" : undefined}
              className={cn(
                "block select-none",
                fit ? "h-full w-full" : "h-auto w-full touch-pan-y",
                panning ? "cursor-grabbing" : "",
              )}
              role="img"
              aria-label="Topos Timeweave: thread hierarchy, conversation stalks, Rex worker spurs, and typed request/support curves over flexible time"
              onClick={() => setPinned(null)}
              onWheel={onSvgWheel}
              onPointerDown={onSvgPointerDown}
              onPointerMove={onSvgPointerMove}
              onPointerUp={onSvgPointerUp}
              onPointerCancel={onSvgPointerUp}
              onDoubleClick={resetWindow}
            >
              <VisualGrammarDefs prefix="sheaf-vg" />
              {/* Flexible monotone time-axis ticks and vertical phase rules */}
              <g>
                {layout.ticks.map((tk, i) => (
                  <g key={i}>
                    <line
                      x1={tk.x}
                      y1={fit ? layout.metrics.topPad - 2 : 0}
                      x2={tk.x}
                      y2={layout.totalH - 6}
                      stroke="var(--mesh-rule)"
                      strokeOpacity={i === layout.ticks.length - 1 ? 0.85 : 0.5}
                      strokeWidth={0.85}
                    />
                    {fit && (
                      <>
                        <text
                          x={tk.x}
                          y={11}
                          textAnchor={i === 0 ? "start" : i === layout.ticks.length - 1 ? "end" : "middle"}
                          className="fill-muted-foreground font-mono text-[9.5px]"
                        >
                          {tk.label}
                        </text>
                        {tk.elapsed && layout.SVG_W >= 640 && (
                          <text
                            x={(tk.x + layout.ticks[i - 1].x) / 2}
                            y={21}
                            textAnchor="middle"
                            className="fill-muted-foreground/75 font-mono text-[8.5px]"
                          >
                            {tk.elapsed}
                          </text>
                        )}
                      </>
                    )}
                  </g>
                ))}
                {layout.hasClients && (
                  <>
                    {fit && layout.SVG_W >= 640 && (
                      <text x={8} y={13} className="fill-muted-foreground font-mono text-[9.5px] tracking-wider uppercase">
                        apps
                      </text>
                    )}
                    <line
                      x1={layout.BOUNDARY_X}
                      y1={fit ? layout.metrics.topPad - 2 : 0}
                      x2={layout.BOUNDARY_X}
                      y2={layout.totalH - 6}
                      stroke="var(--mesh-rule-strong)"
                      strokeWidth={1.25}
                      strokeDasharray="4 5"
                    />
                  </>
                )}
                {fit && (
                  <text x={layout.NODE_X0 - 6} y={13} className="fill-muted-foreground font-mono text-[9.5px] tracking-wider uppercase">
                    threads
                  </text>
                )}
              </g>

              {/* Layer 0b: Single human glyph + boundary apps (Chrome/Log web UI + scoped MCP grants, read != send) */}
              {layout.hasClients && (
                <g data-sheaf-clients>
                  {layout.placedClients.length > 0 && layout.SVG_W >= 640 && (() => {
                    const userY =
                      layout.placedClients.reduce((s, p) => s + p.y, 0) / layout.placedClients.length
                    return (
                      <g data-single-user-glyph>
                        <title>Single user across devices and apps</title>
                        <BrandMarkSvg name="user" x={14} y={userY - 10} size={20} color="var(--mesh-ink)" />
                        {layout.placedClients
                          .filter((pc) => pc.client.status !== "historical")
                          .map((pc) => (
                            <path
                              key={`u-${pc.client.id}`}
                              d={`M 36 ${userY.toFixed(1)} C 54 ${userY.toFixed(1)}, 54 ${pc.y.toFixed(1)}, ${(layout.CLIENT_X - (pc.secondaryBrand ? 32 : 14)).toFixed(1)} ${pc.y.toFixed(1)}`}
                              className="mesh-principal-strand"
                            />
                          ))}
                      </g>
                    )
                  })()}
                  {layout.placedClients.map((pc) => {
                    const c = pc.client
                    const isWeb = c.kind === "web"
                    const isHistorical = c.status === "historical"
                    const isClientFocused = focusClientId === c.id
                    const touchesFocusedNode = focusNodeId != null && pc.edges.some((e) => e.targetRow.node.id === focusNodeId)
                    const anyFocus = focusClientId != null || focusNodeId != null || focusEdgeId != null || focusWorkerId != null
                    const opacity = anyFocus ? (isClientFocused || touchesFocusedNode ? 1 : 0.15) : isHistorical ? 0.62 : 0.96
                    const broadScope = pc.edges.length > 8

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
                        <rect x={2} y={pc.y - 11} width={layout.CLIENT_X + 8} height={22} fill="transparent" />
                        {pc.edges.map((ce) => {
                          const targetOffset = ce.targetRow.node.id === data?.root ? layout.metrics.rootHalf + 2 : layout.metrics.roomHalf + 2.5
                          const targetX = layout.NODE_X0 + Math.min(ce.targetRow.depth, 5) * layout.STEP_X - targetOffset
                          const x1 = layout.CLIENT_X + 6
                          const y1 = pc.y
                          const x2 = targetX
                          const y2 = ce.targetRow.y
                          const cx1 = layout.BOUNDARY_X + 2
                          const cx2 = Math.max(layout.BOUNDARY_X + 4, x2 - 18)
                          const isEdgeHist = ce.edgeKind === "historical"
                          const edgeHighlight = isClientFocused || focusNodeId === ce.targetRow.node.id

                          if (isWeb) {
                            const hasEvidence = Boolean(ce.evidence && ce.evidence.count > 0)
                            const d = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`
                            const strokeW = edgeHighlight ? 2.4 : hasEvidence ? 1.85 : broadScope ? 0.9 : 1.5
                            const strokeOp = edgeHighlight ? 0.96 : hasEvidence ? 0.8 : broadScope ? (layout.SVG_W < 640 ? 0.05 : 0.14) : 0.55
                            return (
                              <g key={`ce-${c.id}-${ce.targetRow.node.id}`}>
                                <path
                                  d={d}
                                  fill="none"
                                  stroke="var(--mesh-ink)"
                                  strokeWidth={strokeW}
                                  strokeOpacity={strokeOp}
                                  strokeDasharray={hasEvidence ? undefined : "3 3"}
                                  vectorEffect="non-scaling-stroke"
                                />
                                {(!broadScope || hasEvidence || edgeHighlight) && (
                                  <path
                                    d={`M ${x2 + 1.5} ${y2} L ${x2 - 4.5} ${y2 - 2.8} V ${y2 + 2.8} Z`}
                                    fill="var(--mesh-ink)"
                                    opacity={strokeOp}
                                  />
                                )}
                              </g>
                            )
                          }

                          if (isEdgeHist) {
                            // Historical (no active grant) stub stops short of the gate with a hollow circle.
                            const stubX = Math.min(layout.BOUNDARY_X - 6, x1 + 26)
                            return (
                              <g key={`ce-${c.id}-${ce.targetRow.node.id}`}>
                                <line
                                  x1={x1}
                                  y1={y1}
                                  x2={stubX}
                                  y2={y1}
                                  stroke="var(--mesh-muted)"
                                  strokeWidth={1.5}
                                  strokeDasharray="2 4"
                                  strokeOpacity={0.62}
                                />
                                <circle cx={stubX + 2} cy={y1} r={2.4} fill="var(--background)" stroke="var(--mesh-muted)" strokeWidth={1.3} />
                              </g>
                            )
                          }

                          // Active MCP grant: render separate scoped-read (dashed) and scoped-send (solid) paths.
                          // For broad/all-threads grants, emphasize threads with observed evidence and keep untouched authorized threads quiet until focused.
                          const hasEvidence = Boolean(ce.evidence && ce.evidence.count > 0)
                          const dRead = `M ${x1} ${y1 - (ce.canSend ? 2.5 : 0)} C ${cx1} ${y1 - (ce.canSend ? 2.5 : 0)}, ${cx2} ${y2 - (ce.canSend ? 2.2 : 0)}, ${x2} ${y2 - (ce.canSend ? 2.2 : 0)}`
                          const dSend = `M ${x1} ${y1 + 2.5} C ${cx1} ${y1 + 2.5}, ${cx2} ${y2 + 2.2}, ${x2} ${y2 + 2.2}`
                          const readOpacity = edgeHighlight ? 0.92 : broadScope ? (hasEvidence ? 0.62 : layout.SVG_W < 640 ? 0.035 : 0.1) : 0.72
                          const sendOpacity = edgeHighlight ? 0.98 : broadScope ? (hasEvidence ? 0.85 : layout.SVG_W < 640 ? 0.05 : 0.14) : 0.88
                          return (
                            <g key={`ce-${c.id}-${ce.targetRow.node.id}`}>
                              <path
                                d={dRead}
                                fill="none"
                                stroke="var(--mesh-scope)"
                                strokeWidth={edgeHighlight ? 1.85 : broadScope && !hasEvidence ? 0.85 : 1.5}
                                strokeDasharray="4 3.5"
                                strokeOpacity={readOpacity}
                                vectorEffect="non-scaling-stroke"
                              />
                              {(!broadScope || hasEvidence || edgeHighlight) && (
                                <path
                                  d={`M ${x2 + 1} ${y2 - (ce.canSend ? 2.2 : 0)} L ${x2 - 3.6} ${y2 - (ce.canSend ? 2.2 : 0) - 2.1} V ${y2 - (ce.canSend ? 2.2 : 0) + 2.1} Z`}
                                  fill="var(--mesh-scope)"
                                  fillOpacity={readOpacity}
                                />
                              )}
                              {ce.canSend && (
                                <>
                                  <path
                                    d={dSend}
                                    fill="none"
                                    stroke="var(--mesh-scope)"
                                    strokeWidth={edgeHighlight ? 2.4 : broadScope && !hasEvidence ? 0.95 : 2.1}
                                    strokeOpacity={sendOpacity}
                                    vectorEffect="non-scaling-stroke"
                                  />
                                  {(!broadScope || hasEvidence || edgeHighlight) && (
                                    <path
                                      d={`M ${x2 + 1.5} ${y2 + 2.2} L ${x2 - 4.2} ${y2 + 2.2 - 2.6} V ${y2 + 2.2 + 2.6} Z`}
                                      fill="var(--mesh-scope)"
                                      fillOpacity={sendOpacity}
                                    />
                                  )}
                                </>
                              )}
                            </g>
                          )
                        })}

                        {pc.brand ? (
                          <g>
                            <title>{pc.displayLabel}</title>
                            <BrandMarkSvg
                              name={pc.brand}
                              x={layout.CLIENT_X - (layout.SVG_W < 640 ? 8 : 10)}
                              y={pc.y - (layout.SVG_W < 640 ? 8 : 9)}
                              size={layout.SVG_W < 640 ? 16 : 18}
                              color={isHistorical ? "var(--mesh-muted)" : "var(--mesh-ink)"}
                            />
                            {pc.secondaryBrand && !layout.metrics.compact && layout.SVG_W >= 640 && (
                              <BrandMarkSvg
                                name={pc.secondaryBrand}
                                x={layout.CLIENT_X - 30}
                                y={pc.y - 8}
                                size={16}
                                mono
                                color="var(--mesh-ink)"
                              />
                            )}
                          </g>
                        ) : (
                          <>
                            <circle
                              cx={layout.CLIENT_X}
                              cy={pc.y}
                              r={3.5}
                              fill={isHistorical ? "var(--background)" : "var(--mesh-scope)"}
                              stroke={isHistorical ? "var(--mesh-muted)" : "var(--mesh-scope)"}
                              strokeWidth={1.6}
                            />
                            {layout.SVG_W >= 640 && (
                              <text
                                x={layout.CLIENT_X - 8}
                                y={pc.y + 3}
                                textAnchor="end"
                                fontSize={layout.metrics.compact ? 9.5 : 10.5}
                                className={cn(
                                  isWeb ? "font-semibold" : "font-medium",
                                  isClientFocused ? "fill-foreground underline" : isHistorical ? "fill-muted-foreground italic" : "fill-foreground/90",
                                )}
                              >
                                {trunc(pc.displayLabel, layout.metrics.clientMaxChars)}
                              </text>
                            )}
                          </>
                        )}
                      </g>
                    )
                  })}
                </g>
              )}

              {/* Layer 1: Conversation stalk axes & turn ticks */}
              <g>
                {layout.rows.map((r) => {
                  const n = r.node
                  const m = layout.metrics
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
                  const bandH = Math.max(m.rowH, 10)

                  return (
                    <g
                      key={`stalk-${n.id}`}
                      opacity={opacity}
                      className="transition-opacity duration-150"
                      onMouseEnter={() => setHovered({ kind: "node", id: n.id })}
                      onMouseLeave={() => setHovered((h) => (h?.kind === "node" && h.id === n.id ? null : h))}
                    >
                      <rect
                        x={layout.TRACK_X0}
                        y={r.y - bandH / 2}
                        width={layout.TRACK_X1 - layout.TRACK_X0}
                        height={bandH}
                        fill="transparent"
                      />
                      {isFocused && (
                        <rect
                          x={layout.hasClients ? layout.BOUNDARY_X + 3 : 3}
                          y={r.y - bandH / 2}
                          width={layout.SVG_W - (layout.hasClients ? layout.BOUNDARY_X + 6 : 6)}
                          height={bandH}
                          rx={m.compact ? 3 : 6}
                          className="fill-muted/50"
                        />
                      )}
                      <line
                        x1={layout.TRACK_X0}
                        y1={r.y}
                        x2={layout.TRACK_X1}
                        y2={r.y}
                        stroke={teal ? "var(--sheaf-teal)" : "var(--sheaf-axis)"}
                        strokeWidth={teal ? (m.compact ? 1.65 : 2.15) : m.ultraDense ? 0.75 : 1.1}
                        strokeDasharray={muted ? "2 4" : undefined}
                      />
                      {n.turns
                        .filter((t) => t.at >= layout.winStart && t.at <= layout.winEnd)
                        .map((t, idx) => {
                        const x = layout.timeToX(t.at)
                        const len = t.side === "in" ? 3.5 + t.w * 3 : 5 + t.w * 4.5
                        const clampedLen = Math.min(len, Math.max(2.5, layout.TRACK_X1 - x))
                        const ty = t.side === "in" ? r.y - m.tickOffset : r.y + m.tickOffset
                        return (
                          <line
                            key={idx}
                            x1={x}
                            y1={ty}
                            x2={x + clampedLen}
                            y2={ty}
                            stroke={teal ? "var(--sheaf-teal)" : "var(--sheaf-ink)"}
                            strokeOpacity={t.side === "in" ? (teal ? 0.92 : 0.55) : teal ? 0.42 : 0.24}
                            strokeWidth={m.tickStroke}
                            strokeLinecap="butt"
                          />
                        )
                      })}
                    </g>
                  )
                })}
              </g>

              {/* Layer 2: Base space hierarchy stems */}
              <g fill="none" stroke="var(--sheaf-ink)" strokeOpacity={0.22} strokeWidth={layout.metrics.ultraDense ? 0.9 : 1.25}>
                {layout.rows.map((r) => {
                  if (r.node.home == null) return null
                  const parent = layout.rowById.get(r.node.home)
                  if (!parent) return null
                  const x1 = layout.NODE_X0 + Math.min(parent.depth, 5) * layout.STEP_X
                  const x2 = layout.NODE_X0 + Math.min(r.depth, 5) * layout.STEP_X - (layout.metrics.roomHalf + 2)
                  const mx = x1 + (x2 - x1) * 0.55
                  return <path key={`stem-${r.node.id}`} d={`M ${x1} ${parent.y + layout.metrics.roomHalf} C ${x1} ${r.y}, ${mx} ${r.y}, ${x2} ${r.y}`} />
                })}
              </g>

              {/* Layer 3: Temporary worker spurs */}
              <g>
                {layout.rows.map((r) =>
                  r.workers.map((w) => {
                    const m = layout.metrics
                    const running = w.ended == null && (w.status === "running" || w.status === "queued" || w.status === "active")
                    const rawStart = layout.timeToX(w.started)
                    const rawEnd = w.ended != null ? layout.timeToX(w.ended) : layout.TRACK_X1 - 6
                    const minSpan = running ? (m.compact ? 18 : 28) : m.compact ? 26 : 42
                    const xEnd = Math.min(layout.TRACK_X1 - 4, Math.max(rawStart + minSpan, rawEnd))
                    const xStart = Math.max(layout.TRACK_X0 + 6, Math.min(rawStart, xEnd - minSpan))
                    const ySpur = Math.max(m.topPad - 2, r.y - m.spurBaseOffset - w.lane * m.spurStep)
                    const failedW = w.status === "failed" || w.status === "error"
                    const xMid = running ? xEnd - 3 : xStart + (xEnd - xStart) * 0.5
                    const shoulder = m.compact ? 7 : 13
                    const xShoulderL = Math.min(xMid - 3, xStart + shoulder)
                    const xShoulderR = Math.max(xMid + 3, xEnd - shoulder)
                    const isFocused = focusWorkerId === w.id || focusNodeId === r.node.id
                    const isDimmed = (focusNodeId != null || focusEdgeId != null || focusWorkerId != null || focusClientId != null) && !isFocused
                    const dispatchColor = failedW ? "var(--mesh-alert)" : "var(--mesh-request)"
                    const runColor = failedW ? "var(--mesh-alert)" : "var(--mesh-ink)"
                    const returnColor = failedW ? "var(--mesh-alert)" : "var(--mesh-support)"
                    return (
                      <g
                        key={`w-${w.id}`}
                        opacity={isDimmed ? 0.15 : 0.94}
                        className="cursor-pointer transition-opacity duration-150"
                        onMouseEnter={() => setHovered({ kind: "worker", worker: w })}
                        onMouseLeave={() => setHovered((h) => (h?.kind === "worker" && h.worker.id === w.id ? null : h))}
                        onClick={(e) => {
                          e.stopPropagation()
                          openWorker(w)
                        }}
                      >
                        {/* Split worker spur (Opus §3): solid request dispatch -> dotted ink run -> support return */}
                        <path
                          d={`M ${xStart} ${r.y} C ${xStart + 5} ${r.y}, ${xStart + 3} ${ySpur}, ${xShoulderL} ${ySpur}`}
                          fill="none"
                          stroke={dispatchColor}
                          strokeWidth={m.compact ? 1.4 : 1.85}
                        />
                        <line
                          x1={xShoulderL}
                          y1={ySpur}
                          x2={xMid}
                          y2={ySpur}
                          stroke={runColor}
                          strokeWidth={m.compact ? 1.25 : 1.65}
                          strokeDasharray="2.5 3"
                        />
                        {!running && (
                          <>
                            <path
                              d={`M ${xMid} ${ySpur} H ${xShoulderR} C ${xEnd - 3} ${ySpur}, ${xEnd - 5} ${r.y}, ${xEnd} ${r.y}`}
                              fill="none"
                              stroke={returnColor}
                              strokeWidth={m.compact ? 1.4 : 1.85}
                            />
                            <path
                              d={`M ${xEnd + 1} ${r.y} L ${xEnd - 4} ${r.y - 2.5} V ${r.y + 2.5} Z`}
                              fill="var(--background)"
                              stroke={returnColor}
                              strokeWidth={1.2}
                            />
                          </>
                        )}
                        <circle cx={xStart} cy={r.y} r={m.spurNodeR * 0.72} fill={dispatchColor} />
                        {running && (
                          <circle
                            cx={xMid}
                            cy={ySpur}
                            r={m.spurNodeR * 2}
                            fill="none"
                            stroke={dispatchColor}
                            strokeOpacity={0.35}
                            strokeWidth={1.2}
                            className="animate-pulse"
                          />
                        )}
                        <circle cx={xMid} cy={ySpur} r={m.spurNodeR} fill="var(--background)" stroke={runColor} strokeWidth={m.compact ? 1.25 : 1.65} />
                        {w.lane === 0 && !m.compact && (
                          <BrandMarkSvg name="rex" x={xMid - 6} y={ySpur - 15} size={12} color="var(--mesh-ink)" />
                        )}
                        <path d={`M ${xStart} ${r.y} L ${xMid} ${ySpur} L ${xEnd} ${r.y}`} fill="none" stroke="transparent" strokeWidth={10} />
                      </g>
                    )
                  }),
                )}
              </g>

              {/* Layer 4: Cross-branch curves typed by Request / Support / Handoff / Context */}
              <g>
                {layout.visEdges.map(({ edge, flowKind, fromRow, toRow, count }, idx) => {
                  const m = layout.metrics
                  const truthMeta = TRUTH_META[edge.truth]
                  const grammar = EDGE_GRAMMAR[flowKind]
                  const xBase = layout.timeToX(edge.at)
                  const x1 = Math.min(layout.TRACK_X1 - 24, xBase)
                  const dx = Math.min(34, Math.max(14, Math.abs(toRow.y - fromRow.y) * 0.14))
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
                          ? 0.34
                          : 0.84
                        : isOlder
                          ? 0.26
                          : 0.64
                  const opacity = anyFocus ? (exact || incident ? 1 : 0.15) : baseOpacity
                  const baseW = m.compact
                    ? Math.max(1.35, grammar.width * 0.56)
                    : Math.max(1.75, grammar.width * 0.78)
                  const strokeW = exact || incident ? baseW + 0.65 : count > 2 ? baseW + 0.35 : baseW
                  const strokeDash = edge.truth === "queued" || edge.truth === "submitted" ? truthMeta.dash : grammar.dash
                  const chevrons = grammar.chevrons ? cubicChevrons(x1, y1, cx1, y1, cx2, y2, x2, y2, 40) : []

                  return (
                    <g
                      key={edge.id}
                      opacity={opacity}
                      data-flow={flowKind}
                      className="cursor-pointer transition-opacity duration-150"
                      onMouseEnter={() => setHovered({ kind: "edge", edge })}
                      onMouseLeave={() => setHovered((h) => (h?.kind === "edge" && h.edge.id === edge.id ? null : h))}
                      onClick={(e) => {
                        e.stopPropagation()
                        setPinned((p) => (p?.kind === "edge" && p.edge.id === edge.id ? null : { kind: "edge", edge }))
                      }}
                    >
                      <path d={d} fill="none" stroke="var(--background)" strokeWidth={strokeW + m.haloPad} pathLength={100} strokeDasharray="0 12 76 100" />
                      <path d={d} fill="none" stroke={grammar.strokeVar} strokeWidth={strokeW} strokeDasharray={strokeDash} vectorEffect="non-scaling-stroke" />
                      {chevrons.map((ch, ci) => (
                        <path
                          key={ci}
                          d="M -2.2 -1.8 L 1.2 0 L -2.2 1.8"
                          transform={`translate(${ch.x.toFixed(1)}, ${ch.y.toFixed(1)}) rotate(${ch.deg.toFixed(1)})`}
                          fill="none"
                          stroke="var(--background)"
                          strokeWidth={1.2}
                          strokeLinecap="round"
                        />
                      ))}
                      {grammar.startDot === "filled" && (
                        <circle cx={x1} cy={y1} r={m.compact ? 2.1 : 2.6} fill={grammar.strokeVar} />
                      )}
                      {truthMeta.capDot ? (
                        <circle cx={x2} cy={y2} r={m.compact ? 2.5 : 3.1} fill="var(--background)" stroke={grammar.strokeVar} strokeWidth={1.5} />
                      ) : grammar.endMark === "open-tri" ? (
                        <path
                          d={`M ${x2 + m.arrowLen - 0.5} ${y2} L ${x2 - m.arrowLen} ${y2 - m.arrowHalfH} V ${y2 + m.arrowHalfH} Z`}
                          fill="var(--background)"
                          stroke={grammar.strokeVar}
                          strokeWidth={1.4}
                          strokeLinejoin="round"
                        />
                      ) : (
                        <path
                          d={`M ${x2 + m.arrowLen - 0.5} ${y2} L ${x2 - m.arrowLen} ${y2 - m.arrowHalfH} V ${y2 + m.arrowHalfH} Z`}
                          fill={grammar.strokeVar}
                        />
                      )}
                      {count > 1 && (exact || incident) && (
                        <text x={(x1 + x2) / 2 + 5} y={(y1 + y2) / 2} className="fill-foreground font-mono text-[9px] font-semibold">
                          ×{count}
                        </text>
                      )}
                      <path d={d} fill="none" stroke="transparent" strokeWidth={10} />
                    </g>
                  )
                })}
              </g>

              {/* Layer 5: Base space nodes */}
              <g>
                {layout.rows.map((r) => {
                  const n = r.node
                  const m = layout.metrics
                  const nx = layout.NODE_X0 + Math.min(r.depth, 5) * layout.STEP_X
                  const isRoot = n.id === data?.root
                  const isFocused = focusNodeId === n.id || Boolean(focusedClientTargets?.has(n.id))
                  const isClientDimmed = focusClientId != null && !focusedClientTargets?.has(n.id)
                  const isRunning = n.state === "running"
                  const isGated = n.state === "gated"
                  const isBlocked = n.state === "blocked"
                  const isMuted = n.state === "muted"
                  const glyphHalf = isRoot ? m.rootHalf : n.room ? m.roomHalf : m.sheetW / 2
                  const labelX = nx + glyphHalf + (m.compact ? 4.5 : 6.5)
                  const charW = m.fontSize * 0.56
                  const maxChars = Math.max(7, Math.floor((layout.TRACK_X0 - labelX - (r.hiddenChildren > 0 ? 22 : 8)) / charW))
                  const strokeColor = isRunning ? "var(--sheaf-teal)" : isGated ? "#d97706" : "var(--sheaf-ink)"
                  const hitH = Math.max(r.rowH, 8)

                  return (
                    <g
                      key={`node-${n.id}`}
                      opacity={isClientDimmed ? 0.25 : isMuted && !isFocused ? 0.52 : 1}
                      onMouseEnter={() => setHovered({ kind: "node", id: n.id })}
                      onMouseLeave={() => setHovered((h) => (h?.kind === "node" && h.id === n.id ? null : h))}
                    >
                      {r.hasChildren && (!m.ultraDense || r.showLabel || isFocused) && (
                        <g
                          className="cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleCollapse(n.id)
                          }}
                        >
                          <rect x={nx - glyphHalf - m.chevronSize - 4} y={r.y - hitH / 2} width={m.chevronSize + 4} height={hitH} fill="transparent" />
                          {r.hiddenChildren > 0 ? (
                            <ChevronRight
                              x={nx - glyphHalf - m.chevronSize - 2}
                              y={r.y - m.chevronSize / 2}
                              width={m.chevronSize}
                              height={m.chevronSize}
                              className="text-muted-foreground"
                            />
                          ) : (
                            <ChevronDown
                              x={nx - glyphHalf - m.chevronSize - 2}
                              y={r.y - m.chevronSize / 2}
                              width={m.chevronSize}
                              height={m.chevronSize}
                              className="text-muted-foreground"
                            />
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
                        <rect
                          x={nx - glyphHalf - 2}
                          y={r.y - hitH / 2}
                          width={Math.max(16, layout.TRACK_X0 - (nx - glyphHalf - 2))}
                          height={hitH}
                          fill="transparent"
                        />

                        {isRunning && (
                          <circle
                            cx={nx}
                            cy={r.y}
                            r={glyphHalf + (m.compact ? 2.8 : 4)}
                            fill="none"
                            stroke="var(--sheaf-teal)"
                            strokeOpacity={0.38}
                            strokeWidth={1.3}
                            className="animate-pulse"
                          />
                        )}

                        {isRoot ? (
                          <>
                            <rect
                              x={nx - m.rootHalf}
                              y={r.y - m.rootHalf}
                              width={m.rootHalf * 2}
                              height={m.rootHalf * 2}
                              fill="var(--background)"
                              stroke={strokeColor}
                              strokeWidth={m.compact ? 1.6 : 2.1}
                            />
                            <rect
                              x={nx - m.rootHalf * 0.42}
                              y={r.y - m.rootHalf * 0.42}
                              width={m.rootHalf * 0.84}
                              height={m.rootHalf * 0.84}
                              fill={strokeColor}
                            />
                          </>
                        ) : n.room ? (
                          <rect
                            x={nx - m.roomHalf}
                            y={r.y - m.roomHalf}
                            width={m.roomHalf * 2}
                            height={m.roomHalf * 2}
                            fill="var(--background)"
                            stroke={strokeColor}
                            strokeWidth={isFocused ? 2 : m.compact ? 1.35 : 1.85}
                          />
                        ) : m.ultraDense ? (
                          <circle
                            cx={nx}
                            cy={r.y}
                            r={Math.max(1.5, m.roomHalf * 0.72)}
                            fill={isMuted ? "var(--background)" : strokeColor}
                            stroke={strokeColor}
                            strokeWidth={1}
                          />
                        ) : (
                          <path
                            d={`M ${nx - m.sheetW / 2} ${r.y - m.sheetH / 2} h ${m.sheetW * 0.6} l ${m.sheetW * 0.4} ${m.sheetW * 0.4} v ${m.sheetH - m.sheetW * 0.4} h ${-m.sheetW} z`}
                            fill={isMuted ? "var(--background)" : strokeColor}
                            stroke={isMuted ? strokeColor : "var(--background)"}
                            strokeWidth={isMuted ? 1.2 : 1.4}
                            paintOrder="stroke"
                          />
                        )}

                        {(isGated || isBlocked) && (
                          <circle
                            cx={nx + glyphHalf + 0.8}
                            cy={r.y - glyphHalf + 0.5}
                            r={m.compact ? 1.8 : 2.8}
                            fill={isGated ? "#f59e0b" : "#0284c7"}
                            stroke="var(--background)"
                            strokeWidth={0.9}
                          />
                        )}

                        {r.showLabel && (
                          <text
                            x={labelX}
                            y={r.y + m.fontSize * 0.34}
                            fontSize={m.fontSize}
                            stroke={m.ultraDense ? "var(--background)" : undefined}
                            strokeWidth={m.ultraDense ? 3 : undefined}
                            strokeLinejoin={m.ultraDense ? "round" : undefined}
                            paintOrder={m.ultraDense ? "stroke" : undefined}
                            className={cn(isRoot || n.room ? "font-semibold" : "font-normal", isFocused ? "fill-foreground underline" : "fill-foreground/90")}
                          >
                            {trunc(n.title, maxChars)}
                          </text>
                        )}

                        {r.hiddenChildren > 0 && (
                          <text
                            x={layout.TRACK_X0 - 5}
                            y={r.y + m.fontSize * 0.34}
                            textAnchor="end"
                            fontSize={Math.max(8.5, m.fontSize - 1)}
                            className="fill-muted-foreground font-mono"
                          >
                            +{r.hiddenChildren}
                          </text>
                        )}
                      </g>
                    </g>
                  )
                })}
              </g>

              {/* Layer 6: Floating focus label when hovering an unlabeled row in ultra-dense fit mode */}
              {layout.metrics.ultraDense && focusNodeId != null && (() => {
                const fr = layout.rowById.get(focusNodeId)
                if (!fr || fr.showLabel) return null
                const m = layout.metrics
                const nx = layout.NODE_X0 + Math.min(fr.depth, 5) * layout.STEP_X
                const labelX = nx + m.roomHalf + 6
                const text = trunc(fr.node.title, 28)
                const boxW = Math.min(layout.TRACK_X0 - labelX + 40, text.length * 6.2 + 12)
                return (
                  <g className="pointer-events-none">
                    <rect
                      x={labelX - 5}
                      y={fr.y - 8}
                      width={boxW}
                      height={16}
                      rx={3}
                      fill="var(--background)"
                      stroke="var(--sheaf-teal)"
                      strokeWidth={1}
                    />
                    <text x={labelX} y={fr.y + 3.2} fontSize={10} className="fill-foreground font-medium">
                      {text}
                    </text>
                  </g>
                )
              })()}
            </svg>
          </div>
        )}
      </div>

      <div
        className={cn(
          "border-t border-border/60 bg-background/90 px-3 py-1.5 sm:px-4",
          mobileControlsOpen ? "block" : "hidden sm:block",
        )}
      >
        <VisualGrammarLegend items={["direct", "read", "send", "unconnected", "request", "support", "handoff"]} />
      </div>

      <SheafDetailBar
        activeTarget={activeTarget}
        data={data}
        byId={byId}
        clientById={clientById}
        placedClients={layout?.placedClients}
        visibleRows={layout?.rows.length ?? 0}
        openWorker={openWorker}
      />
    </div>
  )
}
