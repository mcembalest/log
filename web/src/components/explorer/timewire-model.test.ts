import { describe, expect, it } from "bun:test"
import { evalOrganigram, ringPoint } from "../../lib/organigram-layout"
import { angleOf, seatThreads } from "./topos-ring"
import type { ToposEntities, ToposThread } from "./topos-types"
import {
  activityAt,
  axisTickDays,
  buildBondsByDay,
  buildCableGeometry,
  buildGroupShades,
  buildSourceTopology,
  buildSourceWires,
  cableLowerEnvelope,
  cableRadiusScale,
  cableRoll,
  computeStrandAnalysis,
  dayToX,
  doubleHelixPosition,
  fiberPosition,
  fitCamera,
  formatIsoDay,
  formatMomentLabel,
  placeAxisLabels,
  projectPoint,
  projectRing,
  shieldJobsAt,
  shieldJobsSummary,
  sharesOf,
  sourcePositions,
  sourceTopologyPositions,
  topologyFocus,
  type LabelBox,
  type TimewireData,
} from "./timewire-model"
import { pickFiber, pickSource } from "./timewire-canvas"

const sampleData = (): TimewireData => ({
  root: 1,
  tz: "America/New_York",
  generatedAt: 1700000000000,
  lastEntryId: 999,
  scope: { roomId: null, title: "All" },
  days: [
    "2026-10-29",
    "2026-10-30",
    "2026-10-31",
    "2026-11-01",
    "2026-11-02",
    "2026-11-03",
    "2026-11-04",
    "2026-11-05",
    "2026-11-06",
    "2026-11-07",
    "2026-11-08",
    "2026-11-09",
  ],
  maxThreadDaily: 100,
  rooms: [
    { id: 100, title: "Log", home: 1, topRoomId: 100, depth: 0, isOrganRoom: true },
    { id: 200, title: "Research", home: 1, topRoomId: 200, depth: 0, isOrganRoom: false },
  ],
  threads: [
    {
      id: 1,
      title: "Main",
      home: null,
      topRoomId: 1,
      isRoom: true,
      isOrgan: false,
      firstDay: 0,
      lastDay: 11,
      total: 240,
      maxDaily: 100,
      counts: [100, 40, 20, 15, 10, 10, 10, 10, 5, 10, 5, 5],
    },
    {
      id: 101,
      title: "UI",
      home: 100,
      topRoomId: 100,
      isRoom: false,
      isOrgan: true,
      organRole: "ui",
      firstDay: 3,
      lastDay: 9,
      total: 90,
      maxDaily: 25,
      counts: [25, 15, 10, 20, 5, 5, 10],
    },
    {
      id: 102,
      title: "Todos",
      home: 100,
      topRoomId: 100,
      isRoom: false,
      isOrgan: true,
      organRole: "todos",
      firstDay: 4,
      lastDay: 10,
      total: 50,
      maxDaily: 10,
      counts: [10, 10, 10, 5, 5, 5, 5],
    },
    {
      id: 201,
      title: "Paper",
      home: 200,
      topRoomId: 200,
      isRoom: false,
      isOrgan: false,
      firstDay: 5,
      lastDay: 8,
      total: 40,
      maxDaily: 16,
      counts: [16, 12, 8, 4],
    },
    {
      id: 301,
      title: "Loose note",
      home: 1,
      topRoomId: null,
      isRoom: false,
      isOrgan: false,
      firstDay: 6,
      lastDay: 8,
      total: 20,
      maxDaily: 9,
      counts: [9, 6, 5],
    },
  ],
  daily: {
    user: [10, 20, 5, 12, 8, 15, 22, 30, 4, 18, 9, 14],
    assistant: [10, 20, 5, 12, 8, 15, 22, 30, 4, 18, 9, 14],
    third: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 3],
    event: [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    total: [20, 40, 10, 25, 17, 31, 45, 61, 9, 37, 29, 32],
    activeThreads: [1, 1, 1, 2, 3, 4, 4, 3, 3, 4, 4, 4],
    newThreads: [1, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0],
    runsAgent: [0, 0, 0, 2, 5, 19, 4, 0, 1, 8, 3, 2],
    runsShell: [0, 0, 0, 0, 1, 2, 0, 0, 0, 1, 0, 0],
    runsOther: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  links: [
    { from: 101, fromKind: "thread", to: 102, day: 10, count: 6 },
    { from: 1, fromKind: "thread", to: 101, day: 10, count: 4 },
    { from: "app:gpt", fromKind: "source", to: 1, day: 11, count: 2 },
  ],
  moments: [
    { id: "first_wire", day: 3, date: "2026-11-01", label: "First thread joins", value: 1 },
    { id: "peak_shield", day: 5, date: "2026-11-03", label: "Most AI workers", value: 19 },
    { id: "peak_crosstalk", day: 10, date: "2026-11-08", label: "Most thread messages", value: 10 },
  ],
})

const topos = (data: TimewireData, extra: ToposThread[] = []): ToposEntities => ({
  at: 0,
  root: 1,
  organRoom: 100,
  organs: [{ role: "ui", id: 101, label: "UI" }, { role: "todos", id: 102, label: "Todos" }],
  threads: [
    ...data.threads.map((t) => ({ id: t.id, title: t.title, home: t.home, room: t.isRoom, total: t.total, ...(t.organRole ? { organ: t.organRole } : {}) })),
    { id: 100, title: "Organs", home: 1, room: true, total: 0 },
    { id: 200, title: "Research", home: 1, room: true, total: 0 },
    ...extra,
  ],
  sources: [
    { key: "device:phone", kind: "device", label: "Phone", status: "active", total: 0, lastAt: null, hours: [] },
    { key: "app:gpt", kind: "account", label: "GPT", status: "active", total: 2, lastAt: null, hours: [] },
    { key: "app:old", kind: "account", label: "Old", status: "past", total: 1, lastAt: null, hours: [] },
  ],
})
const cable = (data: TimewireData) => buildCableGeometry(data, topos(data))

/** A full instance: nine organs, more folders than gaps, and threads in all of them. */
const fullTopos = (): { data: TimewireData; topos: ToposEntities } => {
  const roles = ["log", "workers", "todos", "artifacts", "ref", "usage", "ui", "memory", "mesh"]
  const data = sampleData()
  const make = (id: number, home: number, isRoom = false) => ({ id, title: `T${id}`, home, topRoomId: null, isRoom, isOrgan: false, firstDay: id % 9, lastDay: 11, total: 5 + (id % 40), maxDaily: 5, counts: Array.from({ length: 12 - (id % 9) }, () => 1) })
  data.threads = [data.threads[0], ...roles.map((_, i) => make(10 + i, 100)), ...Array.from({ length: 9 }, (_, i) => make(200 + i, 1, true))]
  for (let i = 0; i < 85; i++) data.threads.push(make(1000 + i, i % 5 ? 200 + (i % 9) : 200))
  const base = topos(data)
  return { data, topos: { ...base, organs: roles.map((role, i) => ({ role, id: 10 + i, label: role })) } }
}

describe("timewire and organigram", () => {
  it("draws every thread, in the seat the shared ring gives it, with no two bundles touching", () => {
    const { data, topos: t } = fullTopos()
    const geom = buildCableGeometry(data, t)
    expect(geom.fibers.length).toBe(data.threads.length)
    const ring = seatThreads(t)
    for (const f of geom.fibers) expect(geom.groups[f.groupIndex].title).toBe(ring.seatOf.get(f.thread.id)!.title)
    expect(geom.groups.at(-1)?.title).toBe("Other")
    geom.bundles.forEach((a, i) => {
      expect(a.p + a.r).toBeLessThanOrEqual(0.6001)
      for (const b of geom.bundles.slice(i + 1)) {
        const gap = Math.hypot(a.p * Math.cos(a.a) - b.p * Math.cos(b.a), a.p * Math.sin(a.a) - b.p * Math.sin(b.a)) - a.r - b.r
        expect(gap, `${a.group.title}/${b.group.title}`).toBeGreaterThan(0)
      }
    })
  })

  it("puts every organ and folder in the same direction as Organigram, on any day and at any twist", () => {
    const { data, topos: t } = fullTopos()
    const order = ["usage", "log", "workers"]
    const geom = buildCableGeometry(data, t, order)
    const ring = seatThreads(t, order)
    const shape = { organs: ring.organOrder.length, apps: 1, idleApps: 0, devices: 1 }
    const g = evalOrganigram(shape, { w: 1180, h: 660 })
    const D = data.days.length
    for (const [cut, lay] of [[11.9, 0.6], [4.3, 1], [2, 0]]) {
      const cam = fitCamera(1000, 460, 90, 0, D, D)
      const X = dayToX(cut, cut, D, D)
      const [ox, oy] = projectPoint(X, 0, 0, cam)
      ring.seats.forEach((seat, i) => {
        if (seat.ring === "core") return
        const b = geom.bundles[i]
        const an = b.a + cableRoll(lay, cut) + lay * cut * 0.17
        const [x, y] = projectPoint(X, b.p * Math.cos(an), b.p * Math.sin(an), cam)
        const flat = ringPoint({ ...g, ringX: 1, ringY: 1, outerX: 1, outerY: 1 }, shape.organs, seat.slot, seat.ring === "organ" ? "organ" : "outer")
        const len = Math.hypot(x - ox, y - oy)
        expect((x - ox) / len, seat.key).toBeCloseTo(flat.x - g.cx, 5)
        expect((y - oy) / len, seat.key).toBeCloseTo(flat.y - g.cy, 5)
        expect((x - ox) / len, seat.key).toBeCloseTo(Math.cos(angleOf(seat.slot, ring.steps)), 5)
      })
    }
  })

  it("from above, the cut face fills the frame on every day, not only the last", () => {
    const spans = [-1.7, -0.5, 0, 1.7].map((x) => {
      const cam = fitCamera(780, 460, 90, 0, 62, 62, () => 0.7, [[0.6, -1.4]], 100, { x, radius: 0.7 })
      return projectPoint(x, 0, 0.7, cam)[0] - projectPoint(x, 0, -0.7, cam)[0]
    })
    for (const w of spans) expect(Math.abs(w)).toBeCloseTo(Math.abs(spans[0]), 6)
    expect(Math.abs(spans[0])).toBeGreaterThan(280)
  })

  it("stands devices and accounts to the right in list order, with what each sent by day", () => {
    const data = sampleData()
    const wires = buildSourceWires(data, topos(data))
    expect(wires.map((w) => w.source.label)).toEqual(["Phone", "GPT"])
    expect(wires[1].counts[11]).toBe(2)
    expect([...wires[1].threads]).toEqual([1])
    expect(wires[0].total).toBe(0)
    for (const narrow of [false, true]) {
      const at = sourcePositions(wires, narrow)
      const W = narrow ? 366 : 1000
      const cam = fitCamera(W, 320, 90, 0, 12, 12, undefined, at, 80)
      const X = dayToX(11.9, 11.9, 12, 12)
      const [ox] = projectPoint(X, 0, 0, cam)
      const [phone, gpt] = at.map(([y, z]) => projectPoint(X, y, z, cam))
      expect(gpt[0]).toBeGreaterThan(ox)
      expect(phone[0]).toBeLessThan(W - 80)
      if (narrow) expect(phone[1]).toBeLessThan(gpt[1])
      else expect(phone[0]).toBeGreaterThan(gpt[0])
    }
    expect(sharesOf([3, 1, 0])).toEqual([75, 25, 0])
    expect(sharesOf([0, 0])).toEqual([0, 0])
  })

  it("routes devices through Log web and their accounts into Log, as Organigram does", () => {
    const data = sampleData()
    data.links = [
      { from: "device:laptop", fromKind: "source", to: 1, day: 10, count: 3 },
      { from: "device:laptop", fromKind: "source", to: 101, day: 10, count: 1 },
      { from: "device:phone", fromKind: "source", to: 1, day: 10, count: 2 },
      { from: "device:phone", fromKind: "source", to: 102, day: 11, count: 4 },
      { from: "app:gpt", fromKind: "source", to: 101, day: 11, count: 5 },
    ]
    const src = (key: string, kind: "device" | "account", label: string, status: "active" | "host" | "unconnected", routes?: Array<{ to: string; kind: "web" | "account" }>) => ({
      key, kind, label, status, total: 0, lastAt: null, hours: [], ...(routes ? { routes } : {}),
    })
    const t: ToposEntities = {
      ...topos(data),
      sources: [
        src("device:laptop", "device", "Laptop", "active", [{ to: "web:log", kind: "web" }, { to: "app:gpt", kind: "account" }, { to: "app:gone", kind: "account" }]),
        src("device:phone", "device", "Phone", "active"),
        src("device:quiet", "device", "Quiet", "active", []),
        src("app:spare", "account", "GPT Personal", "unconnected"),
        src("app:gpt", "account", "GPT AP", "active"),
        src("app:models", "account", "Google AP", "host"),
      ],
    }
    const topo = buildSourceTopology(data, t)
    // Accounts column: Log web on top, then accounts in use, then the idle ones; devices in their own column.
    expect(topo.accounts.map((n) => n.label)).toEqual(["Log web", "GPT AP", "Google AP", "GPT Personal"])
    expect(topo.devices.map((n) => n.label)).toEqual(["Laptop", "Phone", "Quiet"])
    expect(topo.nodes.map((n) => n.key)).toEqual([...topo.accounts, ...topo.devices].map((n) => n.key))
    expect(topo.accounts.map((n) => n.idle)).toEqual([false, false, false, true])

    // Log web carries every web-routed device's messages, per day and per thread.
    const web = topo.byKey.get("web:log")!
    expect(web.kind).toBe("web")
    expect(web.total).toBe(10)
    expect(web.counts[10]).toBe(6)
    expect(web.counts[11]).toBe(4)
    expect([...web.threads].sort((a, b) => a - b)).toEqual([1, 101, 102])
    expect(web.byDay.get(10)).toEqual([{ to: 1, count: 5 }, { to: 101, count: 1 }])
    expect(topo.byKey.get("app:gpt")!.total).toBe(5)

    // Devices link to Log web and accounts, never to threads; a link to an account nobody shows is dropped.
    expect(topo.deviceLinks).toEqual([
      { from: "device:laptop", to: "web:log", kind: "web" },
      { from: "device:laptop", to: "app:gpt", kind: "account" },
      { from: "device:phone", to: "web:log", kind: "web" },
    ])
    expect(topo.hostLinks).toEqual([{ from: "app:models", to: 1 }])

    // Wide: accounts nearer the cable than devices, Log web at the top, a gap before the idle account. Narrow: one column.
    const wide = sourceTopologyPositions(topo.nodes, false)
    const at = (key: string, pos = wide) => pos[topo.nodes.findIndex((n) => n.key === key)]
    expect(-at("app:gpt")[1]).toBeCloseTo(0.86)
    expect(-at("device:phone")[1]).toBeCloseTo(1.46)
    expect(at("web:log")[0]).toBeGreaterThan(at("app:gpt")[0])
    const step = at("app:gpt")[0] - at("app:models")[0]
    expect(at("app:models")[0] - at("app:spare")[0]).toBeGreaterThan(step * 1.5)
    const narrow = sourceTopologyPositions(topo.nodes, true)
    for (const p of narrow) expect(-p[1]).toBeCloseTo(0.86)
    expect(at("device:quiet", narrow)[0]).toBeGreaterThan(at("web:log", narrow)[0])

    // Focus lights the whole two-hop path.
    const laptop = topologyFocus(topo, { node: "device:laptop" })!
    expect([...laptop.nodes].sort()).toEqual(["app:gpt", "device:laptop", "web:log"])
    expect([...laptop.links].sort()).toEqual(["device:laptop>app:gpt", "device:laptop>web:log"])
    expect(laptop.flows.get("web:log")?.get(10)).toEqual([{ to: 1, count: 3 }, { to: 101, count: 1 }])
    expect(laptop.flows.has("app:gpt")).toBe(false)
    const gpt = topologyFocus(topo, { node: "app:gpt" })!
    expect([...gpt.nodes].sort()).toEqual(["app:gpt", "device:laptop"])
    expect([...gpt.threads!]).toEqual([101])
    const viaWeb = topologyFocus(topo, { node: "web:log" })!
    expect([...viaWeb.nodes].sort()).toEqual(["device:laptop", "device:phone", "web:log"])
    const host = topologyFocus(topo, { node: "app:models" })!
    expect([...host.links]).toEqual(["app:models>#1"])
    const thread = topologyFocus(topo, { thread: 102 })!
    expect([...thread.nodes].sort()).toEqual(["device:phone", "web:log"])
    expect([...thread.links]).toEqual(["device:phone>web:log"])
    expect(thread.flows.get("web:log")?.get(11)).toEqual([{ to: 102, count: 4 }])
    expect(topologyFocus(topo, {})).toBeNull()

    // Without any device there is no Log web.
    expect(buildSourceTopology(data, { ...t, sources: t.sources.filter((s) => s.kind === "account") }).accounts[0].label).toBe("GPT AP")
  })

  it("lets a click land on the lit strand, not a dimmed one drawn in front of it, and on any source name", () => {
    const geom = cable(sampleData())
    const [a, b] = geom.fibers
    const hits = [
      { x: 10, y: 10, z: 99, fiber: a, radius: 8, alpha: 0.09 },
      { x: 13, y: 10, z: 4, fiber: b, radius: 8, alpha: 1 },
    ]
    expect(pickFiber(hits, 10, 10)).toBe(b)
    expect(pickFiber([hits[0]], 10, 10)).toBe(a)
    expect(pickFiber(hits, 60, 60)).toBeNull()
    const topo = buildSourceTopology(sampleData(), topos(sampleData()))
    const [web, gpt] = [topo.byKey.get("web:log")!, topo.byKey.get("app:gpt")!]
    const rects = [
      { x: 100, y: 50, halfW: 40, halfH: 8, z: 98, wire: web },
      { x: 104, y: 52, halfW: 6, halfH: 6, z: 3, wire: gpt },
    ]
    expect(pickSource(rects, 104, 52)?.key).toBe("web:log")
    expect(pickSource(rects, 139, 50)?.key).toBe("web:log")
    expect(pickSource(rects, 150, 50)).toBeNull()
  })

  it("gives a thread the shared list has not met yet a place in Other", () => {
    const data = sampleData()
    const before = topos(data)
    data.threads.push({ ...data.threads[4], id: 999, title: "Just started" })
    const geom = buildCableGeometry(data, before)
    expect(geom.groups[geom.fiberById.get(999)!.groupIndex].title).toBe("Other")
  })
})

describe("timewire-model", () => {
  it("formats ISO dates in local calendar without UTC shift", () => {
    expect(formatIsoDay("2026-10-29")).toBe("Oct 29")
    expect(formatIsoDay("2026-12-25")).toBe("Dec 25")
    expect(formatIsoDay(null)).toBe("—")
  })

  it("groups threads by organ, and gathers folders in Other when three organs leave a single gap", () => {
    const data = sampleData()
    const geom = cable(data)
    expect(geom.groups.map((g) => g.title)).toEqual(["Main", "Mesh", "Todos", "UI", "Other"])
    expect(geom.bundles[0].p).toBe(0)
    expect(geom.fibers.length).toBe(5)
    for (let g = 1; g < geom.bundles.length; g++) {
      const b = geom.bundles[g]
      expect(b.p - b.r).toBeGreaterThan(0.105)
      expect(Number.isFinite(b.a)).toBe(true)
    }
  })

  it("handles minimal single-day single-thread database cleanly", () => {
    const minimal: TimewireData = {
      root: 1,
      tz: "UTC",
      generatedAt: 0,
      lastEntryId: 1,
      scope: { roomId: null, title: "All" },
      days: ["2026-12-29"],
      maxThreadDaily: 1,
      rooms: [],
      threads: [
        {
          id: 1,
          title: "Main",
          home: null,
          topRoomId: 1,
          isRoom: true,
          isOrgan: false,
          firstDay: 0,
          lastDay: 0,
          total: 1,
          maxDaily: 1,
          counts: [1],
        },
      ],
      daily: {
        user: [1],
        assistant: [0],
        third: [0],
        event: [0],
        total: [1],
        activeThreads: [1],
        newThreads: [1],
        runsAgent: [0],
        runsShell: [0],
        runsOther: [0],
      },
      links: [],
      moments: [],
    }
    const geom = buildCableGeometry(minimal, { at: 0, root: 1, sources: [], organs: [], threads: [{ id: 1, title: "Main", home: null, room: true, total: 1 }] })
    expect(geom.groups.map((g) => g.title)).toEqual(["Main", "Mesh"])
    expect(geom.fibers.length).toBe(1)
    const cam = fitCamera(390, 360, 48, 16, 1, 1)
    expect(Number.isFinite(cam.scale)).toBe(true)
    const pos = fiberPosition(geom.fibers[0], geom.bundles, 0, cableRadiusScale(geom.bornFrac, 0, 1), 0.6, 0)
    const pt = projectPoint(0, pos[0], pos[1], cam)
    expect(pt.every(Number.isFinite)).toBe(true)
  })

  it("normalizes activity with sqrt curve and formats server moments", () => {
    const data = sampleData()
    expect(activityAt(data.threads[0], 0, 100)).toBeCloseTo(1, 5)
    expect(activityAt(data.threads[1], 3, 100)).toBeCloseTo(0.5, 5)
    expect(activityAt(data.threads[1], 2, 100)).toBe(0)
    expect(formatMomentLabel(data.moments[1])).toBe("Nov 3: most AI workers")
  })

  it("computes theme shades and dynamic axis ticks across phone widths", () => {
    const data = sampleData()
    const geom = cable(data)
    const darkShades = buildGroupShades(geom.groups, [16, 50, 40], true)
    const lightShades = buildGroupShades(geom.groups, [247, 247, 245], false)
    expect(darkShades.length).toBe(geom.groups.length)
    expect(lightShades[0].q.length).toBe(6)
    expect(axisTickDays(data.days, 11.9, 12)[0]).toBe(0)
    expect(axisTickDays(data.days, 11.9, 3)).toEqual([9])
  })

  it("aggregates directed links into bidirectional DNA base-pair bonds sorted strongest-first", () => {
    const data = sampleData()
    data.links.push({ from: 102, fromKind: "thread", to: 101, day: 10, count: 3 })
    const geom = cable(data)
    const bonds = buildBondsByDay(data.links, geom.fiberById)
    expect(bonds.has(11)).toBe(false) // MCP link ignored
    const day10 = bonds.get(10)!
    expect(day10.length).toBe(2)
    expect(day10[0]).toEqual({ a: 101, b: 102, day: 10, ab: 6, ba: 3, total: 9 })
    expect(day10[1]).toEqual({ a: 1, b: 101, day: 10, ab: 4, ba: 0, total: 4 })
  })

  it("computes strand interaction analysis and narrows cleanly to a locked DNA pair", () => {
    const data = sampleData()
    data.links.push({ from: 102, fromKind: "thread", to: 101, day: 10, count: 3 })
    data.links.push({ from: 101, fromKind: "thread", to: 102, day: 8, count: 2 })
    const geom = cable(data)

    const solo = computeStrandAnalysis(101, geom, data.links, data.days.length)
    expect(solo).not.toBeNull()
    expect(solo!.partners.map((p) => p.partner.thread.id)).toEqual([102, 1])
    expect(solo!.totalSent).toBe(8)
    expect(solo!.totalReceived).toBe(7)
    expect(solo!.activeInteractionDays).toBe(2)
    expect(solo!.peakInteractionDay).toBe(10)
    expect(solo!.partnerIds.has(102)).toBe(true)
    expect(solo!.partnerIds.has(1)).toBe(true)

    const pair = computeStrandAnalysis(101, geom, data.links, data.days.length, 102)
    expect(pair!.partner?.thread.id).toBe(102)
    expect(pair!.totalSent).toBe(8)
    expect(pair!.totalReceived).toBe(3)
    expect(pair!.daily[10]).toMatchObject({ sent: 6, received: 3, total: 9 })
    expect(pair!.daily[8]).toMatchObject({ sent: 2, received: 0, total: 2 })
  })

  it("places antiparallel double-helix strands opposite each other at exact radius", () => {
    for (const d of [0, 3.5, 14, 42]) {
      const a = doubleHelixPosition(0, d, 0.6, 0.36)
      const b = doubleHelixPosition(1, d, 0.6, 0.36)
      expect(a[0] + b[0]).toBeCloseTo(0, 6)
      expect(a[1] + b[1]).toBeCloseTo(0, 6)
      expect(Math.hypot(a[0], a[1])).toBeCloseTo(0.36, 6)
    }
  })
})

describe("timewire shield split", () => {
  it("keeps AI worker jobs and shell jobs separate", () => {
    const daily = { runsAgent: [2, 0, 1], runsShell: [0, 5, 3] }
    expect(shieldJobsAt(daily, 0)).toEqual({ agent: 2, shell: 0 })
    expect(shieldJobsAt(daily, 1)).toEqual({ agent: 0, shell: 5 })
    expect(shieldJobsAt(daily, 9)).toEqual({ agent: 0, shell: 0 })
    expect(shieldJobsSummary(shieldJobsAt(daily, 2))).toBe(
      "1 AI worker job and 3 shell tasks",
    )
  })
})

describe("timewire axis labels", () => {
  const D = 62
  const days = Array.from({ length: D }, (_, i) => new Date(Date.UTC(2026, 9, 29 + i)).toISOString().slice(0, 10))
  const bornFrac = Array.from({ length: D + 1 }, (_, d) => Math.min(1, 0.05 + d / 30))
  const overlaps = (a: LabelBox, b: LabelBox) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]

  const layout = (W: number, H: number, yaw: number, pitch: number, win: number, cutT = D - 0.1) => {
    const radius = (d: number) => 0.665 * cableRadiusScale(bornFrac, d, D) + 0.055
    const cam = fitCamera(W, H, yaw, pitch, win, D, radius)
    const s0 = win >= D ? 0 : cutT - win
    const ringAt = (d: number) => projectRing(dayToX(d, cutT, win, D), radius(d), cam)
    const rings = Array.from({ length: 73 }, (_, i) => ringAt(s0 + ((cutT - s0) * i) / 72))
    const inputs = axisTickDays(days, cutT, win).map((day) => ({
      day,
      text: formatIsoDay(days[day]),
      width: 38,
      ring: ringAt(Math.max(day, s0)),
    }))
    return { rings, inputs, labels: placeAxisLabels(inputs, cableLowerEnvelope(rings, W), W, H) }
  }

  it("clears the whole silhouette and stays in the canvas at every camera angle", () => {
    for (const [W, H] of [[1024, 460], [366, 320]]) {
      for (const win of [D, 14, 3]) {
        for (let yaw = 0; yaw <= 360; yaw += 12) {
          for (let pitch = -70; pitch <= 70; pitch += 14) {
            const { rings, labels } = layout(W, H, yaw, pitch, win)
            const at = `${W}x${H} win=${win} yaw=${yaw} pitch=${pitch}`
            expect(labels.length, at).toBeGreaterThan(0)
            labels.forEach(({ box }, i) => {
              expect(box[0], at).toBeGreaterThanOrEqual(0)
              expect(box[2], at).toBeLessThanOrEqual(W)
              expect(box[3], at).toBeLessThanOrEqual(H)
              const below = rings.flat().filter((p) => p[0] >= box[0] && p[0] <= box[2] && p[1] > box[1])
              expect(below.length, at).toBe(0)
              for (const other of labels.slice(i + 1)) expect(overlaps(box, other.box), at).toBe(false)
            })
          }
        }
      }
    }
  })

  it("shows the first day and the month start at the default angle on desktop and phone", () => {
    for (const [W, H] of [[1024, 460], [366, 320]]) {
      expect(layout(W, H, 48, 16, D).labels.map((l) => l.text)).toEqual(["Oct 29", "Dec 1"])
    }
  })

  it("shifts off an occupied box, and drops a label with no clean spot", () => {
    const env = new Array<number>(200).fill(50)
    const input = { day: 0, text: "Dec 1", width: 32, ring: [[100, 40], [100, 50]] as Array<[number, number]> }
    const [free] = placeAxisLabels([input], env, 200, 100)
    expect(free.x).toBe(100)
    const blocker: LabelBox = [110, 50, 130, 80]
    const [moved] = placeAxisLabels([input], env, 200, 100, [blocker])
    expect(moved.x).toBeLessThan(100)
    expect(overlaps(moved.box, blocker)).toBe(false)
    expect(placeAxisLabels([input], env, 200, 100, [[0, 40, 200, 100]])).toEqual([])
    expect(placeAxisLabels([input], env, 200, 100, [[80, 57, 130, 80]])).toHaveLength(1)
    const pair = placeAxisLabels([input, { ...input, day: 1 }], env, 200, 100)
    expect(pair).toHaveLength(2)
    expect(overlaps(pair[0].box, pair[1].box)).toBe(false)
  })
})
