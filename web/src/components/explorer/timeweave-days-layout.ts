// Pure geometry for the daily Timeweave. Wide screens fit every thread at once; narrow ones keep rows tall enough to
// touch and scroll.
import type { DayGroup, DayRow, DaysModel } from "@/components/explorer/timeweave-days"

export const NARROW_PX = 560
export const TOUCH_ROW_PX = 44
/** Vertical positions in the margin above the rows. */
export const HEAD = { barsTop: 12, barsH: 34, jobsTop: 52, jobsH: 14, axisY: 74, height: 92 }

const MIN_ROW_PX = 2.4
const MAX_ROW_PX = 24
const MIN_GROUP_PX = 13
const APPS_ROW_PX = 12

export interface DaysLayout {
  width: number
  narrow: boolean
  roomW: number
  gx: number
  gw: number
  dayW: number
  /** Right edge of the per-thread totals; the thread scrubber starts at `railX`. */
  totalX: number
  railX: number
  railW: number
  rowH: number
  /** Tallest sparkline; it may rise over the rows above. */
  amp: number
  rowY: number[]
  groupY: Map<DayGroup, number>
  /** Height of a room's own heading line above its rows (narrow screens). */
  headH: Map<DayGroup, number>
  appsY: number | null
  bodyH: number
  scrolls: boolean
}

/** The room's own thread, already named by the room label beside it. */
export const isRoomRow = (r: DayRow): boolean => r.id === r.group.roomId && r.title === r.group.hue.title

export function buildDaysLayout(m: DaysModel, width: number, viewH: number): DaysLayout {
  const narrow = width < NARROW_PX
  const roomW = narrow ? 0 : Math.min(120, Math.max(84, width * 0.1))
  const gx = narrow ? 98 : roomW + Math.min(180, Math.max(116, width * 0.14))
  const totalsW = narrow ? 48 : 52
  const railW = narrow ? 32 : 28
  const gw = Math.max(80, width - gx - totalsW - railW)
  const nDays = m.range.d1 - m.range.d0 + 1
  const headH = (g: DayGroup) => (narrow && !(g.rows.length === 1 && isRoomRow(g.rows[0])) ? 24 : 0)
  const gap = narrow ? 6 : 5
  const appsH = m.hasApps ? APPS_ROW_PX : 0

  const ampFor = (rowH: number) => (narrow ? TOUCH_ROW_PX * 0.72 : Math.max(17, rowH * 1.7))
  const headroom = (rowH: number) => (narrow ? 0 : Math.max(0, ampFor(rowH) - rowH))
  const groupHeight = (g: DayGroup, rowH: number) => headH(g) + Math.max(MIN_GROUP_PX, g.rows.length * rowH) + gap
  const heightAt = (rowH: number) =>
    appsH + headroom(rowH) + m.groups.reduce((sum, g) => sum + groupHeight(g, rowH), 0)

  let rowH = TOUCH_ROW_PX
  if (!narrow) {
    let lo = MIN_ROW_PX
    let hi = MAX_ROW_PX
    if (heightAt(hi) <= viewH) lo = hi
    else for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2
      if (heightAt(mid) <= viewH) lo = mid
      else hi = mid
    }
    rowH = lo
  }

  let y = appsH + headroom(rowH)
  const rowY = new Array<number>(m.rows.length)
  const groupY = new Map<DayGroup, number>()
  for (const g of m.groups) {
    groupY.set(g, y)
    g.rows.forEach((r, i) => (rowY[r.index] = y + headH(g) + i * rowH))
    y += groupHeight(g, rowH)
  }
  return {
    width,
    narrow,
    roomW,
    gx,
    gw,
    dayW: gw / nDays,
    totalX: gx + gw + totalsW - 4,
    railX: width - railW,
    railW,
    rowH,
    amp: ampFor(rowH),
    rowY,
    groupY,
    headH: new Map(m.groups.map((g) => [g, headH(g)])),
    appsY: m.hasApps ? 0 : null,
    bodyH: Math.ceil(y),
    scrolls: y > viewH + 1,
  }
}

export const dayAtX = (L: DaysLayout, m: DaysModel, x: number): number =>
  Math.max(m.range.d0, Math.min(m.range.d1, m.range.d0 + Math.floor((x - L.gx) / L.dayW)))

export const dayLeft = (L: DaysLayout, m: DaysModel, day: number): number => L.gx + (day - m.range.d0) * L.dayW

export function rowAtY(L: DaysLayout, y: number): number {
  let best = 0
  let gap = Infinity
  L.rowY.forEach((top, i) => {
    const d = Math.abs(top + L.rowH / 2 - y)
    if (d < gap) {
      gap = d
      best = i
    }
  })
  return best
}

/** Row under a point on the thread scrubber. When the list scrolls, the scrubber spans the whole list. */
export function rowAtRail(L: DaysLayout, y: number, railH: number): number {
  if (!L.scrolls) return rowAtY(L, y)
  const n = L.rowY.length
  return Math.max(0, Math.min(n - 1, Math.floor((y / Math.max(1, railH)) * n)))
}

/** Scrubber thumb for rows `r0..r1`. */
export function railThumb(L: DaysLayout, r0: number, r1: number, railH: number): { top: number; height: number } {
  const step = railH / Math.max(1, L.rowY.length)
  const top = L.scrolls ? r0 * step : (L.rowY[r0] ?? 0)
  const bottom = L.scrolls ? (r1 + 1) * step : (L.rowY[r1] ?? 0) + L.rowH
  // Kept large enough to see; centred on the rows it stands for.
  const height = Math.min(railH, Math.max(L.scrolls ? 18 : 8, bottom - top))
  return { top: Math.max(0, Math.min(railH - height, (top + bottom - height) / 2)), height }
}

/** Rows with room for a name: the busiest first, none closer than a line of text. */
export function namedRows(m: DaysModel, L: DaysLayout, lineH = 11): Set<number> {
  const named = new Set<number>()
  const used: number[] = []
  for (const r of [...m.rows].sort((a, b) => b.total - a.total || a.index - b.index)) {
    const y = L.rowY[r.index]
    if (!L.narrow && isRoomRow(r)) continue
    if (used.some((u) => Math.abs(u - y) < lineH)) continue
    used.push(y)
    named.add(r.index)
  }
  return named
}
