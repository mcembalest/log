// Real-time interval verification + multi-device gradient optimization over LOG_LAYOUT_IR
// for Design Kit's live-morphing geometry sliders (UI = f(config, W, H, scale)).
import {
  LOG_LAYOUT_IR,
  evalExact,
  evalLogLayout,
  optimizeProps,
  proveInvariant,
  type Box,
  type Dual,
  type Interval,
} from "@/lib/layout-calc"
import {
  VISUAL_GEOMETRY_BOUNDS,
  densityDefaultComposerPad,
  densityDefaultLaneGap,
  type VisualGeometry,
  type VisualIdentity,
} from "@/lib/visual-tokens"

export const PROOF_VIEWPORT_BOX: Readonly<{ W: Interval; H: Interval }> = {
  W: [360, 2560],
  H: [480, 1600],
}

export type DeviceProfile = {
  id: "phone" | "laptop" | "studio"
  label: string
  W: number
  H: number
}

export const DEVICE_PROFILES: readonly DeviceProfile[] = [
  { id: "phone", label: "Phone", W: 390, H: 844 },
  { id: "laptop", label: "Laptop", W: 1440, H: 900 },
  { id: "studio", label: "Studio", W: 2560, H: 1440 },
]

export type ProofWitness = {
  invariant: "overflowSlack" | "verticalSlack" | "laneSlack" | "chatInnerW"
  W: number
  H: number
  value: number
}

export type GeometryProofSummary = {
  safe: boolean
  status: "proven" | "violation"
  minOverflowSlack: number
  minVerticalSlack: number
  minLaneSlack: number
  minChatInnerW: number
  witness: ProofWitness | null
  boxesChecked: number
  elapsedMs: number
}

const MIN_CHAT_INNER_W = 260

const pointBox = (v: number): Interval => [v, v]

export function buildGeometryProofBox(identity: Pick<VisualIdentity, "scale" | "geometry">): Box {
  return {
    W: PROOF_VIEWPORT_BOX.W,
    H: PROOF_VIEWPORT_BOX.H,
    scale: pointBox(identity.scale),
    maxLanes: pointBox(4),
    minLaneW: pointBox(identity.geometry.minLaneW),
    laneGap: pointBox(identity.geometry.laneGap),
    maxBoardW: pointBox(identity.geometry.maxBoardW),
    maxChatW: pointBox(identity.geometry.maxChatW),
    railW: pointBox(identity.geometry.railW),
  }
}

export function proveVisualGeometry(identity: Pick<VisualIdentity, "scale" | "geometry">): GeometryProofSummary {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now()
  const box = buildGeometryProofBox(identity)

  const overflow = proveInvariant(LOG_LAYOUT_IR, box, "overflowSlack", { maxBoxes: 1200 })
  const vertical = proveInvariant(LOG_LAYOUT_IR, box, "verticalSlack", { maxBoxes: 1200 })
  const lane = proveInvariant(LOG_LAYOUT_IR, box, "laneSlack", { maxBoxes: 1200 })

  // Exact critical sample widths (endpoints + step boundaries) for tight displayable slack numbers.
  const reqLane = identity.geometry.minLaneW * identity.scale
  const gap = identity.geometry.laneGap
  const rail = identity.geometry.railW
  const wrapW = (k: number) => Math.ceil(rail + 48 + k * reqLane + (k - 1) * gap)
  const criticalWidths = [
    PROOF_VIEWPORT_BOX.W[0],
    640,
    640.01,
    1024,
    1280,
    wrapW(2),
    wrapW(3),
    wrapW(4),
    PROOF_VIEWPORT_BOX.W[1],
  ].filter((w) => w >= PROOF_VIEWPORT_BOX.W[0] && w <= PROOF_VIEWPORT_BOX.W[1])

  let minChatInnerW = Infinity
  let worstChatW = PROOF_VIEWPORT_BOX.W[0]
  let exactMinOverflow = Infinity
  let exactMinVertical = Infinity
  let exactMinLane = Infinity
  for (const w of criticalWidths) {
    const ev = evalExact(LOG_LAYOUT_IR, {
      W: w,
      H: PROOF_VIEWPORT_BOX.H[0],
      scale: identity.scale,
      maxLanes: 4,
      ...identity.geometry,
    })
    if (ev.chatInnerW < minChatInnerW) {
      minChatInnerW = ev.chatInnerW
      worstChatW = Math.round(w)
    }
    if (ev.overflowSlack < exactMinOverflow) exactMinOverflow = ev.overflowSlack
    if (ev.verticalSlack < exactMinVertical) exactMinVertical = ev.verticalSlack
    if (ev.laneSlack < exactMinLane) exactMinLane = ev.laneSlack
  }

  let witness: ProofWitness | null = null
  if (overflow.status === "falsified" && overflow.counterexample) {
    witness = {
      invariant: "overflowSlack",
      W: Math.round(overflow.counterexample.env.W),
      H: Math.round(overflow.counterexample.env.H),
      value: overflow.counterexample.value,
    }
  } else if (vertical.status === "falsified" && vertical.counterexample) {
    witness = {
      invariant: "verticalSlack",
      W: Math.round(vertical.counterexample.env.W),
      H: Math.round(vertical.counterexample.env.H),
      value: vertical.counterexample.value,
    }
  } else if (lane.status === "falsified" && lane.counterexample) {
    witness = {
      invariant: "laneSlack",
      W: Math.round(lane.counterexample.env.W),
      H: Math.round(lane.counterexample.env.H),
      value: lane.counterexample.value,
    }
  } else if (minChatInnerW < MIN_CHAT_INNER_W) {
    witness = {
      invariant: "chatInnerW",
      W: worstChatW,
      H: PROOF_VIEWPORT_BOX.H[0],
      value: minChatInnerW,
    }
  }

  const safe =
    overflow.status === "proven" &&
    vertical.status === "proven" &&
    lane.status === "proven" &&
    minChatInnerW >= MIN_CHAT_INNER_W

  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now()
  return {
    safe,
    status: safe ? "proven" : "violation",
    minOverflowSlack:
      overflow.status === "proven" ? Math.max(0, exactMinOverflow) : (overflow.counterexample?.value ?? exactMinOverflow),
    minVerticalSlack:
      vertical.status === "proven" ? Math.max(0, exactMinVertical) : (vertical.counterexample?.value ?? exactMinVertical),
    minLaneSlack:
      lane.status === "proven" ? Math.max(0, exactMinLane) : (lane.counterexample?.value ?? exactMinLane),
    minChatInnerW,
    witness,
    boxesChecked: overflow.boxesChecked + vertical.boxesChecked + lane.boxesChecked,
    elapsedMs: Math.max(0, t1 - t0),
  }
}

// Smooth Dual arithmetic helpers for optimizeProps objective composition.
const dSubConst = (d: Dual, c: number): Dual => [d[0] - c, d[1]]
const dSq = (d: Dual): Dual => [d[0] * d[0], 2 * d[0] * d[1]]
const dScale = (k: number, d: Dual): Dual => [k * d[0], k * d[1]]
const dAdd = (a: Dual, b: Dual): Dual => [a[0] + b[0], a[1] + b[1]]
const dHingeSq = (margin: number, d: Dual): Dual => {
  const deficit = margin - d[0]
  if (deficit <= 0) return [0, 0]
  return [deficit * deficit, -2 * deficit * d[1]]
}

const snapStep = (v: number, step: number, bounds: readonly [number, number]): number => {
  const snapped = Math.round(v / step) * step
  return Math.min(bounds[1], Math.max(bounds[0], snapped))
}

export type DeviceOptimizationResult = {
  geometry: VisualGeometry
  beforeLoss: number
  afterLoss: number
  proof: GeometryProofSummary
}

/**
 * Runs gradient-based optimization via `optimizeProps` over `LOG_LAYOUT_IR` targeting Max's
 * Phone (390×844), Laptop (1440×900), and Studio (2560×1440) devices simultaneously, then snaps
 * results to config.json's continuous slider steps while guaranteeing interval-proven safety.
 */
export function optimizeGeometryForDevices(
  identity: Pick<VisualIdentity, "scale" | "density" | "geometry">,
): DeviceOptimizationResult {
  const scale = identity.scale
  // Phone 360px safe ceiling: boardAvail(360) = 328px, keep >= 16px breathing room on 360px mobile
  const safeMinLaneHi = Math.max(
    VISUAL_GEOMETRY_BOUNDS.minLaneW[0],
    Math.min(VISUAL_GEOMETRY_BOUNDS.minLaneW[1], Math.floor(312 / scale / 8) * 8),
  )

  const targetGap = densityDefaultLaneGap(identity.density)
  const targetLaneW = Math.round(316 * scale)
  const targetChatInnerW = Math.round(1180 * Math.min(1.08, Math.max(0.92, scale)))
  const targetRailW = identity.density === "compact" ? 68 : identity.density === "spacious" ? 84 : 76

  const laptopBounds: Record<string, Interval> = {
    minLaneW: [Math.max(160, VISUAL_GEOMETRY_BOUNDS.minLaneW[0]), safeMinLaneHi],
    laneGap: [Math.max(4, targetGap - 4), Math.min(28, targetGap + 6)],
    railW: [60, 104],
  }

  const laptopObjective = (v: Record<string, Dual>): Dual => {
    const laneTerm = dScale(0.015, dSq(dSubConst(v.laneWidth, targetLaneW)))
    const railTerm = dScale(0.04, dSq(dSubConst(v.railW, targetRailW)))
    const slackTerm = dScale(0.25, dHingeSq(20, v.laneSlack))
    const overflowTerm = dScale(4, dHingeSq(0, v.overflowSlack))
    return dAdd(dAdd(laneTerm, railTerm), dAdd(slackTerm, overflowTerm))
  }

  const baseLaptopEnv = {
    W: 1440,
    H: 900,
    scale,
    maxLanes: 4,
    ...identity.geometry,
  }

  const initialLaptop = evalExact(LOG_LAYOUT_IR, baseLaptopEnv)
  const beforeLoss =
    0.015 * (initialLaptop.laneWidth - targetLaneW) ** 2 +
    0.04 * (initialLaptop.railW - targetRailW) ** 2 +
    0.25 * Math.max(0, 20 - initialLaptop.laneSlack) ** 2

  const optLaptop = optimizeProps(LOG_LAYOUT_IR, baseLaptopEnv, laptopBounds, laptopObjective, {
    lr: 0.35,
    steps: 60,
    tau: 8,
  })

  // Second pass on Studio 2560×1440 to optimize maxBoardW and maxChatW caps for wide displays
  const studioBounds: Record<string, Interval> = {
    maxBoardW: [1280, 1920],
    maxChatW: [1120, 1680],
  }
  const targetStudioBoard = Math.round(1600 * Math.min(1.1, Math.max(0.95, scale)))
  const studioObjective = (v: Record<string, Dual>): Dual => {
    const boardTerm = dScale(0.008, dSq(dSubConst(v.boardInnerW, targetStudioBoard)))
    const chatTerm = dScale(0.008, dSq(dSubConst(v.chatInnerW, targetChatInnerW)))
    const overflowTerm = dScale(4, dHingeSq(0, v.overflowSlack))
    return dAdd(dAdd(boardTerm, chatTerm), overflowTerm)
  }

  const optStudio = optimizeProps(
    LOG_LAYOUT_IR,
    {
      ...optLaptop.env,
      W: 2560,
      H: 1440,
    },
    studioBounds,
    studioObjective,
    { lr: 0.4, steps: 50, tau: 8 },
  )

  const geometry: VisualGeometry = {
    minLaneW: snapStep(optLaptop.env.minLaneW, 8, [VISUAL_GEOMETRY_BOUNDS.minLaneW[0], safeMinLaneHi]),
    laneGap: snapStep(optLaptop.env.laneGap, 2, VISUAL_GEOMETRY_BOUNDS.laneGap),
    maxBoardW: snapStep(optStudio.env.maxBoardW, 40, VISUAL_GEOMETRY_BOUNDS.maxBoardW),
    maxChatW: snapStep(optStudio.env.maxChatW, 40, VISUAL_GEOMETRY_BOUNDS.maxChatW),
    railW: snapStep(optLaptop.env.railW, 4, VISUAL_GEOMETRY_BOUNDS.railW),
    // Not a layout-IR input: the composer's padding passes through untouched.
    composerPad: identity.geometry.composerPad ?? densityDefaultComposerPad(identity.density),
  }

  const afterLaptop = evalExact(LOG_LAYOUT_IR, {
    W: 1440,
    H: 900,
    scale,
    maxLanes: 4,
    ...geometry,
  })
  const afterLoss =
    0.015 * (afterLaptop.laneWidth - targetLaneW) ** 2 +
    0.04 * (afterLaptop.railW - targetRailW) ** 2 +
    0.25 * Math.max(0, 20 - afterLaptop.laneSlack) ** 2

  const proof = proveVisualGeometry({ scale, geometry })
  return { geometry, beforeLoss, afterLoss, proof }
}

export function evalDeviceSnapshots(identity: Pick<VisualIdentity, "scale" | "density" | "geometry">) {
  return DEVICE_PROFILES.map((d) => ({
    device: d,
    layout: evalLogLayout({
      W: d.W,
      H: d.H,
      scale: identity.scale,
      density: identity.density,
      geometry: identity.geometry,
      showFourthLane: true,
    }),
  }))
}
