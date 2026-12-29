import { describe, expect, it } from "bun:test"
import {
  activityAt,
  axisTickDays,
  buildBondsByDay,
  buildCableGeometry,
  buildGroupShades,
  cableLowerEnvelope,
  cableRadiusScale,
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
  type LabelBox,
  type TimewireData,
} from "./timewire-model"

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
    { from: "chatgpt", fromKind: "mcp", to: 1, day: 11, count: 2 },
  ],
  moments: [
    { id: "first_wire", day: 3, date: "2026-11-01", label: "First wire joins", value: 1 },
    { id: "peak_shield", day: 5, date: "2026-11-03", label: "Thickest shield", value: 19 },
    { id: "peak_crosstalk", day: 10, date: "2026-11-08", label: "Most cross-talk", value: 10 },
  ],
})

describe("timewire-model", () => {
  it("formats ISO dates in local calendar without UTC shift", () => {
    expect(formatIsoDay("2026-10-29")).toBe("Oct 29")
    expect(formatIsoDay("2026-12-25")).toBe("Dec 25")
    expect(formatIsoDay(null)).toBe("—")
  })

  it("derives groups from real rooms + topRoomId with Main at core and Other for ungrouped", () => {
    const data = sampleData()
    const geom = buildCableGeometry(data)
    expect(geom.groups.map((g) => g.title)).toEqual(["Main", "Log", "Research", "Other"])
    expect(geom.bundles.length).toBe(4)
    expect(geom.bundles[0].p).toBe(0)
    expect(geom.fibers.length).toBe(5)
    for (let g = 1; g < geom.bundles.length; g++) {
      const b = geom.bundles[g]
      expect(b.p - b.r).toBeGreaterThan(0.11)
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
    const geom = buildCableGeometry(minimal)
    expect(geom.bundles.length).toBe(1)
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
    expect(formatMomentLabel(data.moments[1])).toBe("Nov 3: thickest shield")
  })

  it("computes theme shades and dynamic axis ticks across phone widths", () => {
    const data = sampleData()
    const geom = buildCableGeometry(data)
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
    const geom = buildCableGeometry(data)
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
    const geom = buildCableGeometry(data)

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
      "1 AI worker job (gold shield) and 3 shell jobs (faint grey shield)",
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
