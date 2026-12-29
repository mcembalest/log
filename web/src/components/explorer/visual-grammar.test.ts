import { describe, expect, it } from "bun:test"
import {
  classifyFlowKind,
  cubicChevrons,
  EDGE_GRAMMAR,
  inferClientBrand,
  layoutPrincipalBars,
  PRINCIPAL_BAR_THICKNESS,
  PRINCIPAL_MIN_NONZERO,
} from "./visual-grammar"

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
