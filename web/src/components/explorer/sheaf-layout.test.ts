import { describe, expect, test } from "bun:test"
import { buildSheafLayout, type SheafData, type SheafNode, type SheafWorker } from "./sheaf-layout"

function makeSyntheticSheaf(count: number, workerCount = 12): SheafData {
  const now = 1_766_700_000_000
  const since = now - 86_400_000
  const nodes: SheafNode[] = [
    {
      id: 1,
      title: "Main",
      home: null,
      room: true,
      state: "running",
      turns: [{ at: now - 3_600_000, side: "in", w: 2 }],
      turnCount: 40,
      usd: 1.5,
      lastAt: now - 60_000,
      openTodos: 2,
      gates: 0,
      queuedMail: 0,
      runningWorkers: 1,
      waits: 0,
    },
  ]
  const roomCount = Math.max(4, Math.min(10, Math.floor(count / 5)))
  for (let r = 0; r < roomCount; r++) {
    nodes.push({
      id: 10 + r,
      title: `Room ${r + 1}`,
      home: 1,
      room: true,
      state: r % 2 === 0 ? "idle" : "blocked",
      turns: [{ at: since + (r + 1) * 5_000_000, side: "out", w: 1 }],
      turnCount: 10 + r,
      usd: 0.4,
      lastAt: now - r * 1_000_000,
      openTodos: 0,
      gates: 0,
      queuedMail: r % 2,
      runningWorkers: 0,
      waits: 0,
    })
  }
  for (let i = nodes.length; i < count; i++) {
    const parentId = 10 + (i % roomCount)
    nodes.push({
      id: 100 + i,
      title: `Thread ${i}`,
      home: parentId,
      room: false,
      state: i % 3 === 0 ? "blocked" : "idle",
      turns: [{ at: since + ((i * 900_000) % 80_000_000), side: "in", w: 1 }],
      turnCount: i % 15,
      usd: 0.1,
      lastAt: now - i * 100_000,
      openTodos: 0,
      gates: 0,
      queuedMail: i % 3 === 0 ? 1 : 0,
      runningWorkers: 0,
      waits: 0,
    })
  }
  const workers: SheafWorker[] = Array.from({ length: workerCount }, (_, i) => ({
    id: `w-${i}`,
    thread: nodes[i % Math.min(8, nodes.length)].id,
    name: `job-${i}`,
    status: i === 0 ? "running" : "done",
    started: now - (i + 1) * 1_800_000,
    ended: i === 0 ? null : now - i * 1_200_000,
    cost: 0.05,
  }))
  const allIds = nodes.map((n) => n.id)
  return {
    since,
    now,
    days: 1,
    root: 1,
    nodes,
    workers,
    edges: [
      { id: "e1", from: 1, to: 10, at: now - 1_200_000, kind: "tell", truth: "incorporated" },
      { id: "e2", from: 10, to: 11, at: now - 600_000, kind: "tell", truth: "queued" },
    ],
    clients: [
      { id: "web", label: "Log web / PWA", kind: "web", status: "connected", readOnly: false, threads: [1], send: [1], evidence: [], lastAt: now, eventCount: 12 },
      { id: "mcp-a", label: "client-alpha", kind: "mcp", status: "connected", readOnly: false, threads: [10, 11], send: [10], evidence: [], lastAt: now - 5_000, eventCount: 4 },
      { id: "mcp-b", label: "client-broad", kind: "mcp", status: "scoped", readOnly: true, threads: allIds, send: [], evidence: [], lastAt: null, eventCount: 0 },
      { id: "mcp-c", label: "client-probe", kind: "mcp", status: "scoped", readOnly: true, threads: [allIds[allIds.length - 1]], send: [], evidence: [], lastAt: null, eventCount: 0 },
    ],
    counts: {
      states: { running: 1, gated: 0, blocked: 15, idle: count - 16, muted: 0 },
      truths: { incorporated: 1, read: 0, submitted: 0, queued: 1, unknown: 0 },
      activeWorkers: 1,
      clients: 4,
    },
  }
}

describe("buildSheafLayout fit-in-frame compression", () => {
  test("fits 46 active rows, workers, and clients inside desktop frame with zero overflow", () => {
    const data = makeSyntheticSheaf(46, 18)
    const byId = new Map(data.nodes.map((n) => [n.id, n]))
    const layout = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: false,
      collapsed: new Set(),
      days: 1,
      mode: "fit",
      viewport: { w: 1364, h: 660 },
    })

    expect(layout.rows.length).toBe(46)
    expect(layout.SVG_W).toBe(1364)
    expect(layout.totalH).toBe(660)
    expect(layout.rows[0].y).toBeGreaterThanOrEqual(layout.metrics.topPad)
    expect(layout.rows[layout.rows.length - 1].y).toBeLessThanOrEqual(layout.totalH)
    for (const pc of layout.placedClients) {
      expect(pc.y).toBeGreaterThanOrEqual(layout.metrics.topPad)
      expect(pc.y).toBeLessThanOrEqual(layout.totalH)
    }
    expect(layout.rows.every((r) => r.showLabel)).toBe(true)
  })

  test("ultra-dense 180-node sheaf fits in frame with collision-free priority labels", () => {
    const data = makeSyntheticSheaf(180, 24)
    const byId = new Map(data.nodes.map((n) => [n.id, n]))
    const layout = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: true,
      collapsed: new Set(),
      days: 1,
      mode: "fit",
      viewport: { w: 1364, h: 620 },
    })

    expect(layout.rows.length).toBe(180)
    expect(layout.totalH).toBe(620)
    expect(layout.metrics.ultraDense).toBe(true)
    const labeled = layout.rows.filter((r) => r.showLabel).sort((a, b) => a.y - b.y)
    expect(labeled.length).toBeGreaterThan(10)
    expect(labeled.some((r) => r.node.id === data.root)).toBe(true)
    for (let i = 1; i < labeled.length; i++) {
      expect(labeled[i].y - labeled[i - 1].y).toBeGreaterThanOrEqual(layout.metrics.fontSize + 1.9)
    }
  })

  test("narrow 390px phone viewport fits both axes and avoids tick label overlap", () => {
    const data = makeSyntheticSheaf(46, 10)
    const byId = new Map(data.nodes.map((n) => [n.id, n]))
    const layout = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: false,
      collapsed: new Set(),
      days: 1,
      mode: "fit",
      viewport: { w: 390, h: 440 },
    })

    expect(layout.SVG_W).toBe(390)
    expect(layout.totalH).toBe(440)
    expect(layout.TRACK_X1).toBeLessThan(390)
    expect(layout.TRACK_X1 - layout.TRACK_X0).toBeGreaterThan(140)
    expect(layout.ticks.length).toBeLessThanOrEqual(3)
  })

  test("hides historical no-grant MCP clients (e.g. retired aliases like duet-ap) from Timeline by default", () => {
    const data = makeSyntheticSheaf(12, 2)
    data.clients = [
      ...(data.clients ?? []),
      {
        id: "duet-ap",
        label: "duet-ap",
        kind: "mcp",
        status: "historical",
        readOnly: true,
        threads: [],
        send: [],
        historicalThreads: [1],
        evidence: [{ thread: 1, count: 2, lastAt: data.now - 1000 }],
        lastAt: data.now - 1000,
        eventCount: 2,
      },
    ]
    const byId = new Map(data.nodes.map((n) => [n.id, n]))
    const layoutDefault = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: false,
      collapsed: new Set(),
      days: 1,
      mode: "fit",
      viewport: { w: 1200, h: 600 },
    })
    expect(layoutDefault.placedClients.some((pc) => pc.client.id === "duet-ap")).toBe(false)
    expect(layoutDefault.placedClients.some((pc) => pc.client.status === "historical")).toBe(false)
    expect(layoutDefault.placedClients.some((pc) => pc.client.id === "web")).toBe(true)

    const layoutOptIn = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: false,
      collapsed: new Set(),
      days: 1,
      mode: "fit",
      viewport: { w: 1200, h: 600 },
      includeHistorical: true,
    })
    expect(layoutOptIn.placedClients.some((pc) => pc.client.id === "duet-ap")).toBe(true)
  })

  test("scroll mode preserves expanded vertical layout with all labels visible", () => {
    const data = makeSyntheticSheaf(46, 12)
    const byId = new Map(data.nodes.map((n) => [n.id, n]))
    const layout = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: false,
      collapsed: new Set(),
      days: 1,
      mode: "scroll",
      viewport: { w: 1364, h: 660 },
    })

    expect(layout.totalH).toBeGreaterThan(1200)
    expect(layout.rows.every((r) => r.showLabel)).toBe(true)
  })

  test("anchors broad-scope web & all-threads MCP clients near the top of scroll mode and preserves per-thread observed evidence", () => {
    const data = makeSyntheticSheaf(46, 12)
    const allIds = data.nodes.map((n) => n.id)
    data.clients = [
      {
        id: "log-web",
        label: "Log web",
        kind: "web",
        status: "connected",
        readOnly: false,
        threads: allIds,
        send: allIds,
        evidence: [
          { thread: 1, count: 10, lastAt: data.now - 1000 },
          { thread: allIds[2], count: 4, lastAt: data.now - 2000 },
        ],
        lastAt: data.now - 1000,
        eventCount: 14,
      },
      {
        id: "loggpt",
        label: "loggpt",
        kind: "mcp",
        status: "connected",
        readOnly: false,
        threads: allIds,
        send: allIds,
        evidence: [{ thread: allIds[3], count: 5, lastAt: data.now - 1500 }],
        lastAt: data.now - 1500,
        eventCount: 5,
      },
    ]
    const byId = new Map(data.nodes.map((n) => [n.id, n]))
    const layout = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: true,
      collapsed: new Set(),
      days: 1,
      mode: "scroll",
      viewport: { w: 1364, h: 660 },
    })

    // Broad-scope clients stay visible at the top of the viewport instead of averaging 46 rows off-screen.
    for (const pc of layout.placedClients) {
      expect(pc.y).toBeLessThan(180)
    }
    const webPc = layout.placedClients.find((pc) => pc.client.id === "log-web")!
    const mcpPc = layout.placedClients.find((pc) => pc.client.id === "loggpt")!
    expect(webPc.edges.length).toBe(allIds.length)
    expect(webPc.edges.filter((e) => e.evidence).map((e) => e.targetId).sort((a, b) => a - b)).toEqual(
      [1, allIds[2]].sort((a, b) => a - b),
    )
    expect(mcpPc.edges.length).toBe(allIds.length)
    expect(mcpPc.edges.filter((e) => e.evidence).map((e) => e.targetId)).toEqual([allIds[3]])
  })

  test("mobile scroll viewport fits SVG width and keeps timeline tracks on-screen", () => {
    const data = makeSyntheticSheaf(28, 6)
    data.clients = [
      {
        id: "log-web",
        label: "Log web",
        kind: "web",
        status: "connected",
        readOnly: false,
        threads: [1, 2],
        send: [1, 2],
        evidence: [{ thread: 1, count: 4, lastAt: data.now - 1000 }],
        lastAt: data.now - 1000,
        eventCount: 4,
      },
    ]
    const byId = new Map(data.nodes.map((n) => [n.id, n]))
    const layout = buildSheafLayout({
      data,
      byId,
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: false,
      collapsed: new Set(),
      days: 1,
      mode: "scroll",
      viewport: { w: 382, h: 520 },
    })

    expect(layout.SVG_W).toBeLessThanOrEqual(382)
    expect(layout.TRACK_X0).toBeLessThan(layout.SVG_W * 0.5)
    expect(layout.TRACK_X1).toBeLessThanOrEqual(layout.SVG_W)
    expect(layout.TRACK_X1 - layout.TRACK_X0).toBeGreaterThanOrEqual(180)
    expect(layout.ticks.length).toBeGreaterThanOrEqual(2)
    expect(layout.rows.every((r) => r.showLabel)).toBe(true)
  })
})
