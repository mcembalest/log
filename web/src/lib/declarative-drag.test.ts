import test from "node:test"
import assert from "node:assert/strict"
import {
  computeBetweenWeights,
  d,
  solveInverseRender,
  type Point,
  type SpeculativeCandidate,
} from "./declarative-drag.ts"
import { LOG_LAYOUT_IR, evalExact, evalSmoothDual } from "./layout-calc.ts"

const startCtx = (x: number, y: number, ox = x, oy = y) => ({
  pointer: { x, y },
  originAnchor: { x: ox, y: oy },
  grabOffset: { x: x - ox, y: y - oy },
})

test("d.closest picks nearest speculatively rendered anchor with stickiness hysteresis", () => {
  const candidates: SpeculativeCandidate<string>[] = [
    { id: "a", state: "A", anchor: { x: 0, y: 0 }, label: "Lane A" },
    { id: "b", state: "B", anchor: { x: 100, y: 0 }, label: "Lane B" },
    { id: "c", state: "C", anchor: { x: 200, y: 0 }, label: "Lane C" },
  ]
  const compiled = d.closest(candidates, { stickyPx: 12, initialId: "a" }).compile(startCtx(0, 0))

  // At x=52, distance to A is 52, distance to B is 48 -> difference 4 <= 12 stickyPx -> stays on A
  const f1 = compiled.evaluate({ x: 52, y: 0 })
  assert.equal(f1.dropState, "A")
  assert.equal(f1.activeId, "a")

  // At x=60, distance to A is 60, distance to B is 40 -> difference 20 > 12 -> switches cleanly to B
  const f2 = compiled.evaluate({ x: 60, y: 0 })
  assert.equal(f2.dropState, "B")
  assert.equal(f2.activeId, "b")
})

test("withFloating computes pointer offset while siblings preview nearest state, and whenFar falls back cleanly", () => {
  const candidates: SpeculativeCandidate<string>[] = [
    { id: "origin", state: "ORIGIN", anchor: { x: 10, y: 10 } },
    { id: "done", state: "DONE", anchor: { x: 110, y: 10 } },
  ]
  const spec = d
    .closest(candidates, { stickyPx: 0 })
    .withFloating()
    .whenFar(d.fixed("ORIGIN", { id: "cancel", label: "Cancel" }), { gap: 80 })
  const compiled = spec.compile(startCtx(15, 15, 10, 10))

  // Near 'done' anchor: floats with pointer AND previews DONE
  const near = compiled.evaluate({ x: 112, y: 18 })
  assert.equal(near.dropState, "DONE")
  assert.equal(near.isFar, false)
  assert.deepEqual(near.floatingOffset, { x: 97, y: 3 })

  // Far away (y=200 -> distance > 80): falls back to ORIGIN while preserving floating offset
  const far = compiled.evaluate({ x: 112, y: 200 })
  assert.equal(far.dropState, "ORIGIN")
  assert.equal(far.isFar, true)
  assert.deepEqual(far.floatingOffset, { x: 97, y: 185 })
})

test("d.dropTarget composes cleanly inside d.closest with zero distance inside rect", () => {
  const laneA: SpeculativeCandidate<string> = { id: "a", state: "A", anchor: { x: 50, y: 50 } }
  const trash = d.dropTarget({
    id: "trash",
    state: "DELETED",
    rect: { x: 200, y: 0, width: 100, height: 100 },
    label: "Archive",
    actionLabel: "Park item",
  })
  const compiled = d.closest([laneA, trash], { stickyPx: 0 }).compile(startCtx(50, 50))
  const inside = compiled.evaluate({ x: 240, y: 40 })
  assert.equal(inside.dropState, "DELETED")
  assert.equal(inside.distance, 0)
  assert.equal(inside.actionLabel, "Park item")
})

test("d.between computes exact segment and 2D barycentric interpolation weights", () => {
  const wSeg = computeBetweenWeights(
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    { x: 25, y: 10 },
  )
  assert.ok(Math.abs(wSeg[0] - 0.75) < 1e-6)
  assert.ok(Math.abs(wSeg[1] - 0.25) < 1e-6)

  // Triangle centroid -> (1/3, 1/3, 1/3)
  const tri: Point[] = [
    { x: 0, y: 0 },
    { x: 90, y: 0 },
    { x: 0, y: 90 },
  ]
  const wTri = computeBetweenWeights(tri, { x: 30, y: 30 })
  assert.ok(Math.abs(wTri[0] - 1 / 3) < 1e-5)
  assert.ok(Math.abs(wTri[1] - 1 / 3) < 1e-5)
  assert.ok(Math.abs(wTri[2] - 1 / 3) < 1e-5)

  const betweenSpec = d.between(
    [
      { id: "narrow", state: 0.4, anchor: { x: 40, y: 0 } },
      { id: "wide", state: 0.7, anchor: { x: 70, y: 0 } },
    ],
    {
      interpolate: (ws) => ws.reduce((acc, w) => acc + w.state * w.weight, 0),
    },
  )
  const compiled = betweenSpec.compile(startCtx(40, 0))
  const mid = compiled.evaluate({ x: 55, y: 0 })
  assert.ok(Math.abs(mid.previewState - 0.55) < 1e-6)
})

test("d.vary inverts LOG_LAYOUT_IR using exact dual-number gradients (evalSmoothDual)", () => {
  const baseEnv = { W: 1440, H: 900, scale: 1, maxLanes: 4, minLaneW: 240, laneGap: 12, maxBoardW: 1440, maxChatW: 1120, railW: 76 }
  // Handle is the right edge of the centered chat column in viewport coordinates:
  // chatRightX(railW, maxChatW) = railW + contentW/2 + chatInnerW/2
  const chatRightX = (maxChatW: number) => {
    const ev = evalExact(LOG_LAYOUT_IR, { ...baseEnv, maxChatW })
    return ev.railW + ev.contentW * 0.5 + ev.chatInnerW * 0.5
  }

  const varySpec = d.vary({
    initial: { maxChatW: 1120 },
    bounds: { maxChatW: [640, 1600] },
    step: { maxChatW: 40 },
    anchor: (p) => ({ x: chatRightX(p.maxChatW), y: 100 }),
    grad: (p) => {
      const dual = evalSmoothDual(LOG_LAYOUT_IR, { ...baseEnv, maxChatW: p.maxChatW }, "maxChatW", 2)
      return { maxChatW: { x: dual.railW[1] + 0.5 * dual.contentW[1] + 0.5 * dual.chatInnerW[1], y: 0 } }
    },
    toState: (p) => p.maxChatW,
  })

  const startX = chatRightX(1120)
  const compiled = varySpec.compile(startCtx(startX, 100))
  const targetX = chatRightX(880)
  const frame = compiled.evaluate({ x: targetX, y: 100 })
  assert.equal(frame.dropState, 880)
  assert.ok((frame.residual ?? 99) < 1, `expected residual < 1px, got ${frame.residual}`)
})

test("d.vary also inverts arbitrary nonlinear render functions derivative-free and respects constraints", () => {
  const solved = solveInverseRender(
    {
      initial: { r: 20 },
      bounds: { r: [0, 100] },
      anchor: (p) => ({ x: p.r * 2 + 10, y: 0 }),
      toState: (p) => p.r,
      constraint: (p) => p.r <= 60,
    },
    { r: 20 },
    { x: 180, y: 0 }, // unconstrained optimum r=85, constrained optimum r=60
  )
  assert.ok(solved.params.r <= 60 + 1e-6)
  assert.ok(solved.params.r >= 59.5, `expected r near constraint boundary 60, got ${solved.params.r}`)
})
