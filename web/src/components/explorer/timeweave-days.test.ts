import { describe, expect, it } from "bun:test"
import { parseTimelineQuery, zoomTimeWindow } from "./sheaf-query"
import {
  buildDaysModel,
  buildRoomPalette,
  crossing,
  DAY_MS,
  dailyBins,
  dayRangeForWindow,
  dayStartMs,
  isLongWindow,
  isoDayInZone,
  linksInDays,
  moveRange,
  needsEventDetail,
  resolveRoomScope,
  sparkHeight,
  wantsDetailSlice,
  windowForDays,
  type DayRange,
} from "./timeweave-days"
import {
  buildDaysLayout,
  dayAtX,
  dayLeft,
  namedRows,
  railThumb,
  rowAtRail,
  rowAtY,
  TOUCH_ROW_PX,
} from "./timeweave-days-layout"
import type { TimewireData, TimewireThread } from "./timewire-model"
import { timewireUrl } from "./timewire-data"
import { parseRoomParam } from "./use-room-param"

const TZ_NAME = "America/New_York"
const DAYS = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10))

const thread = (id: number, title: string, topRoomId: number | null, firstDay: number, counts: number[], more: Partial<TimewireThread> = {}): TimewireThread => ({
  id,
  title,
  home: topRoomId ?? 1,
  topRoomId,
  isRoom: false,
  isOrgan: false,
  firstDay,
  lastDay: firstDay + counts.length - 1,
  total: counts.reduce((a, b) => a + b, 0),
  maxDaily: Math.max(...counts),
  counts,
  ...more,
})

const sample = (): TimewireData => {
  const zeros = () => DAYS.map(() => 0)
  const threads = [
    thread(1, "Main", 1, 0, DAYS.map(() => 10), { home: null, isRoom: true }),
    thread(10, "Garden", 10, 5, [1, 0, 4], { isRoom: true, home: 1 }),
    thread(11, "Seed list", 10, 30, [2, 3, 0, 5, 1, 1, 1, 1, 1, 1]),
    thread(12, "Watering plan", 12, 34, [100, 0, 9], { home: 12, topRoomId: 10 }),
    thread(20, "Kitchen", 20, 0, [7], { isRoom: true, home: 1 }),
    thread(21, "Bread notes", 20, 38, [6, 8]),
    thread(99, "#99", null, 2, [3], { deleted: true, home: null }),
  ]
  const total = zeros()
  for (const t of threads) t.counts.forEach((c, i) => (total[t.firstDay + i] += c))
  return {
    root: 1,
    tz: TZ_NAME,
    generatedAt: 0,
    lastEntryId: 1,
    scope: { roomId: null, title: "Main" },
    days: DAYS,
    maxThreadDaily: 100,
    rooms: [
      { id: 1, title: "Main", home: null, topRoomId: 1, depth: 0, isOrganRoom: false },
      { id: 10, title: "Garden", home: 1, topRoomId: 10, depth: 1, isOrganRoom: false },
      { id: 12, title: "Garden beds", home: 10, topRoomId: 10, depth: 2, isOrganRoom: false },
      { id: 20, title: "Kitchen", home: 1, topRoomId: 20, depth: 1, isOrganRoom: false },
    ],
    threads,
    daily: {
      user: zeros(), assistant: zeros(), third: zeros(), event: zeros(), total,
      activeThreads: zeros(), newThreads: zeros(),
      runsAgent: DAYS.map(() => 2), runsShell: DAYS.map(() => 1), runsOther: zeros(),
    },
    links: [
      { from: 1, fromKind: "thread", to: 11, day: 31, count: 2 },
      { from: 11, fromKind: "thread", to: 12, day: 34, count: 1 },
      { from: 1, fromKind: "thread", to: 21, day: 38, count: 4 },
      { from: "claude-app", fromKind: "mcp", to: 21, day: 39, count: 3 },
      { from: 21, fromKind: "thread", to: 1, day: 39, count: 1 },
    ],
    moments: [],
  }
}

const ALL: DayRange = { d0: 0, d1: 39 }
const model = (query = "", range = ALL, data = sample()) =>
  buildDaysModel(data, range, buildRoomPalette(data), parseTimelineQuery(query))
const ids = (query: string, range = ALL) => model(query, range).rows.map((r) => r.id)
const win = (days: number, end = 1_900_000_000_000) => ({ start: end - days * DAY_MS, end })

describe("which view a span gets", () => {
  it("keeps spans up to 7 days in the event view and longer ones in sparklines", () => {
    for (const d of [1 / 24, 7 / 24, 1, 3, 6.9, 7]) expect(isLongWindow(win(d))).toBe(false)
    for (const d of [7.01, 8, 30, 90, 400]) expect(isLongWindow(win(d))).toBe(true)
    expect(isLongWindow(null)).toBe(false)
  })

  it("tolerates clock drift on the 7-day preset", () => {
    const w = win(7)
    expect(isLongWindow({ start: w.start - 20_000, end: w.end })).toBe(false)
  })

  it("switches on the brushed width, both ways", () => {
    const bounds = win(30)
    let w = bounds
    const views: boolean[] = [isLongWindow(w)]
    while (w.end - w.start > 2 * DAY_MS) {
      w = zoomTimeWindow(w, bounds.end, 0.7, bounds)
      views.push(isLongWindow(w))
    }
    expect(views[0]).toBe(true)
    expect(views.at(-1)).toBe(false)
    expect(views.indexOf(false)).toBe(views.lastIndexOf(true) + 1)
    for (let i = 0; i < 12; i++) w = zoomTimeWindow(w, bounds.end, 1.5, bounds)
    expect(isLongWindow(w)).toBe(true)
  })

  it("fetches event detail for every short window inside a long span, and only then", () => {
    const bounds = win(9)
    expect(wantsDetailSlice(win(6.9), bounds, 0.68)).toBe(true)
    expect(wantsDetailSlice(win(8), bounds, 0.68)).toBe(false)
    expect(wantsDetailSlice(win(2), win(7), 0.68)).toBe(true)
    expect(wantsDetailSlice(win(6), win(7), 0.68)).toBe(false)
  })
})

describe("days", () => {
  const at = (iso: string, hour: number) => dayStartMs(iso, TZ_NAME) + hour * 3_600_000

  it("finds midnight in the server's zone, across a clock change", () => {
    expect(new Date(dayStartMs("2030-01-05", TZ_NAME)).toISOString()).toBe("2030-01-05T05:00:00.000Z")
    expect(new Date(dayStartMs("2030-07-05", TZ_NAME)).toISOString()).toBe("2030-07-05T04:00:00.000Z")
    expect(isoDayInZone(dayStartMs("2030-03-10", TZ_NAME), TZ_NAME)).toBe("2030-03-10")
    expect(isoDayInZone(dayStartMs("2030-03-10", TZ_NAME) - 1, TZ_NAME)).toBe("2030-03-09")
  })

  it("shows as many dates as the span has days", () => {
    const end = at(DAYS[39], 15)
    expect(dayRangeForWindow(DAYS, TZ_NAME, { start: end - 30 * DAY_MS, end })).toEqual({ d0: 10, d1: 39 })
  })

  it("covers the whole history, including a partial first day", () => {
    const whole = { start: at(DAYS[0], 20), end: at(DAYS[39], 9) }
    expect(dayRangeForWindow(DAYS, TZ_NAME, whole)).toEqual(ALL)
    expect(dayRangeForWindow(DAYS, TZ_NAME, { start: whole.start - 60 * DAY_MS, end: whole.end })).toEqual(ALL)
    expect(dayRangeForWindow(DAYS, TZ_NAME, { start: whole.start - 60 * DAY_MS, end: whole.start - 50 * DAY_MS })).toBeNull()
  })

  it("turns scrubbed days back into a window inside the bounds", () => {
    const bounds = { start: at(DAYS[0], 20), end: at(DAYS[39], 9) }
    expect(windowForDays(DAYS, TZ_NAME, { d0: 10, d1: 12 }, bounds)).toEqual({ start: at(DAYS[10], 0), end: at(DAYS[13], 0) })
    const last = windowForDays(DAYS, TZ_NAME, { d0: 33, d1: 39 }, bounds)
    expect(last.end).toBe(bounds.end)
    expect(isLongWindow(last)).toBe(false)
  })

  it("draws one brush bar a day and zero before the history", () => {
    const data = sample()
    const end = at(DAYS[39], 23)
    const bins = dailyBins(data, { start: end - 50 * DAY_MS, end })
    expect(bins).toHaveLength(50)
    expect(bins[0].total).toBe(0)
    expect(bins.at(-1)!.total).toBe(data.daily.total[39])
    expect(bins.reduce((s, b) => s + b.total, 0)).toBe(data.daily.total.reduce((a, b) => a + b, 0))
    expect(dailyBins(null, win(30))).toEqual([])
  })
})

describe("threads and rooms", () => {
  it("lists every thread once, grouped by top room with deleted ones last", () => {
    const m = model()
    expect(m.rows.map((r) => r.id).sort((a, b) => a - b)).toEqual([1, 10, 11, 12, 20, 21, 99])
    expect(m.groups[0].key).toBe("main")
    expect(m.groups.at(-1)!.key).toBe("other")
    expect(m.groups.find((g) => g.roomId === 10)!.rows.map((r) => r.id)).toEqual([10, 11, 12])
    expect(m.rows.every((r, i) => r.index === i && m.rowOf.get(r.id) === i)).toBe(true)
  })

  it("gives each room its own colour and keeps it when scoped", () => {
    const palette = buildRoomPalette(sample())
    const hues = [...palette.rooms.values()].map((h) => h.dark.join())
    expect(new Set(hues).size).toBe(hues.length)
    const data = sample()
    const scoped = { ...data, threads: data.threads.filter((t) => t.topRoomId === 20) }
    const m = buildDaysModel(scoped, ALL, palette, parseTimelineQuery(""))
    expect(m.groups).toHaveLength(1)
    expect(m.groups[0].hue).toEqual(palette.rooms.get(20)!)
  })

  it("filters by search text and by room, including nested rooms", () => {
    expect(ids("bread")).toEqual([21])
    expect(ids("room:kitchen")).toEqual([20, 21])
    expect(ids("in:garden")).toEqual([10, 11, 12])
    expect(ids("in:garden seed")).toEqual([11])
    expect(ids("nothing-like-this")).toEqual([])
  })

  it("filters by linked threads and apps inside the shown days", () => {
    expect(ids("app:claude")).toEqual([21])
    expect(ids("app:claude", { d0: 0, d1: 38 })).toEqual([])
    expect(new Set(ids("has:edges"))).toEqual(new Set([1, 11, 12, 21]))
  })

  it("asks the server for a room only when the filter names exactly one", () => {
    const { rooms, root } = sample()
    expect(resolveRoomScope(rooms, root, ["kitchen"])).toBe(20)
    expect(resolveRoomScope(rooms, root, ["beds"])).toBe(12)
    expect(resolveRoomScope(rooms, root, ["garden"])).toBeNull()
    expect(resolveRoomScope(rooms, root, ["main"])).toBeNull()
    expect(resolveRoomScope(rooms, root, ["garden", "kitchen"])).toBeNull()
    expect(timewireUrl(20, false)).toBe("/api/explorer/timewire?room=20")
    expect(timewireUrl(null, false)).toBe("/api/explorer/timewire")
    expect(parseRoomParam("?room=20")).toBe(20)
    for (const bad of ["", "?room=", "?room=x", "?room=0", "?room=-3"]) expect(parseRoomParam(bad)).toBeNull()
  })
})

describe("filters that need event detail", () => {
  it("dims single-event filters and leaves the ones daily counts can answer", () => {
    const dimmed = (q: string) => parseTimelineQuery(q).chips.map(needsEventDetail)
    expect(dimmed("truth:read kind:request has:gates state:running has:workers has:todos")).toEqual(Array(6).fill(true))
    expect(dimmed("room:garden app:claude has:edges last:3d")).toEqual(Array(4).fill(false))
  })

  it("does not let a dimmed filter hide threads", () => {
    expect(ids("truth:read kind:request has:gates")).toEqual(ids(""))
  })
})

describe("the crossing", () => {
  const row = (m: ReturnType<typeof model>, id: number) => m.rowOf.get(id)!

  it("scales height by square root, up to 1", () => {
    expect(sparkHeight(0, 100)).toBe(0)
    expect(sparkHeight(25, 100)).toBe(0.5)
    expect(sparkHeight(100, 100)).toBe(1)
    expect(model().maxDaily).toBe(100)
    expect(model("", { d0: 0, d1: 20 }).maxDaily).toBe(10)
  })

  it("counts exactly the chosen days and threads", () => {
    const m = model()
    const r = row(m, 11)
    const c = crossing(m, { d0: 30, d1: 33, r0: r, r1: r })
    expect(c.messages).toBe(10)
    expect(c.dayTotal).toBe(40 + 10)
    expect(c.busiestDay).toBe(33)
    expect(c.jobs).toBe(12)
    expect(crossing(m, { d0: 32, d1: 32, r0: r, r1: r })).toMatchObject({ messages: 0, activeRows: 0 })
    const all = crossing(m, { d0: 0, d1: 39, r0: 0, r1: m.rows.length - 1 })
    expect(all.messages).toBe(sample().daily.total.reduce((a, b) => a + b, 0))
    expect(all.messages).toBe(m.total)
  })

  it("sorts and clamps a selection to what is shown", () => {
    const m = model("", { d0: 10, d1: 39 })
    expect(crossing(m, { d0: 50, d1: 2, r0: 99, r1: -4 })).toMatchObject({ d0: 10, d1: 39, r0: 0, r1: m.rows.length - 1 })
  })

  it("names who wrote to whom only on the scrubbed days", () => {
    const m = model()
    const main = row(m, 1)
    expect(crossing(m, { d0: 38, d1: 38, r0: main, r1: main }).pairs).toEqual([{ from: "Main", to: "Bread notes", count: 4 }])
    expect(crossing(m, { d0: 39, d1: 39, r0: main, r1: main }).pairs).toEqual([{ from: "Bread notes", to: "Main", count: 1 }])
    expect(crossing(m, { d0: 32, d1: 33, r0: main, r1: main }).pairs).toEqual([])
    expect(linksInDays(m, 31, 34)).toHaveLength(2)
  })

  it("splits links into arrived, sent and within", () => {
    const m = model()
    const g = m.groups.find((x) => x.roomId === 10)!
    const c = crossing(m, { d0: 30, d1: 39, r0: g.start, r1: g.end })
    expect(c).toMatchObject({ linksIn: 2, linksOut: 0, linksWithin: 1, wholeGroup: g })
    const bread = row(m, 21)
    expect(crossing(m, { d0: 38, d1: 39, r0: bread, r1: bread })).toMatchObject({ linksIn: 7, linksOut: 1 })
  })

  it("still counts messages from threads the filter leaves out", () => {
    const m = model("bread")
    const c = crossing(m, { d0: 38, d1: 38, r0: 0, r1: 0 })
    expect(c.linksIn).toBe(4)
    expect(c.pairs[0].from).toBe("Main")
  })

  it("keeps messages that cross the edge of a scoped room", () => {
    const whole = sample()
    // The server's ?room= answer has only the room's threads and the links inside it, and may start on another day.
    const scoped: TimewireData = {
      ...whole,
      days: whole.days.slice(10),
      threads: whole.threads.filter((t) => t.topRoomId === 20 && t.firstDay >= 10).map((t) => ({ ...t, firstDay: t.firstDay - 10, lastDay: t.lastDay - 10 })),
      links: [],
      daily: { ...whole.daily, runsAgent: whole.days.slice(10).map(() => 1), runsShell: [], runsOther: [] },
    }
    const m = buildDaysModel(scoped, { d0: 0, d1: 29 }, buildRoomPalette(whole), parseTimelineQuery(""), whole)
    const c = crossing(m, { d0: 28, d1: 28, r0: 0, r1: 0 })
    expect(c).toMatchObject({ messages: 6, linksIn: 4, jobs: 1 })
    expect(c.pairs).toEqual([{ from: "Main", to: "Bread notes", count: 4 }])
  })
})

describe("scrubber keys", () => {
  const cur = { a: 5, b: 8, anchor: 5 }
  const limit = { min: 0, max: 20 }
  const press = (key: string, shift = false) => moveRange({ key, shift }, "day", cur, limit)

  it("slides, resizes, jumps and collapses", () => {
    expect(press("ArrowRight")).toEqual({ a: 6, b: 9, anchor: 6 })
    expect(press("ArrowRight", true)).toEqual({ a: 5, b: 9, anchor: 5 })
    expect(press("PageDown")).toEqual({ a: 12, b: 15, anchor: 12 })
    expect(press("PageUp")).toEqual({ a: 0, b: 3, anchor: 0 })
    expect(press("End")).toEqual({ a: 17, b: 20, anchor: 17 })
    expect(press("Escape")).toEqual({ a: 5, b: 5, anchor: 5 })
    expect(press("ArrowDown")).toBeNull()
    expect(moveRange({ key: "Escape", shift: false }, "day", { a: 5, b: 5, anchor: 5 }, limit)).toBeNull()
  })
})

describe("layout", () => {
  const crowded = (n: number) => {
    const data = sample()
    data.threads = Array.from({ length: n }, (_, i) => thread(100 + i, `Thread ${i}`, i % 2 ? 10 : 20, i % 30, [1 + i, 2]))
    return model("", ALL, data)
  }

  it("fits every thread on one desktop screen", () => {
    for (const n of [7, 40, 110]) {
      const L = buildDaysLayout(crowded(n), 1000, 460)
      expect(L.narrow).toBe(false)
      expect(L.scrolls).toBe(false)
      expect(L.bodyH).toBeLessThanOrEqual(461)
      expect(L.rowY).toHaveLength(n)
    }
  })

  it("keeps phone rows tall enough to touch, and scrolls", () => {
    const L = buildDaysLayout(crowded(110), 390, 400)
    expect(L.rowH).toBe(TOUCH_ROW_PX)
    expect(L.scrolls).toBe(true)
    expect(L.railX + L.railW).toBe(390)
  })

  it("maps pointers back to the day and thread under them", () => {
    const m = crowded(40)
    const L = buildDaysLayout(m, 1000, 460)
    for (const d of [0, 17, 39]) expect(dayAtX(L, m, dayLeft(L, m, d) + L.dayW / 2)).toBe(d)
    expect(dayAtX(L, m, -50)).toBe(0)
    expect(dayAtX(L, m, 5000)).toBe(39)
    for (const r of [0, 21, 39]) expect(rowAtY(L, L.rowY[r] + L.rowH / 2)).toBe(r)
    expect(rowAtRail(L, L.rowY[21] + 1, 460)).toBe(21)
  })

  it("reaches the whole list from the phone scrubber", () => {
    const m = crowded(110)
    const L = buildDaysLayout(m, 390, 400)
    expect(rowAtRail(L, 0, 400)).toBe(0)
    expect(rowAtRail(L, 400, 400)).toBe(109)
    const t = railThumb(L, 55, 55, 400)
    expect(rowAtRail(L, t.top + t.height / 2, 400)).toBe(55)
  })

  it("never lets two names overlap", () => {
    const m = crowded(110)
    const L = buildDaysLayout(m, 1000, 460)
    const ys = [...namedRows(m, L)].map((r) => L.rowY[r]).sort((a, b) => a - b)
    expect(ys.length).toBeGreaterThan(20)
    for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(11)
  })
})
