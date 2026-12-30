import { describe, expect, it } from "bun:test"
import {
  classifyTimelineWheel,
  MIN_WINDOW_SPAN_MS,
  parseDurationMs,
  parseSheafSpan,
  parseTimelineQuery,
  removeQueryChip,
  sheafSpanDurationMs,
  slideTimeWindow,
  toggleQueryToken,
  zoomTimeWindow,
} from "./sheaf-query"

describe("sheaf-query: structured general query parser", () => {
  it("parses room, kind, app, state, truth, has, last, quoted values, and free text", () => {
    const q = parseTimelineQuery('room:"Music Videos" kind:request app:claude state:running truth:incorporated has:workers last:6h graceland')
    expect(q.rooms).toEqual(["music videos"])
    expect(q.kinds).toEqual(["request"])
    expect(q.apps).toEqual(["claude"])
    expect(q.states).toEqual(["running"])
    expect(q.truths).toEqual(["incorporated"])
    expect(q.has).toEqual(["workers"])
    expect(q.lastMs).toBe(6 * 3_600_000)
    expect(q.terms).toEqual(["graceland"])
    expect(q.chips.length).toBe(7)
  })

  it("maps ask/report/fyi aliases cleanly and toggles/removes chips", () => {
    expect(parseTimelineQuery("kind:ask kind:report kind:fyi").kinds).toEqual(["request", "support", "context"])
    expect(parseDurationMs("15m")).toBe(900_000)
    expect(parseDurationMs("2.5h")).toBe(9_000_000)
    expect(parseDurationMs("3d")).toBe(3 * 86_400_000)

    const added = toggleQueryToken("sheaf", "kind", "request")
    expect(added).toBe("sheaf kind:request")
    const removed = toggleQueryToken(added, "kind", "request")
    expect(removed).toBe("sheaf")
    expect(removeQueryChip('room:"Log room" kind:support', 'room:"Log room"')).toBe("kind:support")
  })
})

describe("sheaf-query: zoom and slide", () => {
  const bounds = { start: 1_700_000_000_000, end: 1_700_000_000_000 + 24 * 3_600_000 }

  it("zooms around anchor timestamp without drifting or violating bounds", () => {
    const anchor = bounds.start + 18 * 3_600_000 // 75% into the day
    const z1 = zoomTimeWindow(bounds, anchor, 0.5, bounds)
    expect(z1.end - z1.start).toBeCloseTo(12 * 3_600_000, -3)
    // Anchor remains at 75% of the zoomed window
    expect((anchor - z1.start) / (z1.end - z1.start)).toBeCloseTo(0.75, 2)
    expect(z1.start).toBeGreaterThanOrEqual(bounds.start)
    expect(z1.end).toBeLessThanOrEqual(bounds.end)

    // Extreme zoom respects minimum 1-minute span
    const tiny = zoomTimeWindow(bounds, anchor, 1e-6, bounds)
    expect(tiny.end - tiny.start).toBe(MIN_WINDOW_SPAN_MS)
  })

  it("slides smoothly while preserving span and clamping cleanly to bounds", () => {
    const win = { start: bounds.start + 6 * 3_600_000, end: bounds.start + 12 * 3_600_000 }
    const right = slideTimeWindow(win, 20 * 3_600_000, bounds)
    expect(right.end).toBe(bounds.end)
    expect(right.end - right.start).toBe(6 * 3_600_000)

    const left = slideTimeWindow(win, -20 * 3_600_000, bounds)
    expect(left.start).toBe(bounds.start)
    expect(left.end - left.start).toBe(6 * 3_600_000)
  })

  it("parses sheaf spans including 1h, 7h, and all", () => {
    expect(parseSheafSpan("1h")).toBe("1h")
    expect(parseSheafSpan("7h")).toBe("7h")
    expect(parseSheafSpan("1")).toBe("1")
    expect(parseSheafSpan("7")).toBe("7")
    expect(parseSheafSpan("30")).toBe("30")
    expect(parseSheafSpan("90")).toBe("90")
    expect(parseSheafSpan("all")).toBe("all")
    expect(parseSheafSpan("bogus")).toBe("1")
    expect(parseSheafSpan(undefined)).toBe("1")

    expect(sheafSpanDurationMs("1h")).toBe(3_600_000)
    expect(sheafSpanDurationMs("7h")).toBe(7 * 3_600_000)
    expect(sheafSpanDurationMs("1")).toBeNull()
    expect(sheafSpanDurationMs("all")).toBeNull()

  })

  it("preserves native vertical wheel scroll in scroll mode while supporting pinch/ctrl zoom and horizontal pan", () => {
    // Plain vertical wheel over tracks in Scroll mode MUST NOT be hijacked.
    expect(classifyTimelineWheel({ fit: false, deltaX: 0, deltaY: 120, shiftKey: false, ctrlKey: false, metaKey: false })).toBe("scroll")
    // Pinch / Ctrl+wheel / Meta+wheel zooms time in Scroll mode.
    expect(classifyTimelineWheel({ fit: false, deltaX: 0, deltaY: -40, shiftKey: false, ctrlKey: true, metaKey: false })).toBe("zoom")
    expect(classifyTimelineWheel({ fit: false, deltaX: 0, deltaY: -40, shiftKey: false, ctrlKey: false, metaKey: true })).toBe("zoom")
    // Horizontal wheel / Shift+wheel pans time in Scroll mode.
    expect(classifyTimelineWheel({ fit: false, deltaX: 80, deltaY: 10, shiftKey: false, ctrlKey: false, metaKey: false })).toBe("pan")
    expect(classifyTimelineWheel({ fit: false, deltaX: 0, deltaY: 80, shiftKey: true, ctrlKey: false, metaKey: false })).toBe("pan")
    // Fit mode (no vertical scrollbar) still zooms time on plain vertical wheel.
    expect(classifyTimelineWheel({ fit: true, deltaX: 0, deltaY: -100, shiftKey: false, ctrlKey: false, metaKey: false })).toBe("zoom")
  })
})
