// Compiled Log Shell + TodosBoundaryBoard Geometry (UI = f(config, W, H, scale)).
// Every continuous visual.geometry.* parameter (minLaneW, laneGap, maxBoardW, maxChatW, railW)
// is a first-class IR input so evalExact, evalDual, evalInterval, proveInvariant, and optimizeProps
// operate natively over the full continuous config space.
import {
  DEFAULT_VISUAL_GEOMETRY,
  densityDefaultLaneGap,
  type VisualDensity,
  type VisualGeometry,
} from "@/lib/visual-tokens"
import { evalExact, LayoutBuilder, type LayoutProgram, type NodeId } from "@/lib/layout-calc-core"

export const LOG_GEOMETRY_DEFAULTS = {
  mobileMaxW: 640,
  shortMaxH: 500,
  railW: DEFAULT_VISUAL_GEOMETRY.railW,
  headerH: 52,
  compactHeaderDelta: 12,
  tabBarH: 56,
  maxChatW: DEFAULT_VISUAL_GEOMETRY.maxChatW,
  maxBoardW: DEFAULT_VISUAL_GEOMETRY.maxBoardW,
  minLaneW: DEFAULT_VISUAL_GEOMETRY.minLaneW,
  laneGap: DEFAULT_VISUAL_GEOMETRY.laneGap,
  mobileTabPadTotal: 52,
  mobileNavPadTotal: 16,
} as const

export function densityLaneGap(density: VisualDensity): number {
  return densityDefaultLaneGap(density)
}

export type LogLayoutOutput =
  | "isMobile"
  | "isShort"
  | "railW"
  | "headerH"
  | "tabBarH"
  | "contentW"
  | "contentH"
  | "chatInnerW"
  | "boardInnerW"
  | "cols"
  | "laneWidth"
  | "usedWidth"
  | "overflowSlack"
  | "verticalSlack"
  | "laneSlack"
  | "mobileTabW"
  | "mobileNavW"

function buildLogLayoutIR(legacyFixedBreakpoints: boolean): LayoutProgram<LogLayoutOutput> {
  const b = new LayoutBuilder()
  const W = b.input("W")
  const H = b.input("H")
  const scale = b.input("scale", 1)
  const maxLanes = b.input("maxLanes", 3)
  const minLaneW = b.input("minLaneW", LOG_GEOMETRY_DEFAULTS.minLaneW)
  const laneGap = b.input("laneGap", LOG_GEOMETRY_DEFAULTS.laneGap)
  const railWBase = b.input("railW", LOG_GEOMETRY_DEFAULTS.railW)
  const maxChatW = b.input("maxChatW", LOG_GEOMETRY_DEFAULTS.maxChatW)
  const maxBoardW = b.input("maxBoardW", LOG_GEOMETRY_DEFAULTS.maxBoardW)

  // Shell chrome (App.tsx: mobile.ts 640px, App.tsx 500px short landscape, --visual-rail-w)
  const isMobile = b.step(b.lin([[-1, W]], LOG_GEOMETRY_DEFAULTS.mobileMaxW), "mobile<=640")
  const isDesktop = b.lin([[-1, isMobile]], 1, "desktop")
  const isShort = b.step(b.lin([[-1, H]], LOG_GEOMETRY_DEFAULTS.shortMaxH), "short<=500")
  const notShort = b.lin([[-1, isShort]], 1)

  const railW = b.mul(railWBase, isDesktop, "railW")
  const hasTabBar = b.mul(isMobile, notShort, "hasTabBar")
  const tabBarH = b.scale(LOG_GEOMETRY_DEFAULTS.tabBarH, hasTabBar, 0, "tabBarH")
  const headerH = b.lin([[-LOG_GEOMETRY_DEFAULTS.compactHeaderDelta, isShort]], LOG_GEOMETRY_DEFAULTS.headerH, "headerH")

  const contentW = b.sub(W, railW, "contentW")
  const contentH = b.lin([[1, H], [-1, headerH], [-1, tabBarH]], 0, "contentH")

  // Main chat column (App.tsx:410 --visual-max-chat-w, px-4 sm:px-6 lg:px-10 xl:px-12)
  const sm = b.step(b.lin([[1, W]], -640), "sm>=640")
  const lg = b.step(b.lin([[1, W]], -1024), "lg>=1024")
  const xl = b.step(b.lin([[1, W]], -1280), "xl>=1280")
  const chatPadX = b.lin([[8, sm], [16, lg], [8, xl]], 16, "chatPadX")
  const chatColW = b.min(contentW, maxChatW, "chatColW")
  const chatInnerW = b.lin([[1, chatColW], [-2, chatPadX]], 0, "chatInnerW")

  // TodosBoundaryBoard container (ToposShell.tsx:269 --visual-max-board-w, px-4 / sm:px-6)
  const boardPadX = b.lin([[8, isDesktop]], 16, "boardPadX")
  const boardAvail = b.lin([[1, contentW], [-2, boardPadX]], 0, "boardAvail")
  const boardInnerW = b.min(boardAvail, maxBoardW, "boardInnerW")

  // Required readable lane width scales continuously with root visual.scale
  const reqLaneW = b.mul(minLaneW, scale, "reqLaneW")
  // Scale binary feature gate to pixel-comparable slope so softened σ_τ stays crisp for discrete flags
  const allowFourth = b.step(b.lin([[100, maxLanes]], -350), "allowFourth")

  let e1: NodeId
  let e2: NodeId
  let e3: NodeId
  let e4: NodeId

  if (legacyFixedBreakpoints) {
    // Legacy Tailwind breakpoints: showFourthLane ? md:grid-cols-2 xl:grid-cols-4 : md:grid-cols-3
    const md = b.step(b.lin([[1, W]], -768), "legacyMd>=768")
    const notFourth = b.lin([[-1, allowFourth]], 1)
    const dMd = b.mul(isDesktop, md)
    const dXl = b.mul(isDesktop, xl)
    e4 = b.mul(dXl, allowFourth, "legacyE4")
    e3 = b.mul(dMd, notFourth, "legacyE3")
    e2 = b.mul(b.mul(dMd, allowFourth), b.lin([[-1, xl]], 1), "legacyE2")
    e1 = b.lin([[-1, e2], [-1, e3], [-1, e4]], 1, "legacyE1")
  } else {
    // Compiled algebraic step chain: column count derived directly from minLaneW * scale & laneGap
    const fit2 = b.step(b.lin([[1, boardInnerW], [-2, reqLaneW], [-1, laneGap]], 0), "cols>=2")
    const fit3 = b.step(b.lin([[1, boardInnerW], [-3, reqLaneW], [-2, laneGap]], 0), "cols>=3")
    const fit4Raw = b.step(b.lin([[1, boardInnerW], [-4, reqLaneW], [-3, laneGap]], 0), "cols>=4")
    const fit4 = b.mul(fit4Raw, allowFourth, "cols4Enabled")

    const d2 = b.mul(isDesktop, fit2)
    const d3 = b.mul(d2, fit3)
    const d4 = b.mul(d3, fit4)
    e1 = b.lin([[-1, d2]], 1, "e1")
    e2 = b.mul(d2, b.lin([[-1, d3]], 1), "e2")
    e3 = b.mul(d3, b.lin([[-1, d4]], 1), "e3")
    e4 = d4
  }

  const cols = b.lin([[1, e1], [2, e2], [3, e3], [4, e4]], 0, "cols")

  // Exact one-hot lane width (pure weighted sums + products, zero variable division)
  const w1 = boardInnerW
  const w2 = b.lin([[0.5, boardInnerW], [-0.5, laneGap]], 0)
  const w3 = b.lin([[1 / 3, boardInnerW], [-2 / 3, laneGap]], 0)
  const w4 = b.lin([[0.25, boardInnerW], [-0.75, laneGap]], 0)
  const laneWidth = b.lin(
    [[1, b.mul(e1, w1)], [1, b.mul(e2, w2)], [1, b.mul(e3, w3)], [1, b.mul(e4, w4)]],
    0,
    "laneWidth",
  )

  const gridSpan = b.lin(
    [
      [1, b.mul(e1, w1)],
      [1, b.mul(e2, b.lin([[2, w2], [1, laneGap]], 0))],
      [1, b.mul(e3, b.lin([[3, w3], [2, laneGap]], 0))],
      [1, b.mul(e4, b.lin([[4, w4], [3, laneGap]], 0))],
    ],
    0,
    "gridSpan",
  )
  const usedWidth = b.lin([[1, railW], [2, boardPadX], [1, gridSpan]], 0, "usedWidth")

  // Proof invariants (all >= 0 iff valid)
  const overflowSlack = b.sub(W, usedWidth, "overflowSlack")
  const verticalSlack = b.lin([[1, H], [-1, headerH], [-1, tabBarH], [-1, contentH]], 0, "verticalSlack")
  const laneSlack = b.sub(laneWidth, reqLaneW, "laneSlack")

  // Mobile tap widths (4 lane tabs in TodosBoundaryBoard, 5 items in bottom sidebar nav)
  const mobileTabW = b.lin([[0.25, W]], -LOG_GEOMETRY_DEFAULTS.mobileTabPadTotal / 4, "mobileTabW")
  const mobileNavW = b.lin([[0.2, W]], -LOG_GEOMETRY_DEFAULTS.mobileNavPadTotal / 5, "mobileNavW")

  return b.build({
    isMobile,
    isShort,
    railW,
    headerH,
    tabBarH,
    contentW,
    contentH,
    chatInnerW,
    boardInnerW,
    cols,
    laneWidth,
    usedWidth,
    overflowSlack,
    verticalSlack,
    laneSlack,
    mobileTabW,
    mobileNavW,
  })
}

export const LOG_LAYOUT_IR = buildLogLayoutIR(false)
export const LEGACY_TODOS_IR = buildLogLayoutIR(true)

export function evalLogLayout(opts: {
  W: number
  H: number
  scale?: number
  density?: VisualDensity
  showFourthLane?: boolean
  geometry?: Partial<VisualGeometry>
  minLaneW?: number
  laneGap?: number
  maxBoardW?: number
  maxChatW?: number
  railW?: number
}) {
  const g = opts.geometry
  const laneGap = opts.laneGap ?? g?.laneGap ?? densityLaneGap(opts.density ?? "comfortable")
  const minLaneW = opts.minLaneW ?? g?.minLaneW ?? LOG_GEOMETRY_DEFAULTS.minLaneW
  const maxBoardW = opts.maxBoardW ?? g?.maxBoardW ?? LOG_GEOMETRY_DEFAULTS.maxBoardW
  const maxChatW = opts.maxChatW ?? g?.maxChatW ?? LOG_GEOMETRY_DEFAULTS.maxChatW
  const railW = opts.railW ?? g?.railW ?? LOG_GEOMETRY_DEFAULTS.railW
  const raw = evalExact(LOG_LAYOUT_IR, {
    W: opts.W,
    H: opts.H,
    scale: opts.scale ?? 1,
    maxLanes: opts.showFourthLane ? 4 : 3,
    minLaneW,
    laneGap,
    maxBoardW,
    maxChatW,
    railW,
  })
  return {
    ...raw,
    cols: Math.max(1, Math.min(4, Math.round(raw.cols))) as 1 | 2 | 3 | 4,
    laneGap,
  }
}
