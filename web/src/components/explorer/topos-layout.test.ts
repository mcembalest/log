import { describe, expect, test } from "bun:test"
import type { SheafData, SheafEdge, SheafNode } from "./sheaf-layout"
import {
  ACTIVE_MAX,
  boxesOverlap,
  buildStructure,
  bundleSettled,
  defaultSelection,
  ellipseExit,
  emptyTruths,
  findCrossings,
  formatTruths,
  labelBox,
  layoutTopos,
  placeLabels,
  regionsOverlap,
  visibleRooms,
  type Box,
  type ToposLayout,
} from "./topos-layout"

const NOW = 1_766_700_000_000

const node = (id: number, home: number | null, room: boolean, over: Partial<SheafNode> = {}): SheafNode => ({
  id,
  title: room ? `Room ${id}` : `Thread ${id}`,
  home,
  room,
  state: "idle",
  turns: [],
  turnCount: 0,
  usd: 0,
  lastAt: null,
  openTodos: 0,
  gates: 0,
  queuedMail: 0,
  runningWorkers: 0,
  waits: 0,
  ...over,
})

const edge = (id: string, from: number, to: number, truth: SheafEdge["truth"], kind = "ask"): SheafEdge => ({ id, from, to, at: NOW, kind, truth })

/** Main(1) + `rooms` top-level rooms (ids 100+), each with a sub-room and two threads; first `active` rooms busy. */
function synthetic(rooms: number, active = rooms): SheafData {
  const nodes: SheafNode[] = [node(1, null, true, { title: "Main", turnCount: 30, state: "running" }), node(2, 1, false, { title: "Scratch", turnCount: 3 })]
  for (let r = 0; r < rooms; r++) {
    const id = 100 + r * 10
    const busy = r < active
    nodes.push(node(id, 1, true, { title: `Research area ${r + 1}`, turnCount: busy ? 20 - r : 0, state: busy ? "idle" : "muted", lastAt: busy ? NOW - r * 1000 : null }))
    nodes.push(node(id + 1, id, true, { title: `Sub ${r + 1}`, state: busy ? "idle" : "muted", turnCount: busy ? 2 : 0 }))
    nodes.push(node(id + 2, id, false, { title: `Notes ${r + 1}`, state: busy ? "idle" : "muted", turnCount: busy ? 4 : 0 }))
    nodes.push(node(id + 3, id + 1, false, { title: `Deep ${r + 1}`, state: busy ? "running" : "muted", turnCount: busy ? 1 : 0 }))
  }
  const edges: SheafEdge[] = []
  for (let r = 0; r + 1 < Math.min(rooms, active); r++) {
    edges.push(edge(`e${r}`, 100 + r * 10 + 2, 100 + (r + 1) * 10 + 3, r % 2 ? "queued" : "incorporated"))
  }
  if (rooms >= 3) {
    edges.push(edge("x1", 1, 100 + 2 * 10 + 2, "read", "tell"))
    edges.push(edge("x2", 102, 103, "submitted")) // internal to room 100
    edges.push(edge("x3", 103, 102, "read"))
    edges.push(edge("x4", 2, 102, "queued", "fyi")) // Main thread -> inside room 100
  }
  return {
    since: NOW - 86_400_000,
    now: NOW,
    days: 1,
    root: 1,
    nodes,
    workers: [],
    edges,
    clients: [],
    overlaps:
      rooms >= 4
        ? [
            { id: "mem:a", kind: "memory", label: "me/shared", threads: [102, 132], rooms: [100, 130], weight: 3, lastAt: NOW },
            { id: "todo:t:waits", kind: "todo", label: "Wait", threads: [1, 112], rooms: [1, 110], weight: 1, lastAt: null, rel: "waits", todo: "t" },
          ]
        : [],
    counts: { states: { running: 0, gated: 0, blocked: 0, idle: 0, muted: 0 }, truths: { incorporated: 0, read: 0, submitted: 0, queued: 0, unknown: 0 }, activeWorkers: 0 },
  }
}

const inside = (b: Box, outer: Box) => b.x >= outer.x - 0.5 && b.y >= outer.y - 0.5 && b.x + b.w <= outer.x + outer.w + 0.5 && b.y + b.h <= outer.y + outer.h + 0.5

function assertClean(L: ToposLayout) {
  const all = [L.global.main, ...L.global.regions]
  for (let i = 0; i < all.length; i++) {
    const a = all[i]
    expect(inside({ x: a.cx - a.rx, y: a.cy - a.ry, w: 2 * a.rx, h: 2 * a.ry }, L.global.box)).toBe(true)
    for (let j = i + 1; j < all.length; j++) expect(regionsOverlap(a, all[j], 0)).toBe(false)
  }
  const glabels = L.global.labels.map(labelBox)
  for (let i = 0; i < glabels.length; i++) for (let j = i + 1; j < glabels.length; j++) expect(boxesOverlap(glabels[i], glabels[j])).toBe(false)
  for (const b of glabels) expect(inside(b, L.global.box)).toBe(true)
  if (L.chart) {
    const clabels = L.chart.labels.map(labelBox)
    for (let i = 0; i < clabels.length; i++) for (let j = i + 1; j < clabels.length; j++) expect(boxesOverlap(clabels[i], clabels[j])).toBe(false)
    for (const b of clabels) expect(inside(b, L.chart.box)).toBe(true)
    for (const p of L.chart.points) expect(inside({ x: p.x, y: p.y, w: 0, h: 0 }, L.chart.plane)).toBe(true)
    expect(L.chart.box.x + L.chart.box.w).toBeLessThanOrEqual(L.w)
    expect(L.chart.box.y + L.chart.box.h).toBeLessThanOrEqual(L.h)
  }
  expect(L.global.box.x + L.global.box.w).toBeLessThanOrEqual(L.w)
  expect(L.global.box.y + L.global.box.h).toBeLessThanOrEqual(L.h)
}

describe("topos-layout structure", () => {
  test("top-level regions: rooms under root are regions, root's plain threads live in Main", () => {
    const s = buildStructure(synthetic(3))
    expect(s.topOf.get(1)).toBe(1)
    expect(s.topOf.get(2)).toBe(1)
    expect(s.topOf.get(100)).toBe(100)
    expect(s.topOf.get(103)).toBe(100) // 103 -> 101 -> 100
    expect(s.subtreeSize.get(100)).toBe(4)
  })

  test("active scope keeps ≤ ACTIVE_MAX busy rooms ranked by score; all shows every room", () => {
    const d = synthetic(14, 10)
    const s = buildStructure(d)
    const act = visibleRooms(s, "active")
    expect(act.ids.length).toBe(ACTIVE_MAX)
    expect(act.hidden).toBe(14 - ACTIVE_MAX)
    expect(act.ids).not.toContain(100 + 13 * 10) // muted room never beats busy ones
    const all = visibleRooms(s, "all")
    expect(all.ids.length).toBe(14)
    expect(all.hidden).toBe(0)
  })

  test("deterministic: same input, same geometry", () => {
    const d = synthetic(8)
    const a = layoutTopos({ data: d, scope: "active", selected: 100, width: 1100, height: 600 })
    const b = layoutTopos({ data: d, scope: "active", selected: 100, width: 1100, height: 600 })
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    expect(defaultSelection(d, "active")).toBe(100)
  })
})

describe("topos-layout global canvas", () => {
  for (const width of [1280, 900, 390, 320]) {
    for (const rooms of [1, 3, 8, 14, 30]) {
      test(`regions disjoint, labels clear and in-bounds (w=${width}, rooms=${rooms}, all)`, () => {
        const d = synthetic(rooms)
        const L = layoutTopos({ data: d, scope: "all", selected: 100, width, height: 640 })
        expect(L.stacked).toBe(width < 720)
        expect(L.global.regions.length).toBe(rooms)
        assertClean(L)
      })
    }
  }

  test("morphisms bundle per region pair; settled only when all incorporated; read and mixed stay unsettled", () => {
    const d = synthetic(5)
    // Add mixed directed bundles: 1 read + 1 queued + 1 unknown (100->120) and 1 incorporated + 1 queued (100->110)
    d.edges.push(edge("mix-r", 102, 122, "read", "ask"))
    d.edges.push(edge("mix-q", 102, 122, "queued", "ask"))
    d.edges.push(edge("mix-u", 102, 122, "unknown", "tell"))
    d.edges.push(edge("mix-q2", 102, 113, "queued", "ask"))
    // Add a purely incorporated multi-edge bundle (120->130 already has e2=incorporated; add another incorporated)
    d.edges.push(edge("inc2", 122, 133, "incorporated", "report"))
    const L = layoutTopos({ data: d, scope: "all", selected: null, width: 1100, height: 600 })
    const ids = L.global.morphisms.map((m) => m.id)
    expect(ids).toContain("m:100>110")
    expect(ids).toContain("m:1>120")
    expect(ids).toContain("m:1>100") // thread 2 (in Main) -> 102 (in room 100)
    expect(ids.some((id) => id === "m:100>100")).toBe(false)
    const m01 = L.global.morphisms.find((m) => m.id === "m:100>110")!
    expect(m01.count).toBe(2)
    expect(m01.settled).toBe(false) // 1 incorporated + 1 queued is NOT wholly settled
    expect(m01.truths).toEqual({ ...emptyTruths(), incorporated: 1, queued: 1 })
    expect(formatTruths(m01.truths, m01.count)).toBe("1 incorporated, 1 queued")

    const m02 = L.global.morphisms.find((m) => m.id === "m:100>120")!
    expect(m02.count).toBe(3)
    expect(m02.settled).toBe(false)
    expect(m02.truths).toEqual({ ...emptyTruths(), read: 1, queued: 1, unknown: 1 })
    expect(formatTruths(m02.truths, m02.count)).toBe("1 read, 1 queued, 1 unknown")

    const mReadOnly = L.global.morphisms.find((m) => m.id === "m:1>120")!
    expect(mReadOnly.settled).toBe(false) // read != task completion
    expect(formatTruths(mReadOnly.truths, mReadOnly.count)).toBe("read")

    const mAllInc = L.global.morphisms.find((m) => m.id === "m:120>130")!
    expect(mAllInc.count).toBe(2)
    expect(mAllInc.settled).toBe(true)
    expect(formatTruths(mAllInc.truths, mAllInc.count)).toBe("2 incorporated")

    const m12 = L.global.morphisms.find((m) => m.id === "m:110>120")!
    expect(m12.settled).toBe(false) // queued only -> dashed
    expect(bundleSettled(emptyTruths(), 0)).toBe(false)
    expect(L.chart).toBeNull()
    expect(L.phi).toBeNull()
  })

  test("contacts come only from real overlaps between visible regions", () => {
    const L = layoutTopos({ data: synthetic(5), scope: "all", selected: null, width: 1100, height: 600 })
    expect(L.global.contacts.map((c) => c.id).sort()).toEqual(["c:100~130", "c:1~110"])
    const c = L.global.contacts.find((x) => x.id === "c:100~130")!
    expect(c.memory).toBe(1)
    expect(c.labels).toEqual(["me/shared"])
  })
})

describe("topos-layout crossings", () => {
  test("detects an X crossing and puts the halo on the later curve", () => {
    const a = { id: "a", curve: { p0: { x: 0, y: 0 }, c: { x: 50, y: 50 }, p1: { x: 100, y: 100 } } }
    const b = { id: "b", curve: { p0: { x: 0, y: 100 }, c: { x: 50, y: 50 }, p1: { x: 100, y: 0 } } }
    const xs = findCrossings([a, b])
    expect(xs.length).toBe(1)
    expect(xs[0].over).toBe("b")
    expect(xs[0].under).toBe("a")
    expect(Math.abs(xs[0].at.x - 50)).toBeLessThan(1)
    expect(Math.abs(xs[0].at.y - 50)).toBeLessThan(1)
    expect(xs[0].halo.length).toBeGreaterThan(2)
  })

  test("parallel and endpoint-sharing curves do not count as crossings", () => {
    const a = { id: "a", curve: { p0: { x: 0, y: 0 }, c: { x: 50, y: 0 }, p1: { x: 100, y: 0 } } }
    const b = { id: "b", curve: { p0: { x: 0, y: 10 }, c: { x: 50, y: 10 }, p1: { x: 100, y: 10 } } }
    const c = { id: "c", curve: { p0: { x: 100, y: 0 }, c: { x: 120, y: 40 }, p1: { x: 140, y: 80 } } }
    expect(findCrossings([a, b, c])).toEqual([])
  })
})

describe("topos-layout labels & geometry helpers", () => {
  test("placeLabels never overlaps and drops what cannot fit", () => {
    const bounds = { x: 0, y: 0, w: 200, h: 40 }
    const reqs = Array.from({ length: 6 }, (_, i) => ({
      id: String(i),
      text: "label",
      size: 10,
      candidates: [
        { x: 30, y: 12, anchor: "middle" as const },
        { x: 100, y: 12, anchor: "middle" as const },
        { x: 30, y: 28, anchor: "middle" as const },
      ],
    }))
    const placed = placeLabels(reqs, bounds)
    expect(placed.length).toBe(3)
    const boxes = placed.map(labelBox)
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(boxesOverlap(boxes[i], boxes[j])).toBe(false)
  })

  test("ellipseExit lands just outside the boundary", () => {
    const p = ellipseExit(0, 0, 40, 20, { x: 100, y: 0 }, 4)
    expect(Math.abs(p.x - 44)).toBeLessThan(1e-6)
    expect(Math.abs(p.y)).toBeLessThan(1e-6)
    const q = ellipseExit(0, 0, 40, 20, { x: 0, y: -100 }, 0)
    expect(Math.abs(q.y + 20)).toBeLessThan(1e-6)
  })
})

describe("topos-layout local chart φ", () => {
  test("chart of U: U's own thread + direct children, internal arrows, boundary ports, mixed truth aggregation", () => {
    const d = synthetic(5)
    // Make internal arrow 101->102 mixed (1 read from x3 + 1 queued) and port 110 out mixed (1 incorporated + 1 unknown)
    d.edges.push(edge("x3q", 103, 102, "queued", "ask"))
    d.edges.push(edge("e0u", 102, 113, "unknown", "ask"))
    const L = layoutTopos({ data: d, scope: "all", selected: 100, width: 1100, height: 600 })
    const ch = L.chart!
    expect(ch.u).toBe(100)
    expect(ch.points.map((p) => p.id).sort((a, b) => a - b)).toEqual([100, 101, 102])
    expect(ch.points.find((p) => p.self)?.id).toBe(100)
    // 102 <-> 103 maps to 102 <-> 101 (103 lives in sub-room 101)
    const arrowIds = ch.arrows.map((a) => a.id).sort()
    expect(arrowIds).toEqual(["ca:101>102", "ca:102>101"])
    expect(ch.arrows.find((a) => a.id === "ca:102>101")!.settled).toBe(false)
    const mixedInner = ch.arrows.find((a) => a.id === "ca:101>102")!
    expect(mixedInner.settled).toBe(false)
    expect(mixedInner.truths).toEqual({ ...emptyTruths(), read: 1, queued: 1 })
    // boundary: out to 110 (e0 incorporated + e0u unknown), in from Main (thread 2 -> 102), overlap with 130
    const ports = new Map(ch.ports.map((p) => [p.region, p]))
    expect(ports.get(110)?.arrows.map((a) => a.dir)).toEqual(["out"])
    expect(ports.get(110)?.arrows[0].settled).toBe(false)
    expect(ports.get(110)?.arrows[0].truths).toEqual({ ...emptyTruths(), incorporated: 1, unknown: 1 })
    expect(ports.get(1)?.arrows.map((a) => a.dir)).toEqual(["in"])
    expect(ports.get(130)?.overlaps).toBe(1)
    expect(L.phi).not.toBeNull()
    assertClean(L)
  })

  test("chart of Main lists its direct threads and rooms; stacked layout on mobile stays within 390px", () => {
    const L = layoutTopos({ data: synthetic(8), scope: "active", selected: 1, width: 390 })
    expect(L.stacked).toBe(true)
    expect(L.w).toBe(390)
    const ch = L.chart!
    expect(ch.points[0].id).toBe(1)
    expect(ch.points.length).toBeLessThanOrEqual(13)
    expect(ch.points.some((p) => p.id === 2)).toBe(true)
    expect(L.phi!.curve.p1.y).toBeLessThan(ch.box.y)
    assertClean(L)
  })

  test("unknown selection falls back to no chart", () => {
    const L = layoutTopos({ data: synthetic(3), scope: "active", selected: 99999, width: 900 })
    expect(L.selected).toBeNull()
    expect(L.chart).toBeNull()
  })
})
