// Pure model for Timeweave: one set of rows, one ladder of bar widths, and every count taken from the same message cells,
// so the picture means the same thing from an hour to years. No DOM or React.
import type { ParsedTimelineQuery, TimeWindow } from "@/components/explorer/sheaf-query"
import { seatThreads, shownSources } from "@/components/explorer/topos-ring"
import type { ToposEntities, ToposSource } from "@/components/explorer/topos-types"
import { classifyFlowKind, inferClientBrand, type EdgeKind } from "@/components/explorer/visual-grammar"
import type {
  WeaveCells,
  WeaveData,
  WeaveLink,
  WeaveMinutes,
  WeaveThread,
  WeaveTruth,
} from "@/components/explorer/weave-types"

const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000
const WEEK = 7 * DAY

// ---------- Local clock ----------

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

/** Epoch ms when the wall clock in `tz` reads `iso` plus `intoDay`. */
function wallToMs(iso: string, intoDay: number, tz: string): number {
  const [y, m, d] = iso.split("-").map(Number)
  const wall = Date.UTC(y, m - 1, d) + intoDay
  const offsetAt = (ms: number) => {
    const p = zonedParts(ms, tz)
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000
  }
  const guess = wall - offsetAt(wall)
  return wall - offsetAt(guess)
}

const dayStarts = new Map<string, number>()

/** Epoch ms of 00:00 on `iso` in `tz`. */
export function dayStartMs(iso: string, tz: string): number {
  const key = `${tz} ${iso}`
  let at = dayStarts.get(key)
  if (at === undefined) {
    at = wallToMs(iso, 0, tz)
    if (dayStarts.size > 20_000) dayStarts.clear()
    dayStarts.set(key, at)
  }
  return at
}

const dayNumber = (iso: string): number => {
  const [y, m, d] = iso.split("-").map(Number)
  return Date.UTC(y, m - 1, d) / DAY
}
const isoOfDay = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10)

// ---------- Bars ----------

export const BIN_LADDER: readonly number[] = [MINUTE, 5 * MINUTE, 10 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, DAY, WEEK]

/** The finest bar width that still draws at least `minPx` wide. */
export function chooseBin(spanMs: number, plotPx: number, minPx = 4): number {
  const span = Math.max(1, spanMs)
  return BIN_LADDER.find((bin) => (bin / span) * plotPx >= minPx) ?? WEEK
}

/** Bar edges on the local clock that cover the window: first edge at or before its start, last at or after its end. */
export function binEdges(win: TimeWindow, binMs: number, tz: string): number[] {
  const end = Math.max(win.start + 1, win.end)
  const edges: number[] = []
  let day = dayNumber(isoDayInZone(win.start, tz))
  const stepDays = Math.max(1, Math.round(binMs / DAY))
  // 1970-01-05 (day 4) was a Monday. Multi-day bars keep the same phase wherever the window starts.
  if (stepDays > 1) day -= (((day - 4) % stepDays) + stepDays) % stepDays
  for (;;) {
    const from = dayStartMs(isoOfDay(day), tz)
    edges.push(from)
    if (from >= end) break
    if (binMs < DAY) {
      const iso = isoOfDay(day)
      const next = dayStartMs(isoOfDay(day + 1), tz)
      // Bars of a few hours follow the wall clock through a clock change; shorter ones keep their true length.
      const wall = next - from !== DAY && binMs > HOUR
      for (let into = binMs; ; into += binMs) {
        if (wall && into >= DAY) break
        const at = wall ? wallToMs(iso, into, tz) : from + into
        if (at >= next) break
        if (at > edges[edges.length - 1]) edges.push(at)
      }
    }
    day += stepDays
  }
  const first = Math.max(0, upper(edges, win.start) - 1)
  let last = edges.length - 1
  while (last > first + 1 && edges[last - 1] >= end) last--
  return edges.slice(first, last + 1)
}

/** Index of the first value greater than `v`. */
function upper(sorted: ArrayLike<number>, v: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] <= v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Offset into `cells` of the first slot at or after `slot`. */
function firstCell(cells: WeaveCells, slot: number): number {
  let lo = 0
  let hi = Math.floor(cells.length / 3)
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cells[mid * 3] < slot) lo = mid + 1
    else hi = mid
  }
  return lo * 3
}

function addCells(out: Float64Array, cells: WeaveCells | undefined, slotMs: number, edges: number[]): void {
  if (!cells?.length) return
  const end = edges[edges.length - 1]
  let bin = -1
  for (let i = firstCell(cells, Math.ceil(edges[0] / slotMs)); i < cells.length; i += 3) {
    const at = cells[i] * slotMs
    if (at >= end) break
    if (bin < 0) bin = upper(edges, at) - 1
    while (edges[bin + 1] <= at) bin++
    out[bin] += cells[i + 1] + cells[i + 2]
  }
}

// ---------- Minutes ----------

interface MinuteDay {
  /** Counts are known up to here; a finished day reaches its end. */
  until: number
  threads: Map<string, WeaveCells>
}

const NO_DAYS: ReadonlyMap<number, MinuteDay> = new Map()

/** Minute cells fetched so far, by UTC day. `with` returns a new store, so React sees the change. */
export class MinuteStore {
  private readonly days: ReadonlyMap<number, MinuteDay>

  constructor(days: ReadonlyMap<number, MinuteDay> = NO_DAYS) {
    this.days = days
  }

  /** The span of whole UTC days still to fetch for this window, up to `now`. Today counts as missing once it is a minute old. */
  missing(win: TimeWindow, now: number): { since: number; until: number } | null {
    const end = Math.min(win.end, now)
    let first: number | null = null
    let last = 0
    for (let day = Math.floor(win.start / DAY); day * DAY < end; day++) {
      const need = Math.min((day + 1) * DAY, end)
      const have = this.days.get(day)
      if (have && (have.until >= need || need - have.until < MINUTE && need < (day + 1) * DAY)) continue
      first ??= day
      last = day
    }
    return first === null ? null : { since: first * DAY, until: Math.min((last + 1) * DAY, now) }
  }

  with(tile: WeaveMinutes): MinuteStore {
    const days = new Map(this.days)
    for (let day = Math.floor(tile.since / DAY); day * DAY < tile.until; day++) {
      const start = day * DAY
      const old = days.get(day)
      const since = Math.max(start, tile.since)
      // A tile that begins mid-day can only extend what is already known up to that point.
      if (since > start && (!old || old.until < since)) continue
      const until = Math.min(start + DAY, tile.until)
      if (old && old.until > until) continue
      const threads = new Map<string, WeaveCells>()
      const cut = Math.floor(since / MINUTE)
      if (since > start && old) {
        for (const [id, cells] of old.threads) {
          const kept = cells.slice(0, firstCell(cells, cut))
          if (kept.length) threads.set(id, kept)
        }
      }
      for (const [id, cells] of Object.entries(tile.threads)) {
        const part = cells.slice(firstCell(cells, cut), firstCell(cells, Math.ceil(until / MINUTE)))
        if (part.length) threads.set(id, [...(threads.get(id) ?? []), ...part])
      }
      days.set(day, { until, threads })
    }
    return new MinuteStore(days)
  }

  /** Whether every day of the window has cells. A slightly old today still counts, so a refresh never coarsens the bars. */
  covers(win: TimeWindow): boolean {
    for (let day = Math.floor(win.start / DAY); day * DAY < win.end; day++) if (!this.days.has(day)) return false
    return true
  }

  cells(id: number, day: number): WeaveCells | undefined {
    return this.days.get(day)?.threads.get(String(id))
  }
}

// ---------- Rows ----------

export type WeaveRow = {
  key: string
  id: number | string
  title: string
  /** Rows of one group stand together; a small gap parts them from the next. */
  group: string
  /** Written beside the first row of a run: Devices, Accounts, Organs, or a folder's name. */
  groupTitle: string
  kind: "source" | "thread" | "deleted"
  /** Threads this row counts; empty for a device or account. */
  ids: number[]
  thread?: WeaveThread
  source?: ToposSource
  /** This thread is an organ. */
  organ?: boolean
}

const DELETED = "deleted"

interface DataIndex {
  byId: Map<number, WeaveThread>
  /** When each device and account wrote, ascending, by its key. */
  sentAt: Map<string, number[]>
  withWorkers: Set<number>
}
const indexes = new WeakMap<WeaveData, DataIndex>()
function indexOf(data: WeaveData): DataIndex {
  let ix = indexes.get(data)
  if (!ix) {
    const sentAt = new Map<string, number[]>()
    for (const l of data.links) {
      if (typeof l.from !== "string") continue
      const list = sentAt.get(l.from)
      if (list) list.push(l.at)
      else sentAt.set(l.from, [l.at])
    }
    for (const list of sentAt.values()) list.sort((a, b) => a - b)
    ix = {
      byId: new Map(data.threads.map((t) => [t.id, t])),
      sentAt,
      withWorkers: new Set(data.workers.map((w) => w.thread)),
    }
    indexes.set(data, ix)
  }
  return ix
}

/** What an `app:` filter searches: a source's name here, its key, and the product behind it. */
const sourceText = (from: string, topos: Pick<ToposEntities, "sources">): string => {
  const id = from.replace(/^\w+:/, "")
  const label = topos.sources.find((x) => x.key === from)?.label ?? ""
  return `${label} ${id} ${from.startsWith("app:") ? inferClientBrand(id, id, "mcp").productName : ""}`.toLowerCase()
}

/** Rooms above a thread, nearest first, without the main chat. */
function ancestors(t: WeaveThread, byId: Map<number, WeaveThread>, root: number): WeaveThread[] {
  const out: WeaveThread[] = []
  const seen = new Set([t.id])
  let cur = t.home
  while (cur !== null && cur !== root && !seen.has(cur)) {
    seen.add(cur)
    const up = byId.get(cur)
    if (!up || up.deleted) break
    out.push(up)
    cur = up.home
  }
  return out
}

/**
 * Devices, then accounts, then every thread that ever had a message, in the order Organigram and Timewire seat them:
 * Main, the organs around the ring, the folders outside it, and the rest. Nothing here depends on the window.
 */
export function buildRows(data: WeaveData, topos: ToposEntities, order: readonly string[] = []): WeaveRow[] {
  const { byId } = indexOf(data)
  const rows: WeaveRow[] = shownSources(topos).map((source) => {
    const devices = source.kind === "device"
    return { key: source.key, id: source.key, title: source.label, group: source.kind, groupTitle: devices ? "Devices" : "Accounts", kind: "source", ids: [], source }
  })
  const placed = new Set<number>()
  const gone: WeaveThread[] = []
  const add = (threads: WeaveThread[], group: string, groupTitle: string, own: number | null, organ = false) => {
    const live = threads.filter((t) => t.hours.length && !placed.has(t.id))
    live.sort((a, b) => Number(b.id === own) - Number(a.id === own) || a.hours[0] - b.hours[0] || a.id - b.id)
    for (const t of live) {
      placed.add(t.id)
      if (t.deleted) gone.push(t)
      else rows.push({ key: String(t.id), id: t.id, title: t.title, group, groupTitle, kind: "thread", ids: [t.id], thread: t, ...(organ && t.id === own ? { organ: true } : {}) })
    }
  }
  for (const seat of seatThreads(topos, order).seats) {
    const threads = seat.threads.flatMap((t) => byId.get(t.id) ?? [])
    add(threads, seat.key, seat.ring === "organ" ? "Organs" : seat.title, seat.id, seat.ring === "organ")
  }
  // A thread newer than the shared list, until that list is next read.
  add(data.threads, "other", "Other", null)
  if (gone.length) {
    const title = `Deleted threads (${gone.length})`
    rows.push({
      key: DELETED, id: DELETED, title, group: DELETED, groupTitle: "Deleted", kind: "deleted",
      ids: gone.map((t) => t.id).sort((a, b) => a - b),
    })
  }
  return rows
}

/** Links that pass the kind, delivery and sender filters. */
export function filterLinks(links: readonly WeaveLink[], query: ParsedTimelineQuery, topos: Pick<ToposEntities, "sources">): WeaveLink[] {
  const { kinds, truths, apps } = query
  if (!kinds.length && !truths.length && !apps.length) return [...links]
  const chosen = new Map<string, boolean>()
  const isChosen = (from: string) => {
    if (!chosen.has(from)) chosen.set(from, apps.some((a) => sourceText(from, topos).includes(a)))
    return chosen.get(from)!
  }
  return links.filter((l) => {
    if (kinds.length && !kinds.includes(classifyFlowKind(l.kind))) return false
    if (truths.length && !truths.includes(l.truth)) return false
    return !apps.length || (typeof l.from === "string" && isChosen(l.from))
  })
}

/** Rows the query names. Order and row contents never change. */
export function filterRows(rows: readonly WeaveRow[], data: WeaveData, query: ParsedTimelineQuery, topos: Pick<ToposEntities, "sources">): WeaveRow[] {
  if (!query.chips.length && !query.terms.length) return [...rows]
  const { byId, withWorkers } = indexOf(data)
  const byLink = query.kinds.length > 0 || query.truths.length > 0 || query.apps.length > 0 || query.has.includes("edges")
  const links = filterLinks(data.links, query, topos)
  const touched = new Set<number | string>()
  // A message typed on a device is not one between threads, unless the query asks for its kind or sender.
  const typed = query.kinds.length > 0 || query.truths.length > 0 || query.apps.length > 0
  if (byLink) for (const l of links) if (typed || !String(l.from).startsWith("device:")) touched.add(l.from).add(l.to)
  const quietSince = (data.now - WEEK) / HOUR

  const matchesThread = (r: WeaveRow): boolean => {
    const t = r.thread
    if (byLink && !r.ids.some((id) => touched.has(id))) return false
    if (query.rooms.length) {
      if (!t) return false
      const names = (t.room || t.id === data.root ? [t] : []).concat(ancestors(t, byId, data.root))
      const main = byId.get(data.root)
      if (main && t.id !== data.root) names.push(main)
      const hay = names.map((n) => n.title.toLowerCase())
      if (!query.rooms.some((want) => hay.some((h) => h.includes(want)))) return false
    }
    if (query.states.length) {
      if (!t) return false
      const muted = t.state === "idle" && t.hours[t.hours.length - 3] < quietSince
      if (!query.states.includes(muted ? "muted" : t.state)) return false
    }
    return query.has.every((flag) => {
      if (flag === "workers") return r.ids.some((id) => withWorkers.has(id))
      if (flag === "todos") return (t?.openTodos ?? 0) > 0
      if (flag === "gates") return (t?.gates ?? 0) > 0
      return true
    })
  }
  const named = (r: WeaveRow): boolean => {
    const hay = r.kind === "source" ? sourceText(String(r.id), topos) : r.title.toLowerCase()
    return query.terms.every((term) => hay.includes(term))
  }

  const kept = new Set<string>()
  const threads = new Set<number>()
  for (const r of rows) {
    if (r.kind === "source" || !matchesThread(r)) continue
    for (const id of r.ids) threads.add(id)
    if (named(r)) kept.add(r.key)
  }
  // A device or account stays when it wrote to a thread that passed the filters, so the two ends of a message show together.
  const writers = new Set<number | string>()
  for (const l of links) if (typeof l.from === "string" && threads.has(l.to)) writers.add(l.from)
  for (const r of rows) if (r.kind === "source" && writers.has(r.id) && named(r)) kept.add(r.key)
  return rows.filter((r) => kept.has(r.key))
}

/** Messages in each bar of one row. A device or account counts what it sent; a thread counts what it received and wrote. */
export function binRow(row: WeaveRow, data: WeaveData, minutes: MinuteStore, edges: number[], binMs: number): Float64Array {
  const out = new Float64Array(Math.max(0, edges.length - 1))
  if (!out.length) return out
  const { byId, sentAt } = indexOf(data)
  const end = edges[edges.length - 1]
  if (row.kind === "source") {
    const times = sentAt.get(String(row.id)) ?? []
    for (let i = upper(times, edges[0] - 1); i < times.length && times[i] < end; i++) out[upper(edges, times[i]) - 1]++
    return out
  }
  for (const id of row.ids) {
    if (binMs >= HOUR) {
      addCells(out, byId.get(id)?.hours, HOUR, edges)
      continue
    }
    for (let day = Math.floor(edges[0] / DAY); day * DAY < end; day++) addCells(out, minutes.cells(id, day), MINUTE, edges)
  }
  return out
}

// ---------- Messages between rows ----------

export type LinkMark = {
  /** Time at the centre of the bar. */
  x: number
  /** Row keys. */
  from: string
  to: string
  count: number
  kind: EdgeKind
  /** The least settled delivery among the messages. */
  truth: WeaveTruth
  links: WeaveLink[]
}

const SETTLED: Record<WeaveTruth, number> = { queued: 0, submitted: 1, read: 2, incorporated: 3 }

/** Messages between two rows, one mark per bar, direction and kind. */
export function linkMarks(
  links: readonly WeaveLink[],
  rowKeyOf: ReadonlyMap<number | string, string>,
  edges: number[],
  focusKey: string | null,
): LinkMark[] {
  const marks = new Map<string, LinkMark>()
  const end = edges[edges.length - 1]
  for (const l of links) {
    if (edges.length < 2 || l.at < edges[0] || l.at >= end) continue
    const from = rowKeyOf.get(l.from)
    const to = rowKeyOf.get(l.to)
    if (from === undefined || to === undefined || from === to) continue
    if (focusKey !== null && from !== focusKey && to !== focusKey) continue
    const bin = upper(edges, l.at) - 1
    const kind = classifyFlowKind(l.kind)
    const key = `${bin}|${from}|${to}|${kind}`
    const m = marks.get(key)
    if (!m) {
      marks.set(key, { x: (edges[bin] + edges[bin + 1]) / 2, from, to, count: 1, kind, truth: l.truth, links: [l] })
      continue
    }
    m.count++
    m.links.push(l)
    if (SETTLED[l.truth] < SETTLED[m.truth]) m.truth = l.truth
  }
  return [...marks.values()].sort((a, b) => a.x - b.x)
}

// ---------- Axis ----------

const TICK_PX = 70
const TICK_STEPS = [MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, WEEK, 2 * WEEK]
const MONTH_STEPS = [1, 3, 6, 12, 24, 60, 120]

const labelFormatters = new Map<string, Intl.DateTimeFormat>()
const label = (at: number, tz: string, name: string, opts: Intl.DateTimeFormatOptions): string => {
  const key = `${tz} ${name}`
  let fmt = labelFormatters.get(key)
  if (!fmt) labelFormatters.set(key, (fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, ...opts })))
  return fmt.format(at).replace(/\u202f/g, " ")
}
const dateLabel = (at: number, tz: string) => label(at, tz, "date", { month: "short", day: "numeric" })

export type AxisTick = { at: number; label: string; major: boolean }

/** Labelled moments about 70px apart or more: clock times inside a day, dates beyond. Midnights and month starts are major. */
export function axisTicks(win: TimeWindow, plotPx: number, tz: string): AxisTick[] {
  const span = win.end - win.start
  if (span <= 0 || plotPx <= 0) return []
  const pxPerMs = plotPx / span
  const step = TICK_STEPS.find((s) => s * pxPerMs >= TICK_PX)
  const ticks: AxisTick[] = []
  if (step !== undefined) {
    for (const at of binEdges(win, step, tz)) {
      if (at < win.start || at > win.end) continue
      const p = zonedParts(at, tz)
      const midnight = p.hour === "00" && p.minute === "00"
      if (step >= DAY || midnight) ticks.push({ at, label: dateLabel(at, tz), major: step < DAY || p.day === "01" })
      else if (p.minute === "00") ticks.push({ at, label: label(at, tz, "hour", { hour: "numeric" }), major: false })
      else ticks.push({ at, label: label(at, tz, "minute", { hour: "numeric", minute: "2-digit" }), major: false })
    }
  } else {
    // 28 days is the shortest month.
    const months = MONTH_STEPS.find((n) => n * 28 * DAY * pxPerMs >= TICK_PX) ?? MONTH_STEPS[MONTH_STEPS.length - 1]
    const [y, m] = isoDayInZone(win.start, tz).split("-").map(Number)
    for (let n = Math.floor((y * 12 + m - 1) / months) * months; ; n += months) {
      const month = (n % 12) + 1
      const at = dayStartMs(`${Math.floor(n / 12)}-${String(month).padStart(2, "0")}-01`, tz)
      if (at > win.end) break
      if (at >= win.start) ticks.push({ at, label: label(at, tz, "month", { month: "short", year: "numeric" }), major: month === 1 })
    }
  }
  // The hour that repeats when clocks go back keeps its first label only.
  const seen = new Set<string>()
  return ticks.filter((t) => !seen.has(t.label) && seen.add(t.label))
}

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 })

/** A count short enough for the totals column: 88,053, then 124k, then 1.2M. */
export function niceCount(n: number): string {
  const v = Math.round(n)
  if (Math.abs(v) < 100_000) return whole.format(v)
  if (Math.abs(v) < 999_500) return `${Math.round(v / 1000)}k`
  return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
}
