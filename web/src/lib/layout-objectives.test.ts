import test from "node:test"
import assert from "node:assert/strict"
import {
  CANONICAL_DEVICES,
  DEFAULT_OBJECTIVE_SPEC,
  OBJECTIVE_RECIPES,
  devicesFromEvidence,
  evalObjectiveDual,
  evalObjectiveLoss,
  evolveVisualConfigs,
  paramsFromIdentity,
  runGradientFlow,
  type ObjectiveSpec,
} from "./layout-objectives.ts"
import { DEFAULT_VISUAL_IDENTITY } from "./visual-tokens.ts"

test("evalObjectiveDual matches central finite differences across continuous geometry params", () => {
  const p = {
    minLaneW: 256,
    laneGap: 12,
    maxBoardW: 1360,
    maxChatW: 1200,
    railW: 80,
    scale: 1.0,
  }
  const eps = 1e-3
  for (const key of ["minLaneW", "laneGap", "maxBoardW", "maxChatW", "railW", "scale"] as const) {
    const dual = evalObjectiveDual(p, DEFAULT_OBJECTIVE_SPEC, CANONICAL_DEVICES, key, 6).dual
    const fPlus = evalObjectiveLoss({ ...p, [key]: p[key] + eps }, DEFAULT_OBJECTIVE_SPEC, CANONICAL_DEVICES, 6).total
    const fMinus = evalObjectiveLoss({ ...p, [key]: p[key] - eps }, DEFAULT_OBJECTIVE_SPEC, CANONICAL_DEVICES, 6).total
    const fd = (fPlus - fMinus) / (2 * eps)
    const err = Math.abs(dual[1] - fd)
    assert.ok(err < 1e-3 + 1e-3 * Math.abs(fd), `gradient mismatch for ${key}: dual=${dual[1]} vs fd=${fd}`)
  }
})

test("runGradientFlow monotonically reduces loss and produces interval-proven safe geometry", () => {
  const perturbed = {
    ...DEFAULT_VISUAL_IDENTITY,
    scale: 1.1,
    geometry: {
      minLaneW: 312,
      laneGap: 24,
      maxBoardW: 960,
      maxChatW: 1920,
      railW: 120,
    },
  }
  const res = runGradientFlow(perturbed, DEFAULT_OBJECTIVE_SPEC, { steps: 26 })
  assert.ok(res.trajectory.length === 27)
  assert.ok(res.afterLoss < res.beforeLoss, `expected afterLoss (${res.afterLoss}) < beforeLoss (${res.beforeLoss})`)
  assert.equal(res.proof.safe, true, `expected interval-proven safe geometry, witness=${JSON.stringify(res.proof.witness)}`)
})

test("custom live-added objective steers gradient flow toward user-specified target", () => {
  const customSpec: ObjectiveSpec = {
    ...DEFAULT_OBJECTIVE_SPEC,
    weights: {
      readingComfort: 0.4,
      boardThroughput: 0.3,
      mobileErgonomics: 0.6,
      overflowSafety: 1.5,
      informationDensity: 0.2,
    },
    customTargets: [
      {
        id: "target-chat-880",
        label: "Chat 880px on 1440",
        metric: "chatInnerW",
        viewportW: 1440,
        targetValue: 880,
        weight: 2.5,
      },
    ],
  }
  const start = {
    ...DEFAULT_VISUAL_IDENTITY,
    geometry: { ...DEFAULT_VISUAL_IDENTITY.geometry, maxChatW: 1600 },
  }
  const res = runGradientFlow(start, customSpec, { steps: 32, optimizeScale: false })
  assert.equal(res.proof.safe, true)
  assert.ok(
    res.finalIdentity.geometry.maxChatW < 1120,
    `expected maxChatW to move strongly toward 880, got ${res.finalIdentity.geometry.maxChatW}`,
  )
})

test("devicesFromEvidence builds normalized weighted distribution from /api/config/evidence quantiles", () => {
  const fallback = devicesFromEvidence(null)
  assert.equal(fallback.fromEvidence, false)
  assert.equal(fallback.devices.length, 3)

  const live = devicesFromEvidence({
    viewport: {
      samples: 18,
      classes: { mobile: 6, tablet: 2, desktop: 10 },
      widths: { min: 390, p10: 390, p50: 1440, p90: 2560, max: 2560 },
      heights: { min: 844, p10: 844, p50: 900, p90: 1440, max: 1440 },
    },
  })
  assert.equal(live.fromEvidence, true)
  assert.equal(live.samples, 18)
  const wSum = live.devices.reduce((s, d) => s + d.weight, 0)
  assert.ok(Math.abs(wSum - 1) < 1e-6, `weights should sum to 1, got ${wSum}`)
})

test("evolveVisualConfigs produces multiple distinct interval-proven variants across recipes", () => {
  const commandRecipe = OBJECTIVE_RECIPES.find((r) => r.id === "command")!
  const variants = evolveVisualConfigs(DEFAULT_VISUAL_IDENTITY, commandRecipe.spec, { topK: 4 })
  assert.ok(variants.length >= 3, `expected >=3 distinct evolved variants, got ${variants.length}`)
  for (const v of variants) {
    assert.equal(v.proof.safe, true, `variant ${v.id} must be interval-proven safe`)
    assert.ok(Number.isFinite(v.loss))
  }
  // Sorted best-first
  for (let i = 1; i < variants.length; i++) {
    assert.ok(variants[i - 1].loss <= variants[i].loss + 1e-9)
  }
  // Verify paramsFromIdentity round-trip
  const p0 = paramsFromIdentity(variants[0].identity)
  assert.equal(p0.railW, variants[0].identity.geometry.railW)
})
