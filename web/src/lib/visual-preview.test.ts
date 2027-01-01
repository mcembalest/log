import { describe, expect, test } from "bun:test"
import {
  evalDeviceSnapshots,
  optimizeGeometryForDevices,
  proveVisualGeometry,
} from "@/lib/geometry-proof"
import {
  applyVisualDraft,
  clearVisualPreview,
  getVisualSnapshot,
  setVisualPreview,
} from "@/lib/visual"
import { DEFAULT_PROVIDER_COLORS, DEFAULT_VISUAL_IDENTITY, PROVIDER_KEYS, providerEntries, renderVisualCss } from "@/lib/visual-tokens"
import { applyLiveToScheme, buildGeometrySavePatch } from "@/lib/geometry-save"

describe("live visual preview & geometry calculus studio", () => {
  test("static provider tones follow CSS overrides and retain the compiler's mix", () => {
    for (const colors of Object.values(DEFAULT_PROVIDER_COLORS)) {
      const fallback = Object.fromEntries(providerEntries(colors, "variable"))
      const compiled = Object.fromEntries(providerEntries(colors, "literal"))
      for (const key of PROVIDER_KEYS) {
        const name = `--provider-${key}`
        expect(fallback[name]).toBe(colors[key])
        expect(fallback[name + "-alt"]).toContain(`var(${name})`)
        expect(fallback[name + "-alt"].replace(`var(${name})`, colors[key])).toBe(compiled[name + "-alt"])
      }
    }
  })

  test("applyVisualDraft clamps bounds, preserves flush 0px laneGap, and derives Auto laneGap from density", () => {
    const flush = applyVisualDraft(DEFAULT_VISUAL_IDENTITY, {
      density: "compact",
      radius: 99,
      hairline: 0.1,
      scale: 2,
      laneGapAuto: false,
      geometry: { minLaneW: 50, laneGap: 0, maxBoardW: 9999, maxChatW: 200, railW: 400 },
    })
    expect(flush.radius).toBe(10)
    expect(flush.hairline).toBe(0.5)
    expect(flush.scale).toBe(1.2)
    expect(flush.geometry).toEqual({
      minLaneW: 120,
      laneGap: 0,
      maxBoardW: 3200,
      maxChatW: 640,
      railW: 200,
      composerPad: 3,
    })

    const autoSpacious = applyVisualDraft(flush, { density: "spacious", laneGapAuto: true })
    expect(autoSpacious.geometry.laneGap).toBe(16)
  })

  test("setVisualPreview updates live hostCss synchronously and clearVisualPreview reverts cleanly", () => {
    clearVisualPreview()
    const before = getVisualSnapshot()
    expect(before.previewing).toBe(false)

    setVisualPreview({
      radius: 0,
      hairline: 1.5,
      scale: 1.1,
      geometry: { railW: 112, maxChatW: 1280, maxBoardW: 1800, minLaneW: 264, laneGap: 16 },
    })
    const live = getVisualSnapshot()
    expect(live.previewing).toBe(true)
    expect(live.identity.radius).toBe(0)
    expect(live.identity.scale).toBe(1.1)
    expect(live.identity.geometry.railW).toBe(112)
    expect(live.hostCss).toContain("--visual-rail-w:112px")
    expect(live.hostCss).toContain("--visual-max-chat-w:1280px")
    expect(live.hostCss).toContain("--visual-max-board-w:1800px")
    expect(live.hostCss).toContain("--visual-radius:0px")
    expect(live.hostCss).toContain("--visual-hairline:1.5px")
    expect(live.hostCss).toContain("--visual-scale:1.1")
    // Host scope root rule must stay strictly namespaced
    const hostRootRule = renderVisualCss(live.identity, { scope: "host" }).split("\n")[0]
    expect(hostRootRule).not.toContain("--accent:")

    clearVisualPreview()
    const reverted = getVisualSnapshot()
    expect(reverted.previewing).toBe(false)
    expect(reverted.identity).toEqual(before.committedIdentity)
  })

  test("proveVisualGeometry proves default geometry safe and catches narrow-phone laneSlack violations", () => {
    const safe = proveVisualGeometry(DEFAULT_VISUAL_IDENTITY)
    expect(safe.safe).toBe(true)
    expect(safe.status).toBe("proven")
    expect(safe.minOverflowSlack).toBeGreaterThanOrEqual(0)
    expect(safe.minVerticalSlack).toBeGreaterThanOrEqual(0)
    expect(safe.minLaneSlack).toBeGreaterThanOrEqual(0)
    expect(safe.witness).toBeNull()

    // Pushing minLaneW past 360px phone available width (328px) must produce a violation with concrete witness
    const violated = proveVisualGeometry({
      scale: 1,
      geometry: { ...DEFAULT_VISUAL_IDENTITY.geometry, minLaneW: 400 },
    })
    expect(violated.safe).toBe(false)
    expect(violated.status).toBe("violation")
    expect(violated.witness).not.toBeNull()
    expect(violated.witness?.invariant).toBe("laneSlack")
    expect(violated.witness?.W).toBeGreaterThanOrEqual(360)
    expect(violated.witness?.W).toBeLessThanOrEqual(432)
    expect(violated.witness?.value).toBeLessThan(0)
  })

  test("optimizeGeometryForDevices runs optimizeProps and returns interval-proven, step-aligned geometry", () => {
    const badStart = {
      scale: 1,
      density: "comfortable" as const,
      geometry: { minLaneW: 440, laneGap: 36, maxBoardW: 720, maxChatW: 760, railW: 168 },
    }
    const res = optimizeGeometryForDevices(badStart)
    expect(res.proof.safe).toBe(true)
    expect(res.afterLoss).toBeLessThan(res.beforeLoss)
    expect(res.geometry.minLaneW % 8).toBe(0)
    expect(res.geometry.laneGap % 2).toBe(0)
    expect(res.geometry.maxBoardW % 40).toBe(0)
    expect(res.geometry.maxChatW % 40).toBe(0)
    expect(res.geometry.railW % 4).toBe(0)

    const devices = evalDeviceSnapshots({ scale: 1, density: "comfortable", geometry: res.geometry })
    expect(devices).toHaveLength(3)
    for (const d of devices) {
      expect(d.layout.overflowSlack).toBeGreaterThanOrEqual(0)
      expect(d.layout.laneSlack).toBeGreaterThanOrEqual(0)
    }
  })

  test("buildGeometrySavePatch emits minimal config.json diff with -1 auto vs 0 flush laneGap", () => {
    const base = DEFAULT_VISUAL_IDENTITY
    const flushLive = applyVisualDraft(base, {
      radius: 4,
      scale: 1.05,
      laneGapAuto: false,
      geometry: { railW: 96, laneGap: 0 },
    })
    expect(buildGeometrySavePatch(base, flushLive, false)).toEqual({
      "visual.radius": 4,
      "visual.scale": 1.05,
      "visual.geometry.railW": 96,
      "visual.geometry.laneGap": 0,
    })

    const autoPatch = buildGeometrySavePatch(
      { ...base, geometry: { ...base.geometry, laneGap: 20 } },
      applyVisualDraft(base, { density: "compact", laneGapAuto: true }),
      true,
    )
    expect(autoPatch["visual.density"]).toBe("compact")
    expect(autoPatch["visual.geometry.laneGap"]).toBe(-1)
    // An Auto composerPad already in config needs no write when density changes
    expect(autoPatch["visual.geometry.composerPad"]).toBeUndefined()
  })

  test("composerPad: Auto derives from density, explicit drags clamp and save, Auto clears an explicit override", () => {
    const base = DEFAULT_VISUAL_IDENTITY
    expect(base.geometry.composerPad).toBe(5)
    expect(applyVisualDraft(base, { density: "compact" }).geometry.composerPad).toBe(3)
    expect(applyVisualDraft(base, { density: "spacious", composerPadAuto: true, geometry: { composerPad: 11 } }).geometry.composerPad).toBe(8)
    const dragged = applyVisualDraft(base, { composerPadAuto: false, geometry: { composerPad: 40 } })
    expect(dragged.geometry.composerPad).toBe(12)
    // An explicit value survives a density change
    expect(applyVisualDraft(dragged, { density: "compact" }).geometry.composerPad).toBe(12)
    expect(buildGeometrySavePatch(base, applyVisualDraft(base, { geometry: { composerPad: 2 } }), true, false)).toEqual({
      "visual.geometry.composerPad": 2,
    })
    const pinned = { ...base, geometry: { ...base.geometry, composerPad: 9 } }
    expect(buildGeometrySavePatch(pinned, applyVisualDraft(pinned, { composerPadAuto: true }), true, true)).toEqual({
      "visual.geometry.composerPad": -1,
    })
    // Folding into a custom scheme: Auto drops the key, explicit pins it
    const scheme = { ...base, id: "mine", label: "Mine", source: "config" as const, geometry: { composerPad: 9 } }
    expect(applyLiveToScheme(scheme, dragged, true, true).geometry?.composerPad).toBeUndefined()
    expect(applyLiveToScheme(scheme, dragged, true, false).geometry?.composerPad).toBe(12)
  })

  test("live preview emits --visual-composer-* tokens that condense with density and square off at radius 0", () => {
    setVisualPreview({ density: "compact", radius: 8, scale: 1 })
    const compact = getVisualSnapshot().hostCss
    expect(compact).toContain("--visual-composer-pad:3px")
    expect(compact).toContain("--visual-composer-bar-h:20px")
    expect(compact).toContain("--visual-composer-control:28px")
    setVisualPreview({ density: "comfortable", radius: 0, scale: 1, composerPadAuto: false, geometry: { composerPad: 6 } })
    const square = getVisualSnapshot().hostCss
    expect(square).toContain("--visual-composer-pad:6px")
    expect(square).toContain("--visual-composer-gap:3px")
    expect(square).toContain("--visual-composer-radius:0px")
    clearVisualPreview()
  })
})
