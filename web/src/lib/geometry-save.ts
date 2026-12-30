// The config.json diff a Design Kit geometry draft saves (buildGeometrySavePatch), and the same draft folded into a
// custom scheme (applyLiveToScheme). An Auto key (laneGap, composerPad) saves as its -1 sentinel, re-deriving from density.
import {
  densityDefaultComposerPad,
  densityDefaultLaneGap,
  type VisualGeometry,
  type VisualGeometryKey,
  type VisualIdentity,
  type VisualScheme,
} from "@/lib/visual-tokens"

export const approxEq = (a: number, b: number) => Math.abs(a - b) < 1e-4

export function buildGeometrySavePatch(
  committed: VisualIdentity,
  live: VisualIdentity,
  laneGapAuto: boolean,
  composerPadAuto = true,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (live.layout !== committed.layout) patch["visual.layout"] = live.layout
  if (live.density !== committed.density) patch["visual.density"] = live.density
  if (!approxEq(live.radius, committed.radius)) patch["visual.radius"] = live.radius
  if (!approxEq(live.hairline, committed.hairline)) patch["visual.hairline"] = live.hairline
  if (!approxEq(live.scale, committed.scale)) patch["visual.scale"] = live.scale

  const gKeys: readonly VisualGeometryKey[] = ["minLaneW", "maxBoardW", "maxChatW", "railW"]
  for (const k of gKeys) {
    if (!approxEq(live.geometry[k], committed.geometry[k])) {
      patch[`visual.geometry.${k}`] = live.geometry[k]
    }
  }
  if (laneGapAuto) {
    if (!approxEq(committed.geometry.laneGap, densityDefaultLaneGap(live.density)) || live.density !== committed.density) {
      patch["visual.geometry.laneGap"] = -1
    }
  } else if (!approxEq(live.geometry.laneGap, committed.geometry.laneGap)) {
    patch["visual.geometry.laneGap"] = live.geometry.laneGap
  }
  // Auto composerPad: only an explicit committed value needs clearing; a density change re-derives it on its own.
  if (composerPadAuto) {
    if (!approxEq(committed.geometry.composerPad, densityDefaultComposerPad(committed.density))) {
      patch["visual.geometry.composerPad"] = -1
    }
  } else if (!approxEq(live.geometry.composerPad, committed.geometry.composerPad)) {
    patch["visual.geometry.composerPad"] = live.geometry.composerPad
  }
  return patch
}

export function applyLiveToScheme(
  scheme: VisualScheme,
  live: VisualIdentity,
  laneGapAuto: boolean,
  composerPadAuto = true,
): VisualScheme {
  const nextGeom: Partial<VisualGeometry> = {
    ...(scheme.geometry ?? {}),
    minLaneW: live.geometry.minLaneW,
    maxBoardW: live.geometry.maxBoardW,
    maxChatW: live.geometry.maxChatW,
    railW: live.geometry.railW,
  }
  if (laneGapAuto) {
    delete nextGeom.laneGap
  } else {
    nextGeom.laneGap = live.geometry.laneGap
  }
  if (composerPadAuto) {
    delete nextGeom.composerPad
  } else {
    nextGeom.composerPad = live.geometry.composerPad
  }
  return {
    ...scheme,
    layout: live.layout,
    density: live.density,
    radius: live.radius,
    hairline: live.hairline,
    scale: live.scale,
    geometry: nextGeom,
  }
}
