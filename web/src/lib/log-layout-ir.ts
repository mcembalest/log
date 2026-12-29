// Compiled Log Shell, chat column, Modal bounds, ToposShell, Artifacts, Live Blocks, and TodosBoundaryBoard geometry (UI = f(config, W, H, scale)).
// Every continuous visual.geometry.* parameter (minLaneW, laneGap, maxBoardW, maxChatW, railW)
// is a first-class IR input so evalExact, evalDual, evalInterval, proveInvariant, and optimizeProps
// operate natively over the full continuous config space.
import {
  DEFAULT_VISUAL_GEOMETRY,
  densityDefaultLaneGap,
  type VisualDensity,
  type VisualGeometry,
} from "./visual-tokens.ts"
import { evalExact, LayoutBuilder, type LayoutProgram, type NodeId } from "./layout-calc-core.ts"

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
  chatPadMin: 16,
  chatPadMax: 48,
  chatPadSlope: 0.04,
  chatPadBias: -4,
  minChatMeasure: 280,
  modalWideMaxW: 1680,
  modalWideMaxH: 1100,
  modalWideVw: 0.96,
  modalWideDvh: 0.92,
  modalNarrowMaxW: 720,
  modalNarrowMaxH: 860,
  modalNarrowVw: 0.94,
  modalNarrowDvh: 0.9,
  pageNarrowMaxW: 768,
  minModalReadableW: 320,
  toposModalHeaderH: 52,
  toposMobileSwitcherH: 40,
  minToposBodyH: 240,
  almanacPadMobile: 12,
  almanacPadDesktop: 24,
  almanacMaxW: 1152,
  filesColWBase: 192,
  filesColMinW: 144,
  filesColMaxW: 320,
  filesRailMaxRatio: 0.44,
  filesMinWorkspaceW: 360,
  artifactThreadRatio: 0.38,
  artifactThreadMinW: 240,
  artifactThreadMaxW: 560,
  artifactDocMinW: 320,
  artifactPadMin: 12,
  artifactPadMax: 32,
  artifactPadSlope: 0.03,
  artifactMaxW: 768,
  artifactTileWBase: 84,
  artifactTileMinW: 72,
  artifactTileMaxW: 128,
  liveMaxHRatio: 0.6,
  liveMinMaxH: 240,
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
  | "chatPadX"
  | "chatColW"
  | "chatMeasureSlack"
  | "chatOverflowSlack"
  | "modalWideW"
  | "modalWideH"
  | "modalNarrowW"
  | "modalNarrowH"
  | "pageNarrowW"
  | "modalWideOverflowSlack"
  | "modalWideVerticalSlack"
  | "modalNarrowOverflowSlack"
  | "modalNarrowVerticalSlack"
  | "pageNarrowOverflowSlack"
  | "modalInnerReadableSlack"
  | "toposHeaderH"
  | "toposBodyH"
  | "almanacPadX"
  | "almanacInnerW"
  | "toposBodySlack"
  | "almanacOverflowSlack"
  | "filesColW"
  | "filesRailMaxW"
  | "filesWorkspaceSlack"
  | "filesRailOverflowSlack"
  | "artifactThreadW"
  | "artifactDocW"
  | "artifactThreadSlack"
  | "artifactDocSlack"
  | "artifactSplitOverflowSlack"
  | "artifactPadX"
  | "artifactInnerW"
  | "artifactOverflowSlack"
  | "artifactTileW"
  | "liveMaxH"
  | "liveVerticalSlack"
  | "liveMinHeightSlack"
  | "liveCols"
  | "liveColW"
  | "liveOverflowSlack"
  | "liveColSlack"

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

  // Main chat column (App.tsx `column`): continuous side padding clamp(16, 0.04·contentW − 4, 48) drives --log-chat-px
  const D = LOG_GEOMETRY_DEFAULTS
  const chatPadRamp = b.lin([[D.chatPadSlope, contentW]], D.chatPadBias, "chatPadRamp")
  const chatPadX = b.max(b.min(chatPadRamp, b.const(D.chatPadMax)), b.const(D.chatPadMin), "chatPadX")
  const chatColW = b.min(contentW, maxChatW, "chatColW")
  const chatInnerW = b.lin([[1, chatColW], [-2, chatPadX]], 0, "chatInnerW")
  const chatMeasureSlack = b.lin([[1, chatInnerW]], -D.minChatMeasure, "chatMeasureSlack")
  const chatOverflowSlack = b.lin([[1, W], [-1, railW], [-1, chatColW]], 0, "chatOverflowSlack")

  // Modal.tsx desktop Dialog (wide / narrow) and Page (narrow) bounds
  const modalWideW = b.min(b.scale(D.modalWideVw, W), b.const(D.modalWideMaxW), "modalWideW")
  const modalWideH = b.min(b.scale(D.modalWideDvh, H), b.const(D.modalWideMaxH), "modalWideH")
  const modalNarrowW = b.min(b.scale(D.modalNarrowVw, W), b.const(D.modalNarrowMaxW), "modalNarrowW")
  const modalNarrowH = b.min(b.scale(D.modalNarrowDvh, H), b.const(D.modalNarrowMaxH), "modalNarrowH")
  const pageNarrowW = b.min(contentW, b.const(D.pageNarrowMaxW), "pageNarrowW")
  const modalWideOverflowSlack = b.sub(W, modalWideW, "modalWideOverflowSlack")
  const modalWideVerticalSlack = b.sub(H, modalWideH, "modalWideVerticalSlack")
  const modalNarrowOverflowSlack = b.sub(W, modalNarrowW, "modalNarrowOverflowSlack")
  const modalNarrowVerticalSlack = b.sub(H, modalNarrowH, "modalNarrowVerticalSlack")
  const pageNarrowOverflowSlack = b.sub(contentW, pageNarrowW, "pageNarrowOverflowSlack")
  const modalInnerReadableSlack = b.lin([[1, modalNarrowW]], -D.minModalReadableW, "modalInnerReadableSlack")

  // ToposShell.tsx: page header (+ mobile lens switcher row), body, and Almanac broadsheet wrapper
  const toposHeaderH = b.lin([[D.toposMobileSwitcherH, isMobile]], D.toposModalHeaderH, "toposHeaderH")
  const toposBodyH = b.sub(contentH, toposHeaderH, "toposBodyH")
  const toposBodySlack = b.lin([[1, toposBodyH]], -D.minToposBodyH, "toposBodySlack")
  const almanacPadX = b.lin([[D.almanacPadMobile - D.almanacPadDesktop, isMobile]], D.almanacPadDesktop, "almanacPadX")
  const almanacAvail = b.lin([[1, contentW], [-2, almanacPadX]], 0, "almanacAvail")
  const almanacInnerW = b.min(almanacAvail, b.const(D.almanacMaxW), "almanacInnerW")
  const almanacOverflowSlack = b.lin([[1, contentW], [-1, almanacInnerW], [-2, almanacPadX]], 0, "almanacOverflowSlack")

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
    const xl = b.step(b.lin([[1, W]], -1280), "legacyXl>=1280")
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

  // Artifacts & Files surface geometry (ArtifactsColumns, ArtifactView, Liquid, RoomTree)
  const filesColRaw = b.scale(D.filesColWBase, scale, 0, "filesColRaw")
  const filesColW = b.max(b.min(filesColRaw, b.const(D.filesColMaxW)), b.const(D.filesColMinW), "filesColW")
  const filesRailProp = b.scale(D.filesRailMaxRatio, contentW, 0, "filesRailProp")
  const filesRailBudget = b.lin([[1, contentW]], -D.filesMinWorkspaceW, "filesRailBudget")
  const filesRailCap = b.max(b.min(filesRailProp, filesRailBudget), b.const(0), "filesRailCap")
  const filesRailMaxW = b.mul(isDesktop, filesRailCap, "filesRailMaxW")
  const filesWorkspaceSlack = b.mul(
    isDesktop,
    b.lin([[1, contentW], [-1, filesRailMaxW]], -D.filesMinWorkspaceW),
    "filesWorkspaceSlack",
  )
  const filesRailOverflowSlack = b.sub(contentW, filesRailMaxW, "filesRailOverflowSlack")

  // Standalone artifact split pane (Liquid inside Modal wide)
  const artifactThreadRaw = b.scale(D.artifactThreadRatio, modalWideW, 0, "artifactThreadRaw")
  const artifactThreadClamped = b.max(
    b.min(artifactThreadRaw, b.const(D.artifactThreadMaxW)),
    b.const(D.artifactThreadMinW),
    "artifactThreadClamped",
  )
  const artifactThreadW = b.mul(isDesktop, artifactThreadClamped, "artifactThreadW")
  const artifactDocW = b.sub(modalWideW, artifactThreadW, "artifactDocW")
  const artifactThreadSlack = b.mul(
    isDesktop,
    b.lin([[1, artifactThreadW]], -D.artifactThreadMinW),
    "artifactThreadSlack",
  )
  const artifactDocSlack = b.lin([[1, artifactDocW]], -D.artifactDocMinW, "artifactDocSlack")
  const artifactSplitOverflowSlack = b.lin(
    [[1, modalWideW], [-1, artifactThreadW], [-1, artifactDocW]],
    0,
    "artifactSplitOverflowSlack",
  )

  // Artifact document measure, continuous padding, and RoomTree tile sizing
  const artifactPadRamp = b.scale(D.artifactPadSlope, contentW, 0, "artifactPadRamp")
  const artifactPadX = b.max(b.min(artifactPadRamp, b.const(D.artifactPadMax)), b.const(D.artifactPadMin), "artifactPadX")
  const artifactAvail = b.lin([[1, contentW], [-2, artifactPadX]], 0, "artifactAvail")
  const artifactInnerW = b.min(artifactAvail, b.const(D.artifactMaxW), "artifactInnerW")
  const artifactOverflowSlack = b.lin(
    [[1, contentW], [-1, artifactInnerW], [-2, artifactPadX]],
    0,
    "artifactOverflowSlack",
  )
  const artifactTileRaw = b.scale(D.artifactTileWBase, scale, 0, "artifactTileRaw")
  const artifactTileW = b.max(b.min(artifactTileRaw, b.const(D.artifactTileMaxW)), b.const(D.artifactTileMinW), "artifactTileW")

  // Sandboxed chat live blocks & embedded artifact responsive grids (derived from chatInnerW, scale, laneGap)
  const liveMaxH = b.min(b.scale(D.liveMaxHRatio, H, 0), contentH, "liveMaxH")
  const liveVerticalSlack = b.sub(contentH, liveMaxH, "liveVerticalSlack")
  const liveMinHeightSlack = b.lin([[1, liveMaxH]], -D.liveMinMaxH, "liveMinHeightSlack")

  const liveFit2 = b.step(b.lin([[1, chatInnerW], [-2, reqLaneW], [-1, laneGap]], 0), "liveCols>=2")
  const liveFit3 = b.step(b.lin([[1, chatInnerW], [-3, reqLaneW], [-2, laneGap]], 0), "liveCols>=3")
  const ld2 = liveFit2
  const ld3 = b.mul(ld2, liveFit3)
  const le1 = b.lin([[-1, ld2]], 1, "liveE1")
  const le2 = b.mul(ld2, b.lin([[-1, ld3]], 1), "liveE2")
  const le3 = ld3
  const liveCols = b.lin([[1, le1], [2, le2], [3, le3]], 0, "liveCols")
  const lw1 = chatInnerW
  const lw2 = b.lin([[0.5, chatInnerW], [-0.5, laneGap]], 0)
  const lw3 = b.lin([[1 / 3, chatInnerW], [-2 / 3, laneGap]], 0)
  const liveColW = b.lin([[1, b.mul(le1, lw1)], [1, b.mul(le2, lw2)], [1, b.mul(le3, lw3)]], 0, "liveColW")
  const liveSpan = b.lin(
    [
      [1, b.mul(le1, lw1)],
      [1, b.mul(le2, b.lin([[2, lw2], [1, laneGap]], 0))],
      [1, b.mul(le3, b.lin([[3, lw3], [2, laneGap]], 0))],
    ],
    0,
    "liveSpan",
  )
  const liveOverflowSlack = b.sub(chatInnerW, liveSpan, "liveOverflowSlack")
  const liveColSlack = b.sub(liveColW, reqLaneW, "liveColSlack")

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
    chatPadX,
    chatColW,
    chatMeasureSlack,
    chatOverflowSlack,
    modalWideW,
    modalWideH,
    modalNarrowW,
    modalNarrowH,
    pageNarrowW,
    modalWideOverflowSlack,
    modalWideVerticalSlack,
    modalNarrowOverflowSlack,
    modalNarrowVerticalSlack,
    pageNarrowOverflowSlack,
    modalInnerReadableSlack,
    toposHeaderH,
    toposBodyH,
    almanacPadX,
    almanacInnerW,
    toposBodySlack,
    almanacOverflowSlack,
    filesColW,
    filesRailMaxW,
    filesWorkspaceSlack,
    filesRailOverflowSlack,
    artifactThreadW,
    artifactDocW,
    artifactThreadSlack,
    artifactDocSlack,
    artifactSplitOverflowSlack,
    artifactPadX,
    artifactInnerW,
    artifactOverflowSlack,
    artifactTileW,
    liveMaxH,
    liveVerticalSlack,
    liveMinHeightSlack,
    liveCols,
    liveColW,
    liveOverflowSlack,
    liveColSlack,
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
  const scale = opts.scale ?? 1
  const laneGap = opts.laneGap ?? g?.laneGap ?? densityLaneGap(opts.density ?? "comfortable")
  const minLaneW = opts.minLaneW ?? g?.minLaneW ?? LOG_GEOMETRY_DEFAULTS.minLaneW
  const maxBoardW = opts.maxBoardW ?? g?.maxBoardW ?? LOG_GEOMETRY_DEFAULTS.maxBoardW
  const maxChatW = opts.maxChatW ?? g?.maxChatW ?? LOG_GEOMETRY_DEFAULTS.maxChatW
  const railW = opts.railW ?? g?.railW ?? LOG_GEOMETRY_DEFAULTS.railW
  const raw = evalExact(LOG_LAYOUT_IR, {
    W: opts.W,
    H: opts.H,
    scale,
    maxLanes: opts.showFourthLane ? 4 : 3,
    minLaneW,
    laneGap,
    maxBoardW,
    maxChatW,
    railW,
  })
  const artifactThreadShare =
    raw.modalWideW > 0 && raw.isMobile === 0
      ? Math.min(0.85, Math.max(0.15, Math.round((raw.artifactThreadW / raw.modalWideW) * 1000) / 1000))
      : LOG_GEOMETRY_DEFAULTS.artifactThreadRatio
  return {
    ...raw,
    cols: Math.max(1, Math.min(4, Math.round(raw.cols))) as 1 | 2 | 3 | 4,
    liveCols: Math.max(1, Math.min(3, Math.round(raw.liveCols))) as 1 | 2 | 3,
    laneGap,
    scale,
    artifactThreadShare,
  }
}

export type LogLayout = ReturnType<typeof evalLogLayout>

export type LogLayoutCssVars = {
  "--log-chat-px": string
  "--log-modal-wide-w": string
  "--log-modal-wide-h": string
  "--log-modal-narrow-w": string
  "--log-modal-narrow-h": string
  "--log-page-narrow-w": string
  "--log-almanac-max-w": string
  "--log-almanac-px": string
  "--log-content-w": string
  "--log-content-h": string
  "--log-files-col-w": string
  "--log-files-rail-max-w": string
  "--log-artifact-thread-w": string
  "--log-artifact-pad-x": string
  "--log-artifact-tile-w": string
  "--log-live-max-h": string
  "--log-live-inner-w": string
  "--log-live-cols": string
  "--log-live-col-w": string
  "--log-lane-gap": string
}

const px = (v: number) => `${Math.round(v * 100) / 100}px`
const round2 = (v: number) => Math.round(v * 100) / 100

export function logLayoutCssVars(
  layout: Pick<
    LogLayout,
    | "chatPadX"
    | "modalWideW"
    | "modalWideH"
    | "modalNarrowW"
    | "modalNarrowH"
    | "pageNarrowW"
    | "almanacInnerW"
    | "almanacPadX"
    | "contentW"
    | "contentH"
    | "filesColW"
    | "filesRailMaxW"
    | "artifactThreadW"
    | "artifactPadX"
    | "artifactTileW"
    | "liveMaxH"
    | "chatInnerW"
    | "liveCols"
    | "liveColW"
    | "laneGap"
  >,
): LogLayoutCssVars {
  return {
    "--log-chat-px": px(layout.chatPadX),
    "--log-modal-wide-w": px(layout.modalWideW),
    "--log-modal-wide-h": px(layout.modalWideH),
    "--log-modal-narrow-w": px(layout.modalNarrowW),
    "--log-modal-narrow-h": px(layout.modalNarrowH),
    "--log-page-narrow-w": px(layout.pageNarrowW),
    "--log-almanac-max-w": px(layout.almanacInnerW),
    "--log-almanac-px": px(layout.almanacPadX),
    "--log-content-w": px(layout.contentW),
    "--log-content-h": px(layout.contentH),
    "--log-files-col-w": px(layout.filesColW),
    "--log-files-rail-max-w": px(layout.filesRailMaxW),
    "--log-artifact-thread-w": px(layout.artifactThreadW),
    "--log-artifact-pad-x": px(layout.artifactPadX),
    "--log-artifact-tile-w": px(layout.artifactTileW),
    "--log-live-max-h": px(layout.liveMaxH),
    "--log-live-inner-w": px(layout.chatInnerW),
    "--log-live-cols": String(layout.liveCols),
    "--log-live-col-w": px(layout.liveColW),
    "--log-lane-gap": px(layout.laneGap),
  }
}

export type LogLayoutSnapshot = {
  mobile: boolean
  scale: number
  contentW: number
  contentH: number
  chatInnerW: number
  chatPadX: number
  artifactPadX: number
  artifactInnerW: number
  liveMaxH: number
  liveCols: 1 | 2 | 3
  liveColW: number
  laneGap: number
}

export function logLayoutSnapshot(
  layout: Pick<
    LogLayout,
    | "isMobile"
    | "scale"
    | "contentW"
    | "contentH"
    | "chatInnerW"
    | "chatPadX"
    | "artifactPadX"
    | "artifactInnerW"
    | "liveMaxH"
    | "liveCols"
    | "liveColW"
    | "laneGap"
  >,
): LogLayoutSnapshot {
  return {
    mobile: layout.isMobile === 1,
    scale: round2(layout.scale),
    contentW: round2(layout.contentW),
    contentH: round2(layout.contentH),
    chatInnerW: round2(layout.chatInnerW),
    chatPadX: round2(layout.chatPadX),
    artifactPadX: round2(layout.artifactPadX),
    artifactInnerW: round2(layout.artifactInnerW),
    liveMaxH: round2(layout.liveMaxH),
    liveCols: layout.liveCols,
    liveColW: round2(layout.liveColW),
    laneGap: round2(layout.laneGap),
  }
}

/** Zero-specificity `:where(:root)` stylesheet for sandboxed artifact and live block iframes. */
export function logLayoutFrameCss(layout: Parameters<typeof logLayoutCssVars>[0]): string {
  const vars = logLayoutCssVars(layout)
  const decls = [
    `--log-chat-px:${vars["--log-chat-px"]}`,
    `--log-content-w:${vars["--log-content-w"]}`,
    `--log-content-h:${vars["--log-content-h"]}`,
    `--log-artifact-pad-x:${vars["--log-artifact-pad-x"]}`,
    `--log-artifact-tile-w:${vars["--log-artifact-tile-w"]}`,
    `--log-live-max-h:${vars["--log-live-max-h"]}`,
    `--log-live-inner-w:${vars["--log-live-inner-w"]}`,
    `--log-live-cols:${vars["--log-live-cols"]}`,
    `--log-live-col-w:${vars["--log-live-col-w"]}`,
    `--log-lane-gap:${vars["--log-lane-gap"]}`,
  ]
  return `:where(:root){${decls.join(";")}}`
}
