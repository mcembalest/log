import test from "node:test"
import assert from "node:assert/strict"
import { buildKanbanDragSpec, resolveLaneTransition } from "./kanban-drag.ts"
import type { BoundaryCard } from "../../lib/todos-boundary.ts"

const makeCard = (overrides: Partial<BoundaryCard> = {}): BoundaryCard => ({
  id: "todo-1",
  todoId: "todo-1",
  kind: "todo",
  lane: "your_move",
  title: "Ship D2 Kanban dragging",
  badges: [],
  ...overrides,
})

test("resolveLaneTransition maps semantic lane drops to canonical triage actions and respects allowedActions", () => {
  const card = makeCard({ lane: "your_move", allowedActions: ["start", "done", "quiet"] })
  assert.equal(resolveLaneTransition(card, "system", "your_move")?.action, null)
  assert.equal(resolveLaneTransition(card, "system", "in_motion")?.action, "start")
  assert.equal(resolveLaneTransition(card, "system", "ready_for_review")?.action, "done")
  assert.equal(resolveLaneTransition(card, "system", "interior")?.action, "quiet")

  const restricted = makeCard({ lane: "your_move", allowedActions: ["done"] })
  assert.equal(resolveLaneTransition(restricted, "system", "in_motion"), null)
  assert.equal(resolveLaneTransition(restricted, "system", "ready_for_review")?.action, "done")

  const roomCard = makeCard({ lane: "queued", allowedActions: ["done", "wont_do", "pin"] })
  assert.equal(resolveLaneTransition(roomCard, "room", "shipped")?.action, "done")
  assert.equal(resolveLaneTransition(roomCard, "room", "pruned")?.action, "wont_do")
  assert.equal(resolveLaneTransition(roomCard, "room", "your_review")?.action, "pin")
})

test("buildKanbanDragSpec compiles d.closest().withFloating().whenFar() across lane rects", () => {
  const card = makeCard({ lane: "your_move", allowedActions: ["start", "done", "quiet"] })
  const spec = buildKanbanDragSpec({
    card,
    mode: "system",
    visibleLanes: [
      { id: "your_move", label: "Your Move" },
      { id: "in_motion", label: "In Motion" },
      { id: "ready_for_review", label: "Ready for Review" },
    ],
    laneRects: {
      your_move: { x: 0, y: 0, width: 300, height: 500 },
      in_motion: { x: 320, y: 0, width: 300, height: 500 },
      ready_for_review: { x: 640, y: 0, width: 300, height: 500 },
    },
    farGapPx: 100,
  })
  assert.ok(spec)

  const compiled = spec.compile({
    pointer: { x: 100, y: 100 },
    originAnchor: { x: 100, y: 100 },
    grabOffset: { x: 0, y: 0 },
  })

  // Hovering over In Motion -> previews start & dispatch + floats under pointer
  const overMotion = compiled.evaluate({ x: 450, y: 150 })
  assert.equal(overMotion.dropState.targetLane, "in_motion")
  assert.equal(overMotion.dropState.action, "start")
  assert.equal(overMotion.isFar, false)
  assert.deepEqual(overMotion.floatingOffset, { x: 350, y: 50 })

  // Dragging far below board (>100px gap) -> cancels safely back to origin with action: null
  const farAway = compiled.evaluate({ x: 450, y: 720 })
  assert.equal(farAway.isFar, true)
  assert.equal(farAway.dropState.action, null)
  assert.equal(farAway.dropState.targetLane, "your_move")
})
