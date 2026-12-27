import { describe, expect, test } from "bun:test"
import { createStageTimeline, markStage, parseStageArg, STAGES } from "./preview-loop"

describe("preview-loop stage timeline", () => {
  test("tracks all 8 end-to-end dev-loop stages and computes deltas & totals", () => {
    expect(STAGES).toEqual([
      "request",
      "admit",
      "first_edit",
      "preview",
      "check",
      "pr",
      "merge",
      "publication",
    ])
    let tl = createStageTimeline({ request: 1000, admit: 2500, first_edit: 7500 })
    tl = markStage(tl, "preview", 18_500)
    tl = markStage(tl, "check", 21_000)
    tl = markStage(tl, "pr", 29_000)
    tl = markStage(tl, "merge", 65_000)
    tl = markStage(tl, "publication", 82_000)

    expect(tl.deltasMs["request->admit"]).toBe(1500)
    expect(tl.deltasMs["admit->first_edit"]).toBe(5000)
    expect(tl.deltasMs["first_edit->preview"]).toBe(11_000)
    expect(tl.totalsMs.requestToPreview).toBe(17_500)
    expect(tl.totalsMs.firstEditToPreview).toBe(11_000)
    expect(tl.totalsMs.requestToPr).toBe(28_000)
    expect(tl.totalsMs.requestToPublication).toBe(81_000)
  })

  test("parseStageArg parses valid stages and rejects unknown names", () => {
    expect(parseStageArg("request=1000")).toEqual({ stage: "request", at: 1000 })
    expect(parseStageArg("preview=now", 5555)).toEqual({ stage: "preview", at: 5555 })
    expect(parseStageArg("bogus=1000")).toBeNull()
    expect(parseStageArg("request=notanumber")).toBeNull()
  })
})
