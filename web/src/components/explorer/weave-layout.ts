// Pure geometry for Timeweave: every row on one screen where it fits, with the chosen row opened up. No DOM or React.
import type { WeaveRow } from "@/components/explorer/weave"

export const LENS_PX = 52
/** Rows beside the chosen one stay tall enough to read by name, however many rows there are. */
export const NEAR_ROWS = 4
const NEAR_PX = 15
const MIN_ROW = 3
/** Rows get this thin before the list has to scroll. */
const THIN_ROW = 2
const MAX_ROW = 26
const GROUP_GAP = 5
const NARROW_PX = 640
const LABEL_PX = 12

export interface WeaveLayout {
  width: number
  narrow: boolean
  roomW: number
  /** Left edge and width of the time plot; the overview strip shares them. */
  x0: number
  plotW: number
  totalX: number
  railX: number
  railW: number
  rowY: number[]
  rowH: number[]
  bodyH: number
  scrolls: boolean
}

/** Devices and accounts keep a height their name fits in, so they can always be told apart. */
const SOURCE_PX = 13

export function buildWeaveLayout(rows: readonly (Pick<WeaveRow, "group"> & { kind?: WeaveRow["kind"] })[], width: number, viewH: number, focus: number, weights: ArrayLike<number> = []): WeaveLayout {
  const narrow = width < NARROW_PX
  const roomW = narrow ? 0 : Math.min(116, Math.max(84, width * 0.1))
  const x0 = narrow ? 108 : roomW + Math.min(190, Math.max(128, width * 0.15))
  const totalsW = narrow ? 46 : 54
  const railW = narrow ? 30 : 26
  const n = rows.length
  const gap = n > 60 ? 2 : GROUP_GAP
  const breaks = rows.reduce((k, r, i) => k + Number(i > 0 && r.group !== rows[i - 1].group), 0)
  const room = viewH - breaks * gap - 4
  // One height for all when that is readable. Otherwise rows away from the chosen one share what is left by weight: how
  // busy a thread has been over the whole history, so heights stay put while the window moves.
  const even = (room - (focus >= 0 ? LENS_PX : 0)) / Math.max(1, n - Number(focus >= 0))
  const isSource = (i: number) => i !== focus && rows[i].kind === "source"
  const crowded = focus >= 0 && even < NEAR_PX
  const isNear = (i: number) => crowded && i !== focus && Math.abs(i - focus) <= NEAR_ROWS
  const silent = (i: number) => weights[i] === 0
  const least = (i: number, quiet: number, thin: number) =>
    i === focus ? LENS_PX : isNear(i) ? NEAR_PX : isSource(i) ? (silent(i) ? quiet : SOURCE_PX) : thin
  const sumOf = (quiet: number, thin: number) => rows.reduce((sum, _, i) => sum + least(i, quiet, thin), 0)
  // To keep everything on one screen, quiet threads thin out first, then sources that never wrote give up their names.
  // Once the list must scroll anyway, nothing is squeezed.
  const [quiet, thin] =
    ([[SOURCE_PX, MIN_ROW], [SOURCE_PX, THIN_ROW], [THIN_ROW, THIN_ROW]] as const).find(([q, t]) => sumOf(q, t) <= room) ?? [SOURCE_PX, MIN_ROW]
  const spare = Math.max(0, room - sumOf(quiet, thin))
  const grows = (i: number) => i !== focus && !isNear(i) && !isSource(i)
  let weight = 0
  for (let i = 0; i < n; i++) if (grows(i)) weight += weights[i] ?? 1
  const share = spare / Math.max(1e-9, weight)
  const baseH = Math.max(MIN_ROW, Math.min(MAX_ROW, even))
  const rowY: number[] = []
  const rowH: number[] = []
  let y = 2
  rows.forEach((r, i) => {
    if (i > 0 && r.group !== rows[i - 1].group) y += gap
    const h = !crowded ? (i === focus ? LENS_PX : baseH) : least(i, quiet, thin) + (grows(i) ? share * (weights[i] ?? 1) : 0)
    rowY.push(y)
    rowH.push(h)
    y += h
  })
  const bodyH = Math.ceil(y + 1)
  return {
    width, narrow, roomW, x0,
    plotW: Math.max(60, width - x0 - totalsW - railW),
    totalX: width - railW - 6,
    railX: width - railW,
    railW, rowY, rowH, bodyH,
    scrolls: bodyH > viewH + 1,
  }
}

/** Baseline a row's bars stand on; its workers run just below. */
export const baseline = (L: WeaveLayout, i: number): number => L.rowY[i] + L.rowH[i] - (L.rowH[i] >= 10 ? 3 : 1)

/** Tallest a bar may be in a row, leaving air above it when there is some to spare. */
export const barRoom = (h: number): number => (h >= 10 ? h - 5 : h - 1.2)

/**
 * Pixels per root message. All rows but the chosen one share it, set so the tallest bar fills the tallest row; a burst
 * in a thin row may rise past it, as in a ridgeline. The chosen row is enlarged to its own peak.
 */
export function barScales(L: WeaveLayout, focus: number, peaks: ArrayLike<number>): { shared: number; chosen: number } {
  let room = 0
  let peak = 1
  for (let i = 0; i < L.rowH.length; i++) {
    if (i === focus) continue
    room = Math.max(room, barRoom(L.rowH[i]))
    peak = Math.max(peak, peaks[i] ?? 0)
  }
  const shared = room / Math.sqrt(peak)
  const chosen = focus >= 0 ? barRoom(L.rowH[focus]) / Math.sqrt(Math.max(1, peaks[focus] ?? 0)) : shared
  return { shared, chosen }
}

/** Which rows get their name written: the chosen one, its neighbours, then the busiest, wherever a name fits. */
export function namedRows(L: WeaveLayout, focus: number, totals: ArrayLike<number>): Set<number> {
  const order = L.rowY.map((_, i) => i).sort((a, b) => {
    const da = Math.abs(a - focus)
    const db = Math.abs(b - focus)
    const na = da <= NEAR_ROWS ? da : NEAR_ROWS + 1
    const nb = db <= NEAR_ROWS ? db : NEAR_ROWS + 1
    return na - nb || totals[b] - totals[a] || a - b
  })
  const named = new Set<number>()
  const at: number[] = []
  for (const i of order) {
    const y = baseline(L, i)
    if (y < LABEL_PX - 3 || at.some((v) => Math.abs(v - y) < LABEL_PX)) continue
    at.push(y)
    named.add(i)
  }
  return named
}

export function rowAt(L: WeaveLayout, y: number): number {
  let i = L.rowY.findIndex((top, k) => y < top + L.rowH[k])
  if (i < 0) i = L.rowY.length - 1
  return i
}

/** Evenly spaced, so the scrubber stays still while rows open and close beside it. */
export const railY = (i: number, n: number, railH: number): number => ((i + 0.5) / Math.max(1, n)) * railH

/** All of one row's bars as a single path. Height is the square root of the count times `k`. */
export function barsPath(counts: ArrayLike<number>, xs: ArrayLike<number>, base: number, k: number, lo: number, hi: number): string {
  let path = ""
  for (let i = 0; i < counts.length; i++) {
    if (!counts[i]) continue
    const a = Math.max(lo, xs[i])
    const b = Math.min(hi, xs[i + 1])
    if (b <= a) continue
    const right = b - a > 4 ? b - 1 : b
    const top = base - Math.max(1, Math.sqrt(counts[i]) * k)
    path += `M${a.toFixed(1)} ${base}V${top.toFixed(1)}H${right.toFixed(1)}V${base}Z`
  }
  return path
}
