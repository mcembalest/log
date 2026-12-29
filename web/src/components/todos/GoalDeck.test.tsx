import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { buildFallbackLinks, GoalDeck } from "@/components/todos/GoalDeck"
import {
  advanceBoundaryTarget,
  filterCardsByScope,
  filterGoalsByScope,
  normalizeRoomBoundary,
  normalizeSystemBoundary,
  type BoundaryCard,
  type BoundaryGoal,
} from "@/lib/todos-boundary"

const NOW = 1_798_500_000_000

const SAMPLE_GOALS: BoundaryGoal[] = [
  {
    id: "austria",
    title: "Austrian citizenship",
    scope: "goal",
    status: "needs_you",
    source: ["memory", "todo"],
    outcome: "Submit Vienna birth certificate request and lock consular appointment",
    bottleneck: "Needs 10-minute portal submission from Max",
    nextMove: { text: "Open Vienna portal tab and submit birth certificate form", who: "max", actionable: true },
    lastRealMoveAt: NOW - 5 * 86_400_000,
    lastRealMoveLabel: "Checklist verified",
    stalledDays: 5,
    ownerId: 1,
    ownerLabel: "Main",
    primaryTodoId: "austria",
    todoIds: ["austria"],
    primaryArtifactId: 9101,
    primaryArtifactTitle: "Austria Plan",
    gate: {
      question: "Birth certificate (Austria): tap Ready when you have 10 minutes",
      choices: ["Ready now", "Placed it", "After the trip"],
    },
    counts: { openTodos: 1, gates: 1, liveWorkers: 0, shipped: 2, artifacts: 1 },
    links: [
      { kind: "thread", label: "Main", targetId: 1 },
      { kind: "artifact", label: "Austria Plan", targetId: 9101 },
      { kind: "deliverable", label: "Checklist", path: "~/Artifacts/Austria.md" },
    ],
    advance: {
      target: "main",
      targetLabel: "Main",
      prompt: "Prepare live Vienna birth certificate tab",
      todoId: "austria",
    },
    priority: true,
  },
  {
    id: "fix-log",
    title: "Massively fix Log plumbing",
    scope: "system",
    status: "in_motion",
    source: ["room", "todo"],
    outcome: "Keep repo clean, fast, and typed",
    nextMove: { text: "Pay down remaining type debt", who: "log", actionable: true },
    lastRealMoveAt: NOW - 3600_000,
    roomId: 16670,
    roomTitle: "Log",
    ownerId: 17437,
    ownerLabel: "Log",
    primaryTodoId: "fix-log",
    todoIds: ["fix-log"],
    prs: [{ repo: "mcembalest/log", number: 171, url: "https://github.com/mcembalest/log/pull/171", state: "merged" }],
    counts: { openTodos: 4, gates: 0, liveWorkers: 1, shipped: 12, artifacts: 3 },
    links: [
      { kind: "thread", label: "Log", targetId: 17437 },
      { kind: "room_todos", label: "Log", targetId: 16670 },
      { kind: "pr", label: "PR #171", url: "https://github.com/mcembalest/log/pull/171" },
    ],
    advance: {
      target: 17437,
      targetLabel: "Log",
      prompt: "Advance fix-log next concrete move",
      todoId: "fix-log",
      roomId: 16670,
    },
  },
]

describe("todos-goals contract & scope filtering", () => {
  test("normalizes server GlobalBoundarySnapshot goals, links, scopes, and RoomBoundarySnapshot goal", () => {
    const sys = normalizeSystemBoundary({
      at: NOW,
      goals: SAMPLE_GOALS,
      counts: { goals: 1, goalsNeedsYou: 1, goalsInMotion: 0, goalsStalled: 0, system: 1 },
      lanes: {
        your_move: [
          {
            id: "austria",
            todoId: "austria",
            scope: "goal",
            title: "Austrian citizenship",
            lastRealMoveAt: NOW - 5 * 86_400_000,
            links: [{ kind: "artifact", label: "Austria Plan", targetId: 9101 }],
          },
        ],
        in_motion: [
          { id: "fix-log", todoId: "fix-log", scope: "system", title: "Massively fix Log" },
        ],
        ready_for_review: [],
        interior: [],
      },
      rooms: [{ roomId: 16670, title: "Log", scope: "system", inMotion: 1 }],
    })
    expect(sys).not.toBeNull()
    expect(sys!.goals).toHaveLength(2)
    expect(sys!.goalCounts.goals).toBe(1)
    expect(sys!.goalCounts.system).toBe(1)
    expect(sys!.lanes.your_move[0].scope).toBe("goal")
    expect(sys!.lanes.your_move[0].links).toHaveLength(1)
    expect(sys!.lanes.in_motion[0].scope).toBe("system")

    const room = normalizeRoomBoundary(
      {
        at: NOW,
        room: { id: 16670, title: "Log", ancestors: [] },
        goal: SAMPLE_GOALS[1],
        lanes: { shipped: [], your_review: [], queued: [], pruned: [] },
      },
      16670,
    )
    expect(room?.goal?.id).toBe("fix-log")
  })

  test("default Goals scope filters out routine system epics without hiding open gates or starred items", () => {
    const cards: BoundaryCard[] = [
      { id: "g1", scope: "goal", kind: "todo", lane: "your_move", title: "Research paper" },
      { id: "s1", scope: "system", kind: "epic", lane: "in_motion", title: "fix-log type debt" },
      {
        id: "s-gate",
        scope: "system",
        kind: "gate",
        lane: "your_move",
        title: "System deploy gate",
        gate: { question: "Ship now?", choices: ["Yes", "No"] },
      },
      { id: "s-pin", scope: "system", kind: "todo", lane: "in_motion", title: "Starred infra", priority: true },
    ]
    expect(filterCardsByScope(cards, "goal").map((c) => c.id)).toEqual(["g1", "s-gate", "s-pin"])
    expect(filterCardsByScope(cards, "system").map((c) => c.id)).toEqual(["s1", "s-gate", "s-pin"])
    expect(filterCardsByScope(cards, "all").map((c) => c.id)).toEqual(["g1", "s1", "s-gate", "s-pin"])

    expect(filterGoalsByScope(SAMPLE_GOALS, "goal").map((g) => g.id)).toEqual(["austria"])
    expect(filterGoalsByScope(SAMPLE_GOALS, "system").map((g) => g.id)).toEqual(["fix-log"])
    expect(filterGoalsByScope(SAMPLE_GOALS, "all").map((g) => g.id)).toEqual(["austria", "fix-log"])
  })

  test("advanceBoundaryTarget preserves truthful dispatch receipts and never duplicates via chat on ambiguous error", async () => {
    const origFetch = globalThis.fetch
    let chatCalls = 0
    const sendFallback = async () => {
      chatCalls++
      return new Response("", { status: 204 })
    }
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: true, dispatched: true, dispatchTarget: 17437 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch
      const r1 = await advanceBoundaryTarget({ goalId: "austria", target: 17437 }, sendFallback)
      expect(r1).toEqual({ ok: true, via: "api", dispatched: true, dispatchTarget: 17437 })

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: true, dispatched: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch
      const r2 = await advanceBoundaryTarget({ goalId: "austria" }, sendFallback)
      expect(r2.ok).toBe(true)
      expect(r2.dispatched).toBe(false)

      // 500 error: uncertain, must NOT fall back to chat
      globalThis.fetch = (async () => new Response("err", { status: 500 })) as unknown as typeof fetch
      const r3 = await advanceBoundaryTarget({ goalId: "austria" }, sendFallback)
      expect(r3.ok).toBe(false)
      expect(r3.uncertain).toBe(true)
      expect(chatCalls).toBe(0)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe("GoalDeck UI", () => {
  test("renders Outcome, Last move, Next move, Bottleneck, Gate choices, Advance now, and 1-click jumps without middots", () => {
    const html = renderToStaticMarkup(
      <GoalDeck
        goals={SAMPLE_GOALS}
        now={NOW}
        onAdvance={async () => ({ ok: true, dispatched: true })}
        onGateChoice={async () => ({ ok: true, dispatched: true })}
        onDone={async () => true}
        onPark={async () => true}
        handlers={{ onZoomRoom: () => {}, onOpenToposRoom: () => {}, onOpenInFiles: () => {} }}
      />,
    )
    expect(html).toContain("Austrian citizenship")
    expect(html).toContain("Submit Vienna birth certificate request")
    expect(html).toContain("Checklist verified")
    expect(html).toContain("Open Vienna portal tab")
    expect(html).toContain("Ready now")
    expect(html).toContain("Advance now")
    expect(html).toContain("Austria Plan")
    expect(html).toContain("PR #171")
    expect(html).not.toContain("·")
  })

  test("file and folder defaults keep stable targets and preserve existing titles", () => {
    const ids = { artifactId: 201, roomId: 100 }
    expect(buildFallbackLinks(ids)).toEqual([
      { kind: "artifact", label: "File", targetId: 201 },
      { kind: "room_todos", label: "Folder", targetId: 100 },
      { kind: "room_topos", label: "Topos", targetId: 100, hash: "#topos/room/100" },
    ])
    const links = buildFallbackLinks({ ...ids, artifactTitle: "Room notes", roomTitle: "Artifact lab" })
    expect(links.map(link => link.label)).toEqual(["Room notes", "Artifact lab", "Topos"])
  })

  test("buildFallbackLinks deduplicates server links with hash against fallback targets and drops self-room board pill", () => {
    const deduped = buildFallbackLinks({
      links: [
        { kind: "thread", label: "Codemode", targetId: 267519, hash: "#artifact/267519" },
        { kind: "artifact", label: "Paper Draft", targetId: 391001, hash: "#artifact/391001" },
        { kind: "room_todos", label: "Codemode board", targetId: 267519, hash: "#todos/room/267519" },
        { kind: "room_topos", label: "Codemode map", targetId: 267519, hash: "#topos/room/267519" },
      ],
      ownerId: 267519,
      ownerLabel: "Codemode",
      artifactId: 391001,
      artifactTitle: "Paper Draft",
      roomId: 267519,
      roomTitle: "Codemode",
    })
    expect(deduped.filter((l) => l.kind === "thread")).toHaveLength(1)
    expect(deduped.filter((l) => l.kind === "artifact")).toHaveLength(1)
    expect(deduped.filter((l) => l.kind === "room_todos")).toHaveLength(1)
    expect(deduped.filter((l) => l.kind === "room_topos")).toHaveLength(1)

    const insideRoom = buildFallbackLinks({
      links: [
        { kind: "thread", label: "Graceland", targetId: 289677, hash: "#artifact/289677" },
        { kind: "room_todos", label: "Graceland board", targetId: 289677, hash: "#todos/room/289677" },
        { kind: "room_topos", label: "Graceland map", targetId: 289677, hash: "#topos/room/289677" },
      ],
      ownerId: 289677,
      ownerLabel: "Graceland",
      roomId: 289677,
      roomTitle: "Graceland",
      inRoomId: 289677,
    })
    expect(insideRoom.filter((l) => l.kind === "room_todos")).toHaveLength(0)
    expect(insideRoom.filter((l) => l.kind === "thread")).toHaveLength(1)
    expect(insideRoom.filter((l) => l.kind === "room_topos")).toHaveLength(1)
  })
})
