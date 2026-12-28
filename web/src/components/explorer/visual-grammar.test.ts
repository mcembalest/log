import { describe, expect, it } from "bun:test"
import {
  buildFlexibleTimeMapper,
  classifyFlowKind,
  cubicChevrons,
  EDGE_GRAMMAR,
  flexibleTimeScale,
  inferClientBrand,
  layoutPrincipalBars,
  PRINCIPAL_BAR_THICKNESS,
  PRINCIPAL_MIN_NONZERO,
} from "./visual-grammar"

describe("visual-grammar: flexibleTimeScale & buildFlexibleTimeMapper", () => {
  it("preserves strict monotonicity without forcing equal steps for equal time", () => {
    const t0 = 1_700_000_000_000
    const t1 = t0 + 5 * 60_000 // +5 min
    const t2 = t1 + 10 * 60_000 // +10 min
    const t3 = t2 + 3 * 86_400_000 // +3 days

    const map = flexibleTimeScale([t3, t1, t0, t1, t2], 240)
    const p0 = map.get(t0)!
    const p1 = map.get(t1)!
    const p2 = map.get(t2)!
    const p3 = map.get(t3)!

    expect(p0).toBe(240)
    expect(p1).toBeGreaterThan(p0)
    expect(p2).toBeGreaterThan(p1)
    expect(p3).toBeGreaterThan(p2)
    // 3-day gap is capped at 120 rather than dwarfing the 5-min and 10-min intervals.
    expect(p3 - p2).toBeLessThanOrEqual(120)
    expect(p1 - p0).toBeGreaterThan(24)
  })

  it("keeps tick positions steady and timestamps smooth across continuous Linear<->Flex warp over large idle gaps", () => {
    const t0 = 1_700_000_000_000
    // Two dense bursts separated by an 8-hour idle gap.
    const times = [
      t0,
      t0 + 60_000,
      t0 + 120_000,
      t0 + 8 * 3_600_000,
      t0 + 8 * 3_600_000 + 60_000,
      t0 + 8 * 3_600_000 + 120_000,
    ]
    let prevPos: number[] | null = null
    for (let step = 0; step <= 10; step++) {
      const warp = step / 10
      const m = buildFlexibleTimeMapper(times, 200, 1000, 5, warp)
      expect(m.ticks.length).toBe(5)
      const positions = m.ticks.map((tk) => tk.pos)
      // Tick positions stay strictly pinned (zero sideways snapping across the 8h idle gap).
      if (prevPos) expect(positions).toEqual(prevPos)
      prevPos = positions
      for (let i = 1; i < m.ticks.length; i++) {
        expect(m.ticks[i].at).toBeGreaterThanOrEqual(m.ticks[i - 1].at)
      }
    }
  })

  it("maps simultaneous timestamps identically and interpolates monotonically within viewport", () => {
    const t0 = 1_700_000_000_000
    const times = [t0, t0, t0 + 60_000, t0 + 120_000, t0 + 48 * 3_600_000]
    const mapper = buildFlexibleTimeMapper(times, 100, 900, 4)

    expect(mapper.toPos(t0)).toBeCloseTo(100, 4)
    expect(mapper.toPos(t0 + 48 * 3_600_000)).toBeCloseTo(900, 4)
    // Interpolated mid-point stays strictly between neighbors.
    const xA = mapper.toPos(t0 + 60_000)
    const xMid = mapper.toPos(t0 + 90_000)
    const xB = mapper.toPos(t0 + 120_000)
    expect(xMid).toBeGreaterThan(xA)
    expect(xMid).toBeLessThan(xB)
    // Generates honest phase ticks with elapsed strings on ticks after the first.
    expect(mapper.ticks.length).toBeGreaterThanOrEqual(2)
    expect(mapper.ticks[0].elapsed).toBeNull()
    expect(mapper.ticks[mapper.ticks.length - 1].elapsed).toBeTruthy()
  })
})

describe("visual-grammar: principal activity bars", () => {
  it("uses linear zero-based scale, 12x12 hollow for 0-observed, min 3 for tiny nonzero, hatched for unattributed", () => {
    const bars = layoutPrincipalBars(
      [
        { principalId: "owner", roleLabel: "Owner", observedCount: 100, strands: [] },
        { principalId: "editor", roleLabel: "Editor", observedCount: 50, strands: [] },
        { principalId: "reviewer", roleLabel: "Reviewer", observedCount: 1, strands: [] },
        { principalId: "declared-idle", roleLabel: "Observer", observedCount: 0, declaredOnly: true, strands: [] },
        { principalId: null, roleLabel: "Unattributed", observedCount: 25, strands: [] },
      ],
      160,
    )

    expect(bars[0].extent).toBe(160)
    expect(bars[1].extent).toBe(80) // exact linear half
    expect(bars[2].extent).toBe(PRINCIPAL_MIN_NONZERO) // nonzero min = 3
    expect(bars[3].hollow).toBe(true)
    expect(bars[3].extent).toBe(PRINCIPAL_BAR_THICKNESS) // 12x12 hollow
    expect(bars[4].hatched).toBe(true)
    expect(bars[4].extent).toBe(40) // linear quarter
    expect(bars[0].hatched).toBe(false)
  })
})

describe("visual-grammar: edge classification & brand marks", () => {
  it("classifies request, support, handoff, context, and separated read/send cleanly", () => {
    expect(classifyFlowKind("ask")).toBe("request")
    expect(classifyFlowKind("worker")).toBe("request")
    expect(classifyFlowKind("report")).toBe("support")
    expect(classifyFlowKind("handoff")).toBe("handoff")
    expect(classifyFlowKind("fyi")).toBe("context")
    expect(classifyFlowKind("pwa")).toBe("direct")
    expect(classifyFlowKind("read")).toBe("scoped-read")
    expect(classifyFlowKind("send")).toBe("scoped-send")

    // Support uses open triangle; request uses filled triangle; read != send.
    expect(EDGE_GRAMMAR.request.endMark).toBe("filled-tri")
    expect(EDGE_GRAMMAR.support.endMark).toBe("open-tri")
    expect(EDGE_GRAMMAR["scoped-read"].dash).toBe("4 3.5")
    expect(EDGE_GRAMMAR["scoped-send"].dash).toBeUndefined()
    expect(EDGE_GRAMMAR.handoff.chevrons).toBe(true)
    expect(EDGE_GRAMMAR.context.chevrons).toBeUndefined()
  })

  it("maps client identifiers to clean product names & marks without leaking PWA/LogGPT/LogClaude", () => {
    const web = inferClientBrand("log-web", "Log web / PWA", "web")
    expect(web.brand).toBe("chrome")
    expect(web.secondaryBrand).toBe("log")
    expect(web.productName).toBe("Log web")
    expect(web.productName).not.toMatch(/pwa/i)

    const gpt = inferClientBrand("loggpt", "LogGPT", "mcp")
    expect(gpt.brand).toBe("chatgpt")
    expect(gpt.productName).toBe("ChatGPT")

    const claude = inferClientBrand("log-claude", "LogClaude", "mcp")
    expect(claude.brand).toBe("claude")
    expect(claude.productName).toBe("Claude")

    const rex = inferClientBrand("rexcel", "Rexcel", "worker")
    expect(rex.brand).toBe("rex")
    expect(rex.productName).toBe("Rex")
  })

  it("places chevrons along long cubic handoff curves", () => {
    const pts = cubicChevrons(0, 0, 60, 0, 140, 120, 200, 120, 40)
    expect(pts.length).toBeGreaterThanOrEqual(3)
  })
})
