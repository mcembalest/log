import { describe, expect, it } from "bun:test"
import {
  classifyTimelineWheel,
  computeActivityHistogram,
  MIN_WINDOW_SPAN_MS,
  parseDurationMs,
  parseSheafSpan,
  parseTimelineQuery,
  presetSlicesForSpan,
  removeQueryChip,
  selectActivityHistogram,
  sheafSpanDurationMs,
  slideTimeWindow,
  toggleQueryToken,
  zoomTimeWindow,
} from "./sheaf-query"
import type { SheafData } from "./sheaf-layout"
import { buildFlexibleTimeMapper } from "./visual-grammar"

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

describe("sheaf-query: smooth zoom, slide, and warp invariants", () => {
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

  it("buildFlexibleTimeMapper preserves monotonicity and accurate toTime inverse across warp in [0, 1]", () => {
    const t0 = bounds.start
    const times = [t0, t0 + 10 * 60_000, t0 + 20 * 60_000, t0 + 18 * 3_600_000, bounds.end]
    for (const warp of [0, 0.35, 0.7, 1]) {
      const m = buildFlexibleTimeMapper(times, 100, 900, 5, warp)
      let prev = -Infinity
      for (const t of times) {
        const p = m.toPos(t)
        expect(p).toBeGreaterThan(prev)
        prev = p
        // Round-trip inverse stays accurate for cursor-anchored zoom
        expect(Math.abs(m.toTime(p) - t)).toBeLessThan(1000)
      }
    }
    // Linear (warp=0) places t0+18h at 75% of [100,900] = 700, while Flex (warp=1) compresses the 18h gap.
    const lin = buildFlexibleTimeMapper(times, 100, 900, 5, 0)
    const flx = buildFlexibleTimeMapper(times, 100, 900, 5, 1)
    expect(lin.toPos(t0 + 18 * 3_600_000)).toBeCloseTo(700, 0)
    expect(flx.toPos(t0 + 20 * 60_000)).toBeGreaterThan(lin.toPos(t0 + 20 * 60_000) + 100)
  })

  it("computes activity histogram bins across turns, edges, and workers", () => {
    const data: SheafData = {
      since: bounds.start,
      now: bounds.end,
      days: 1,
      root: 1,
      nodes: [
        {
          id: 1,
          title: "Main",
          home: null,
          room: true,
          state: "idle",
          turns: [{ at: bounds.start + 3_600_000, side: "in", w: 1 }],
          turnCount: 1,
          usd: 0,
          lastAt: bounds.start + 3_600_000,
          openTodos: 0,
          gates: 0,
          queuedMail: 0,
          runningWorkers: 0,
          waits: 0,
        },
      ],
      workers: [{ id: "w1", thread: 1, name: "job", status: "done", started: bounds.end - 3_600_000, ended: bounds.end - 1_800_000, cost: 0 }],
      edges: [{ id: "e1", from: 1, to: 1, at: bounds.start + 12 * 3_600_000, kind: "ask", truth: "incorporated" }],
      counts: {
        states: { running: 0, gated: 0, blocked: 0, idle: 1, muted: 0 },
        truths: { incorporated: 1, read: 0, submitted: 0, queued: 0, unknown: 0 },
        activeWorkers: 0,
      },
    }
    const bins = computeActivityHistogram(data, 24)
    expect(bins.length).toBe(24)
    expect(bins.reduce((s, b) => s + b.turns, 0)).toBe(1)
    expect(bins.reduce((s, b) => s + b.edges, 0)).toBe(1)
    expect(bins.reduce((s, b) => s + b.workers, 0)).toBe(1)

    // selectActivityHistogram falls back to client computation when server omits histogram
    expect(selectActivityHistogram(data, 24).length).toBe(24)
    expect(selectActivityHistogram({ ...data, histogram: [] }, 24).length).toBe(24)

    // selectActivityHistogram prefers uncapped server histogram verbatim when present
    const serverHistogram = [
      { start: bounds.start, end: bounds.start + 12 * 3_600_000, turns: 420, edges: 19, workers: 8, total: 447 },
      { start: bounds.start + 12 * 3_600_000, end: bounds.end, turns: 310, edges: 11, workers: 5, total: 326 },
    ]
    const picked = selectActivityHistogram({ ...data, histogram: serverHistogram }, 72)
    expect(picked).toBe(serverHistogram)
    expect(picked[0].turns).toBe(420)
  })

  it("parses sheaf spans including 1h, 7h, and all and chooses fitting trailing presets per span", () => {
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

    expect(presetSlicesForSpan(86_400_000).map((p) => p.label)).toEqual(["30m", "2h", "6h"])
    expect(presetSlicesForSpan(7 * 86_400_000).map((p) => p.label)).toEqual(["2h", "6h", "24h"])
    expect(presetSlicesForSpan(60 * 86_400_000).map((p) => p.label)).toEqual(["6h", "24h", "7d"])
    expect(presetSlicesForSpan(7 * 3_600_000).map((p) => p.label)).toEqual(["30m", "2h", "6h"])
    expect(presetSlicesForSpan(3_600_000).map((p) => p.label)).toEqual(["10m", "30m"])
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
