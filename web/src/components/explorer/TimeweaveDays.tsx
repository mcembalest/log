// Timeweave for spans over 7 days: one daily sparkline per thread, coloured by room, with a day scrubber across the
// top and a thread scrubber down the side. Their crossing gives exact counts and who wrote to whom on those days.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { ArrowUpRight, ListFilter, ZoomIn } from "lucide-react"
import { DaysHead, DaysHeadOverlay, DaysRows, DaysRowsOverlay } from "@/components/explorer/TimeweaveDaysChart"
import {
  buildDaysModel,
  buildRoomPalette,
  crossing,
  DETAIL_MAX_MS,
  DAY_MS,
  dayRangeForWindow,
  dayRangeLabel,
  fmtCount,
  moveRange,
  resolveRoomScope,
  rowRangeLabel,
  windowForDays,
  type Crossing,
  type DaysModel,
  type Selection,
} from "@/components/explorer/timeweave-days"
import {
  buildDaysLayout,
  dayAtX,
  HEAD,
  railThumb,
  rowAtRail,
  rowAtY,
} from "@/components/explorer/timeweave-days-layout"
import { useTimewireData } from "@/components/explorer/timewire-data"
import { formatIsoDay, type TimewireData } from "@/components/explorer/timewire-model"
import type { ParsedTimelineQuery, TimeWindow } from "@/components/explorer/sheaf-query"
import { openThread } from "@/components/explorer/types"
import "@/components/explorer/timeweave-days.css"

/** The scrubbed days (dates) and threads (ids), so a refresh, filter or new span keeps them. */
interface Scrub {
  dayA: string | null
  dayB: string | null
  dayAnchor: string | null
  rowA: number | null
  rowB: number | null
}

const DEFAULT_DAYS = 7

function selectionOf(m: DaysModel, s: Scrub): Selection {
  const { d0, d1 } = m.range
  const a = s.dayA ? m.days.indexOf(s.dayA) : -1
  const b = s.dayB ? m.days.indexOf(s.dayB) : -1
  const daysShown = a >= 0 && b >= 0 && b >= d0 && a <= d1
  const rowA = s.rowA != null ? m.rowOf.get(s.rowA) : undefined
  const rowB = s.rowB != null ? m.rowOf.get(s.rowB) : undefined
  const row = rowA ?? rowB ?? 0
  return {
    d0: daysShown ? a : Math.max(d0, d1 - DEFAULT_DAYS + 1),
    d1: daysShown ? b : d1,
    r0: rowA ?? row,
    r1: rowB ?? row,
  }
}

export function TimeweaveDays({
  data: allData,
  loading,
  error,
  nonce,
  roomId,
  window: win,
  bounds,
  query,
  focusDay,
  focusThread,
  onFocusDay,
  onFocusThread,
  onScopeRoom,
  onZoom,
}: {
  data: TimewireData | null
  loading: boolean
  error: string | null
  nonce: number
  roomId: number | null
  window: TimeWindow
  bounds: TimeWindow
  query: ParsedTimelineQuery
  focusDay?: string | null
  focusThread?: number | null
  onFocusDay: (iso: string) => void
  onFocusThread: (id: number | null) => void
  onScopeRoom: (title: string) => void
  onZoom: (next: TimeWindow) => void
}) {
  // A room filter that names one room asks the server for that room, so its totals and AI jobs are the room's own.
  const namedRoom = useMemo(
    () => (allData && roomId == null ? resolveRoomScope(allData.rooms, allData.root, query.rooms) : null),
    [allData, roomId, query.rooms],
  )
  const { data: roomData } = useTimewireData(nonce, namedRoom, namedRoom != null)
  const data = (namedRoom != null ? roomData : null) ?? allData
  const { data: unscoped } = useTimewireData(0, null, roomId != null)
  const whole = roomId != null ? (unscoped ?? allData) : allData
  const palette = useMemo(() => (whole ? buildRoomPalette(whole) : null), [whole])
  const range = useMemo(() => (data ? dayRangeForWindow(data.days, data.tz, win) : null), [data, win])
  const d0 = range?.d0
  const d1 = range?.d1
  const m = useMemo(
    () => (data && whole && palette && d0 !== undefined && d1 !== undefined ? buildDaysModel(data, { d0, d1 }, palette, query, whole) : null),
    [data, whole, palette, d0, d1, query],
  )

  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const measure = () => {
      const w = Math.floor(el.clientWidth)
      const h = Math.floor(el.clientHeight)
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const L = useMemo(() => (m && m.rows.length && size.w > 0 ? buildDaysLayout(m, size.w, size.h) : null), [m, size])

  const [scrub, setScrub] = useState<Scrub>(() => ({
    dayA: focusDay ?? null,
    dayB: focusDay ?? null,
    dayAnchor: focusDay ?? null,
    rowA: focusThread ?? null,
    rowB: focusThread ?? null,
  }))
  const [hovered, setHovered] = useState<number | null>(null)
  const c = useMemo(() => (m && m.rows.length ? crossing(m, selectionOf(m, scrub)) : null), [m, scrub])
  const latest = useRef<Crossing | null>(c)
  latest.current = c

  // A day or thread chosen elsewhere (Timewire, the event view) moves the scrubbers; our own echo does not.
  const sentDay = useRef<string | null>(focusDay ?? null)
  useEffect(() => {
    if (!focusDay || focusDay === sentDay.current) return
    sentDay.current = focusDay
    setScrub((s) => ({ ...s, dayA: focusDay, dayB: focusDay, dayAnchor: focusDay }))
  }, [focusDay])
  const sentThread = useRef<number | null>(focusThread ?? null)
  useEffect(() => {
    const id = focusThread ?? null
    if (id === sentThread.current) return
    sentThread.current = id
    if (id != null) setScrub((s) => ({ ...s, rowA: id, rowB: id }))
  }, [focusThread])

  const chooseDays = useCallback((a: number, b: number, anchor: number) => {
    if (!m) return
    setScrub((s) => ({ ...s, dayA: m.days[Math.min(a, b)], dayB: m.days[Math.max(a, b)], dayAnchor: m.days[anchor] }))
  }, [m])
  const chooseRows = useCallback((a: number, b: number) => {
    if (!m) return
    setScrub((s) => ({ ...s, rowA: m.rows[Math.min(a, b)].id, rowB: m.rows[Math.max(a, b)].id }))
  }, [m])
  const shareDay = (day: number) => {
    if (!m) return
    sentDay.current = m.days[day]
    onFocusDay(m.days[day])
  }
  const shareThread = (row: number) => {
    if (!m) return
    sentThread.current = m.rows[row].id
    onFocusThread(m.rows[row].id)
  }

  const drag = useRef<{ id: number; what: "days" | "rows" | "box" | "tap"; day: number; row: number; atDay: number; atRow: number; x: number; y: number } | null>(null)
  const dayAt = (clientX: number) => dayAtX(L!, m!, clientX - bodyRef.current!.getBoundingClientRect().left)
  const rowAtBody = (clientY: number) => rowAtY(L!, clientY - scrollRef.current!.getBoundingClientRect().top + scrollRef.current!.scrollTop)
  const scrollToRow = (row: number, atY?: number) => {
    const el = scrollRef.current
    if (!el || !L?.scrolls) return
    const mid = L.rowY[row] + L.rowH / 2
    if (atY !== undefined) el.scrollTop = mid - atY
    else if (mid < el.scrollTop + L.rowH || mid > el.scrollTop + el.clientHeight - L.rowH) el.scrollTop = mid - el.clientHeight / 2
  }

  const start = (e: PointerEvent<HTMLElement | SVGSVGElement>, what: "days" | "rows" | "box") => {
    if (!L || !m || !c || (e.pointerType === "mouse" && e.button !== 0)) return
    const body = bodyRef.current!.getBoundingClientRect()
    const day = what === "rows" ? c.d0 : dayAt(e.clientX)
    const row = what === "days" ? c.r0 : what === "rows" ? rowAtRail(L, e.clientY - body.top, size.h) : rowAtBody(e.clientY)
    const at = { id: e.pointerId, day, row, atDay: day, atRow: row, x: e.clientX, y: e.clientY }
    if (what === "box") {
      const x = e.clientX - body.left
      const y = e.clientY - scrollRef.current!.getBoundingClientRect().top + scrollRef.current!.scrollTop
      if (x < L.gx || e.pointerType !== "mouse") {
        const head = x < Math.max(L.roomW, L.narrow ? L.gx : 0)
          ? m.groups.find((g) => y >= L.groupY.get(g)! && y < (L.narrow ? L.groupY.get(g)! + L.headH.get(g)! : L.rowY[g.end] + L.rowH))
          : undefined
        // Touch waits for the finger to lift, so a swipe scrolls the list.
        drag.current = { ...at, what: "tap", row: head?.start ?? row, atRow: head?.end ?? row, day: x < L.gx ? -1 : day }
        return
      }
      chooseDays(day, day, day)
      chooseRows(row, row)
    } else {
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      if (what === "days") chooseDays(day, day, day)
      else {
        chooseRows(row, row)
        scrollToRow(row, e.clientY - body.top)
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { ...at, what }
  }
  const move = (e: PointerEvent<HTMLElement | SVGSVGElement>) => {
    const g = drag.current
    if (!L || !m) return
    if (!g) {
      if (e.pointerType === "mouse" && e.currentTarget === scrollRef.current?.firstElementChild) setHovered(rowAtBody(e.clientY))
      return
    }
    if (g.id !== e.pointerId || g.what === "tap") return
    if (g.what !== "rows") {
      g.atDay = dayAt(e.clientX)
      chooseDays(g.day, g.atDay, g.day)
    }
    if (g.what === "box") {
      g.atRow = rowAtBody(e.clientY)
      chooseRows(g.row, g.atRow)
    } else if (g.what === "rows") {
      const y = e.clientY - bodyRef.current!.getBoundingClientRect().top
      g.atRow = rowAtRail(L, y, size.h)
      // While the list scrolls under the finger, the scrubber follows one thread instead of stretching a range.
      if (L.scrolls) g.row = g.atRow
      chooseRows(g.row, g.atRow)
      scrollToRow(g.atRow, y)
    }
  }
  const end = (e: PointerEvent<HTMLElement | SVGSVGElement>) => {
    const g = drag.current
    if (!g || g.id !== e.pointerId) return
    drag.current = null
    if (g.what === "tap") {
      if (e.type === "pointercancel" || Math.hypot(e.clientX - g.x, e.clientY - g.y) > 8) return
      chooseRows(g.row, g.atRow)
      shareThread(g.row)
      if (g.day >= 0) {
        chooseDays(g.day, g.day, g.day)
        shareDay(g.day)
      }
      return
    }
    if (g.what !== "rows") shareDay(g.atDay)
    if (g.what !== "days") shareThread(g.row)
  }
  const pointer = { onPointerMove: move, onPointerUp: end, onPointerCancel: end }

  const onKey = (e: KeyboardEvent, axis: "day" | "thread") => {
    if (!m || !c) return
    const day = axis === "day"
    const anchorDay = scrub.dayAnchor ? m.days.indexOf(scrub.dayAnchor) : -1
    const cur = day
      ? { a: c.d0, b: c.d1, anchor: anchorDay === c.d1 ? c.d1 : c.d0 }
      : { a: c.r0, b: c.r1, anchor: c.r0 }
    const limit = day ? { min: m.range.d0, max: m.range.d1 } : { min: 0, max: m.rows.length - 1 }
    const next = moveRange({ key: e.key, shift: e.shiftKey }, axis, cur, limit)
    if (!next) return
    e.preventDefault()
    if (day) {
      chooseDays(next.a, next.b, next.anchor)
      shareDay(next.b)
    } else {
      chooseRows(next.a, next.b)
      shareThread(next.a)
      scrollToRow(next.a)
    }
  }

  const thumb = L && c ? railThumb(L, c.r0, c.r1, size.h) : null
  const daysText = m && c ? dayRangeLabel(m.days, c.d0, c.d1) : ""
  const empty = m && !m.rows.length
  return (
    <div className="tw-days flex min-h-0 flex-1 flex-col" data-timeweave-days data-days-threads={m?.rows.length ?? 0}>
      <div className="relative shrink-0" style={{ height: HEAD.height }}>
        {L && m && c && (
          <>
            <svg width={L.width} height={HEAD.height} role="img" aria-label={`Messages and AI jobs a day, ${dayRangeLabel(m.days, m.range.d0, m.range.d1)}`}>
              <DaysHead m={m} L={L} />
              <DaysHeadOverlay m={m} L={L} c={c} />
            </svg>
            <div
              className="scrub"
              role="slider"
              tabIndex={0}
              aria-label="Day scrubber"
              aria-orientation="horizontal"
              aria-valuemin={m.range.d0}
              aria-valuemax={m.range.d1}
              aria-valuenow={c.d0}
              aria-valuetext={`${daysText}, ${fmtCount(c.dayTotal)} messages`}
              data-days-scrubber="day"
              style={{ left: L.gx, top: 0, width: L.gw, height: HEAD.height }}
              onPointerDown={(e) => start(e, "days")}
              {...pointer}
              onKeyDown={(e) => onKey(e, "day")}
            />
          </>
        )}
      </div>
      <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-hidden">
        {error && !data ? (
          <p className="p-8 text-center text-sm">Couldn't load the daily history. {error}</p>
        ) : empty ? (
          <p className="p-10 text-center text-sm text-muted-foreground">No threads match that filter.</p>
        ) : !m ? (
          <p className="p-10 text-center text-sm text-muted-foreground">
            {loading || !data ? "Loading the daily history…" : "No activity in this span."}
          </p>
        ) : null}
        {L && m && c && thumb && (
          <>
            <div
              ref={scrollRef}
              data-days-scroll
              className="h-full overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <svg
                width={L.width}
                height={L.bodyH}
                role="img"
                aria-label={`Daily messages for ${m.rows.length} threads, coloured by room`}
                className={L.scrolls ? "touch-pan-y" : undefined}
                onPointerDown={(e) => start(e, "box")}
                {...pointer}
                onPointerLeave={() => setHovered(null)}
              >
                <DaysRows m={m} L={L} />
                <DaysRowsOverlay m={m} L={L} c={c} hovered={hovered !== null && hovered < m.rows.length ? hovered : null} />
              </svg>
            </div>
            <div
              className="scrub"
              role="slider"
              tabIndex={0}
              aria-label="Thread scrubber"
              aria-orientation="vertical"
              aria-valuemin={0}
              aria-valuemax={m.rows.length - 1}
              aria-valuenow={c.r0}
              aria-valuetext={`${rowRangeLabel(m, c)}, ${fmtCount(c.messages)} messages`}
              data-days-scrubber="thread"
              style={{ left: L.railX, top: 0, width: L.railW, height: "100%" }}
              onPointerDown={(e) => start(e, "rows")}
              {...pointer}
              onKeyDown={(e) => onKey(e, "thread")}
            >
              <span className="rail-line" />
              <span className="rail-thumb" style={thumb} />
            </div>
          </>
        )}
      </div>
      {m && c && (
        <Readout
          m={m}
          c={c}
          onScopeRoom={onScopeRoom}
          onZoom={() => data && onZoom(windowForDays(data.days, data.tz, c, bounds))}
        />
      )}
    </div>
  )
}

function Readout({ m, c, onScopeRoom, onZoom }: { m: DaysModel; c: Crossing; onScopeRoom: (title: string) => void; onZoom: () => void }) {
  const share = c.dayTotal > 0 ? (100 * c.messages) / c.dayTotal : 0
  const shareText = `${share > 0 && share < 10 ? share.toFixed(1) : Math.round(share)}%`
  const shown = c.pairs.slice(0, 4)
  const room = c.wholeGroup
  const button =
    "inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted sm:h-7"
  return (
    <div
      className="flex h-[122px] shrink-0 flex-col justify-between gap-1 overflow-hidden border-t px-3 py-1.5 text-xs sm:h-[66px] sm:flex-row sm:items-start sm:gap-4 sm:px-4"
      data-days-readout
    >
      <div className="min-w-0 flex-1" aria-live="polite">
        <p className="truncate">
          <strong className="font-semibold">{dayRangeLabel(m.days, c.d0, c.d1)}</strong>
          {c.nDays > 1 && <span className="text-muted-foreground"> ({c.nDays} days)</span>}
          <strong className="ml-3 font-semibold">{rowRangeLabel(m, c)}</strong>
          {c.nRows > 1 && <span className="text-muted-foreground"> ({c.activeRows} active)</span>}
        </p>
        <p className="line-clamp-2 sm:line-clamp-1">
          <span data-days-messages>{fmtCount(c.messages)}</span> messages, {shareText} of {fmtCount(c.dayTotal)} across the threads listed
          {c.nDays > 1 && c.messages > 0 && <>; busiest day {formatIsoDay(m.days[c.busiestDay])}</>}
          <span className="text-muted-foreground">
            ; {fmtCount(c.linksIn)} arrived from other threads or apps, {fmtCount(c.linksOut)} sent out
            {c.nRows > 1 && <>, {fmtCount(c.linksWithin)} within</>}
          </span>
        </p>
        <p className="truncate text-muted-foreground" data-days-pairs>
          {shown.length === 0
            ? c.nDays === 1 ? "No messages between threads here that day." : "No messages between threads here on those days."
            : shown.map((p, i) => (
                <span key={i} className="mr-3">
                  {p.from} → {p.to} <span className="text-foreground">{fmtCount(p.count)}</span>
                </span>
              ))}
          {c.pairs.length > shown.length && <span>and {c.pairs.length - shown.length} more</span>}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {c.nDays * DAY_MS <= DETAIL_MAX_MS && (
          <button type="button" className={button} onClick={onZoom} data-days-zoom>
            <ZoomIn className="size-3.5" />
            <span>Zoom to {c.nDays === 1 ? "this day" : "these days"}</span>
          </button>
        )}
        {c.nRows === 1 && !m.rows[c.r0].thread.deleted && (
          <button type="button" className={button} onClick={() => openThread(m.rows[c.r0].id)} data-days-open>
            <span>Open thread</span>
            <ArrowUpRight className="size-3.5" />
          </button>
        )}
        {room && c.nRows > 1 && room.key.startsWith("room-") && c.nRows < m.rows.length && (
          <button type="button" className={button} onClick={() => onScopeRoom(room.hue.title)} data-days-scope>
            <ListFilter className="size-3.5" />
            <span>Only this room</span>
          </button>
        )}
      </div>
    </div>
  )
}
