import { describe, expect, test } from "bun:test"
import { parseTimelineQuery } from "./sheaf-query"
import {
  axisTicks, BIN_LADDER, binEdges, binRow, buildRows, chooseBin, dayStartMs, filterLinks, filterRows, isoDayInZone, linkMarks,
  MinuteStore, niceCount,
} from "./weave"
import type { ToposEntities, ToposSource, ToposThread } from "./topos-types"
import type { WeaveCells, WeaveData, WeaveLink, WeaveMinutes, WeaveThread } from "./weave-types"

const MIN = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000
const NY = "America/New_York"
const NOW = Date.parse("2026-12-29T21:00:00Z")
const T0 = NOW - 40 * DAY

/** Deterministic message times: a few thousand, unevenly spread. */
const times = (seed: number, n: number, from = T0, to = NOW): number[] => {
  let s = seed
  const next = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  return Array.from({ length: n }, () => Math.floor(from + next() * next() * (to - from))).sort((a, b) => a - b)
}
const cellsOf = (at: number[], slotMs: number): WeaveCells => {
  const m = new Map<number, [number, number]>()
  at.forEach((t, i) => {
    const c = m.get(Math.floor(t / slotMs)) ?? [0, 0]
    c[i % 2]++
    m.set(Math.floor(t / slotMs), c)
  })
  return [...m].sort((a, b) => a[0] - b[0]).flatMap(([slot, [a, b]]) => [slot, a, b])
}
const RAW = new Map<number, number[]>([
  [1, times(7, 900)], [10, times(11, 300)], [11, times(13, 500)], [12, times(17, 80)], [20, times(19, 40, T0 - 5 * DAY, NOW)],
  [21, times(23, 60, T0, NOW - 20 * DAY)], [30, times(29, 25)], [90, times(31, 45)], [91, times(37, 15)],
])
const thread = (id: number, title: string, home: number | null, extra: Partial<WeaveThread> = {}): WeaveThread => ({
  id, title, home, room: false, state: "idle", openTodos: 0, gates: 0, hours: cellsOf(RAW.get(id) ?? [], HOUR), ...extra,
})
const link = (id: string, at: number, from: number | string, to: number, kind: string, truth: WeaveLink["truth"]): WeaveLink => ({ id, at, from, to, kind, truth })
const data: WeaveData = {
  now: NOW,
  root: 1,
  bounds: { minAt: T0 - 5 * DAY, maxAt: NOW },
  threads: [
    thread(12, "Todos", 11),
    thread(1, "Main chat", null),
    thread(90, "Gone", 1, { deleted: true }),
    thread(11, "Workers", 10, { room: true, state: "running" }),
    thread(10, "Log room", 1, { room: true, openTodos: 2, gates: 1 }),
    thread(21, "Leibnitz", 20),
    thread(20, "Research", 1, { room: true }),
    thread(30, "Loose page", 1),
    thread(40, "Never used", 1),
    thread(91, "Gone too", 10, { deleted: true }),
  ],
  links: [
    link("1", NOW - 3 * HOUR, 1, 11, "ask", "read"),
    link("2", NOW - 3 * HOUR + MIN, 1, 11, "ask", "submitted"),
    link("3", NOW - 3 * HOUR + 2 * MIN, 1, 11, "ask", "incorporated"),
    link("4", NOW - 3 * HOUR, 11, 1, "report", "read"),
    link("5", NOW - 2 * HOUR, "app:loggpt", 11, "request", "read"),
    link("6", NOW - 5 * DAY, "app:log-claude", 1, "send", "incorporated"),
    link("7", NOW - HOUR, 12, 21, "fyi", "queued"),
    link("8", NOW - HOUR, 90, 91, "fyi", "read"),
    link("9", NOW - HOUR, 90, 1, "fyi", "read"),
    link("10", NOW - 2 * HOUR, "device:laptop", 30, "direct", "read"),
  ],
  workers: [{ id: "w", thread: 11, name: "fix", status: "DONE", started: NOW - HOUR, ended: NOW }],
}
const source = (key: string, label: string, status: ToposSource["status"] = "active", total = 1): ToposSource => ({
  key, label, status, total, kind: key.startsWith("app:") ? "account" : "device", lastAt: null, hours: [],
})
/** The shared list for the same threads: Log room holds the organs, Workers is one of them and Todos lives in it. */
const listOf = (d: WeaveData): ToposEntities => ({
  at: d.now, root: d.root, organRoom: 10,
  sources: [source("device:laptop", "Laptop", "active", 1), source("app:loggpt", "GPT AP"), source("app:log-claude", "Claude AP"), source("app:home", "Claude Home", "unconnected", 0), source("app:old", "Old", "past", 1)],
  organs: [{ role: "workers", id: 11, label: "Workers" }, ...["log", "ui", "usage", "library"].map((role, i) => ({ role, id: 900 + i, label: role }))],
  threads: d.threads.map((t): ToposThread => ({
    id: t.id, title: t.title, home: t.home, room: t.room, total: t.hours.reduce((n, v, i) => n + (i % 3 ? v : 0), 0),
    ...(t.deleted ? { deleted: true } : {}), ...(t.id === 11 ? { organ: "workers" } : {}),
  })),
})
const tile = (since: number, until: number): WeaveMinutes => ({
  since, until,
  threads: Object.fromEntries([...RAW].map(([id, at]) => [String(id), cellsOf(at.filter((t) => t >= since && t < until), MIN)])),
})
const FULL = new MinuteStore().with(tile(Math.floor((T0 - 6 * DAY) / DAY) * DAY, NOW + 1))
const topos = listOf(data)
const rows = buildRows(data, topos)
const sum = (a: Float64Array) => a.reduce((x, y) => x + y, 0)
const q = parseTimelineQuery

describe("bars", () => {
  test("the bar width is the finest that stays wide enough", () => {
    expect(chooseBin(HOUR, 800)).toBe(MIN)
    expect(chooseBin(DAY, 800)).toBe(10 * MIN)
    expect(chooseBin(7 * DAY, 800)).toBe(HOUR)
    expect(chooseBin(62 * DAY, 800)).toBe(DAY)
    expect(chooseBin(20 * 365 * DAY, 800)).toBe(7 * DAY)
    for (let span = HOUR; span < 700 * DAY; span *= 1.7) {
      const bin = chooseBin(span, 700)
      expect((bin / span) * 700).toBeGreaterThanOrEqual(4)
      const finer = BIN_LADDER[BIN_LADDER.indexOf(bin) - 1]
      if (finer) expect((finer / span) * 700).toBeLessThan(4)
    }
  })

  test("no message is lost or counted twice at any bar width, for any window start", () => {
    for (const binMs of BIN_LADDER) {
      for (const win of [{ start: T0 - 6 * DAY, end: NOW + 1 }, { start: NOW - 9.3 * DAY, end: NOW - 0.4 * DAY }]) {
        const edges = binEdges(win, binMs, NY)
        expect(edges[0]).toBeLessThanOrEqual(win.start)
        expect(edges[edges.length - 1]).toBeGreaterThanOrEqual(win.end)
        for (const row of rows.filter((r) => r.kind !== "source")) {
          const raw = row.ids.flatMap((id) => RAW.get(id)!).filter((t) => t >= edges[0] && t < edges[edges.length - 1])
          expect(sum(binRow(row, data, FULL, edges, binMs))).toBe(raw.length)
        }
      }
    }
  })

  test("each bar holds exactly the messages between its edges", () => {
    for (const binMs of [5 * MIN, HOUR, 3 * HOUR, DAY]) {
      const edges = binEdges({ start: NOW - 6 * DAY, end: NOW }, binMs, NY)
      const got = binRow(rows.find((r) => r.id === 1)!, data, FULL, edges, binMs)
      const raw = RAW.get(1)!
      edges.slice(0, -1).forEach((a, i) => expect(got[i]).toBe(raw.filter((t) => t >= a && t < edges[i + 1]).length))
    }
  })

  test("a device or account counts what it sent", () => {
    const edges = binEdges({ start: NOW - 7 * DAY, end: NOW }, DAY, NY)
    expect(sum(binRow(rows.find((r) => r.id === "app:loggpt")!, data, FULL, edges, DAY))).toBe(1)
  })
})

describe("local clock", () => {
  test("days start at local midnight", () => {
    expect(isoDayInZone(Date.parse("2026-12-29T04:59:00Z"), NY)).toBe("2026-12-28")
    expect(dayStartMs("2026-12-29", NY)).toBe(Date.parse("2026-12-29T05:00:00Z"))
    expect(dayStartMs("2026-07-01", NY)).toBe(Date.parse("2026-07-01T04:00:00Z"))
  })

  test("a 25 hour and a 23 hour day stay one bar each, and hour bars still follow the clock", () => {
    for (const [iso, next, hours] of [["2026-11-01", "2026-11-02", 25], ["2026-03-08", "2026-03-09", 23]] as const) {
      const day = { start: dayStartMs(iso, NY), end: dayStartMs(next, NY) }
      expect((day.end - day.start) / HOUR).toBe(hours)
      expect(binEdges(day, DAY, NY)).toEqual([day.start, day.end])
      expect(binEdges(day, HOUR, NY).length - 1).toBe(hours)
      const six = binEdges(day, 6 * HOUR, NY)
      expect(six.map((at) => new Intl.DateTimeFormat("en-GB", { timeZone: NY, hour: "2-digit", hourCycle: "h23" }).format(at)))
        .toEqual(["00", "06", "12", "18", "00"])
    }
  })

  test("edges always rise, and week bars start on Monday wherever the window starts", () => {
    for (const tz of [NY, "UTC", "Asia/Kolkata", "Australia/Lord_Howe"]) {
      for (const binMs of BIN_LADDER.slice(3)) {
        const edges = binEdges({ start: Date.parse("2026-10-20T13:37:00Z"), end: Date.parse("2026-11-20T01:00:00Z") }, binMs, tz)
        edges.forEach((e, i) => i && expect(e).toBeGreaterThan(edges[i - 1]))
      }
    }
    for (let d = 0; d < 7; d++) {
      const [first] = binEdges({ start: NOW - d * DAY, end: NOW }, 7 * DAY, NY)
      expect(new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short" }).format(first)).toBe("Mon")
    }
  })
})

describe("rows", () => {
  test("devices, accounts, Main, organs, folders and the rest, as Organigram seats them, then one deleted row", () => {
    expect(rows.map((r) => r.key)).toEqual([
      "device:laptop", "app:loggpt", "app:log-claude", "app:home", "1", "11", "12", "20", "21", "10", "30", "deleted",
    ])
    expect(rows.slice(0, 4).map((r) => [r.title, r.groupTitle])).toEqual([["Laptop", "Devices"], ["GPT AP", "Accounts"], ["Claude AP", "Accounts"], ["Claude Home", "Accounts"]])
    expect(rows.at(-1)).toMatchObject({ title: "Deleted threads (2)", ids: [90, 91], kind: "deleted" })
    expect(rows.find((r) => r.id === 11)).toMatchObject({ group: "organ:workers", groupTitle: "Organs", organ: true })
    expect(rows.find((r) => r.id === 12)).toMatchObject({ group: "organ:workers", groupTitle: "Organs" })
    expect(rows.find((r) => r.id === 21)).toMatchObject({ group: "folder:20", groupTitle: "Research" })
  })

  test("a thread the shared list does not know yet still has a row", () => {
    const late = { ...data, threads: [...data.threads, thread(99, "Brand new", 1, { hours: [NOW / HOUR, 1, 0] })] }
    expect(buildRows(late, topos).map((r) => r.key)).toEqual([...rows.map((r) => r.key).slice(0, -1), "99", "deleted"])
  })

  test("the order depends neither on input order nor on newer messages", () => {
    const later = {
      ...data, now: NOW + DAY,
      threads: [...data.threads].reverse().map((t) => ({ ...t, hours: t.hours.length ? [...t.hours, (NOW + DAY) / HOUR, 1, 0] : [] })),
    }
    expect(buildRows(later, listOf(later)).map((r) => r.key)).toEqual(rows.map((r) => r.key))
  })

  test("a broken or circular home does not hang or lose the thread", () => {
    const odd = { ...data, threads: [thread(1, "Main chat", null), thread(10, "A", 11, { room: true }), thread(11, "B", 10, { room: true }), thread(30, "C", 999)] }
    expect(buildRows(odd, listOf(odd)).filter((r) => r.kind === "thread").map((r) => r.id).sort()).toEqual([1, 10, 11, 30])
  })

  const keys = (query: string) => filterRows(rows, data, q(query), topos).map((r) => r.key)
  test("filters narrow rows without reordering them", () => {
    expect(keys("")).toEqual(rows.map((r) => r.key))
    expect(keys("work")).toEqual(["11"])
    expect(keys('room:"log room"')).toEqual(["app:loggpt", "11", "12", "10"])
    expect(keys("app:chatgpt")).toEqual(["app:loggpt", "11"])
    expect(keys("kind:support")).toEqual(["1", "11"])
    expect(keys("truth:queued")).toEqual(["12", "21"])
    expect(keys("state:running")).toEqual(["app:loggpt", "11"])
    const quiet = rows.filter((r) => r.kind === "thread" && r.id !== 11 && RAW.get(Number(r.id))!.at(-1)! < NOW - 7 * DAY).map((r) => r.key)
    expect(quiet).toContain("21")
    expect(keys("state:muted")).toEqual(["device:laptop", ...quiet])
    expect(keys("has:workers")).toEqual(["app:loggpt", "11"])
    expect(keys("has:gates")).toEqual(["10"])
    expect(keys("has:todos")).toEqual(["10"])
    expect(keys("has:edges")).not.toContain("30")
  })

  test("link filters", () => {
    expect(filterLinks(data.links, q("kind:request"), topos).map((l) => l.id)).toEqual(["1", "2", "3", "5"])
    expect(filterLinks(data.links, q("app:claude"), topos).map((l) => l.id)).toEqual(["6"])
    expect(filterLinks(data.links, q("truth:queued"), topos).map((l) => l.id)).toEqual(["7"])
  })
})

describe("minute tiles", () => {
  const day = Math.floor(NOW / DAY) * DAY
  test("asks only for days it lacks, in whole days, never past now", () => {
    const empty = new MinuteStore()
    expect(empty.missing({ start: day - 1.5 * DAY, end: NOW }, NOW)).toEqual({ since: day - 2 * DAY, until: NOW })
    const some = empty.with(tile(day - 2 * DAY, day))
    expect(some.covers({ start: day - DAY, end: day })).toBe(true)
    expect(some.missing({ start: day - DAY, end: day }, NOW)).toBeNull()
    expect(some.covers({ start: day - DAY, end: NOW })).toBe(false)
    expect(some.missing({ start: day - DAY, end: NOW }, NOW)).toEqual({ since: day, until: NOW })
    expect(empty.covers({ start: day, end: NOW })).toBe(false)
  })

  test("today is fetched again as time passes, and stays usable meanwhile", () => {
    const store = new MinuteStore().with(tile(day, NOW - 10 * MIN))
    const win = { start: NOW - HOUR, end: NOW }
    expect(store.covers(win)).toBe(true)
    expect(store.missing(win, NOW)).toEqual({ since: day, until: NOW })
    expect(store.with(tile(day, NOW)).missing(win, NOW + 30_000)).toBeNull()
  })

  test("merging in any order, overlapping or mid-day, gives the same counts", () => {
    const win = { start: day - 2 * DAY, end: NOW }
    const edges = binEdges(win, 5 * MIN, NY)
    const row = rows.find((r) => r.id === 1)!
    const want = binRow(row, data, FULL, edges, 5 * MIN)
    const a = new MinuteStore().with(tile(day, NOW)).with(tile(day - 3 * DAY, day)).with(tile(day - DAY, NOW))
    const b = new MinuteStore().with(tile(day - 3 * DAY, day + 2 * HOUR)).with(tile(day + HOUR, NOW)).with(tile(day, day + HOUR))
    expect(binRow(row, data, a, edges, 5 * MIN)).toEqual(want)
    expect(binRow(row, data, b, edges, 5 * MIN)).toEqual(want)
  })

  test("adding a tile leaves the old store alone, and a gap mid-day is not claimed", () => {
    const empty = new MinuteStore()
    empty.with(tile(day, NOW))
    expect(empty.covers({ start: day, end: NOW })).toBe(false)
    expect(empty.with(tile(day + HOUR, NOW)).covers({ start: day, end: NOW })).toBe(false)
  })
})

describe("messages between rows", () => {
  const rowKeyOf = new Map<number | string, string>(rows.flatMap((r) => (r.kind === "source" ? [[r.id, r.key]] : r.ids.map((id) => [id, r.key]))) as [number | string, string][])
  const edges = binEdges({ start: NOW - 7 * DAY, end: NOW }, HOUR, NY)
  test("one mark per bar, direction and kind, showing the least settled message", () => {
    const marks = linkMarks(data.links, rowKeyOf, edges, "11")
    const asks = marks.find((m) => m.from === "1" && m.kind === "request")!
    expect(asks).toMatchObject({ to: "11", count: 3, truth: "submitted" })
    expect(asks.links.map((l) => l.id)).toEqual(["1", "2", "3"])
    expect(marks.find((m) => m.kind === "support")).toMatchObject({ from: "11", to: "1", count: 1 })
    expect(marks.every((m) => m.from === "11" || m.to === "11")).toBe(true)
    expect(edges.some((e, i) => asks.x === e + (edges[i + 1] - e) / 2)).toBe(true)
  })

  test("without a focus every message is kept except those inside one row", () => {
    const marks = linkMarks(data.links, rowKeyOf, edges, null)
    expect(marks.reduce((n, m) => n + m.count, 0)).toBe(data.links.length - 1)
    expect(marks.some((m) => m.from === "deleted" && m.to === "1")).toBe(true)
  })
})

describe("axis", () => {
  test("labels never crowd or repeat, at any span", () => {
    for (let span = 20 * MIN; span < 6000 * DAY; span *= 1.45) {
      const ticks = axisTicks({ start: NOW - span, end: NOW }, 800, NY)
      expect(ticks.length).toBeGreaterThan(0)
      expect(new Set(ticks.map((t) => t.label)).size).toBe(ticks.length)
      ticks.forEach((t, i) => i && expect(((t.at - ticks[i - 1].at) / span) * 800).toBeGreaterThan(60))
    }
  })

  test("times inside a day, dates beyond, midnight as a date", () => {
    const day = axisTicks({ start: NOW - DAY, end: NOW }, 800, NY)
    expect(day.map((t) => t.label)).toContain("6 AM")
    expect(day.find((t) => t.major)?.label).toBe("Dec 29")
    expect(axisTicks({ start: NOW - 60 * DAY, end: NOW }, 800, NY).every((t) => /^[A-Z][a-z]{2} \d+$/.test(t.label))).toBe(true)
    expect(axisTicks({ start: NOW - 900 * DAY, end: NOW }, 800, NY)[0].label).toMatch(/^[A-Z][a-z]{2} \d{4}$/)
  })

  test("counts", () => {
    expect([0, 999.6, 88053, 123_900, 999_700, 1_240_000].map(niceCount)).toEqual(["0", "1,000", "88,053", "124k", "1M", "1.2M"])
  })
})
