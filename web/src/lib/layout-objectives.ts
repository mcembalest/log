// Composable Differentiable Objective Engine + Evolutionary/Gradient Search over LOG_LAYOUT_IR.
// Implements Max's Calculus of Interfaces (UI = f(config)): every objective term maps smooth
// forward-mode dual outputs from `evalSmoothDual(LOG_LAYOUT_IR, ...)` to a differentiable scalar
// loss [L, dL/dp]. Supports live-weighted objective composition, custom on-the-fly target terms,
// real viewport telemetry from GET /api/config/evidence, animated gradient flow, and hybrid
// evolutionary + gradient (memetic) search across discrete + continuous visual config space.
import {
  LOG_LAYOUT_IR,
  evalSmoothDual,
  type Dual,
  type Env,
  type Interval,
  type LogLayoutOutput,
} from "./layout-calc.ts"
import { proveVisualGeometry, type GeometryProofSummary } from "./geometry-proof.ts"
import {
  VISUAL_GEOMETRY_BOUNDS,
  densityDefaultComposerPad,
  densityDefaultLaneGap,
  type VisualDensity,
  type VisualGeometry,
  type VisualIdentity,
  type VisualLayout,
} from "./visual-tokens.ts"

// ---- Dual Number Algebra ----

export const dualConst = (v: number): Dual => [v, 0]
export const dualAdd = (a: Dual, b: Dual): Dual => [a[0] + b[0], a[1] + b[1]]
export const dualSub = (a: Dual, b: Dual): Dual => [a[0] - b[0], a[1] - b[1]]
export const dualSubConst = (a: Dual, c: number): Dual => [a[0] - c, a[1]]
export const dualScale = (k: number, a: Dual): Dual => [k * a[0], k * a[1]]
export const dualSq = (a: Dual): Dual => [a[0] * a[0], 2 * a[0] * a[1]]
export const dualDivConst = (a: Dual, c: number): Dual => [a[0] / c, a[1] / c]

/** Smooth quadratic hinge penalty: `(max(0, margin - x))^2` with exact derivative. */
export const dualHingeBelow = (x: Dual, margin: number): Dual => {
  const deficit = margin - x[0]
  if (deficit <= 0) return [0, 0]
  return [deficit * deficit, -2 * deficit * x[1]]
}

/** Smooth quadratic hinge penalty: `(max(0, x - ceiling))^2` with exact derivative. */
export const dualHingeAbove = (x: Dual, ceiling: number): Dual => {
  const excess = x[0] - ceiling
  if (excess <= 0) return [0, 0]
  return [excess * excess, 2 * excess * x[1]]
}

/** Smooth quadratic band penalty: 0 inside `[lo, hi]`, quadratic outside. */
export const dualBand = (x: Dual, lo: number, hi: number): Dual =>
  dualAdd(dualHingeBelow(x, lo), dualHingeAbove(x, hi))

/** Normalized squared error: `((x - target) / scale)^2` with scalar target. */
export const dualTarget = (x: Dual, target: number, normScale: number): Dual =>
  dualSq(dualDivConst(dualSubConst(x, target), Math.max(1e-3, normScale)))

/** Normalized squared error: `((x - target) / scale)^2` with differentiable Dual target. */
export const dualTargetDual = (x: Dual, target: Dual, normScale: number): Dual =>
  dualSq(dualDivConst(dualSub(x, target), Math.max(1e-3, normScale)))

// ---- Weighted Viewport Distribution (Canonical or Live /api/config/evidence) ----

export type WeightedDevice = {
  readonly id: string
  readonly label: string
  readonly W: number
  readonly H: number
  readonly weight: number
  readonly kind: "mobile" | "tablet" | "desktop"
}

export const CANONICAL_DEVICES: readonly WeightedDevice[] = [
  { id: "phone", label: "Phone 390", W: 390, H: 844, weight: 0.28, kind: "mobile" },
  { id: "laptop", label: "Laptop 1440", W: 1440, H: 900, weight: 0.44, kind: "desktop" },
  { id: "studio", label: "Studio 2560", W: 2560, H: 1440, weight: 0.28, kind: "desktop" },
]

export type ConfigEvidenceLite = {
  readonly viewport?: {
    readonly samples?: number
    readonly classes?: { readonly mobile?: number; readonly tablet?: number; readonly desktop?: number }
    readonly widths?: { readonly min: number; readonly p10: number; readonly p50: number; readonly p90: number; readonly max: number } | null
    readonly heights?: { readonly min: number; readonly p10: number; readonly p50: number; readonly p90: number; readonly max: number } | null
  }
}

const classifyWidth = (w: number): "mobile" | "tablet" | "desktop" =>
  w < 640 ? "mobile" : w < 1024 ? "tablet" : "desktop"

/** Converts live `GET /api/config/evidence` viewport quantiles into a normalized weighted device distribution. */
export function devicesFromEvidence(evidence: ConfigEvidenceLite | null | undefined): {
  devices: readonly WeightedDevice[]
  fromEvidence: boolean
  samples: number
} {
  const vp = evidence?.viewport
  const samples = vp?.samples ?? 0
  if (!vp || samples < 2 || !vp.widths || !vp.heights) {
    return { devices: CANONICAL_DEVICES, fromEvidence: false, samples }
  }
  const w = vp.widths
  const h = vp.heights
  const raw: WeightedDevice[] = [
    { id: "ev-p10", label: `p10 ${Math.round(w.p10)}`, W: Math.max(360, Math.round(w.p10)), H: Math.max(480, Math.round(h.p10)), weight: 0.25, kind: classifyWidth(w.p10) },
    { id: "ev-p50", label: `p50 ${Math.round(w.p50)}`, W: Math.max(360, Math.round(w.p50)), H: Math.max(480, Math.round(h.p50)), weight: 0.5, kind: classifyWidth(w.p50) },
    { id: "ev-p90", label: `p90 ${Math.round(w.p90)}`, W: Math.max(360, Math.round(w.p90)), H: Math.max(480, Math.round(h.p90)), weight: 0.25, kind: classifyWidth(w.p90) },
  ]
  // Deduplicate identical widths (e.g. if all samples come from one laptop) and preserve mobile safety anchor
  const merged: WeightedDevice[] = []
  for (const d of raw) {
    const existing = merged.find((m) => Math.abs(m.W - d.W) < 40 && Math.abs(m.H - d.H) < 40)
    if (existing) {
      merged[merged.indexOf(existing)] = { ...existing, weight: existing.weight + d.weight }
    } else {
      merged.push(d)
    }
  }
  if (!merged.some((d) => d.W <= 440)) {
    // Keep a small mobile floor anchor so phone ergonomics stays guarded
    const mobileShare = Math.min(0.25, Math.max(0.12, (vp.classes?.mobile ?? 0) / Math.max(1, samples)))
    const scaleExisting = 1 - mobileShare
    return {
      devices: [
        { id: "phone-guard", label: "Phone 390", W: 390, H: 844, weight: mobileShare, kind: "mobile" },
        ...merged.map((m) => ({ ...m, weight: m.weight * scaleExisting })),
      ],
      fromEvidence: true,
      samples,
    }
  }
  return { devices: merged, fromEvidence: true, samples }
}

// ---- Composable Differentiable Objective Algebra ----

export type FocusSurface = "balanced" | "chat" | "board" | "artifacts"

export type ObjectiveWeights = {
  readonly readingComfort: number
  readonly boardThroughput: number
  readonly mobileErgonomics: number
  readonly overflowSafety: number
  readonly informationDensity: number
}

export type CustomObjectiveMetric = "chatInnerW" | "laneWidth" | "railW" | "cols" | "boardInnerW" | "artifactDocW"

export type CustomObjectiveTarget = {
  readonly id: string
  readonly label: string
  readonly metric: CustomObjectiveMetric
  readonly viewportW: number
  readonly targetValue: number
  readonly weight: number
}

export type ObjectiveSpec = {
  readonly weights: ObjectiveWeights
  readonly focusSurface: FocusSurface
  readonly customTargets: readonly CustomObjectiveTarget[]
}

export type ObjectiveRecipe = {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly spec: ObjectiveSpec
}

export const DEFAULT_OBJECTIVE_SPEC: ObjectiveSpec = {
  weights: {
    readingComfort: 1.0,
    boardThroughput: 1.0,
    mobileErgonomics: 1.0,
    overflowSafety: 1.5,
    informationDensity: 0.6,
  },
  focusSurface: "balanced",
  customTargets: [],
}

export const OBJECTIVE_RECIPES: readonly ObjectiveRecipe[] = [
  {
    id: "balanced",
    label: "Balanced",
    summary: "Equal reading measure, board throughput, and phone ergonomics",
    spec: DEFAULT_OBJECTIVE_SPEC,
  },
  {
    id: "reading",
    label: "Deep Reading",
    summary: "Editorial chat measure (~860–1040px), calm whitespace, slim rail",
    spec: {
      weights: { readingComfort: 2.0, boardThroughput: 0.4, mobileErgonomics: 1.0, overflowSafety: 1.5, informationDensity: 0.25 },
      focusSurface: "chat",
      customTargets: [],
    },
  },
  {
    id: "command",
    label: "Command Board",
    summary: "Maximize 4-lane Kanban visibility & wide board ceiling on desktop",
    spec: {
      weights: { readingComfort: 0.5, boardThroughput: 2.0, mobileErgonomics: 0.8, overflowSafety: 1.6, informationDensity: 1.3 },
      focusSurface: "board",
      customTargets: [],
    },
  },
  {
    id: "mobile",
    label: "Phone First",
    summary: "Generous 390px readability, comfortable scale, zero-cramp safety",
    spec: {
      weights: { readingComfort: 1.2, boardThroughput: 0.6, mobileErgonomics: 2.0, overflowSafety: 2.0, informationDensity: 0.3 },
      focusSurface: "chat",
      customTargets: [],
    },
  },
  {
    id: "dense",
    label: "Editorial Dense",
    summary: "Tight gutters, compact rail, high information density per screen",
    spec: {
      weights: { readingComfort: 0.9, boardThroughput: 1.4, mobileErgonomics: 0.8, overflowSafety: 1.6, informationDensity: 2.0 },
      focusSurface: "board",
      customTargets: [],
    },
  },
  {
    id: "artifacts",
    label: "File focus",
    summary: "More space for the document and thread in Files",
    spec: {
      weights: { readingComfort: 1.2, boardThroughput: 0.7, mobileErgonomics: 0.9, overflowSafety: 1.5, informationDensity: 0.7 },
      focusSurface: "artifacts",
      customTargets: [],
    },
  },
]

export type ContinuousParamKey = "minLaneW" | "laneGap" | "maxBoardW" | "maxChatW" | "railW" | "scale"

export const CONTINUOUS_PARAM_KEYS: readonly ContinuousParamKey[] = [
  "minLaneW",
  "laneGap",
  "maxBoardW",
  "maxChatW",
  "railW",
  "scale",
]

export type ContinuousParamState = Record<ContinuousParamKey, number>

export function paramsFromIdentity(id: Pick<VisualIdentity, "scale" | "geometry">): ContinuousParamState {
  return {
    minLaneW: id.geometry.minLaneW,
    laneGap: id.geometry.laneGap,
    maxBoardW: id.geometry.maxBoardW,
    maxChatW: id.geometry.maxChatW,
    railW: id.geometry.railW,
    scale: id.scale,
  }
}

export function applyParamsToIdentity(
  base: VisualIdentity,
  p: ContinuousParamState,
  overrides?: Partial<Pick<VisualIdentity, "density" | "layout" | "radius" | "hairline">>,
): VisualIdentity {
  return {
    ...base,
    ...(overrides ?? {}),
    scale: p.scale,
    geometry: {
      minLaneW: p.minLaneW,
      laneGap: p.laneGap,
      maxBoardW: p.maxBoardW,
      maxChatW: p.maxChatW,
      railW: p.railW,
      composerPad: base.geometry.composerPad,
    },
  }
}

function paramBounds(scaleBounds: Interval = [0.9, 1.15]): Record<ContinuousParamKey, Interval> {
  return {
    minLaneW: [Math.max(160, VISUAL_GEOMETRY_BOUNDS.minLaneW[0]), Math.min(340, VISUAL_GEOMETRY_BOUNDS.minLaneW[1])],
    laneGap: [Math.max(4, VISUAL_GEOMETRY_BOUNDS.laneGap[0]), Math.min(28, VISUAL_GEOMETRY_BOUNDS.laneGap[1])],
    maxBoardW: [960, Math.min(2400, VISUAL_GEOMETRY_BOUNDS.maxBoardW[1])],
    maxChatW: [760, Math.min(2200, VISUAL_GEOMETRY_BOUNDS.maxChatW[1])],
    railW: [Math.max(56, VISUAL_GEOMETRY_BOUNDS.railW[0]), Math.min(120, VISUAL_GEOMETRY_BOUNDS.railW[1])],
    scale: scaleBounds,
  }
}

const PARAM_STEPS: Record<ContinuousParamKey, number> = {
  minLaneW: 8,
  laneGap: 2,
  maxBoardW: 40,
  maxChatW: 40,
  railW: 4,
  scale: 0.05,
}

const snapToStep = (v: number, step: number, [lo, hi]: Interval): number => {
  const snapped = Math.round(v / step) * step
  const clamped = Math.min(hi, Math.max(lo, snapped))
  return Math.round(clamped * 1000) / 1000
}

function makeEnv(p: ContinuousParamState, W: number, H: number): Env {
  return {
    W,
    H,
    scale: p.scale,
    maxLanes: 4,
    minLaneW: p.minLaneW,
    laneGap: p.laneGap,
    maxBoardW: p.maxBoardW,
    maxChatW: p.maxChatW,
    railW: p.railW,
  }
}

function metricNormScale(metric: CustomObjectiveMetric): number {
  switch (metric) {
    case "cols":
      return 1.0
    case "railW":
      return 24
    case "laneWidth":
      return 80
    case "chatInnerW":
    case "boardInnerW":
    case "artifactDocW":
      return 220
  }
}

export type ObjectiveBreakdown = {
  readonly total: number
  readonly terms: Readonly<Record<string, number>>
}

/**
 * Evaluates the composite differentiable objective `L(p)` and its exact partial derivative `∂L/∂(wrt)`
 * via `evalSmoothDual(LOG_LAYOUT_IR, ...)` across all weighted devices and custom targets.
 */
export function evalObjectiveDual(
  p: ContinuousParamState,
  spec: ObjectiveSpec,
  devices: readonly WeightedDevice[],
  wrt: ContinuousParamKey,
  tau = 4,
): { dual: Dual; terms: Record<string, number> } {
  const w = spec.weights
  const focus = spec.focusSurface
  const chatMul = focus === "chat" ? 1.7 : focus === "board" ? 0.7 : 1.0
  const boardMul = focus === "board" ? 1.75 : focus === "chat" ? 0.75 : 1.0
  const artMul = focus === "artifacts" ? 1.85 : 0.65

  let readingLoss: Dual = dualConst(0)
  let boardLoss: Dual = dualConst(0)
  let mobileLoss: Dual = dualConst(0)
  let safetyLoss: Dual = dualConst(0)
  let densityLoss: Dual = dualConst(0)
  let customLoss: Dual = dualConst(0)

  const paramDual = (key: ContinuousParamKey): Dual => [p[key], key === wrt ? 1 : 0]
  const dScaleParam = paramDual("scale")
  const dGapParam = paramDual("laneGap")
  const dRailParam = paramDual("railW")

  // Density preference maps [0..2] to tighter gap, slimmer rail, slightly crisper scale
  const densityLevel = Math.min(2, Math.max(0, w.informationDensity))
  const idealGap = 16 - 5 * densityLevel // 16px at 0 -> 11px at 1 -> 6px at 2
  const idealRail = 86 - 11 * densityLevel // 86px -> 75px -> 64px
  const idealScale = 1.06 - 0.06 * densityLevel // 1.06 -> 1.00 -> 0.94

  for (const dev of devices) {
    const out: Record<LogLayoutOutput, Dual> = evalSmoothDual(
      LOG_LAYOUT_IR,
      makeEnv(p, dev.W, dev.H),
      wrt,
      tau,
    )
    const dw = dev.weight

    if (dev.W >= 640) {
      // 1. Reading comfort: ideal chat reading measure (~960px on chat focus, ~1140px balanced, ~1240px board)
      const chatCap = dev.W - 120
      const baseChat = focus === "chat" ? 960 : focus === "board" ? 1240 : 1140
      const idealChatDual: Dual =
        baseChat * p.scale < chatCap ? dualScale(baseChat, dScaleParam) : dualConst(chatCap)
      const chatMeasure = dualTargetDual(out.chatInnerW, idealChatDual, 280)
      const chatBand = dualBand(out.chatInnerW, 680, Math.max(1100, dev.W - 80))
      const artDocTerm = dualScale(artMul, dualTarget(out.artifactDocW, Math.min(dev.W * 0.56, 780), 220))
      readingLoss = dualAdd(readingLoss, dualScale(dw * chatMul, dualAdd(chatMeasure, dualAdd(dualScale(0.0004, chatBand), dualScale(0.35, artDocTerm)))))

      // 2. Board throughput: maximize cols up to 4 on wide viewports + keep laneWidth near ~310 * scale
      const targetCols = dev.W >= 1800 ? 4 : dev.W >= 1200 ? 4 : dev.W >= 880 ? 3 : 2
      const colShortfall = dualHingeBelow(out.cols, targetCols)
      const targetLaneDual = dualScale(focus === "board" ? 300 : 320, dScaleParam)
      const laneFit = dualTargetDual(out.laneWidth, targetLaneDual, 95)
      const boardFill = dev.W >= 1600
        ? dualTarget(out.boardInnerW, Math.min(dev.W - 140, 1840), 420)
        : dualTarget(out.boardInnerW, Math.min(dev.W - 120, 1360), 340)
      boardLoss = dualAdd(
        boardLoss,
        dualScale(dw * boardMul, dualAdd(dualScale(2.4, colShortfall), dualAdd(laneFit, dualScale(0.45, boardFill)))),
      )
    } else {
      // 3. Mobile ergonomics: keep phone chatInnerW comfortable & readable, touch-friendly scale
      const phoneWidthDeficit = dualHingeBelow(out.chatInnerW, 330)
      const phoneScaleFit = dualTarget(dScaleParam, 1.0, 0.14)
      const phoneLaneSlack = dualHingeBelow(out.laneSlack, 16)
      mobileLoss = dualAdd(
        mobileLoss,
        dualScale(
          Math.max(dw, 0.25),
          dualAdd(dualScale(0.006, phoneWidthDeficit), dualAdd(phoneScaleFit, dualScale(0.004, phoneLaneSlack))),
        ),
      )
    }

    // 4. Zero-overflow barrier across every device
    const ov = dualHingeBelow(out.overflowSlack, 4)
    const vs = dualHingeBelow(out.verticalSlack, 16)
    const ls = dualHingeBelow(out.laneSlack, 4)
    const ms = dualHingeBelow(out.chatMeasureSlack, 24)
    const barrier = dualAdd(dualScale(0.02, ov), dualAdd(dualScale(0.01, vs), dualAdd(dualScale(0.02, ls), dualScale(0.01, ms))))
    safetyLoss = dualAdd(safetyLoss, dualScale(dw, barrier))
  }

  // Always check 360px worst-case narrow phone safety barrier so gradient flow never drifts unsafe
  const worst360 = evalSmoothDual(LOG_LAYOUT_IR, makeEnv(p, 360, 480), wrt, tau)
  const narrowBarrier = dualAdd(
    dualScale(0.06, dualHingeBelow(worst360.overflowSlack, 8)),
    dualAdd(
      dualScale(0.06, dualHingeBelow(worst360.laneSlack, 8)),
      dualScale(0.04, dualHingeBelow(worst360.chatInnerW, 280)),
    ),
  )
  safetyLoss = dualAdd(safetyLoss, narrowBarrier)

  // 5. Information density (rail, laneGap, scale)
  densityLoss = dualAdd(
    dualTarget(dGapParam, idealGap, 8),
    dualAdd(dualTarget(dRailParam, idealRail, 18), dualScale(0.8, dualTarget(dScaleParam, idealScale, 0.12))),
  )

  // 6. Live-added custom objective terms
  for (const ct of spec.customTargets) {
    if (ct.weight <= 0) continue
    const ctW = Math.min(2560, Math.max(360, ct.viewportW))
    const ctH = ctW < 640 ? 844 : ctW >= 2000 ? 1440 : 900
    const out = evalSmoothDual(LOG_LAYOUT_IR, makeEnv(p, ctW, ctH), wrt, tau)
    const term = dualTarget(out[ct.metric], ct.targetValue, metricNormScale(ct.metric))
    customLoss = dualAdd(customLoss, dualScale(ct.weight * 2.0, term))
  }

  const wReading = dualScale(w.readingComfort, readingLoss)
  const wBoard = dualScale(w.boardThroughput, boardLoss)
  const wMobile = dualScale(w.mobileErgonomics, mobileLoss)
  const wSafety = dualScale(w.overflowSafety, safetyLoss)
  const wDensity = dualScale(Math.max(0.2, w.informationDensity), densityLoss)

  const total = dualAdd(
    wReading,
    dualAdd(wBoard, dualAdd(wMobile, dualAdd(wSafety, dualAdd(wDensity, customLoss)))),
  )

  return {
    dual: total,
    terms: {
      reading: wReading[0],
      board: wBoard[0],
      mobile: wMobile[0],
      safety: wSafety[0],
      density: wDensity[0],
      ...(spec.customTargets.length > 0 ? { custom: customLoss[0] } : {}),
    },
  }
}

export function evalObjectiveLoss(
  p: ContinuousParamState,
  spec: ObjectiveSpec,
  devices: readonly WeightedDevice[] = CANONICAL_DEVICES,
  tau = 4,
): ObjectiveBreakdown {
  const res = evalObjectiveDual(p, spec, devices, "minLaneW", tau)
  return { total: res.dual[0], terms: res.terms }
}

// ---- Smooth Animated Gradient Flow (Adam-scaled dual-number descent) ----

export type FlowStepSnapshot = {
  readonly step: number
  readonly params: ContinuousParamState
  readonly loss: number
  readonly terms: Readonly<Record<string, number>>
  readonly gradNorm: number
}

export type GradientFlowResult = {
  readonly initial: ContinuousParamState
  readonly finalIdentity: VisualIdentity
  readonly finalParams: ContinuousParamState
  readonly beforeLoss: number
  readonly afterLoss: number
  readonly trajectory: readonly FlowStepSnapshot[]
  readonly proof: GeometryProofSummary
}

/**
 * Runs differentiable gradient flow over `(minLaneW, laneGap, maxBoardW, maxChatW, railW, scale)`
 * using exact forward-mode dual gradients (`evalSmoothDual`) with per-parameter Adam scaling.
 * Returns the full trajectory so the UI can animate live frame-by-frame morphing + Loss(t) sparkline.
 */
export function runGradientFlow(
  baseIdentity: VisualIdentity,
  spec: ObjectiveSpec,
  opts?: {
    devices?: readonly WeightedDevice[]
    steps?: number
    tau?: number
    optimizeScale?: boolean
  },
): GradientFlowResult {
  const devices = opts?.devices ?? CANONICAL_DEVICES
  const steps = Math.max(8, Math.min(80, opts?.steps ?? 28))
  const tau = opts?.tau ?? 5
  const optimizeScale = opts?.optimizeScale ?? true
  const bounds = paramBounds()
  const activeKeys: readonly ContinuousParamKey[] = optimizeScale
    ? CONTINUOUS_PARAM_KEYS
    : CONTINUOUS_PARAM_KEYS.filter((k) => k !== "scale")

  const initial = paramsFromIdentity(baseIdentity)
  let cur: ContinuousParamState = { ...initial }

  // Per-coordinate characteristic step sizes (normalized to each parameter's physical range)
  const stepScale: Record<ContinuousParamKey, number> = {
    minLaneW: 8,
    laneGap: 1.5,
    maxBoardW: 48,
    maxChatW: 48,
    railW: 4,
    scale: 0.018,
  }

  const m: Record<ContinuousParamKey, number> = { minLaneW: 0, laneGap: 0, maxBoardW: 0, maxChatW: 0, railW: 0, scale: 0 }
  const v: Record<ContinuousParamKey, number> = { minLaneW: 0, laneGap: 0, maxBoardW: 0, maxChatW: 0, railW: 0, scale: 0 }
  const beta1 = 0.78
  const beta2 = 0.92
  const eps = 1e-8

  const trajectory: FlowStepSnapshot[] = []
  const initEval = evalObjectiveLoss(cur, spec, devices, tau)
  trajectory.push({ step: 0, params: { ...cur }, loss: initEval.total, terms: initEval.terms, gradNorm: 0 })

  let bestParams: ContinuousParamState = { ...cur }
  let bestLoss = initEval.total

  for (let t = 1; t <= steps; t++) {
    const grads: Partial<Record<ContinuousParamKey, number>> = {}
    let curTerms: Record<string, number> = {}
    let gradSqSum = 0

    for (const k of activeKeys) {
      const ev = evalObjectiveDual(cur, spec, devices, k, tau)
      curTerms = ev.terms
      grads[k] = ev.dual[1]
      gradSqSum += ev.dual[1] * ev.dual[1]
    }

    const decay = 0.35 + 0.65 * Math.cos((Math.PI * 0.5 * (t - 1)) / steps)
    const next: ContinuousParamState = { ...cur }
    for (const k of activeKeys) {
      const g = grads[k] ?? 0
      m[k] = beta1 * m[k] + (1 - beta1) * g
      v[k] = beta2 * v[k] + (1 - beta2) * g * g
      const mHat = m[k] / (1 - Math.pow(beta1, t))
      const vHat = v[k] / (1 - Math.pow(beta2, t))
      const rawStep = (stepScale[k] * decay * mHat) / (Math.sqrt(vHat) + eps)
      const [lo, hi] = bounds[k]
      next[k] = Math.min(hi, Math.max(lo, cur[k] - rawStep))
    }

    cur = next
    const post = evalObjectiveLoss(cur, spec, devices, tau)
    if (post.total < bestLoss) {
      bestLoss = post.total
      bestParams = { ...cur }
    }
    trajectory.push({
      step: t,
      params: { ...cur },
      loss: post.total,
      terms: curTerms,
      gradNorm: Math.sqrt(gradSqSum),
    })
  }

  // Snap to config.json slider grid and enforce interval-proven safety
  const snapped: ContinuousParamState = {
    minLaneW: snapToStep(bestParams.minLaneW, PARAM_STEPS.minLaneW, bounds.minLaneW),
    laneGap: snapToStep(bestParams.laneGap, PARAM_STEPS.laneGap, bounds.laneGap),
    maxBoardW: snapToStep(bestParams.maxBoardW, PARAM_STEPS.maxBoardW, bounds.maxBoardW),
    maxChatW: snapToStep(bestParams.maxChatW, PARAM_STEPS.maxChatW, bounds.maxChatW),
    railW: snapToStep(bestParams.railW, PARAM_STEPS.railW, bounds.railW),
    scale: optimizeScale ? snapToStep(bestParams.scale, PARAM_STEPS.scale, bounds.scale) : baseIdentity.scale,
  }

  let finalIdentity = applyParamsToIdentity(baseIdentity, snapped)
  let proof = proveVisualGeometry(finalIdentity)
  if (!proof.safe) {
    // Project minLaneW down into the guaranteed 360px safe ceiling and re-prove
    const safeMinLane = Math.max(
      VISUAL_GEOMETRY_BOUNDS.minLaneW[0],
      Math.min(snapped.minLaneW, Math.floor(312 / snapped.scale / 8) * 8),
    )
    const repaired: ContinuousParamState = { ...snapped, minLaneW: safeMinLane }
    finalIdentity = applyParamsToIdentity(baseIdentity, repaired)
    proof = proveVisualGeometry(finalIdentity)
  }

  const finalParams = paramsFromIdentity(finalIdentity)
  const afterEval = evalObjectiveLoss(finalParams, spec, devices, tau)

  return {
    initial,
    finalIdentity,
    finalParams,
    beforeLoss: initEval.total,
    afterLoss: afterEval.total,
    trajectory,
    proof,
  }
}

// ---- Hybrid Evolutionary + Gradient Search over Discrete × Continuous Config Space ----

export type EvolvedVariant = {
  readonly id: string
  readonly label: string
  readonly rationale: string
  readonly identity: VisualIdentity
  readonly loss: number
  readonly terms: Readonly<Record<string, number>>
  readonly proof: GeometryProofSummary
  readonly improvementPct: number
}

type DiscreteSeed = {
  readonly id: string
  readonly label: string
  readonly rationale: string
  readonly density: VisualDensity
  readonly layout: VisualLayout
  readonly radius: number
  readonly hairline: number
  readonly scale: number
  readonly geomBias: Partial<VisualGeometry>
}

const EVOLUTION_SEEDS: readonly DiscreteSeed[] = [
  {
    id: "editorial-calm",
    label: "Editorial Calm",
    rationale: "Focused reading measure, crisp rules, breathing room",
    density: "comfortable",
    layout: "editorial",
    radius: 6,
    hairline: 1,
    scale: 1.0,
    geomBias: { railW: 72, maxChatW: 1080, maxBoardW: 1440, minLaneW: 256, laneGap: 12 },
  },
  {
    id: "command-dense",
    label: "Command Dense",
    rationale: "Tight gutters, 4 lanes early, compact rail for high throughput",
    density: "compact",
    layout: "compact",
    radius: 4,
    hairline: 1,
    scale: 0.95,
    geomBias: { railW: 64, maxChatW: 1440, maxBoardW: 1840, minLaneW: 224, laneGap: 8 },
  },
  {
    id: "gallery-airy",
    label: "Gallery Airy",
    rationale: "Spacious margins, larger type scale, unhurried cards",
    density: "spacious",
    layout: "gallery",
    radius: 8,
    hairline: 1,
    scale: 1.05,
    geomBias: { railW: 84, maxChatW: 1160, maxBoardW: 1600, minLaneW: 272, laneGap: 16 },
  },
  {
    id: "monograph-sharp",
    label: "Monograph Sharp",
    rationale: "Zero-radius razor hairlines, balanced desktop & mobile measure",
    density: "comfortable",
    layout: "editorial",
    radius: 2,
    hairline: 0.75,
    scale: 1.0,
    geomBias: { railW: 68, maxChatW: 960, maxBoardW: 1520, minLaneW: 240, laneGap: 10 },
  },
  {
    id: "studio-wide",
    label: "Studio Wide",
    rationale: "Wide board & chat canvas tuned for 2560px displays without cramping mobile",
    density: "comfortable",
    layout: "gallery",
    radius: 6,
    hairline: 1,
    scale: 1.0,
    geomBias: { railW: 76, maxChatW: 1680, maxBoardW: 2160, minLaneW: 248, laneGap: 12 },
  },
]

function discreteStylePenalty(seed: DiscreteSeed, spec: ObjectiveSpec): number {
  const dens = spec.weights.informationDensity
  const targetDens = dens >= 1.35 ? "compact" : dens <= 0.45 ? "spacious" : "comfortable"
  let penalty = seed.density === targetDens ? 0 : 0.12
  if (spec.focusSurface === "chat" && seed.layout === "editorial") penalty -= 0.06
  if (spec.focusSurface === "board" && seed.layout === "compact") penalty -= 0.06
  if (spec.focusSurface === "artifacts" && seed.layout === "gallery") penalty -= 0.05
  return Math.max(0, penalty)
}

/**
 * Hybrid evolutionary + gradient (memetic) search:
 * 1. Seeds diverse discrete `(density, layout, radius, hairline, scale)` archetypes + current config.
 * 2. Runs dual-number gradient flow on each candidate's continuous geometry under `spec` + `devices`.
 * 3. Crosses over the top 2 parents into a refined child candidate and runs gradient flow on the child.
 * 4. Interval-proves every survivor via `proveVisualGeometry` and returns the ranked top variants.
 */
export function evolveVisualConfigs(
  baseIdentity: VisualIdentity,
  spec: ObjectiveSpec,
  opts?: {
    devices?: readonly WeightedDevice[]
    topK?: number
  },
): readonly EvolvedVariant[] {
  const devices = opts?.devices ?? CANONICAL_DEVICES
  const topK = opts?.topK ?? 4
  const baseLoss = evalObjectiveLoss(paramsFromIdentity(baseIdentity), spec, devices).total

  const candidates: EvolvedVariant[] = []

  // Generation 1: optimize each discrete archetype with inner-loop gradient flow
  for (const seed of EVOLUTION_SEEDS) {
    const seededId: VisualIdentity = {
      ...baseIdentity,
      density: seed.density,
      layout: seed.layout,
      radius: seed.radius,
      hairline: seed.hairline,
      scale: seed.scale,
      geometry: {
        ...baseIdentity.geometry,
        laneGap: densityDefaultLaneGap(seed.density),
        composerPad: densityDefaultComposerPad(seed.density),
        ...seed.geomBias,
      },
    }
    const flow = runGradientFlow(seededId, spec, { devices, steps: 18, optimizeScale: true })
    if (!flow.proof.safe) continue
    const totalLoss = flow.afterLoss + discreteStylePenalty(seed, spec)
    const improvementPct = baseLoss > 1e-6 ? ((baseLoss - totalLoss) / baseLoss) * 100 : 0
    candidates.push({
      id: seed.id,
      label: seed.label,
      rationale: seed.rationale,
      identity: flow.finalIdentity,
      loss: totalLoss,
      terms: flow.trajectory[flow.trajectory.length - 1]?.terms ?? {},
      proof: flow.proof,
      improvementPct,
    })
  }

  candidates.sort((a, b) => a.loss - b.loss)

  // Generation 2: memetic crossover of top 2 safe parents + gradient refinement
  if (candidates.length >= 2) {
    const p1 = candidates[0].identity
    const p2 = candidates[1].identity
    const childSeed: VisualIdentity = {
      ...baseIdentity,
      density: p1.density,
      layout: p2.layout,
      radius: Math.round((p1.radius + p2.radius) * 0.5),
      hairline: Math.round(((p1.hairline + p2.hairline) * 0.5) * 4) / 4,
      scale: Math.round(((p1.scale + p2.scale) * 0.5) * 20) / 20,
      geometry: {
        minLaneW: Math.round(((p1.geometry.minLaneW + p2.geometry.minLaneW) * 0.5) / 8) * 8,
        laneGap: Math.round(((p1.geometry.laneGap + p2.geometry.laneGap) * 0.5) / 2) * 2,
        maxBoardW: Math.round(((p1.geometry.maxBoardW + p2.geometry.maxBoardW) * 0.5) / 40) * 40,
        maxChatW: Math.round(((p1.geometry.maxChatW + p2.geometry.maxChatW) * 0.5) / 40) * 40,
        railW: Math.round(((p1.geometry.railW + p2.geometry.railW) * 0.5) / 4) * 4,
        composerPad: p1.geometry.composerPad,
      },
    }
    const childFlow = runGradientFlow(childSeed, spec, { devices, steps: 20, optimizeScale: true })
    if (childFlow.proof.safe) {
      const improvementPct = baseLoss > 1e-6 ? ((baseLoss - childFlow.afterLoss) / baseLoss) * 100 : 0
      candidates.push({
        id: "evolved-hybrid",
        label: "Evolved Hybrid",
        rationale: `Crossover of ${candidates[0].label} + ${candidates[1].label}, ∇L-refined`,
        identity: childFlow.finalIdentity,
        loss: childFlow.afterLoss,
        terms: childFlow.trajectory[childFlow.trajectory.length - 1]?.terms ?? {},
        proof: childFlow.proof,
        improvementPct,
      })
    }
  }

  candidates.sort((a, b) => a.loss - b.loss)

  // Deduplicate nearly identical geometries so Max always sees genuinely distinct options
  const unique: EvolvedVariant[] = []
  for (const c of candidates) {
    const dup = unique.some(
      (u) =>
        u.identity.density === c.identity.density &&
        u.identity.layout === c.identity.layout &&
        Math.abs(u.identity.geometry.minLaneW - c.identity.geometry.minLaneW) < 8 &&
        Math.abs(u.identity.geometry.maxChatW - c.identity.geometry.maxChatW) < 40 &&
        Math.abs(u.identity.geometry.railW - c.identity.geometry.railW) < 4,
    )
    if (!dup) unique.push(c)
    if (unique.length >= topK) break
  }

  return unique
}
