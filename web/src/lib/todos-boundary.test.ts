import test from "node:test"
import assert from "node:assert/strict"
import {
  formatDueBadge,
  normalizeRoomBoundary,
  normalizeSystemBoundary,
  projectLocalRoomBoundary,
  projectLocalSystemBoundary,
  sanitizeCardSummary,
  sanitizeCardTitle,
} from "./todos-boundary.ts"
import type { Todo } from "../components/TodoModal.tsx"
import type { Live } from "./holdup.ts"

const NOW = Date.UTC(2026, 11, 28, 14, 0, 0)

test("sanitizeCardTitle & sanitizeCardSummary strip tags, middot chains, and overlong blobs", () => {
  assert.equal(sanitizeCardTitle("[todo ui-coherence] Fix mobile bar"), "Fix mobile bar")
  const long = "word ".repeat(35).trim()
  assert.ok(sanitizeCardTitle(long).length <= 96)
  assert.ok(sanitizeCardTitle(long).endsWith("…"))

  const summary = sanitizeCardSummary("Alpha · Beta · Gamma")
  assert.equal(summary?.includes("·"), false)
  assert.equal(summary, "Alpha — Beta — Gamma")
})

test("formatDueBadge produces restrained high-contrast tones without middots", () => {
  const overdue = formatDueBadge("2026-12-26", NOW)
  assert.equal(overdue?.tone, "red")
  assert.equal(overdue?.value, "2d late")

  const soon = formatDueBadge("2026-12-29", NOW)
  assert.equal(soon?.tone, "blue")
  assert.equal(soon?.value, "Tomorrow")
})

test("projectLocalSystemBoundary places gates, live motion, review deliverables, and interior epics cleanly", () => {
  const rooms = [
    { id: 100, title: "Codemode" },
    { id: 200, title: "Log" },
  ]
  const artifacts = [
    { id: 101, title: "Codemode Theory", room: 100, type: "markdown" },
    { id: 201, title: "UI", room: 200, type: "markdown" },
  ]
  const todos: Todo[] = [
    {
      id: "austria",
      text: "Austrian citizenship paperwork",
      status: "pending",
      gate: "Tap Ready when you have 10 minutes",
      choices: ["Ready now", "After the trip"],
      gateAt: NOW - 3_600_000,
    },
    {
      id: "lox",
      text: "Work through Crafting Interpreters",
      status: "active",
      who: "max",
      touched: NOW - 10_000,
    },
    {
      id: "cm-paper",
      text: "Ship Codemode Theory v2 PDF",
      status: "active",
      owner: 101,
      touched: NOW - 60_000,
    },
    {
      id: "bitb-s1",
      text: "Boy in the Bubble v4 cut",
      status: "done",
      outcome: "Full 3:59 cut rendered and ready for eyes",
      done: NOW - 2 * 3_600_000,
      owner: 101,
    },
    {
      id: "fix-log-ts",
      text: "Pay down server TypeScript debt",
      status: "active",
      owner: 201,
      touched: NOW - 5 * 86_400_000,
    },
  ]
  const live: Record<string, Live> = {
    "cm-paper": { live: true, why: "Compiling LaTeX figures", state: "running" },
  }

  const board = projectLocalSystemBoundary(todos, live, artifacts, rooms, NOW)
  assert.deepEqual(
    board.lanes.your_move.map((c) => c.id),
    ["austria", "lox"],
  )
  assert.deepEqual(
    board.lanes.in_motion.map((c) => c.id),
    ["cm-paper"],
  )
  assert.deepEqual(
    board.lanes.ready_for_review.map((c) => c.id),
    ["bitb-s1"],
  )
  assert.deepEqual(
    board.lanes.interior.map((c) => c.id),
    ["fix-log-ts"],
  )
  assert.equal(board.lanes.in_motion[0].roomId, 100)
  assert.equal(board.lanes.in_motion[0].zoomable, true)
  assert.equal(board.lanes.your_move[0].gate?.choices[0], "Ready now")
})

test("projectLocalRoomBoundary projects shipped, review, queued, and pruned lanes for a room", () => {
  const rooms = [{ id: 100, title: "Codemode" }]
  const artifacts = [{ id: 101, title: "Codemode Theory", room: 100, type: "markdown" }]
  const todos: Todo[] = [
    { id: "t-done", text: "Benchmarks landed", status: "done", outcome: "4.2x faster", owner: 101, done: NOW - 1000 },
    { id: "t-rev", text: "Check Section 4 proof", status: "active", gate: "Approve theorem wording?", choices: ["Approve", "Revise"], owner: 101 },
    { id: "t-q", text: "Add interactive appendix", status: "pending", owner: 101 },
    { id: "t-p", text: "Legacy chart port", status: "pending", someday: true, owner: 101 },
    { id: "t-other", text: "Unrelated todo", status: "active", owner: 999 },
  ]

  const roomBoard = projectLocalRoomBoundary(100, todos, {}, artifacts, rooms, NOW)
  assert.equal(roomBoard.room.title, "Codemode")
  assert.deepEqual(roomBoard.lanes.shipped.map((c) => c.id), ["t-done"])
  assert.deepEqual(roomBoard.lanes.your_review.map((c) => c.id), ["t-rev"])
  assert.deepEqual(roomBoard.lanes.queued.map((c) => c.id), ["t-q"])
  assert.deepEqual(roomBoard.lanes.pruned.map((c) => c.id), ["t-p"])
})

test("normalizeSystemBoundary & normalizeRoomBoundary handle camelCase and snake_case server payloads", () => {
  const sys = normalizeSystemBoundary({
    generatedAt: NOW,
    lanes: {
      yourMove: [{ id: "g1", title: "Approve deploy", gate: { question: "Ship now?", choices: ["Ship", "Hold"] } }],
      inMotion: [{ id: "m1", title: "Worker running", roomId: 100, roomTitle: "Codemode" }],
      readyForReview: [{ id: "r1", title: "Paper PDF ready" }],
      interior: [{ id: "i1", title: "Type debt" }],
    },
    rooms: [{ id: 100, title: "Codemode" }],
  })
  assert.ok(sys)
  assert.equal(sys.source, "server")
  assert.equal(sys.counts.your_move, 1)
  assert.equal(sys.lanes.your_move[0].gate?.choices[0], "Ship")
  assert.equal(sys.lanes.in_motion[0].zoomable, true)

  const rm = normalizeRoomBoundary(
    {
      generatedAt: NOW,
      room: { id: 100, title: "Codemode", sha: "fbbfc27" },
      lanes: {
        shipped: [{ id: "s1", title: "Theorem 1" }],
        yourReview: [{ id: "y1", title: "Figure 2" }],
        queued: [{ id: "q1", title: "Appendix" }],
        pruned: [{ id: "p1", title: "Old draft" }],
      },
    },
    100,
  )
  assert.ok(rm)
  assert.equal(rm.room.sha, "fbbfc27")
  assert.equal(rm.counts.shipped, 1)
  assert.equal(rm.counts.your_review, 1)
  assert.equal(rm.counts.queued, 1)
  assert.equal(rm.counts.pruned, 1)
})

test("normalizeSystemBoundary & normalizeRoomBoundary match todos/boundary.ts GlobalBoundarySnapshot & RoomBoundarySnapshot", () => {
  const sys = normalizeSystemBoundary({
    version: 1,
    at: NOW,
    lanes: {
      your_move: [
        {
          id: "todo:austria",
          todoId: "austria",
          kind: "todo",
          lane: "your_move",
          title: "Austrian citizenship",
          roomId: 300,
          roomTitle: "Austria",
          ownerId: 301,
          ownerLabel: "Birth Cert",
          gate: { text: "Ready to place order?", choices: ["Ready now", "After trip"], detail: "Needs passport scan" },
          actions: ["gate_answer", "pin", "quiet", "wont_do", "open", "zoom_room"],
          updatedAt: NOW - 600_000,
        },
      ],
      in_motion: [
        {
          id: "room:100",
          kind: "room_motion",
          lane: "in_motion",
          title: "Codemode",
          roomId: 100,
          roomTitle: "Codemode",
          motion: { state: "running", label: "2 workers building figures", at: NOW - 120_000, live: true, activeTurns: 1, activeWorkers: 2 },
          actions: ["open", "zoom_room"],
          updatedAt: NOW - 120_000,
        },
      ],
      ready_for_review: [
        {
          id: "deliverable:401",
          kind: "deliverable",
          lane: "ready_for_review",
          title: "codemode-theory-paper.pdf",
          roomId: 100,
          roomTitle: "Codemode",
          review: { kind: "artifact", summary: "v2 compiled PDF ready", at: NOW - 300_000, artifactId: 401, path: "~/Artifacts/Codemode/paper.pdf", commit: "fbbfc27" },
          actions: ["dismiss_review", "open", "zoom_room"],
          updatedAt: NOW - 300_000,
        },
      ],
      interior: [],
    },
    rooms: [
      {
        roomId: 100,
        title: "Codemode",
        toposHash: "#topos/room/100",
        inMotion: 1,
        yourReview: 1,
        queued: 3,
        shipped: 5,
        pruned: 2,
        activeTurns: 1,
        activeWorkers: 2,
        lastAt: NOW - 120_000,
      },
    ],
  })
  assert.ok(sys)
  assert.equal(sys.rooms[0].id, 100)
  assert.equal(sys.rooms[0].activeCount, 5)
  assert.equal(sys.lanes.your_move[0].gate?.question, "Ready to place order?")
  assert.equal(sys.lanes.your_move[0].ownerTitle, "Birth Cert")
  assert.equal(sys.lanes.in_motion[0].inMotion, true)
  assert.equal(sys.lanes.in_motion[0].roomSummary?.shipped, 5)
  assert.equal(sys.lanes.ready_for_review[0].artifactId, 401)
  assert.equal(sys.lanes.ready_for_review[0].reviewPath, "~/Artifacts/Codemode/paper.pdf")
  assert.equal(sys.lanes.ready_for_review[0].commit?.hash, "fbbfc27")

  const rm = normalizeRoomBoundary(
    {
      version: 1,
      at: NOW,
      room: {
        id: 100,
        title: "Codemode",
        ancestors: [{ id: 10, title: "Research" }],
        memberCount: 7,
        activeTurns: 1,
        activeWorkers: 2,
        toposHash: "#topos/room/100",
      },
      lanes: { shipped: [], your_review: [], queued: [], pruned: [] },
    },
    100,
  )
  assert.ok(rm)
  assert.equal(rm.room.ancestors.length, 1)
  assert.equal(rm.room.ancestors[0].title, "Research")
  assert.equal(rm.room.memberCount, 7)
  assert.equal(rm.room.activeWorkers, 2)
})

test("Todos distinguishes saved from dispatched and never repeats ambiguous writes through chat", async () => {
  const { quickAddBoundaryItem, answerBoundaryGate, triageBoundaryCard } = await import("./todos-boundary.ts")
  const before = globalThis.fetch
  let chats = 0
  const chat = async () => { chats++; return new Response(null, { status: 204 }) }
  const add = () => quickAddBoundaryItem({ text: "hello", target: { roomId: 7 } }, chat)
  const card = { id: "todo:t", todoId: "t" } as import("./todos-boundary.ts").BoundaryCard
  const respond = (fn: () => Promise<Response>) => { globalThis.fetch = fn as typeof fetch }
  try {
    respond(async () => Response.json({ ok: true, dispatched: false }))
    for (const ack of [await add(), await answerBoundaryGate(card, "Yes", chat), await triageBoundaryCard(card, "start", chat)]) {
      assert.equal(ack.ok, true)
      assert.equal(ack.dispatched, false)
    }
    respond(async () => Response.json({ ok: true, dispatched: true }))
    assert.equal((await add()).dispatched, true)
    respond(async () => { throw Error("ack lost") })
    assert.equal((await add()).uncertain, true)
    assert.equal((await answerBoundaryGate(card, "Yes", chat)).ok, false)
    assert.equal((await triageBoundaryCard(card, "start", chat)).ok, false)
    respond(async () => new Response("unexpected HTML", { status: 200 }))
    assert.equal((await add()).uncertain, true)
    respond(async () => new Response(null, { status: 503 }))
    assert.equal((await add()).ok, false)
    assert.equal(chats, 0)
    respond(async () => new Response(null, { status: 404 }))
    assert.equal((await add()).via, "chat")
    assert.equal(chats, 1)
    assert.equal((await answerBoundaryGate(card, "Yes", async () => { throw Error("lost") })).ok, false)
    assert.equal((await triageBoundaryCard(card, "start", async () => undefined)).ok, false)
  } finally { globalThis.fetch = before }
})

test("BoundaryCardView & gate receipt presentation stay truthful on saved+dispatch-failed, ambiguous transport, and unconfirmed persisted pending", async () => {
  const {
    answerBoundaryGate,
    gateLocalStateFromAck,
    normalizeSystemBoundary,
    resolveGatePendingView,
  } = await import("./todos-boundary.ts")
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { BoundaryCardView } = await import("../components/todos/BoundaryCardView.tsx")

  const card = {
    id: "todo:g1",
    todoId: "g1",
    kind: "gate" as const,
    lane: "your_move" as const,
    title: "Gate test",
    gate: { question: "Approve?", choices: ["Approve", "Defer"] },
  }
  const before = globalThis.fetch
  const respond = (fn: () => Promise<Response>) => { globalThis.fetch = fn as typeof fetch }

  try {
    // 1. Saved + dispatch throw/failed: HTTP 200 { ok: true, dispatched: false } -> NEVER "Sent:", NO spinner.
    respond(async () => Response.json({ ok: true, changed: true, dispatched: false }))
    const savedAck = await answerBoundaryGate(card, "Approve")
    const savedLocal = gateLocalStateFromAck("Approve", savedAck)
    assert.deepEqual(savedLocal, { status: "saved_unconfirmed", choice: "Approve" })
    const savedView = resolveGatePendingView(savedLocal)
    assert.equal(savedView?.state, "saved_unconfirmed")
    assert.equal(savedView?.spinning, false)
    assert.ok(savedView?.label.includes("Saved: Approve"))
    assert.ok(savedView?.label.includes("delivery unconfirmed"))
    assert.ok(!savedView?.label.startsWith("Sent:"))
    // Persisted pending without delivery receipt after reload stays "Saved ... delivery unconfirmed".
    const reloadedView = resolveGatePendingView(savedLocal, { text: "Approve", at: NOW })
    assert.equal(reloadedView?.state, "saved_unconfirmed")
    assert.ok(!reloadedView?.label.startsWith("Sent:"))

    // 2. Ambiguous transport (lost response / network throw): NEVER "Sent:", NO spinner, prompts check before retry.
    respond(async () => { throw Error("connection reset after write") })
    const ambigAck = await answerBoundaryGate(card, "Approve")
    const ambigLocal = gateLocalStateFromAck("Approve", ambigAck)
    assert.deepEqual(ambigLocal, { status: "uncertain", choice: "Approve" })
    const ambigView = resolveGatePendingView(ambigLocal)
    assert.equal(ambigView?.state, "uncertain")
    assert.equal(ambigView?.spinning, false)
    assert.ok(ambigView?.label.includes("Unconfirmed: Approve"))
    assert.ok(!ambigView?.label.startsWith("Sent:"))
    // If reload later finds the write was saved without dispatch receipt, settles to saved_unconfirmed (still not Sent).
    const ambigReloaded = resolveGatePendingView(ambigLocal, { text: "Approve", at: NOW })
    assert.equal(ambigReloaded?.state, "saved_unconfirmed")

    // 3. Hard 400 rejection clears local state back to choice buttons.
    respond(async () => new Response(null, { status: 400 }))
    const rejAck = await answerBoundaryGate(card, "Approve")
    assert.equal(gateLocalStateFromAck("Approve", rejAck), null)

    // 4. Confirmed dispatch or canonical durable receipt renders "Sent: Approve" without fake spinner.
    respond(async () => Response.json({ ok: true, dispatched: true }))
    const okAck = await answerBoundaryGate(card, "Approve")
    const okLocal = gateLocalStateFromAck("Approve", okAck)
    assert.deepEqual(okLocal, { status: "dispatched", choice: "Approve" })
    const okView = resolveGatePendingView(okLocal, { text: "Approve", at: NOW })
    assert.equal(okView?.state, "dispatched")
    assert.equal(okView?.label, "Sent: Approve")
    assert.equal(okView?.spinning, false)

    // 5. Normalization preserves optional durable receipt fields from server payload.
    const norm = normalizeSystemBoundary({
      version: 1,
      at: NOW,
      lanes: {
        your_move: [
          {
            id: "todo:r1",
            todoId: "r1",
            kind: "todo",
            lane: "your_move",
            title: "Receipt test",
            gate: {
              text: "Proceed?",
              choices: ["Approve", "No"],
              pending: { text: "Approve", at: NOW, dispatched: false, status: "saved" },
            },
            updatedAt: NOW,
          },
          {
            id: "todo:r2",
            todoId: "r2",
            kind: "todo",
            lane: "your_move",
            title: "Confirmed receipt test",
            gate: {
              text: "Proceed?",
              choices: ["Approve", "No"],
              pending: { text: "Approve", at: NOW, dispatched: true, status: "delivered", deliveredAt: NOW },
            },
            updatedAt: NOW,
          },
        ],
        in_motion: [],
        ready_for_review: [],
        interior: [],
      },
      rooms: [],
    })
    assert.ok(norm)
    const unconfirmedCard = norm.lanes.your_move[0]
    const confirmedCard = norm.lanes.your_move[1]
    assert.equal(unconfirmedCard.gate?.pending?.dispatched, false)
    assert.equal(confirmedCard.gate?.pending?.deliveredAt, NOW)

    // 6. Rendered BoundaryCardView HTML: unconfirmed persisted pending never renders "Sent:" or animate-spin.
    const noopGate = async () => ({ ok: true })
    const noopTriage = async () => true
    const htmlUnconfirmed = renderToStaticMarkup(
      createElement(BoundaryCardView, { card: unconfirmedCard, mode: "system", onGateChoice: noopGate, onTriage: noopTriage }),
    )
    assert.ok(htmlUnconfirmed.includes('data-kb-gate-state="saved_unconfirmed"'))
    assert.ok(htmlUnconfirmed.includes("Saved: Approve — delivery unconfirmed"))
    assert.ok(!htmlUnconfirmed.includes("Sent:"))
    assert.ok(!htmlUnconfirmed.includes("animate-spin"))

    const htmlLegacyPending = renderToStaticMarkup(
      createElement(BoundaryCardView, {
        card: { ...card, gate: { question: "Approve?", choices: ["Approve", "Defer"], pending: { text: "Approve", at: NOW } } },
        mode: "system",
        onGateChoice: noopGate,
        onTriage: noopTriage,
      }),
    )
    assert.ok(htmlLegacyPending.includes('data-kb-gate-state="saved_unconfirmed"'))
    assert.ok(!htmlLegacyPending.includes("Sent:"))
    assert.ok(!htmlLegacyPending.includes("animate-spin"))

    const htmlConfirmed = renderToStaticMarkup(
      createElement(BoundaryCardView, { card: confirmedCard, mode: "system", onGateChoice: noopGate, onTriage: noopTriage }),
    )
    assert.ok(htmlConfirmed.includes('data-kb-gate-state="dispatched"'))
    assert.ok(htmlConfirmed.includes("Sent: Approve"))
    assert.ok(!htmlConfirmed.includes("animate-spin"))
  } finally { globalThis.fetch = before }
})
