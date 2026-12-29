// Pure model for the daily Timeweave: which spans it covers, which threads it lists, and the exact counts where a
// range of days crosses a range of threads. Input is GET /api/explorer/timewire; no DOM or React.
import type { ActivityBin, ParsedTimelineQuery, QueryChip, TimeWindow } from "@/components/explorer/sheaf-query"
import {
  buildCableGeometry,
  formatIsoDay,
  groupHueRgb,
  rawCountAt,
  type Rgb,
  type TimewireData,
  type TimewireRoom,
  type TimewireThread,
} from "@/components/explorer/timewire-model"
import { inferClientBrand } from "@/components/explorer/visual-grammar"

export const DAY_MS = 86_400_000
export const DETAIL_MAX_MS = 7 * DAY_MS
// The 7-day preset is measured against a clock that moves between request and render.
const SPAN_SLACK_MS = 60_000

/** True when a selected span is wider than the 7 days the event view covers. */
export const isLongWindow = (win: TimeWindow | null | undefined): boolean =>
  !!win && win.end - win.start > DETAIL_MAX_MS + SPAN_SLACK_MS

/** Whether to fetch event detail for a brushed window. Outer spans over 7 days need it for any short window. */
export function wantsDetailSlice(win: TimeWindow, bounds: TimeWindow, ratio: number): boolean {
  if (isLongWindow(bounds)) return !isLongWindow(win)
  return win.end - win.start < Math.max(1, bounds.end - bounds.start) * ratio
}

const DETAIL_KEYS = new Set(["truth", "kind", "state"])
const DETAIL_HAS = new Set(["gates", "workers", "todos"])

/** Filters that read single events, workers or todos; daily counts cannot answer them. */
export const needsEventDetail = (chip: Pick<QueryChip, "key" | "value">): boolean =>
  DETAIL_KEYS.has(chip.key) || (chip.key === "has" && DETAIL_HAS.has(chip.value.toLowerCase()))

// ---------- Days ----------

export interface DayRange {
  d0: number
  d1: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()
const formatterFor = (tz: string): Intl.DateTimeFormat => {
  let fmt = formatters.get(tz)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    formatters.set(tz, fmt)
  }
  return fmt
}

const zonedParts = (ms: number, tz: string) => {
  const p: Record<string, string> = {}
  for (const { type, value } of formatterFor(tz).formatToParts(ms)) p[type] = value
  return p
}

export const isoDayInZone = (ms: number, tz: string): string => {
  const p = zonedParts(ms, tz)
  return `${p.year}-${p.month}-${p.day}`
}

/** Epoch ms of 00:00 on `iso` in `tz`. */
export function dayStartMs(iso: string, tz: string): number {
  const [y, m, d] = iso.split("-").map(Number)
  const wall = Date.UTC(y, m - 1, d)
  const offsetAt = (ms: number) => {
    const p = zonedParts(ms, tz)
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms
  }
  const guess = wall - offsetAt(wall)
  return wall - offsetAt(guess)
}

/** The calendar days a window shows, as indices into `days`; null when the window misses the history. */
export function dayRangeForWindow(days: string[], tz: string, win: TimeWindow): DayRange | null {
  if (!days.length || win.end <= win.start) return null
  const first = isoDayInZone(win.start, tz)
  const last = isoDayInZone(win.end - 1, tz)
  if (last < days[0] || first > days[days.length - 1]) return null
  let d0 = first <= days[0] ? 0 : days.indexOf(first)
  const d1 = last >= days[days.length - 1] ? days.length - 1 : days.indexOf(last)
  if (d0 < 0 || d1 < 0) return null
  // "30 days until now" touches 31 dates; leave out the partial oldest one, but never the first day of history.
  if (d0 > 0 && d1 - d0 + 1 > Math.ceil((win.end - win.start) / DAY_MS)) d0 += 1
  return { d0: Math.min(d0, d1), d1 }
}

/** The time window that covers whole days `d0..d1`, kept inside `bounds`. */
export function windowForDays(days: string[], tz: string, range: DayRange, bounds: TimeWindow): TimeWindow {
  const start = dayStartMs(days[range.d0], tz)
  const next = range.d1 + 1 < days.length ? dayStartMs(days[range.d1 + 1], tz) : dayStartMs(days[range.d1], tz) + DAY_MS
  const lo = Math.max(bounds.start, Math.min(bounds.end - 3_600_000, start))
  return { start: lo, end: Math.min(bounds.end, Math.max(lo + 3_600_000, next)) }
}

/** One brush bar per day across `bounds`, zero before the history starts. */
export function dailyBins(data: TimewireData | null, bounds: TimeWindow | null): ActivityBin[] {
  if (!data || !bounds || bounds.end <= bounds.start) return []
  const n = Math.max(1, Math.round((bounds.end - bounds.start) / DAY_MS))
  const step = (bounds.end - bounds.start) / n
  const index = new Map(data.days.map((d, i) => [d, i]))
  return Array.from({ length: n }, (_, i) => {
    const start = bounds.start + i * step
    const day = index.get(isoDayInZone(start + step / 2, data.tz))
    const total = day === undefined ? 0 : (data.daily.total[day] ?? 0)
    return { start, end: start + step, turns: total, edges: 0, workers: 0, total }
  })
}

// ---------- Rooms ----------

export interface RoomHue {
  title: string
  light: Rgb
  dark: Rgb
}

export interface RoomPalette {
  main: RoomHue
  other: RoomHue
  rooms: Map<number, RoomHue & { order: number }>
}

/** Room colours exactly as Timewire assigns them. Build it from unscoped data so a room keeps its colour in scope. */
export function buildRoomPalette(data: TimewireData): RoomPalette {
  const hue = (title: string, kind: "core" | "room" | "other", index: number): RoomHue => {
    const group = { id: 0, title, kind, threadCount: 0 }
    return { title, light: groupHueRgb(group, index, false), dark: groupHueRgb(group, index, true) }
  }
  const rooms: RoomPalette["rooms"] = new Map()
  buildCableGeometry(data).groups.forEach((g, i) => {
    if (g.kind === "room") rooms.set(g.id, { ...hue(g.title, "room", i), order: i })
  })
  const rootTitle = data.rooms.find((r) => r.id === data.root)?.title ?? "Main"
  return { main: hue(rootTitle, "core", 0), other: hue("Other", "other", -1), rooms }
}

const roomTitlesOf = (thread: TimewireThread, roomById: Map<number, TimewireRoom>): string => {
  const parts: string[] = []
  let cur = thread.isRoom ? roomById.get(thread.id) : thread.home != null ? roomById.get(thread.home) : undefined
  for (let hops = 0; cur && hops < 16; hops++) {
    parts.push(cur.title.toLowerCase())
    cur = cur.home != null ? roomById.get(cur.home) : undefined
  }
  return parts.join(" ")
}

/** The single room a `room:` filter names (exact title first), so the server can scope with ?room=. */
export function resolveRoomScope(rooms: TimewireRoom[], root: number, wanted: string[]): number | null {
  if (wanted.length !== 1) return null
  const open = rooms.filter((r) => r.id !== root)
  const exact = open.filter((r) => r.title.toLowerCase() === wanted[0])
  const partial = open.filter((r) => r.title.toLowerCase().includes(wanted[0]))
  // A partial match that also names other rooms must keep them all, as the event view does.
  return exact.length === 1 && partial.length === 1 ? exact[0].id : partial.length === 1 ? partial[0].id : null
}

// ---------- Model ----------

export interface DayRow {
  thread: TimewireThread
  id: number
  title: string
  group: DayGroup
  index: number
  /** Messages inside the shown days. */
  total: number
}

export interface DayGroup {
  key: string
  roomId: number | null
  hue: RoomHue
  rows: DayRow[]
  start: number
  end: number
  total: number
}

export interface DayLink {
  day: number
  count: number
  /** Row index, or null when that end is not listed. */
  from: number | null
  to: number | null
  fromId: number | string
  toId: number
  fromName: string
  toName: string
  /** App name when the writer is an MCP app. */
  app: string | null
}

export interface DaysModel {
  days: string[]
  range: DayRange
  rows: DayRow[]
  groups: DayGroup[]
  rowOf: Map<number, number>
  /** Totals of the listed threads and AI jobs, by index into `days`. */
  dayTotals: number[]
  jobs: number[]
  links: DayLink[]
  maxDaily: number
  maxDayTotal: number
  maxJobs: number
  total: number
  hasApps: boolean
}

const rowName = (t: TimewireThread): string => (t.deleted ? `${t.title} (deleted)` : t.title)

/** `whole` is the unscoped history: room-scoped data leaves out messages that cross the room's edge. */
export function buildDaysModel(
  data: TimewireData,
  range: DayRange,
  palette: RoomPalette,
  query: ParsedTimelineQuery,
  whole: TimewireData = data,
): DaysModel {
  const roomById = new Map(data.rooms.map((r) => [r.id, r]))
  const inRange = (day: number) => day >= range.d0 && day <= range.d1

  const linked = new Set<number>()
  const appThreads = new Set<number>()
  const dayIndex = new Map(data.days.map((d, i) => [d, i]))
  const allLinks = whole === data ? data.links : whole.links.map((l) => ({ ...l, day: dayIndex.get(whole.days[l.day]) ?? -1 }))
  for (const l of allLinks) {
    if (!inRange(l.day)) continue
    linked.add(l.to)
    if (l.fromKind === "thread" && typeof l.from === "number") linked.add(l.from)
    else {
      const id = String(l.from)
      const inferred = inferClientBrand(id, id, "mcp")
      const hay = `${id} ${inferred.productName} ${inferred.brand ?? ""}`.toLowerCase()
      if (query.apps.some((a) => hay.includes(a))) appThreads.add(l.to)
    }
  }
  const matches = (t: TimewireThread): boolean => {
    const title = t.title.toLowerCase()
    if (!query.terms.every((term) => title.includes(term))) return false
    if (query.rooms.length) {
      const titles = roomTitlesOf(t, roomById)
      if (!query.rooms.some((r) => titles.includes(r))) return false
    }
    if (query.apps.length && !appThreads.has(t.id)) return false
    return !query.has.includes("edges") || linked.has(t.id)
  }

  const groups = new Map<string, DayGroup>()
  const groupFor = (t: TimewireThread): DayGroup => {
    const room = t.topRoomId != null ? palette.rooms.get(t.topRoomId) : undefined
    const isMain = t.id === data.root || (!t.deleted && (t.topRoomId == null || t.topRoomId === data.root))
    const key = isMain ? "main" : room && !t.deleted ? `room-${t.topRoomId}` : "other"
    let g = groups.get(key)
    if (!g) {
      const hue = key === "main" ? palette.main : key === "other" ? palette.other : room!
      const roomId = key === "main" ? data.root : key === "other" ? null : t.topRoomId
      g = { key, roomId, hue, rows: [], start: 0, end: 0, total: 0 }
      groups.set(key, g)
    }
    return g
  }

  let maxDaily = 1
  for (const thread of data.threads) {
    if (!matches(thread)) continue
    const group = groupFor(thread)
    let total = 0
    for (let i = range.d0; i <= range.d1; i++) {
      const c = rawCountAt(thread, i)
      total += c
      if (c > maxDaily) maxDaily = c
    }
    group.rows.push({ thread, id: thread.id, title: rowName(thread), group, index: 0, total })
    group.total += total
  }

  const orderOf = (g: DayGroup) =>
    g.key === "main" ? -1 : g.key === "other" ? Infinity : (palette.rooms.get(g.roomId!)?.order ?? 0)
  const ordered = [...groups.values()].sort((a, b) => orderOf(a) - orderOf(b))
  const rows: DayRow[] = []
  for (const g of ordered) {
    g.rows.sort(
      (a, b) =>
        Number(b.id === g.roomId) - Number(a.id === g.roomId) ||
        a.thread.firstDay - b.thread.firstDay ||
        b.thread.total - a.thread.total ||
        a.id - b.id,
    )
    g.start = rows.length
    for (const r of g.rows) {
      r.index = rows.length
      rows.push(r)
    }
    g.end = rows.length - 1
  }
  const rowOf = new Map(rows.map((r) => [r.id, r.index]))

  const { runsAgent, runsShell, runsOther } = data.daily
  const jobs = data.days.map((_, i) => (runsAgent[i] ?? 0) + (runsShell[i] ?? 0) + (runsOther[i] ?? 0))
  const dayTotals = data.days.map((_, i) => rows.reduce((sum, r) => sum + rawCountAt(r.thread, i), 0))

  const links: DayLink[] = []
  const names = new Map(whole.threads.map((t) => [t.id, rowName(t)]))
  const nameOf = (id: number) => names.get(id) ?? `#${id}`
  for (const l of allLinks) {
    if (!inRange(l.day)) continue
    const to = rowOf.get(l.to) ?? null
    const from = l.fromKind === "thread" ? (rowOf.get(Number(l.from)) ?? null) : null
    if (to === null && from === null) continue
    const app = l.fromKind === "mcp" ? String(l.from) : null
    links.push({ day: l.day, count: l.count, from, to, fromName: app ?? nameOf(Number(l.from)), toName: nameOf(l.to), fromId: l.from, toId: l.to, app })
  }

  const shown = <T,>(arr: T[]) => arr.slice(range.d0, range.d1 + 1)
  return {
    days: data.days,
    range,
    rows,
    groups: ordered,
    rowOf,
    dayTotals,
    jobs,
    links,
    maxDaily,
    maxDayTotal: Math.max(1, ...shown(dayTotals)),
    maxJobs: Math.max(1, ...shown(jobs)),
    total: shown(dayTotals).reduce((a, b) => a + b, 0),
    hasApps: links.some((l) => l.app !== null && l.to !== null),
  }
}

/** Height in [0, 1] of a daily count; square root keeps quiet threads visible beside busy ones. */
export const sparkHeight = (count: number, maxDaily: number): number =>
  count <= 0 ? 0 : Math.min(1, Math.sqrt(count / Math.max(1, maxDaily)))

// ---------- The crossing ----------

export interface Selection {
  d0: number
  d1: number
  r0: number
  r1: number
}

/** Sort and clamp both ranges to what is shown. */
export function clampSelection(m: DaysModel, s: Selection): Selection {
  const day = (v: number) => Math.max(m.range.d0, Math.min(m.range.d1, v))
  const row = (v: number) => Math.max(0, Math.min(Math.max(0, m.rows.length - 1), v))
  return {
    d0: day(Math.min(s.d0, s.d1)),
    d1: day(Math.max(s.d0, s.d1)),
    r0: row(Math.min(s.r0, s.r1)),
    r1: row(Math.max(s.r0, s.r1)),
  }
}

export const linksInDays = (m: DaysModel, d0: number, d1: number): DayLink[] =>
  m.links.filter((l) => l.day >= d0 && l.day <= d1)

export const linkTouches = (l: DayLink, r0: number, r1: number): boolean =>
  (l.to !== null && l.to >= r0 && l.to <= r1) || (l.from !== null && l.from >= r0 && l.from <= r1)

export interface LinkPair {
  from: string
  to: string
  count: number
}

export interface Crossing extends Selection {
  nDays: number
  nRows: number
  messages: number
  /** Messages of every listed thread on those days. */
  dayTotal: number
  jobs: number
  busiestDay: number
  activeRows: number
  linksIn: number
  linksOut: number
  linksWithin: number
  /** Who wrote to whom on those days, touching the chosen threads, most first. */
  pairs: LinkPair[]
  /** The room whose rows are exactly the chosen ones. */
  wholeGroup: DayGroup | null
}

export function crossing(m: DaysModel, selection: Selection): Crossing {
  const sel = clampSelection(m, selection)
  const { d0, d1, r0, r1 } = sel
  const chosen = m.rows.slice(r0, r1 + 1)
  let messages = 0
  let dayTotal = 0
  let jobs = 0
  let busiestDay = d0
  let busiest = -1
  for (let i = d0; i <= d1; i++) {
    const v = chosen.reduce((sum, r) => sum + rawCountAt(r.thread, i), 0)
    messages += v
    if (v > busiest) {
      busiest = v
      busiestDay = i
    }
    dayTotal += m.dayTotals[i]
    jobs += m.jobs[i]
  }
  const activeRows = chosen.filter((r) => {
    for (let i = d0; i <= d1; i++) if (rawCountAt(r.thread, i) > 0) return true
    return false
  }).length

  let linksIn = 0
  let linksOut = 0
  let linksWithin = 0
  const pairs = new Map<string, LinkPair>()
  const within = (r: number | null) => r !== null && r >= r0 && r <= r1
  for (const l of linksInDays(m, d0, d1)) {
    const to = within(l.to)
    const from = within(l.from)
    if (!to && !from) continue
    if (to && from) linksWithin += l.count
    else if (to) linksIn += l.count
    else linksOut += l.count
    const key = `${l.fromId}>${l.toId}`
    const pair = pairs.get(key) ?? { from: l.fromName, to: l.toName, count: 0 }
    pair.count += l.count
    pairs.set(key, pair)
  }
  return {
    ...sel,
    nDays: d1 - d0 + 1,
    nRows: chosen.length,
    messages,
    dayTotal,
    jobs,
    busiestDay,
    activeRows,
    linksIn,
    linksOut,
    linksWithin,
    pairs: [...pairs.values()].sort((a, b) => b.count - a.count),
    wholeGroup: m.groups.find((g) => g.start === r0 && g.end === r1) ?? null,
  }
}

export const fmtCount = (n: number): string => Math.round(n).toLocaleString("en-US")

export const dayRangeLabel = (days: string[], d0: number, d1: number): string =>
  d0 === d1 ? formatIsoDay(days[d0]) : `${formatIsoDay(days[d0])} – ${formatIsoDay(days[d1])}`

export function rowRangeLabel(m: DaysModel, c: Crossing): string {
  if (!m.rows.length) return ""
  if (c.nRows === 1) return m.rows[c.r0].title
  if (c.nRows === m.rows.length) return `all ${c.nRows} threads`
  if (c.wholeGroup) return `${c.wholeGroup.hue.title}, ${c.nRows} threads`
  return `${m.rows[c.r0].title} to ${m.rows[c.r1].title}, ${c.nRows} threads`
}

/** Arrow, Page, Home, End and Escape on a range slider: arrows move it, Shift with an arrow resizes from `anchor`. */
export function moveRange(
  key: { key: string; shift: boolean },
  axis: "day" | "thread",
  cur: { a: number; b: number; anchor: number },
  limit: { min: number; max: number },
): { a: number; b: number; anchor: number } | null {
  const { a, b, anchor } = cur
  const slide = (k: number) => {
    const by = Math.max(limit.min - a, Math.min(limit.max - b, k))
    return { a: a + by, b: b + by, anchor: anchor + by }
  }
  const back = axis === "day" ? "ArrowLeft" : "ArrowUp"
  const forward = axis === "day" ? "ArrowRight" : "ArrowDown"
  if (key.key === back || key.key === forward) {
    const step = key.key === forward ? 1 : -1
    if (!key.shift) return slide(step)
    const free = Math.max(limit.min, Math.min(limit.max, (b !== anchor ? b : a) + step))
    return { a: Math.min(anchor, free), b: Math.max(anchor, free), anchor }
  }
  if (key.key === "PageUp") return slide(-7)
  if (key.key === "PageDown") return slide(7)
  if (key.key === "Home") return slide(limit.min - a)
  if (key.key === "End") return slide(limit.max - b)
  if (key.key === "Escape" && a !== b) return { a: anchor, b: anchor, anchor }
  return null
}
