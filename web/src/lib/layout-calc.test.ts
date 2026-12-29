import { describe, expect, test } from "bun:test"
import {
  densityLaneGap,
  evalDual,
  evalExact,
  evalInterval,
  evalLogLayout,
  evalSmooth,
  findDiscontinuities,
  LEGACY_TODOS_IR,
  LOG_GEOMETRY_DEFAULTS,
  LOG_LAYOUT_IR,
  logLayoutCssVars,
  logLayoutFrameCss,
  logLayoutSnapshot,
  optimizeProps,
  proveInvariant,
  type Box,
} from "@/lib/layout-calc"
import { buildLiveBridge, liveHeight } from "@/lib/liveSend"

const CONTINUOUS_VIEWPORT_BOX: Box = {
  W: [360, 2560],
  H: [480, 1600],
  scale: [0.85, 1.2],
  minLaneW: [LOG_GEOMETRY_DEFAULTS.minLaneW, LOG_GEOMETRY_DEFAULTS.minLaneW],
}

describe("Calculus of Interfaces — interval-arithmetic proofs over continuous box", () => {
  test("proves zero horizontal overflow, vertical budget, and laneWidth >= 240*scale across W∈[360,2560], H∈[480,1600], scale∈[0.85,1.2]", () => {
    const t0 = performance.now()
    for (const maxLanes of [3, 4] as const) {
      for (const density of ["compact", "comfortable", "spacious"] as const) {
        const laneGap = densityLaneGap(density)
        const box: Box = {
          ...CONTINUOUS_VIEWPORT_BOX,
          maxLanes: [maxLanes, maxLanes],
          laneGap: [laneGap, laneGap],
        }

        // 1. Zero horizontal overflow everywhere in the continuous 3D box
        const overflow = proveInvariant(LOG_LAYOUT_IR, box, "overflowSlack")
        expect(overflow.status).toBe("proven")

        // 2. Vertical shell budget exact: headerH + tabBarH + contentH <= H everywhere
        const vertical = proveInvariant(LOG_LAYOUT_IR, box, "verticalSlack")
        expect(vertical.status).toBe("proven")

        // 3. Minimum content height >= 372px everywhere in H∈[480,1600]
        const iv = evalInterval(LOG_LAYOUT_IR, box)
        expect(iv.contentH[0]).toBeGreaterThanOrEqual(372)

        // 4. Every lane stays >= minLaneW * scale everywhere (ZERO squeeze zones!)
        const lane = proveInvariant(LOG_LAYOUT_IR, box, "laneSlack")
        expect(lane.status).toBe("proven")
      }
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(1500)
  })

  test("proves mobile tap target widths across W∈[360,640]", () => {
    const mobileBox: Box = {
      W: [360, 640],
      H: [480, 932],
      scale: [0.85, 1.2],
      maxLanes: [4, 4],
      minLaneW: [240, 240],
      laneGap: [12, 12],
    }
    const iv = evalInterval(LOG_LAYOUT_IR, mobileBox)
    expect(iv.isMobile).toEqual([1, 1])
    expect(iv.cols).toEqual([1, 1])
    expect(iv.mobileTabW[0]).toBeGreaterThanOrEqual(77) // >= 72px comfortable 4-tab mobile target
    expect(iv.mobileNavW[0]).toBeGreaterThanOrEqual(68.8) // >= 56px bottom nav target
  })

  test("catches real squeeze zones in legacy Tailwind breakpoints (md:grid-cols-3 at 768px & xl:grid-cols-4 at 1280px@1.2x)", () => {
    // 3-lane board with legacy md:grid-cols-3 crushes lanes to 206.7px at W=768px
    const box3: Box = {
      ...CONTINUOUS_VIEWPORT_BOX,
      maxLanes: [3, 3],
      laneGap: [12, 12],
    }
    const proof3 = proveInvariant(LEGACY_TODOS_IR, box3, "laneSlack")
    expect(proof3.status).toBe("falsified")
    expect(proof3.counterexample).toBeDefined()
    expect(proof3.counterexample!.value).toBeLessThan(0)

    const at768 = evalExact(LEGACY_TODOS_IR, { W: 768, H: 900, scale: 1, maxLanes: 3, minLaneW: 240, laneGap: 12 })
    expect(at768.cols).toBe(3)
    expect(at768.laneWidth).toBeCloseTo((768 - 76 - 48 - 24) / 3, 5) // 206.67px < 240px!

    // Compiled IR fixes W=768 cleanly to 2 columns (316px each)
    const fixed768 = evalLogLayout({ W: 768, H: 900, scale: 1, showFourthLane: false })
    expect(fixed768.cols).toBe(2)
    expect(fixed768.laneWidth).toBeCloseTo(316, 5)

    // 4-lane board at W=1280 with scale=1.2 crushes legacy xl:grid-cols-4 below 288px
    const legacy1280 = evalExact(LEGACY_TODOS_IR, { W: 1280, H: 900, scale: 1.2, maxLanes: 4, minLaneW: 240, laneGap: 12 })
    expect(legacy1280.cols).toBe(4)
    expect(legacy1280.laneSlack).toBeLessThan(0) // 280px < 288px

    const fixed1280 = evalLogLayout({ W: 1280, H: 900, scale: 1.2, showFourthLane: true })
    expect(fixed1280.cols).toBe(3)
    expect(fixed1280.laneSlack).toBeGreaterThanOrEqual(0)
  })
})

describe("Calculus of Interfaces — dual-number autodiff & algebraic discontinuity discovery", () => {
  test("computes exact velocities ∂laneWidth/∂W = 1/k inside each cell and 0 past maxBoardW cap", () => {
    const base = { H: 900, scale: 1, maxLanes: 4, minLaneW: 240, laneGap: 12 }

    // 2-col cell (W=768): velocity = 1/2
    const d2 = evalDual(LOG_LAYOUT_IR, { ...base, W: 768 }, "W")
    expect(d2.cols[0]).toBe(2)
    expect(d2.laneWidth[1]).toBeCloseTo(0.5, 10)

    // 3-col cell (W=960): velocity = 1/3
    const d3 = evalDual(LOG_LAYOUT_IR, { ...base, W: 960 }, "W")
    expect(d3.cols[0]).toBe(3)
    expect(d3.laneWidth[1]).toBeCloseTo(1 / 3, 10)

    // 4-col cell (W=1300): velocity = 1/4
    const d4 = evalDual(LOG_LAYOUT_IR, { ...base, W: 1300 }, "W")
    expect(d4.cols[0]).toBe(4)
    expect(d4.laneWidth[1]).toBeCloseTo(0.25, 10)

    // Past max-w-[1440px] cap (W=1800 > 1440 + 76 + 48 = 1564): velocity = 0
    const dCap = evalDual(LOG_LAYOUT_IR, { ...base, W: 1800 }, "W")
    expect(dCap.cols[0]).toBe(4)
    expect(dCap.boardInnerW[0]).toBe(1440)
    expect(dCap.laneWidth[1]).toBe(0)
  })

  test("discovers all visual jumps and derivative bends along W∈[360,2000] without screen sampling", () => {
    const env = { W: 1000, H: 900, scale: 1, maxLanes: 4, minLaneW: 240, laneGap: 12 }
    const disc = findDiscontinuities(LOG_LAYOUT_IR, env, "W", [360, 2000], "laneWidth")

    const jumps = disc.filter((d) => d.kind === "jump").map((d) => Math.round(d.x))
    const bends = disc.filter((d) => d.kind === "bend").map((d) => Math.round(d.x))

    // Exact jumps: 640 (mobile->desktop 2-col), 868 (2->3 col), 1120 (3->4 col)
    expect(jumps).toEqual([640, 868, 1120])
    // Exact derivative bend: 1564 (boardInnerW hits max-w-[1440px] cap, slope 0.25 -> 0)
    expect(bends).toEqual([1564])
    const capBend = disc.find((d) => d.kind === "bend")!
    expect(capBend.slopeBefore).toBeCloseTo(0.25, 4)
    expect(capBend.slopeAfter).toBeCloseTo(0, 4)
  })
})

describe("Calculus of Interfaces — softened sigmoid & gradient descent", () => {
  test("softened σ_τ glides smoothly through column wraps and converges to exact f as τ -> 0", () => {
    const base = { H: 900, scale: 1, maxLanes: 4, minLaneW: 240, laneGap: 12 }
    // At exact 2->3 wrap threshold W=868, exact jumps 2 -> 3 while soft σ_τ is strictly between 2 and 3
    const softAtWrap = evalSmooth(LOG_LAYOUT_IR, { ...base, W: 868 }, 12)
    expect(softAtWrap.cols).toBeGreaterThan(2.2)
    expect(softAtWrap.cols).toBeLessThan(2.8)

    // Away from discontinuities, small τ matches exact layout tightly
    const exact1200 = evalExact(LOG_LAYOUT_IR, { ...base, W: 1200 })
    const tight1200 = evalSmooth(LOG_LAYOUT_IR, { ...base, W: 1200 }, 0.25)
    expect(tight1200.cols).toBeCloseTo(exact1200.cols, 6)
    expect(tight1200.laneWidth).toBeCloseTo(exact1200.laneWidth, 4)
  })

  test("gradient descent tunes laneGap to hit a target 4-column lane width at 1440px", () => {
    // At W=1440 desktop: boardInnerW = 1440 - 76 - 48 = 1316; 4 cols -> w4 = (1316 - 3*gap)/4 = 329 - 0.75*gap.
    // Target laneWidth = 320px => optimal gap = 12px. Start from gap=24px and solve via autodiff!
    const base = { W: 1440, H: 900, scale: 1, maxLanes: 4, minLaneW: 240, laneGap: 24 }
    const { env } = optimizeProps(
      LOG_LAYOUT_IR,
      base,
      { laneGap: [4, 32] },
      (vals) => {
        const [w, dw] = vals.laneWidth
        const diff = w - 320
        return [0.5 * diff * diff, diff * dw]
      },
      { lr: 0.4, steps: 60, tau: 2 },
    )
    expect(env.laneGap).toBeCloseTo(12, 2)
  })

  test("visual.geometry.* continuous config inputs differentiate cleanly and stay proven across configured ranges", () => {
    // Past maxBoardW cap at W=2000: ∂laneWidth/∂maxBoardW = 1/4 in 4-col mode
    const dBoard = evalDual(
      LOG_LAYOUT_IR,
      { W: 2000, H: 900, scale: 1, maxLanes: 4, minLaneW: 240, laneGap: 12, maxBoardW: 1440, railW: 76 },
      "maxBoardW",
    )
    expect(dBoard.cols[0]).toBe(4)
    expect(dBoard.laneWidth[1]).toBeCloseTo(0.25, 10)

    // Uncapped desktop at W=1300: widening railW reduces laneWidth by -1/4
    const dRail = evalDual(
      LOG_LAYOUT_IR,
      { W: 1300, H: 900, scale: 1, maxLanes: 4, minLaneW: 240, laneGap: 12, maxBoardW: 1440, railW: 76 },
      "railW",
    )
    expect(dRail.cols[0]).toBe(4)
    expect(dRail.laneWidth[1]).toBeCloseTo(-0.25, 10)

    // Wide chat at W=2200: ∂chatInnerW/∂maxChatW = 1
    const dChat = evalDual(
      LOG_LAYOUT_IR,
      { W: 2200, H: 900, scale: 1, maxLanes: 3, maxChatW: 1600, railW: 76 },
      "maxChatW",
    )
    expect(dChat.chatInnerW[1]).toBeCloseTo(1, 10)

    // evalLogLayout honors geometry overrides cleanly (including flush laneGap=0)
    const custom = evalLogLayout({
      W: 1800,
      H: 900,
      scale: 1,
      showFourthLane: true,
      geometry: { minLaneW: 200, laneGap: 0, maxBoardW: 1600, maxChatW: 1400, railW: 96 },
    })
    expect(custom.railW).toBe(96)
    expect(custom.laneGap).toBe(0)
    expect(custom.boardInnerW).toBe(1600)
    expect(custom.cols).toBe(4)
    expect(custom.laneWidth).toBeCloseTo(400, 6)

    // Interval proofs hold across continuous 9D visual.geometry.* parameter ranges
    const fullBox: Box = {
      W: [360, 2560],
      H: [480, 1600],
      scale: [0.85, 1.2],
      maxLanes: [4, 4],
      minLaneW: [180, 260],
      laneGap: [0, 24],
      maxBoardW: [960, 2000],
      maxChatW: [960, 2000],
      railW: [48, 120],
    }
    expect(proveInvariant(LOG_LAYOUT_IR, fullBox, "overflowSlack").status).toBe("proven")
    expect(proveInvariant(LOG_LAYOUT_IR, fullBox, "laneSlack").status).toBe("proven")

    // On desktop W >= 641, wider minLaneW up to 320px at 1.2x scale is also proven squeeze-free
    const desktopBox: Box = { ...fullBox, W: [641, 2560], minLaneW: [200, 320] }
    expect(proveInvariant(LOG_LAYOUT_IR, desktopBox, "overflowSlack").status).toBe("proven")
    expect(proveInvariant(LOG_LAYOUT_IR, desktopBox, "laneSlack").status).toBe("proven")
  })
})

const SHELL_INVARIANTS = [
  "chatMeasureSlack",
  "chatOverflowSlack",
  "modalWideOverflowSlack",
  "modalWideVerticalSlack",
  "modalNarrowOverflowSlack",
  "modalNarrowVerticalSlack",
  "pageNarrowOverflowSlack",
  "modalInnerReadableSlack",
  "toposBodySlack",
  "almanacOverflowSlack",
] as const

describe("Calculus of Interfaces — chat column, Modal bounds and ToposShell geometry", () => {
  test("proves every shell invariant across the continuous 3D box W∈[360,2560] × H∈[480,1600] × scale∈[0.85,1.2]", () => {
    for (const maxLanes of [3, 4] as const) {
      const box: Box = { ...CONTINUOUS_VIEWPORT_BOX, maxLanes: [maxLanes, maxLanes], laneGap: [12, 12] }
      for (const inv of SHELL_INVARIANTS) {
        const proof = proveInvariant(LOG_LAYOUT_IR, box, inv)
        expect({ inv, status: proof.status }).toEqual({ inv, status: "proven" })
      }
    }
  })

  test("proves every shell invariant across the continuous 9D visual.geometry.* box", () => {
    const fullBox: Box = {
      W: [360, 2560],
      H: [480, 1600],
      scale: [0.85, 1.2],
      maxLanes: [4, 4],
      minLaneW: [180, 260],
      laneGap: [0, 24],
      maxBoardW: [960, 2000],
      maxChatW: [960, 2000],
      railW: [48, 120],
    }
    for (const inv of SHELL_INVARIANTS) {
      const proof = proveInvariant(LOG_LAYOUT_IR, fullBox, inv)
      expect({ inv, status: proof.status }).toEqual({ inv, status: "proven" })
    }
  })

  test("chat padding is continuous in W (no breakpoint jumps) and clamps to [16, 48]", () => {
    const env = { W: 1000, H: 900, scale: 1, maxLanes: 3, minLaneW: 240, laneGap: 12 }
    const disc = findDiscontinuities(LOG_LAYOUT_IR, env, "W", [700, 2400], "chatPadX")
    expect(disc.filter((d) => d.kind === "jump")).toEqual([])
    for (let W = 360; W <= 2560; W += 7) {
      const pad = evalExact(LOG_LAYOUT_IR, { ...env, W }).chatPadX
      expect(pad).toBeGreaterThanOrEqual(16)
      expect(pad).toBeLessThanOrEqual(48)
    }
    const slope = evalDual(LOG_LAYOUT_IR, { ...env, W: 1000 }, "W")
    expect(slope.chatPadX[1]).toBeCloseTo(0.04, 10)
  })

  test("exact chat, modal and topos outputs", () => {
    const phone = evalLogLayout({ W: 390, H: 844 })
    expect(phone.railW).toBeCloseTo(0, 9)
    expect(phone.chatPadX).toBeCloseTo(16, 9)
    expect(phone.chatColW).toBeCloseTo(390, 9)
    expect(phone.chatInnerW).toBeCloseTo(358, 9)
    expect(phone.chatMeasureSlack).toBeCloseTo(78, 9)
    expect(phone.chatOverflowSlack).toBeCloseTo(0, 9)
    expect(phone.modalWideW).toBeCloseTo(374.4, 6)
    expect(phone.modalWideH).toBeCloseTo(776.48, 6)
    expect(phone.modalNarrowW).toBeCloseTo(366.6, 6)
    expect(phone.modalNarrowH).toBeCloseTo(759.6, 6)
    expect(phone.pageNarrowW).toBeCloseTo(390, 9)
    expect(phone.toposHeaderH).toBeCloseTo(92, 9)
    expect(phone.toposBodyH).toBeCloseTo(844 - 52 - 56 - 92, 9)
    expect(phone.almanacPadX).toBeCloseTo(12, 9)
    expect(phone.almanacInnerW).toBeCloseTo(366, 9)
    expect(phone.almanacOverflowSlack).toBeCloseTo(0, 9)

    const laptop = evalLogLayout({ W: 1280, H: 800 })
    expect(laptop.contentW).toBeCloseTo(1204, 9)
    expect(laptop.chatPadX).toBeCloseTo(0.04 * 1204 - 4, 6)
    expect(laptop.chatColW).toBeCloseTo(1204, 9)
    expect(laptop.chatInnerW).toBeCloseTo(1204 - 2 * (0.04 * 1204 - 4), 6)
    expect(laptop.modalWideW).toBeCloseTo(1228.8, 6)
    expect(laptop.modalWideH).toBeCloseTo(736, 9)
    expect(laptop.modalNarrowW).toBeCloseTo(720, 9)
    expect(laptop.modalNarrowH).toBeCloseTo(720, 9)
    expect(laptop.pageNarrowW).toBeCloseTo(768, 9)
    expect(laptop.pageNarrowOverflowSlack).toBeCloseTo(1204 - 768, 9)
    expect(laptop.modalInnerReadableSlack).toBeCloseTo(400, 9)
    expect(laptop.toposHeaderH).toBeCloseTo(52, 9)
    expect(laptop.toposBodyH).toBeCloseTo(800 - 52 - 52, 9)
    expect(laptop.toposBodySlack).toBeCloseTo(800 - 52 - 52 - 240, 9)
    expect(laptop.almanacPadX).toBeCloseTo(24, 9)
    expect(laptop.almanacInnerW).toBeCloseTo(1152, 9)

    const wide = evalLogLayout({ W: 2560, H: 1600 })
    expect(wide.chatPadX).toBeCloseTo(48, 9)
    expect(wide.chatColW).toBeCloseTo(1600, 9)
    expect(wide.chatInnerW).toBeCloseTo(1504, 9)
    expect(wide.chatOverflowSlack).toBeCloseTo(2560 - 76 - 1600, 9)
    expect(wide.modalWideW).toBeCloseTo(1680, 9)
    expect(wide.modalWideH).toBeCloseTo(1100, 9)
    expect(wide.modalNarrowH).toBeCloseTo(860, 9)
    expect(wide.modalWideVerticalSlack).toBeCloseTo(500, 9)
    expect(wide.almanacOverflowSlack).toBeCloseTo(2484 - 1152 - 48, 9)
  })

  test("logLayoutCssVars emits the compiled geometry as px custom properties", () => {
    expect(logLayoutCssVars(evalLogLayout({ W: 2560, H: 1600 }))).toEqual({
      "--log-chat-px": "48px",
      "--log-modal-wide-w": "1680px",
      "--log-modal-wide-h": "1100px",
      "--log-modal-narrow-w": "720px",
      "--log-modal-narrow-h": "860px",
      "--log-page-narrow-w": "768px",
      "--log-almanac-max-w": "1152px",
      "--log-almanac-px": "24px",
      "--log-content-w": "2484px",
      "--log-content-h": "1548px",
      "--log-files-col-w": "192px",
      "--log-files-rail-max-w": "1092.96px",
      "--log-artifact-thread-w": "560px",
      "--log-artifact-pad-x": "32px",
      "--log-artifact-tile-w": "84px",
      "--log-live-max-h": "960px",
      "--log-live-inner-w": "1504px",
      "--log-live-cols": "3",
      "--log-live-col-w": "493.33px",
      "--log-lane-gap": "12px",
    })
    expect(logLayoutCssVars(evalLogLayout({ W: 390, H: 844 }))).toEqual({
      "--log-chat-px": "16px",
      "--log-modal-wide-w": "374.4px",
      "--log-modal-wide-h": "776.48px",
      "--log-modal-narrow-w": "366.6px",
      "--log-modal-narrow-h": "759.6px",
      "--log-page-narrow-w": "390px",
      "--log-almanac-max-w": "366px",
      "--log-almanac-px": "12px",
      "--log-content-w": "390px",
      "--log-content-h": "736px",
      "--log-files-col-w": "192px",
      "--log-files-rail-max-w": "0px",
      "--log-artifact-thread-w": "0px",
      "--log-artifact-pad-x": "12px",
      "--log-artifact-tile-w": "84px",
      "--log-live-max-h": "506.4px",
      "--log-live-inner-w": "358px",
      "--log-live-cols": "1",
      "--log-live-col-w": "358px",
      "--log-lane-gap": "12px",
    })
  })
})

const ARTIFACT_LIVE_INVARIANTS = [
  "filesWorkspaceSlack",
  "filesRailOverflowSlack",
  "artifactThreadSlack",
  "artifactDocSlack",
  "artifactSplitOverflowSlack",
  "artifactOverflowSlack",
  "liveVerticalSlack",
  "liveMinHeightSlack",
  "liveOverflowSlack",
  "liveColSlack",
] as const

describe("Calculus of Interfaces — Artifacts & Live Block geometry", () => {
  test("proves every Artifacts & Live Block invariant across the continuous 3D viewport box", () => {
    for (const maxLanes of [3, 4] as const) {
      const box: Box = { ...CONTINUOUS_VIEWPORT_BOX, maxLanes: [maxLanes, maxLanes], laneGap: [12, 12] }
      for (const inv of ARTIFACT_LIVE_INVARIANTS) {
        const proof = proveInvariant(LOG_LAYOUT_IR, box, inv)
        expect({ inv, status: proof.status }).toEqual({ inv, status: "proven" })
      }
    }
  })

  test("proves every Artifacts & Live Block invariant across the continuous 9D visual.geometry.* box", () => {
    const fullBox: Box = {
      W: [360, 2560],
      H: [480, 1600],
      scale: [0.85, 1.2],
      maxLanes: [4, 4],
      minLaneW: [180, 260],
      laneGap: [0, 24],
      maxBoardW: [960, 2000],
      maxChatW: [960, 2000],
      railW: [48, 120],
    }
    for (const inv of ARTIFACT_LIVE_INVARIANTS) {
      const proof = proveInvariant(LOG_LAYOUT_IR, fullBox, inv)
      expect({ inv, status: proof.status }).toEqual({ inv, status: "proven" })
    }
  })

  test("artifactPadX is continuous in W (no breakpoint jumps) and clamps to [12, 32]", () => {
    const env = { W: 800, H: 900, scale: 1, maxLanes: 3, minLaneW: 240, laneGap: 12 }
    const disc = findDiscontinuities(LOG_LAYOUT_IR, env, "W", [650, 2400], "artifactPadX")
    expect(disc.filter((d) => d.kind === "jump")).toEqual([])
    for (let W = 360; W <= 2560; W += 7) {
      const pad = evalExact(LOG_LAYOUT_IR, { ...env, W }).artifactPadX
      expect(pad).toBeGreaterThanOrEqual(12)
      expect(pad).toBeLessThanOrEqual(32)
    }
    const slope = evalDual(LOG_LAYOUT_IR, { ...env, W: 800 }, "W")
    expect(slope.artifactPadX[1]).toBeCloseTo(0.03, 10)
  })

  test("narrow desktop protects Files workspace >= 360px and ArtifactView split panes >= 240/320px", () => {
    const narrow = evalLogLayout({ W: 700, H: 800, scale: 1.1 })
    expect(narrow.contentW).toBeCloseTo(624, 9)
    expect(narrow.filesRailMaxW).toBeCloseTo(264, 9) // 624 - 360 (tighter than 44% = 274.56)
    expect(narrow.contentW - narrow.filesRailMaxW).toBeCloseTo(360, 9)
    expect(narrow.filesColW).toBeCloseTo(192 * 1.1, 6)
    expect(narrow.artifactTileW).toBeCloseTo(84 * 1.1, 6)
    expect(narrow.artifactThreadW).toBeCloseTo(0.38 * 700 * 0.96, 6)
    expect(narrow.artifactThreadW).toBeGreaterThanOrEqual(240)
    expect(narrow.artifactDocW).toBeGreaterThanOrEqual(320)
    expect(narrow.artifactThreadShare).toBeCloseTo(0.38, 3)

    const studio = evalLogLayout({ W: 2560, H: 1440 })
    expect(studio.artifactThreadW).toBeCloseTo(560, 9)
    expect(studio.artifactThreadShare).toBeCloseTo(560 / 1680, 3)
  })

  test("sandboxed frame bridge propagates compiled --log-* CSS vars, snapshot, and liveMaxH", () => {
    const phone = evalLogLayout({ W: 390, H: 844, density: "compact" })
    const frameCss = logLayoutFrameCss(phone)
    const snap = logLayoutSnapshot(phone)
    expect(frameCss).toContain(":where(:root){")
    expect(frameCss).toContain("--log-artifact-pad-x:12px")
    expect(frameCss).toContain("--log-live-cols:1")
    expect(frameCss).toContain("--log-lane-gap:8px")
    expect(snap).toEqual({
      mobile: true,
      scale: 1,
      contentW: 390,
      contentH: 736,
      chatInnerW: 358,
      chatPadX: 16,
      artifactPadX: 12,
      artifactInnerW: 366,
      liveMaxH: 506.4,
      liveCols: 1,
      liveColW: 358,
      laneGap: 8,
    })

    const bridge = buildLiveBridge({ dark: true, mobile: true, layoutCss: frameCss, geometry: snap })
    expect(bridge).toContain('<style id="log-layout-vars">')
    expect(bridge).toContain("--log-live-max-h:506.4px")
    expect(bridge).toContain("get layout()")
    expect(bridge).toContain("onLayout:")
    expect(bridge).toContain('"liveMaxH":506.4')
    expect(liveHeight(800, true, phone.liveMaxH)).toBe("min(800px, 506.4px)")
  })
})
