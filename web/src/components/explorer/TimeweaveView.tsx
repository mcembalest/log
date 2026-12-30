// Topos Timeweave (#topos/timeweave): one drawing for every span, from an hour to the whole history. Each thread keeps
// its row, each bar is the messages in one slice of time, and only the width of that slice changes with the zoom.
// The strip on top scrubs time, the rail on the right scrubs threads; both are declarative drags (d.vary, d.closest).
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { ArrowUpRight, RefreshCw, Search, X } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { TimeweaveQueryBar } from "@/components/explorer/TimeweaveQueryBar"
import type { SharedTimeFocus } from "@/components/explorer/TimewireView"
import {
  classifyTimelineWheel,
  parseSheafSpan,
  parseTimelineQuery,
  sheafSpanDurationMs,
  slideTimeWindow,
  zoomTimeWindow,
  type SheafSpan,
  type TimeWindow,
} from "@/components/explorer/sheaf-query"
import { useTopos } from "@/components/explorer/topos-data"
import { shownSources, threadTally } from "@/components/explorer/topos-ring"
import { openThread } from "@/components/explorer/types"
import { useRoomParam } from "@/components/explorer/use-room-param"
import {
  axisTicks,
  binEdges,
  binRow,
  buildRows,
  chooseBin,
  dayStartMs,
  filterLinks,
  filterRows,
  isoDayInZone,
  linkMarks,
  niceCount,
  type WeaveRow,
} from "@/components/explorer/weave"
import { useWeave, useWeaveMinutes, useWeavePreview } from "@/components/explorer/weave-data"
import { barScales, barsPath, baseline, buildWeaveLayout, namedRows, railY, rowAt } from "@/components/explorer/weave-layout"
import type { WeaveData, WeaveWorker } from "@/components/explorer/weave-types"
import { d } from "@/lib/declarative-drag"
import { TZ } from "@/lib/instance"
import { openModal } from "@/lib/modals"
import { useDeclarativeDrag } from "@/lib/use-declarative-drag"
import { cn } from "@/lib/utils"
import { useVisualIdentity } from "@/lib/visual"
import { useView } from "@/lib/view"
import "@/components/explorer/mesh-styles.css"
import "@/components/explorer/timeweave.css"

const HOUR = 3_600_000
const DAY = 24 * HOUR
const MIN_SPAN = HOUR
const STRIP_H = 40
const AXIS_H = 22
const HEAD_H = STRIP_H + AXIS_H

type Placed = { win?: TimeWindow; row?: number }
type Handle = "move" | "start" | "end" | "pan" | "row"

const stillMotion = () =>
  document.documentElement.hasAttribute("data-reduce-motion") || window.matchMedia("(prefers-reduced-motion: reduce)").matches

const fmt = (at: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...o }).format(at)
const dayText = (at: number) => fmt(at, { month: "short", day: "numeric" })
const timeText = (at: number) => fmt(at, { hour: "numeric", minute: "2-digit" })
const windowText = (w: TimeWindow) =>
  w.end - w.start >= 2 * DAY
    ? `${dayText(w.start)} to ${dayText(w.end - 1)}`
    : `${dayText(w.start)} ${timeText(w.start)} to ${dayText(w.start) === dayText(w.end) ? "" : `${dayText(w.end)} `}${timeText(w.end)}`
const binText = (ms: number) =>
  ms >= DAY ? (ms === DAY ? "1 day" : `${ms / DAY} days`) : ms >= HOUR ? (ms === HOUR ? "1 hour" : `${ms / HOUR} hours`) : `${ms / 60_000} min`

const messages = (n: number) => `${niceCount(n)} message${n === 1 ? "" : "s"}`

/** Eases the shown window to a newly chosen one, so the eye can follow the zoom. Drags bypass it. */
function useGlide(target: TimeWindow | null, instant: boolean): TimeWindow | null {
  const [shown, setShown] = useState(target)
  const at = useRef(target)
  const start = target?.start
  const end = target?.end
  useEffect(() => {
    if (start === undefined || end === undefined) return
    const to = { start, end }
    const from = at.current
    const put = (w: TimeWindow) => {
      at.current = w
      setShown(w)
    }
    // A live window creeping forward with the clock should not animate.
    const small = from && Math.abs(from.start - start) + Math.abs(from.end - end) < (end - start) * 0.02
    if (!from || instant || small || stillMotion()) return put(to)
    let raf = 0
    const t0 = performance.now()
    const z0 = Math.log(from.end - from.start)
    const z1 = Math.log(end - start)
    const step = (now: number) => {
      const u = Math.min(1, Math.max(0, (now - t0) / 260))
      const e = 1 - (1 - u) ** 3
      if (u >= 1) return put(to)
      const span = Math.exp(z0 + (z1 - z0) * e)
      const mid = (from.start + from.end) / 2 + ((start + end) / 2 - (from.start + from.end) / 2) * e
      put({ start: mid - span / 2, end: mid + span / 2 })
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    // A page in the background gets no frames; it must still arrive.
    const land = window.setTimeout(() => put(to), 400)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(land)
    }
  }, [start, end, instant])
  return shown
}

/** The room and every thread below it. */
function roomScope(data: WeaveData, room: number): Set<number> | null {
  if (!data.threads.some((t) => t.id === room)) return null
  const inside = new Set([room])
  for (let grew = true; grew; ) {
    grew = false
    for (const t of data.threads) {
      if (t.home != null && inside.has(t.home) && !inside.has(t.id)) {
        inside.add(t.id)
        grew = true
      }
    }
  }
  return inside
}

export function TimeweaveView({
  sharedFocus,
  onFocusChange,
}: {
  sharedFocus?: SharedTimeFocus
  onFocusChange?: (patch: Partial<SharedTimeFocus>) => void
} = {}) {
  const { data, loading, error, refresh } = useWeave()
  const topos = useTopos()
  const { order } = useVisualIdentity().organigram
  const [savedSpan, setSpan] = useView<string>("sheaf.days", "1")
  const span = parseSheafSpan(savedSpan)
  const [placed, setPlaced] = useState<TimeWindow | null>(null)
  const [focusId, setFocusId] = useState<number | string>(sharedFocus?.threadId ?? 1)
  const [query, setQuery] = useState("")
  const [hover, setHover] = useState<{ x: number; row: number } | null>(null)
  const [roomId, clearRoom] = useRoomParam()
  const parsed = useMemo(() => parseTimelineQuery(query), [query])
  const drag = useDeclarativeDrag<Placed, Handle>()
  const preview = drag.session?.frame.previewState

  // ---- Time ----
  const now = data?.now ?? 0
  const bounds = useMemo<TimeWindow | null>(
    () => (data ? { start: Math.min(data.bounds.minAt, data.now - MIN_SPAN), end: data.now } : null),
    [data],
  )
  const trailing = useMemo<TimeWindow | null>(() => {
    if (!bounds) return null
    const ms = span === "all" ? Infinity : (sheafSpanDurationMs(span) ?? Number(span) * DAY)
    return { start: Math.max(bounds.start, bounds.end - ms), end: bounds.end }
  }, [bounds, span])
  const chosen = placed ?? trailing
  const shown = useGlide(preview?.win ?? chosen, preview?.win !== undefined)
  const place = useCallback((next: TimeWindow) => setPlaced(next), [])
  useEffect(() => {
    if (bounds && parsed.lastMs) setPlaced({ start: Math.max(bounds.start, bounds.end - Math.max(60_000, parsed.lastMs)), end: bounds.end })
    // Only a new `last:` moves the window; the clock moving on does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed.lastMs, bounds === null])

  // Timewire and Timeweave share one day and one thread. Our own report must not come back as a request.
  const sentDay = useRef<string | null>(null)
  useEffect(() => {
    if (!placed || placed.end - placed.start > 7 * DAY + 60_000) return
    const iso = isoDayInZone((placed.start + placed.end) / 2, TZ)
    sentDay.current = iso
    onFocusChange?.({ dayIso: iso })
  }, [placed, onFocusChange])
  useEffect(() => {
    const iso = sharedFocus?.dayIso
    if (!iso || !bounds || !chosen || sentDay.current === iso) return
    sentDay.current = iso
    const from = dayStartMs(iso, TZ)
    if (from >= chosen.start - DAY && from + DAY <= chosen.end + DAY) return
    setPlaced(slideTimeWindow(chosen, from + DAY / 2 - (chosen.start + chosen.end) / 2, bounds))
  }, [sharedFocus?.dayIso, bounds, chosen])

  // ---- Threads ----
  const scope = useMemo(() => (data && roomId != null ? roomScope(data, roomId) : undefined), [data, roomId])
  useEffect(() => {
    if (scope === null) clearRoom()
  }, [scope, clearRoom])
  const threadById = useMemo(() => new Map((data?.threads ?? []).map((t) => [t.id, t])), [data])
  const allRows = useMemo(() => (data && topos ? buildRows(data, topos, order) : []), [data, topos, order])
  const rows = useMemo(() => {
    if (!data || !topos) return []
    const kept = filterRows(allRows, data, parsed, topos)
    return scope ? kept.filter((r) => typeof r.id === "number" && scope.has(r.id)) : kept
  }, [allRows, data, topos, parsed, scope])
  const settledFocus = Math.max(0, rows.findIndex((r) => r.id === focusId))
  const focus = rows.length ? Math.min(rows.length - 1, preview?.row ?? settledFocus) : -1
  const focusRow = rows[focus]
  const choose = useCallback(
    (row: WeaveRow | undefined) => {
      if (!row) return
      setFocusId(row.id)
      if (row.kind === "thread" && typeof row.id === "number") onFocusChange?.({ threadId: row.id })
    },
    [onFocusChange],
  )

  // ---- Size ----
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const w = Math.floor(el.clientWidth)
      const h = Math.floor(el.clientHeight)
      setSize((p) => (p.w === w && p.h === h ? p : { w, h }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const weights = useMemo(
    () =>
      rows.map((r) => {
        let sum = r.source?.total ?? 0
        for (const id of r.ids) {
          const cells = threadById.get(id)?.hours ?? []
          for (let i = 0; i < cells.length; i += 3) sum += cells[i + 1] + cells[i + 2]
        }
        return Math.sqrt(sum)
      }),
    [rows, threadById],
  )
  const L = useMemo(() => (size.w > 0 && rows.length ? buildWeaveLayout(rows, size.w, size.h, focus, weights) : null), [rows, size, focus, weights])

  // ---- Counts: hours over any span, minutes once the bars are finer than an hour ----
  const x0 = L?.x0 ?? 0
  const plotW = L?.plotW ?? 600
  const ideal = shown ? chooseBin(shown.end - shown.start, plotW) : HOUR
  const wantsMinutes = ideal < HOUR
  const { minutes, ready, failed } = useWeaveMinutes(shown, now, wantsMinutes && !drag.dragging)
  const binMs = wantsMinutes && !ready ? HOUR : ideal
  const start = shown?.start ?? 0
  const end = shown?.end ?? 0
  const edges = useMemo(() => (end > start ? binEdges({ start, end }, binMs, TZ) : []), [start, end, binMs])
  const counts = useMemo(() => (data ? rows.map((r) => binRow(r, data, minutes, edges, binMs)) : []), [rows, data, minutes, edges, binMs])
  const peaks = useMemo(() => counts.map((row) => row.reduce((a, b) => Math.max(a, b), 0)), [counts])
  const peak = peaks.reduce((a, b) => Math.max(a, b), 1)
  const scale = useMemo(() => (L ? barScales(L, focus, peaks) : { shared: 1, chosen: 1 }), [L, focus, peaks])
  const totals = useMemo(() => counts.map((row) => row.reduce((a, b) => a + b, 0)), [counts])
  const xOf = useCallback((at: number) => x0 + ((at - start) / Math.max(1, end - start)) * plotW, [x0, plotW, start, end])
  const xs = useMemo(() => edges.map(xOf), [edges, xOf])

  // ---- Who wrote to whom ----
  const links = useMemo(() => (data && topos ? filterLinks(data.links, parsed, topos) : []), [data, topos, parsed])
  const keyOf = useMemo(() => {
    const m = new Map<number | string, string>()
    for (const r of rows) {
      m.set(r.id, r.key)
      for (const id of r.ids) m.set(id, r.key)
    }
    return m
  }, [rows])
  // A filter about messages shows every match; otherwise only the chosen thread's, so the page stays readable.
  const showAll = parsed.kinds.length > 0 || parsed.truths.length > 0
  const marks = useMemo(
    () => (edges.length ? linkMarks(links, keyOf, edges, showAll ? null : (focusRow?.key ?? null)) : []),
    [links, keyOf, edges, showAll, focusRow],
  )
  const indexOf = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows])
  const jobs = useMemo(() => {
    const by = new Map<number, WeaveWorker[]>()
    for (const w of data?.workers ?? []) {
      const i = indexOf.get(keyOf.get(w.thread) ?? "")
      if (i === undefined || w.started >= end || (w.ended ?? now) <= start) continue
      if (!by.get(i)?.push(w)) by.set(i, [w])
    }
    return by
  }, [data, indexOf, keyOf, start, end, now])

  // ---- Overview strip: the whole history, always ----
  const ox = useCallback(
    (at: number) => (bounds ? x0 + ((at - bounds.start) / Math.max(1, bounds.end - bounds.start)) * plotW : x0),
    [bounds, x0, plotW],
  )
  const strip = useMemo(() => {
    if (!bounds || !data || !L) return null
    const bin = Math.max(HOUR, chooseBin(bounds.end - bounds.start, plotW))
    const e = binEdges(bounds, bin, TZ)
    const sum = new Float64Array(Math.max(0, e.length - 1))
    for (const r of rows) if (r.kind !== "source") binRow(r, data, minutes, e, bin).forEach((v, i) => (sum[i] += v))
    return barsPath(sum, e.map(ox), STRIP_H - 1, (STRIP_H - 6) / Math.sqrt(sum.reduce((a, b) => Math.max(a, b), 1)), x0, x0 + plotW)
    // Minutes never matter here: the strip's bars are an hour or wider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds, data, rows, L?.x0, L?.plotW, ox])

  // ---- Declarative drags: each names the states it can reach and where they would be drawn ----
  const local = (el: HTMLElement | null) => (p: { x: number; y: number }) => {
    const r = el?.getBoundingClientRect()
    return { x: p.x - (r?.left ?? 0), y: p.y - (r?.top ?? 0) }
  }
  const dragTime = (e: PointerEvent, what: "move" | "start" | "end" | "pan", from: TimeWindow) => {
    if (!bounds) return
    const width = from.end - from.start
    // Pixels per ms. Panning the plot moves the window against the pointer.
    const k = what === "pan" ? -plotW / width : plotW / (bounds.end - bounds.start)
    const at0 = what === "end" ? from.end : from.start
    const x = what === "pan" ? 0 : ox(at0)
    const range: readonly [number, number] =
      what === "start" ? [bounds.start, from.end - MIN_SPAN] : what === "end" ? [from.start + MIN_SPAN, bounds.end] : [bounds.start, bounds.end - width]
    const anchor = ({ at }: { at: number }) => ({ x: x + (at - at0) * k, y: 0 })
    const toState = ({ at }: { at: number }): Placed => ({
      win: what === "start" ? { start: at, end: from.end } : what === "end" ? { start: from.start, end: at } : { start: at, end: at + width },
    })
    const flat = (p: { x: number; y: number }) => ({ x: p.x, y: 0 })
    // Solved in pixels so the solver's tolerances hold whatever the span.
    drag.startDrag({
      event: e,
      meta: what,
      originAnchor: anchor({ at: at0 }),
      toSpace: (p) => flat(local(headRef.current)(p)),
      thresholdPx: what === "pan" ? 4 : 0,
      spec: d.vary<Placed, { px: number }>({
        initial: { px: 0 },
        bounds: { px: k > 0 ? [(range[0] - at0) * k, (range[1] - at0) * k] : [(range[1] - at0) * k, (range[0] - at0) * k] },
        anchor: ({ px }) => ({ x: x + px, y: 0 }),
        grad: () => ({ px: { x: 1, y: 0 } }),
        toState: ({ px }) => toState({ at: at0 + px / k }),
      }),
      onCommit: (next) => next.win && place(next.win),
    })
  }
  const onStripDown = (e: PointerEvent) => {
    if (!bounds || !chosen || e.button !== 0) return
    const { x } = local(headRef.current)({ x: e.clientX, y: e.clientY })
    const a = ox(chosen.start)
    const b = ox(chosen.end)
    const near = Math.min(8, Math.max(3, (b - a) / 3))
    if (Math.abs(x - a) <= near || (x < a && a - x < 8)) return dragTime(e, "start", chosen)
    if (Math.abs(x - b) <= near || (x > b && x - b < 8)) return dragTime(e, "end", chosen)
    if (x > a && x < b) return dragTime(e, "move", chosen)
    const at = bounds.start + ((x - x0) / plotW) * (bounds.end - bounds.start)
    dragTime(e, "move", slideTimeWindow(chosen, at - (chosen.start + chosen.end) / 2, bounds))
  }
  const scrollTo = useCallback(
    (row: number) => {
      const el = scrollRef.current
      if (el && L?.scrolls) el.scrollTop = L.rowY[row] + L.rowH[row] / 2 - el.clientHeight / 2
    },
    [L],
  )
  const onRailDown = (e: PointerEvent) => {
    if (!rows.length) return
    const n = rows.length
    const { y } = local(bodyRef.current)({ x: e.clientX, y: e.clientY })
    drag.startDrag({
      event: e,
      meta: "row",
      // Press anywhere on the rail: the thumb comes to the pointer.
      originAnchor: { x: 0, y },
      toSpace: (p) => ({ x: 0, y: local(bodyRef.current)(p).y }),
      thresholdPx: 0,
      spec: d.closest<Placed>(
        rows.map((r, i) => ({ id: r.key, anchor: { x: 0, y: railY(i, n, size.h) }, state: { row: i }, label: r.title })),
        { stickyPx: 1 },
      ),
      onCommit: (next) => next.row !== undefined && choose(rows[next.row]),
    })
  }
  const draggingRow = drag.session?.meta === "row" ? focus : -1
  useEffect(() => {
    if (draggingRow >= 0) scrollTo(draggingRow)
  }, [draggingRow, scrollTo])

  const panned = useRef(false)
  const onPlotDown = (e: PointerEvent) => {
    panned.current = false
    if (!chosen || e.button !== 0 || !L) return
    if (local(headRef.current)({ x: e.clientX, y: 0 }).x < L.x0) return
    dragTime(e, "pan", chosen)
  }
  useEffect(() => {
    if (drag.session?.meta === "pan") panned.current = true
  }, [drag.session])
  const onPlotMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!L || drag.dragging || e.pointerType !== "mouse") return
    const p = local(e.currentTarget as unknown as HTMLElement)({ x: e.clientX, y: e.clientY })
    setHover({ x: p.x, row: rowAt(L, p.y) })
  }

  // Wheel: pinch or Ctrl zooms around the pointer, sideways pans, plain vertical scrolls the list when it is long.
  const wheel = useRef<(e: WheelEvent) => void>(() => {})
  wheel.current = (e) => {
    if (!L || !bounds || !chosen) return
    const x = local(bodyRef.current)({ x: e.clientX, y: e.clientY }).x
    if (x < L.x0) return
    const action = classifyTimelineWheel({ fit: !L.scrolls, deltaX: e.deltaX, deltaY: e.deltaY, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey })
    if (action === "scroll") return
    e.preventDefault()
    const width = chosen.end - chosen.start
    if (action === "pan") {
      const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      place(slideTimeWindow(chosen, (by / L.plotW) * width, bounds))
    } else {
      place(zoomTimeWindow(chosen, chosen.start + ((x - L.x0) / L.plotW) * width, Math.exp(e.deltaY * 0.0022), bounds, MIN_SPAN))
    }
  }
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const on = (e: WheelEvent) => wheel.current(e)
    el.addEventListener("wheel", on, { passive: false })
    return () => el.removeEventListener("wheel", on)
  }, [])

  const onTimeKey = (e: KeyboardEvent) => {
    if (!bounds || !chosen) return
    const width = chosen.end - chosen.start
    const mid = (chosen.start + chosen.end) / 2
    const next =
      e.key === "ArrowLeft" ? slideTimeWindow(chosen, -width / 4, bounds)
      : e.key === "ArrowRight" ? slideTimeWindow(chosen, width / 4, bounds)
      : e.key === "Home" ? slideTimeWindow(chosen, bounds.start - chosen.start, bounds)
      : e.key === "End" ? slideTimeWindow(chosen, bounds.end - chosen.end, bounds)
      : e.key === "+" || e.key === "=" ? zoomTimeWindow(chosen, mid, 0.5, bounds, MIN_SPAN)
      : e.key === "-" ? zoomTimeWindow(chosen, mid, 2, bounds, MIN_SPAN)
      : null
    if (!next) return
    e.preventDefault()
    place(next)
  }
  const onRowKey = (e: KeyboardEvent) => {
    const to =
      e.key === "ArrowUp" ? focus - 1 : e.key === "ArrowDown" ? focus + 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null
    if (to === null) return
    e.preventDefault()
    const row = Math.max(0, Math.min(rows.length - 1, to))
    choose(rows[row])
    scrollTo(row)
  }
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || t?.tagName === "INPUT" || t?.tagName === "TEXTAREA" || t?.isContentEditable) return
      e.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // ---- Readout ----
  const hoverBin = hover && L && hover.x >= L.x0 && hover.x <= L.x0 + L.plotW ? xs.findIndex((x, i) => i + 1 < xs.length && hover.x >= x && hover.x < xs[i + 1]) : -1
  const read = hover && hoverBin >= 0 && rows[hover.row] ? hover.row : focus
  const readRow = rows[read]
  const partners = useMemo(() => {
    const by = new Map<string, { sent: number; got: number }>()
    if (!focusRow) return []
    for (const m of marks) {
      if (m.from !== focusRow.key && m.to !== focusRow.key) continue
      const other = m.from === focusRow.key ? m.to : m.from
      const p = by.get(other) ?? { sent: 0, got: 0 }
      if (m.from === focusRow.key) p.sent += m.count
      else p.got += m.count
      by.set(other, p)
    }
    return [...by].sort((a, b) => b[1].sent + b[1].got - a[1].sent - a[1].got).slice(0, 4)
  }, [marks, focusRow])
  const nearMark = hover && hoverBin >= 0 ? marks.find((m) => Math.abs(xOf(m.x) - hover.x) < 6 && (indexOf.get(m.from) === hover.row || indexOf.get(m.to) === hover.row)) : undefined
  const titleOf = (key: string) => rows[indexOf.get(key) ?? -1]?.title ?? "another thread"
  const lastLink = nearMark?.links[nearMark.links.length - 1]
  const words = useWeavePreview(lastLink)
  const jobsShown = jobs.get(read) ?? []
  const thread = readRow?.thread

  const ticks = useMemo(() => (end > start ? axisTicks({ start, end }, plotW, TZ) : []), [start, end, plotW])
  const customSpan = placed && trailing && (Math.abs(placed.start - trailing.start) > 60_000 || Math.abs(placed.end - trailing.end) > 60_000)
  const named = useMemo(() => (L ? namedRows(L, focus, totals) : new Set<number>()), [L, focus, totals])
  // The more lines, the fainter each one, so bars stay readable; the bar under the pointer keeps its lines dark.
  const lineInk = Math.min(0.6, 14 / Math.max(1, marks.length))
  const nearFrom = hoverBin >= 0 ? edges[hoverBin] : Infinity
  const nearTo = hoverBin >= 0 ? edges[hoverBin + 1] : Infinity
  // Lines of one look are one path, so a whole history of messages costs a handful of elements.
  const ink = useMemo(() => {
    const by = new Map<string, { key: string; kind: string; open: boolean; near: boolean; lines: string; dots: string }>()
    if (!L || !focusRow) return []
    const dot = Math.min(2.2, Math.max(1.1, (plotW / Math.max(1, edges.length)) * 0.2))
    for (const m of marks) {
      const a = indexOf.get(m.from)
      const b = indexOf.get(m.to)
      if (a === undefined || b === undefined) continue
      const open = m.truth === "queued" || m.truth === "submitted"
      const near = nearFrom <= m.x && m.x < nearTo
      const key = `${near ? 1 : 0}:${m.kind}:${open ? 1 : 0}`
      let g = by.get(key)
      if (!g) by.set(key, (g = { key, kind: m.kind, open, near, lines: "", dots: "" }))
      // Sent leans left and received leans right, so an exchange inside one bar shows as two lines.
      const x = Math.min(x0 + plotW - 2, Math.max(x0 + 2, xOf(m.x))) + (m.from === focusRow.key ? -1.5 : 1.5)
      const y = baseline(L, b)
      const r = near ? 2.8 : b === focus ? dot * 0.6 : dot
      g.lines += `M${x.toFixed(1)} ${baseline(L, a).toFixed(1)}V${y.toFixed(1)}`
      g.dots += `M${(x - r).toFixed(1)} ${y.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
    }
    return [...by.values()].sort((p, q) => p.key.localeCompare(q.key))
  }, [L, marks, indexOf, focus, focusRow, xOf, x0, plotW, edges, nearFrom, nearTo])

  return (
    <div className="tw log-mesh flex min-h-0 flex-1 flex-col" data-timeweave data-bin={binMs} data-rows={rows.length}>
      <div className="flex flex-wrap items-center gap-2 border-b px-2.5 py-1.5 sm:px-5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={customSpan ? "" : span}
          // Choosing the span already chosen brings a moved window back to now.
          onValueChange={(v) => {
            setPlaced(null)
            if (v) setSpan(v as SheafSpan)
          }}
          className="flex-nowrap [&_button]:h-7 [&_button]:px-2 [&_button]:font-mono [&_button]:text-meta sm:[&_button]:px-2.5 sm:[&_button]:text-xs"
          data-timeweave-span
        >
          {([["1h", "1h"], ["7h", "7h"], ["1", "24h"], ["7", "7d"], ["30", "30d"], ["90", "90d"], ["all", "All"]] as const).map(([v, label]) => (
            <ToggleGroupItem key={v} value={v}>{label}</ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="relative ml-auto min-w-32 flex-1 sm:max-w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return
              e.stopPropagation()
              if (query) setQuery("")
              else searchRef.current?.blur()
            }}
            aria-label="Filter threads and messages"
            placeholder="Query: kind:request app:claude in:log (/)"
            data-timeline-query-input
            className="h-7 w-full rounded-md border bg-background pr-7 pl-8 text-xs outline-none placeholder:text-muted-foreground/70 focus:border-foreground/40"
          />
          {query && (
            <button type="button" aria-label="Clear query" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={refresh}
          title="Refresh Timeweave"
          aria-label="Refresh Timeweave"
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </button>
      </div>

      <TimeweaveQueryBar
        query={query}
        setQuery={setQuery}
        parsed={parsed}
        sources={topos ? shownSources(topos) : []}
        note={data ? `1 bar = ${binText(binMs)} · tallest ${niceCount(peak)}${wantsMinutes && !ready ? (failed ? " · minutes unavailable" : " · loading minutes") : ""}` : ""}
        roomScope={roomId != null ? (data?.threads.find((t) => t.id === roomId)?.title ?? `#${roomId}`) : null}
        onClearRoom={clearRoom}
      />

      {/* Time: the whole history with the shown window on it, then the axis of that window. */}
      <div ref={headRef} className="relative mt-1.5 shrink-0" style={{ height: HEAD_H }}>
        {L && bounds && shown && (
          <>
            <svg width={L.width} height={HEAD_H} aria-hidden="true">
              <text x={L.x0 - 8} y={STRIP_H - 6} textAnchor="end">{L.narrow ? "All" : "All messages"}</text>
              <path className="tw-bars" d={strip ?? ""} />
              <rect className="tw-window" x={ox(shown.start)} y={0} width={Math.max(2, ox(shown.end) - ox(shown.start))} height={STRIP_H} />
              <rect className="tw-grip" x={ox(shown.start) - 1.5} y={0} width={3} height={STRIP_H} rx={1.5} />
              <rect className="tw-grip" x={ox(shown.end) - 1.5} y={0} width={3} height={STRIP_H} rx={1.5} />
              {ticks.map((t) => {
                const x = xOf(t.at)
                return x < L.x0 + 14 || x > L.x0 + L.plotW - 14 ? null : (
                  <g key={t.at}>
                    <text x={x} y={STRIP_H + 14} textAnchor="middle" data-on={t.major || undefined}>{t.label}</text>
                    <line className="tw-rule" x1={x} x2={x} y1={HEAD_H - 4} y2={HEAD_H} />
                  </g>
                )
              })}
            </svg>
            <div
              className="tw-hit cursor-grab active:cursor-grabbing"
              role="slider"
              tabIndex={0}
              aria-label="Time window. Arrows move it, plus and minus zoom."
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((100 * ((shown.start + shown.end) / 2 - bounds.start)) / Math.max(1, bounds.end - bounds.start))}
              aria-valuetext={windowText(shown)}
              data-timeweave-scrubber="time"
              style={{ left: L.x0 - 8, top: 0, width: L.plotW + 16, height: STRIP_H }}
              onPointerDown={onStripDown}
              onKeyDown={onTimeKey}
            />
          </>
        )}
      </div>

      <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-hidden">
        {error && !data ? (
          <p className="p-8 text-center text-sm">Couldn't load Timeweave. {error}</p>
        ) : !data || !topos ? (
          <p className="p-10 text-center text-sm text-muted-foreground">Loading the history…</p>
        ) : !rows.length ? (
          <p className="p-10 text-center text-sm text-muted-foreground">No threads match that filter.</p>
        ) : null}
        {L && data && focusRow && (
          <>
            <div ref={scrollRef} className="h-full overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <svg
                width={L.width}
                height={L.bodyH}
                role="img"
                aria-label={`Messages in ${rows.length} rows, ${windowText({ start, end })}. ${focusRow.title} is chosen.`}
                className="touch-pan-y"
                onPointerDown={onPlotDown}
                onPointerMove={onPlotMove}
                onPointerLeave={() => setHover(null)}
                onClick={(e) => {
                  if (panned.current) return
                  choose(rows[rowAt(L, e.clientY - e.currentTarget.getBoundingClientRect().top)])
                }}
              >
                {hover && !drag.dragging && <rect className="tw-hover" x={L.roomW} y={L.rowY[hover.row]} width={L.railX - L.roomW} height={L.rowH[hover.row]} />}
                {rows.map((r, i) => {
                  const base = baseline(L, i)
                  const on = i === focus || undefined
                  const running = jobs.get(i)
                  return (
                    <g key={r.key} data-weave-row={r.id}>
                      {!L.narrow && r.groupTitle !== rows[i - 1]?.groupTitle && r.groupTitle !== r.title && (
                        <text x={14} y={Math.max(10, base - 1)} data-on>{r.groupTitle}</text>
                      )}
                      {named.has(i) && <RowName title={r.title} right={L.x0 - 8} y={base - 1} width={L.x0 - L.roomW - 12} on={on} />}
                      {L.rowH[i] >= 7 && <line className="tw-rule" x1={L.x0} x2={L.x0 + L.plotW} y1={base + 0.5} y2={base + 0.5} />}
                      <path className="tw-bars" data-on={on} d={barsPath(counts[i], xs, base, on ? scale.chosen : scale.shared, L.x0, L.x0 + L.plotW)} />
                      {running && (
                        <path
                          className="tw-jobs"
                          d={running.map((w) => {
                            const a = Math.max(L.x0, xOf(w.started))
                            return `M${a.toFixed(1)} ${base + 1.5}H${Math.min(L.x0 + L.plotW, Math.max(a + 1.5, xOf(w.ended ?? now))).toFixed(1)}`
                          }).join("")}
                        />
                      )}
                      {named.has(i) && <text x={L.totalX} y={base - 1} textAnchor="end" data-on={on}>{niceCount(totals[i])}</text>}
                    </g>
                  )
                })}
                {ink.map((k) => (
                  <g key={k.key}>
                    <path className="tw-link" data-kind={k.kind} d={k.lines} strokeOpacity={k.near ? 0.85 : lineInk} strokeWidth={k.near ? 1.4 : 1} />
                    <path className="tw-end" data-kind={k.kind} data-open={k.open || undefined} d={k.dots} />
                  </g>
                ))}
                {hoverBin >= 0 && !drag.dragging && <line className="tw-hair" x1={(xs[hoverBin] + xs[hoverBin + 1]) / 2} x2={(xs[hoverBin] + xs[hoverBin + 1]) / 2} y1={0} y2={L.bodyH} />}
              </svg>
            </div>
            <div
              className="tw-hit cursor-ns-resize"
              role="slider"
              tabIndex={0}
              aria-label="Thread"
              aria-orientation="vertical"
              aria-valuemin={0}
              aria-valuemax={rows.length - 1}
              aria-valuenow={focus}
              aria-valuetext={`${focusRow.title}, ${messages(totals[focus] ?? 0)}`}
              data-timeweave-scrubber="thread"
              style={{ left: L.railX, top: 0, width: L.railW, height: "100%" }}
              onPointerDown={onRailDown}
              onKeyDown={onRowKey}
            >
              <span className="tw-rail" />
              <span className="tw-thumb" style={{ top: Math.min(size.h - 11, Math.max(11, railY(focus, rows.length, size.h))) }} />
            </div>
          </>
        )}
      </div>

      <div className="flex min-h-[74px] shrink-0 items-start gap-3 border-t px-3 py-1.5 text-xs sm:px-5" data-timeweave-readout>
        {readRow && shown && (
          <>
            <div className="min-w-0 flex-1">
              <p className="truncate">
                <span className="font-semibold">{readRow.title}</span>{" "}
                <span className="text-muted-foreground">
                  {hoverBin >= 0
                    ? `${binMs >= DAY ? dayText(edges[hoverBin]) : `${dayText(edges[hoverBin])} ${timeText(edges[hoverBin])}`}: ${messages(counts[read]?.[hoverBin] ?? 0)}`
                    : `${windowText(shown)}: ${messages(totals[read] ?? 0)}`}
                  {jobsShown.length > 0 && `, ${jobsShown.length} worker${jobsShown.length === 1 ? "" : "s"}`}
                  {thread?.stateReason && `, ${thread.stateReason}`}
                  {thread && thread.openTodos > 0 && `, ${thread.openTodos} open todo${thread.openTodos === 1 ? "" : "s"}`}
                </span>
              </p>
              <p className="truncate text-muted-foreground">
                {nearMark
                  ? `${titleOf(nearMark.from)} to ${titleOf(nearMark.to)}: ${nearMark.count} ${nearMark.kind}, ${TRUTH_TEXT[nearMark.truth]}${words ? `. ${words}` : ""}`
                  : partners.length
                    ? `${focusRow!.title} with ${partners.map(([k, p]) => `${titleOf(k)} (${p.sent} sent, ${p.got} received)`).join(", ")}`
                    : "No messages with other threads in this window."}
              </p>
              <p className="truncate text-meta text-muted-foreground">
                {topos && threadTally(topos.threads)} Bars: square root of messages, one scale, chosen row enlarged. Thin line below: workers. Dot: receiver, hollow until it answers.
              </p>
            </div>
            {hoverBin < 0 && focusRow?.kind === "thread" && typeof focusRow.id === "number" && (
              <button
                type="button"
                onClick={() => openThread(focusRow.id as number)}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border bg-background px-2.5 font-medium hover:bg-muted"
              >
                Open thread <ArrowUpRight className="size-3" />
              </button>
            )}
            {hoverBin < 0 && jobsShown.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const w = jobsShown[jobsShown.length - 1]
                  openModal({ kind: "plex", cel: w.cel ? { label: w.cel } : { worker: w.name } })
                }}
                className="hidden h-7 shrink-0 cursor-pointer items-center rounded-md border bg-background px-2.5 font-medium hover:bg-muted sm:inline-flex"
              >
                Latest worker
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const TRUTH_TEXT = { queued: "waiting to be delivered", submitted: "delivered, not answered", read: "answered", incorporated: "answered, and something was saved since" } as const

/** A name cut to its column; the full one stays available to pointers and screen readers. */
function RowName({ title, right, y, width, on }: { title: string; right: number; y: number; width: number; on?: boolean }) {
  const fits = Math.max(4, Math.floor(width / 5.9))
  return (
    <text x={right} y={y} textAnchor="end" data-on={on}>
      {title.length > fits ? `${title.slice(0, fits - 1).trimEnd()}…` : title}
      <title>{title}</title>
    </text>
  )
}
