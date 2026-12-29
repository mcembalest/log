import { describe, expect, test } from "bun:test"
import { hashOf, parse } from "../../lib/modals"
import { buildRoomChartLayout } from "./room-chart-layout"
import { buildSheafLayout, formatTruncationNotice, type SheafData, type SheafNode } from "./sheaf-layout"

const makeNode = (overrides: Partial<SheafNode> & { id: number; title: string }): SheafNode => ({
  home: 1,
  room: false,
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
  ...overrides,
})

describe("Topos URL room routing (#topos/room/<id>) and legacy routes", () => {
  test("round-trips #topos/room/<id> and rejects non-positive/invalid ids", () => {
    expect(parse("#topos/room/16670")).toEqual({ kind: "topos", tab: "organigram", roomId: 16670 })
    expect(hashOf({ kind: "topos", tab: "organigram", roomId: 16670 })).toBe("#topos/room/16670")
    expect(parse("#topos/room/0")).toBeUndefined()
    expect(parse("#topos/room/abc")).toBeUndefined()
    expect(parse("#topos/room/16670/extra")).toBeUndefined()
  })

  test("preserves all legacy routes intact", () => {
    expect(parse("#todos")).toEqual({ kind: "todos" })
    expect(parse("#topos")).toEqual({ kind: "topos" })
    expect(parse("#topos/mesh")).toEqual({ kind: "topos", tab: "organigram", focus: "membrane" })
    expect(parse("#topos/timeweave")).toEqual({ kind: "topos", tab: "timeweave" })
    expect(parse("#topos/timeline")).toEqual({ kind: "topos", tab: "timeweave" })
    expect(parse("#topos/timewire")).toEqual({ kind: "topos", tab: "timewire" })
    expect(parse("#topos/timetube")).toEqual({ kind: "topos", tab: "timewire" })
    expect(parse("#topos/files")).toEqual({ kind: "topos", tab: "files" })
    expect(parse("#mesh")).toEqual({ kind: "topos", tab: "organigram", focus: "membrane" })
    expect(parse("#artifacts")).toEqual({ kind: "artifacts" })
    expect(parse("#explorer")).toEqual({ kind: "topos", tab: "organigram" })
    for (const old of ["#topos/almanac", "#teach/explorer", "#topos/threads"]) expect(parse(old)).toEqual({ kind: "topos", tab: "organigram", focus: "threads" })
    expect(hashOf({ kind: "topos", tab: "organigram", focus: "threads" })).toBe("#topos/threads")
  })
})

describe("buildRoomChartLayout", () => {
  test("rolls up multi-level descendants onto direct child sub-rooms and counts every crossing edge exactly once", () => {
    const data: SheafData = {
      since: 1000,
      now: 9000,
      days: 7,
      root: 1,
      scope: {
        kind: "room",
        roomId: 10,
        title: "Log room",
        ancestors: [
          { id: 1, title: "Main" },
          { id: 10, title: "Log room" },
        ],
        nodeCount: 5,
      },
      truncation: {
        edgesCut: false,
        edgeLimit: 140,
        oldestEdgeAt: 2000,
        workersCut: false,
        workerLimit: 180,
        oldestWorkerAt: 2000,
        overlapsCut: false,
        overlapLimit: 80,
      },
      nodes: [
        makeNode({ id: 10, title: "Log room", home: 1, room: true, turnCount: 4 }),
        makeNode({ id: 11, title: "UI", home: 10, room: false, turnCount: 12, openTodos: 2 }),
        makeNode({ id: 20, title: "Explorer Lab", home: 10, room: true, turnCount: 2 }),
        makeNode({ id: 30, title: "Sub Lab", home: 20, room: true, turnCount: 1 }),
        makeNode({ id: 40, title: "Deep Spec", home: 30, room: false, turnCount: 5, openTodos: 1 }),
      ],
      workers: [],
      edges: [
        // Interior edge from UI to deep descendant (should roll up to Explorer Lab 20)
        { id: "e:1", from: 11, to: 40, at: 5000, kind: "mail", truth: "incorporated" },
        // Crossing inbound edge from Main (1) to UI (11)
        { id: "e:2", from: 1, to: 11, at: 6000, kind: "mail", truth: "read", crossing: "in" },
        // Crossing outbound edge from Deep Spec (40 -> rolls up to 20) to Main (1)
        { id: "e:3", from: 40, to: 1, at: 7000, kind: "mail", truth: "incorporated", crossing: "out" },
        // Duplicate ID should be ignored (never double-counted)
        { id: "e:2", from: 1, to: 11, at: 6000, kind: "mail", truth: "read", crossing: "in" },
      ],
      boundaryStubs: [
        {
          id: 1,
          title: "Main",
          home: null,
          room: true,
          roomId: 1,
          roomTitle: "Main",
          inCount: 1,
          outCount: 1,
          edgeIds: ["e:2", "e:3"],
        },
        // Duplicate stub ID should be deduplicated
        {
          id: 1,
          title: "Main",
          home: null,
          room: true,
          roomId: 1,
          roomTitle: "Main",
          inCount: 1,
          outCount: 1,
          edgeIds: ["e:2", "e:3"],
        },
      ],
      counts: {
        states: { running: 0, gated: 0, blocked: 0, idle: 5, muted: 0 },
        truths: { incorporated: 2, read: 1, submitted: 0, queued: 0, unknown: 0 },
        activeWorkers: 0,
      },
    }

    const layout = buildRoomChartLayout(data, 10)
    // Hub (10) + subroom (20) + direct thread (11) = 3 interior anchors (30 and 40 rolled into 20)
    expect(layout.nodes.map((n) => n.id)).toEqual([10, 20, 11])
    const subroom = layout.nodes.find((n) => n.id === 20)!
    expect(subroom.kind).toBe("subroom")
    expect(subroom.descendantCount).toBe(2)
    expect(subroom.turns).toBe(8) // 2 + 1 + 5
    expect(subroom.openTodos).toBe(1)

    // Boundary stub appears once
    expect(layout.stubs).toHaveLength(1)
    expect(layout.stubs[0].stub.id).toBe(1)

    // Every crossing edge counted exactly once
    expect(layout.uniqueCrossingEdgeCount).toBe(2)
    const crossingIds = layout.crossingBundles.flatMap((b) => b.edgeIds)
    expect(crossingIds.sort()).toEqual(["e:2", "e:3"])
    expect(new Set(crossingIds).size).toBe(2)

    // Interior edge from 11 -> 40 rolled cleanly to 11 -> 20
    expect(layout.uniqueInteriorEdgeCount).toBe(1)
    expect(layout.interiorBundles).toHaveLength(1)
    expect(layout.interiorBundles[0]).toMatchObject({ fromId: 11, toId: 20, count: 1 })
  })
})

describe("formatTruncationNotice", () => {
  test("returns honest cutoff label only when cut", () => {
    const now = Date.UTC(2026, 11, 27, 18, 0)
    expect(
      formatTruncationNotice(
        {
          edgesCut: false,
          edgeLimit: 140,
          oldestEdgeAt: now - 3600_000,
          workersCut: false,
          workerLimit: 180,
          oldestWorkerAt: now - 3600_000,
          overlapsCut: false,
          overlapLimit: 80,
        },
        now,
      ),
    ).toBeNull()

    const notice = formatTruncationNotice(
      {
        edgesCut: true,
        edgeLimit: 140,
        oldestEdgeAt: now - 7200_000,
        workersCut: false,
        workerLimit: 180,
        oldestWorkerAt: null,
        overlapsCut: false,
        overlapLimit: 80,
      },
      now,
    )
    expect(notice).toMatch(/^Edges cut off at /)
  })

  test("hashOf/parse preserves explicit #topos/organigram without falling back to savedTab", () => {
    expect(hashOf({ kind: "topos", tab: "organigram" })).toBe("#topos/organigram")
    expect(parse("#topos/organigram")).toEqual({ kind: "topos", tab: "organigram" })
    expect(hashOf({ kind: "topos" })).toBe("#topos")
    expect(parse("#topos")).toEqual({ kind: "topos" })
  })

  test("buildSheafLayout roots at scope.roomId when sheaf payload is room-scoped", () => {
    const now = Date.UTC(2026, 11, 27, 18, 0, 0)
    const nodes: SheafNode[] = [
      makeNode({ id: 16670, title: "Log room", room: true, home: 1, state: "idle" }),
      makeNode({ id: 25243, title: "UI", home: 16670, state: "running", turnCount: 5, lastAt: now - 1000 }),
    ]
    const data: SheafData = {
      now,
      since: now - 86_400_000,
      days: 1,
      root: 1,
      scope: {
        kind: "room",
        roomId: 16670,
        title: "Log room",
        ancestors: [
          { id: 1, title: "Main" },
          { id: 16670, title: "Log room" },
        ],
        nodeCount: 2,
      },
      nodes,
      edges: [],
      workers: [],
      counts: { running: 1, gated: 0, blocked: 0, idle: 1, muted: 0, edges: 0, workers: 0 },
    }
    const layout = buildSheafLayout({
      data,
      byId: new Map(nodes.map((n) => [n.id, n])),
      query: "",
      stateFilter: null,
      truthFilter: null,
      showAll: true,
      collapsed: new Set(),
      days: 1,
    })
    expect(layout.rows.map((r) => r.node.id)).toEqual([16670, 25243])
  })
})
