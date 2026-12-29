// Live-morphing Calculus-of-Interfaces geometry & surface controls for System → Design Kit.
// Dragging any slider synchronously updates CSS tokens and LOG_LAYOUT_IR via setVisualPreview() (zero page reload,
// zero server roundtrip while dragging), proves layout safety continuously over [360,2560]×[480,1600], offers 1-tap
// Optimize for my devices (optimizeProps), and commits atomically to config.json or reverts instantaneously.
import { useCallback, useEffect, useMemo, useState } from "react"
import { AlertTriangle, Check, RotateCcw, Save, SlidersHorizontal, Wand2 } from "lucide-react"
import { DesignCalculusStudio } from "@/components/DesignCalculusStudio"
import { evalLogLayout } from "@/lib/layout-calc"
import {
  evalDeviceSnapshots,
  optimizeGeometryForDevices,
  proveVisualGeometry,
  type DeviceOptimizationResult,
} from "@/lib/geometry-proof"
import {
  clearVisualPreview,
  setVisualPreview,
  type VisualLiveDraft,
  type VisualSnapshot,
} from "@/lib/visual"
import {
  DEFAULT_VISUAL_GEOMETRY,
  VISUAL_GEOMETRY_BOUNDS,
  densityDefaultLaneGap,
  type VisualDensity,
  type VisualGeometry,
  type VisualGeometryKey,
  type VisualIdentity,
  type VisualLayout,
  type VisualScheme,
} from "@/lib/visual-tokens"
import { cn } from "@/lib/utils"

const LAYOUTS: { id: VisualLayout; label: string }[] = [
  { id: "editorial", label: "Editorial" },
  { id: "compact", label: "Compact" },
  { id: "gallery", label: "Gallery" },
]

const DENSITIES: { id: VisualDensity; label: string }[] = [
  { id: "compact", label: "Compact" },
  { id: "comfortable", label: "Normal" },
  { id: "spacious", label: "Spacious" },
]

type GeometrySliderSpec = {
  key: VisualGeometryKey
  label: string
  hint: string
  min: number
  max: number
  step: number
  unit: string
  def: number
}

const GEOMETRY_SLIDERS: readonly GeometrySliderSpec[] = [
  {
    key: "railW",
    label: "Sidebar rail",
    hint: "Desktop left rail width",
    min: VISUAL_GEOMETRY_BOUNDS.railW[0],
    max: VISUAL_GEOMETRY_BOUNDS.railW[1],
    step: 4,
    unit: "px",
    def: DEFAULT_VISUAL_GEOMETRY.railW,
  },
  {
    key: "maxChatW",
    label: "Max chat width",
    hint: "Main chat column ceiling",
    min: VISUAL_GEOMETRY_BOUNDS.maxChatW[0],
    max: VISUAL_GEOMETRY_BOUNDS.maxChatW[1],
    step: 40,
    unit: "px",
    def: DEFAULT_VISUAL_GEOMETRY.maxChatW,
  },
  {
    key: "maxBoardW",
    label: "Max board width",
    hint: "#todos & #topos board ceiling",
    min: VISUAL_GEOMETRY_BOUNDS.maxBoardW[0],
    max: VISUAL_GEOMETRY_BOUNDS.maxBoardW[1],
    step: 40,
    unit: "px",
    def: DEFAULT_VISUAL_GEOMETRY.maxBoardW,
  },
  {
    key: "minLaneW",
    label: "Min lane width",
    hint: "Minimum Kanban column width before wrap",
    min: VISUAL_GEOMETRY_BOUNDS.minLaneW[0],
    max: VISUAL_GEOMETRY_BOUNDS.minLaneW[1],
    step: 8,
    unit: "px",
    def: DEFAULT_VISUAL_GEOMETRY.minLaneW,
  },
  {
    key: "laneGap",
    label: "Lane gap",
    hint: "Kanban column gutter (0px flush or Auto)",
    min: VISUAL_GEOMETRY_BOUNDS.laneGap[0],
    max: VISUAL_GEOMETRY_BOUNDS.laneGap[1],
    step: 2,
    unit: "px",
    def: DEFAULT_VISUAL_GEOMETRY.laneGap,
  },
]

const approxEq = (a: number, b: number) => Math.abs(a - b) < 1e-4

export function buildGeometrySavePatch(
  committed: VisualIdentity,
  live: VisualIdentity,
  laneGapAuto: boolean,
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
  return patch
}

export function applyLiveToScheme(scheme: VisualScheme, live: VisualIdentity, laneGapAuto: boolean): VisualScheme {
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

function useLiveViewport(): [number, number] {
  const [size, setSize] = useState<[number, number]>(() =>
    typeof window !== "undefined" ? [window.innerWidth, window.innerHeight] : [1440, 900],
  )
  useEffect(() => {
    if (typeof window === "undefined") return
    const onResize = () => setSize([window.innerWidth, window.innerHeight])
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])
  return size
}

export function GeometrySlidersPanel({
  visual,
  busy,
  laneGapIsAutoInConfig,
  onSave,
}: {
  visual: VisualSnapshot
  busy: boolean
  laneGapIsAutoInConfig: boolean
  onSave: (patch: Record<string, unknown>, live: VisualIdentity, laneGapAuto: boolean) => Promise<void>
}) {
  const id = visual.identity
  const committed = visual.committedIdentity
  const [vpW, vpH] = useLiveViewport()
  const [laneGapAuto, setLaneGapAuto] = useState<boolean>(laneGapIsAutoInConfig)
  const [optNote, setOptNote] = useState<string | null>(null)

  useEffect(() => {
    if (!visual.previewing) {
      setLaneGapAuto(laneGapIsAutoInConfig)
    }
  }, [visual.previewing, laneGapIsAutoInConfig, committed.preset])

  const patchLive = useCallback(
    (delta: VisualLiveDraft) => {
      setOptNote(null)
      const nextLaneAuto = delta.laneGapAuto !== undefined ? delta.laneGapAuto : laneGapAuto
      if (delta.laneGapAuto !== undefined) setLaneGapAuto(delta.laneGapAuto)
      const merged: VisualLiveDraft = {
        layout: delta.layout ?? id.layout,
        density: delta.density ?? id.density,
        radius: delta.radius ?? id.radius,
        hairline: delta.hairline ?? id.hairline,
        scale: delta.scale ?? id.scale,
        laneGapAuto: nextLaneAuto,
        geometry: {
          ...id.geometry,
          ...(delta.geometry ?? {}),
        },
      }
      setVisualPreview(merged)
    },
    [id, laneGapAuto],
  )

  const handleGeometrySlider = (key: VisualGeometryKey, value: number) => {
    if (key === "laneGap") {
      patchLive({ laneGapAuto: false, geometry: { laneGap: value } })
    } else {
      patchLive({ geometry: { [key]: value } })
    }
  }

  const handleToggleLaneGapAuto = () => {
    const next = !laneGapAuto
    if (next) {
      patchLive({ laneGapAuto: true, geometry: { laneGap: densityDefaultLaneGap(id.density) } })
    } else {
      patchLive({ laneGapAuto: false, geometry: { laneGap: id.geometry.laneGap } })
    }
  }

  const handleOptimize = () => {
    const res: DeviceOptimizationResult = optimizeGeometryForDevices(id)
    setLaneGapAuto(false)
    setVisualPreview({
      layout: id.layout,
      density: id.density,
      radius: id.radius,
      hairline: id.hairline,
      scale: id.scale,
      laneGapAuto: false,
      geometry: res.geometry,
    })
    const pct =
      res.beforeLoss > 1e-3 ? Math.max(0, Math.round(((res.beforeLoss - res.afterLoss) / res.beforeLoss) * 100)) : 0
    setOptNote(
      pct > 0
        ? `Optimized for Phone, Laptop & Studio (${pct}% lower device loss)`
        : "Already optimal for Phone, Laptop & Studio",
    )
  }

  const handleRevert = () => {
    setOptNote(null)
    setLaneGapAuto(laneGapIsAutoInConfig)
    clearVisualPreview()
  }

  const savePatch = useMemo(
    () => buildGeometrySavePatch(committed, id, laneGapAuto),
    [committed, id, laneGapAuto],
  )
  const dirtyCount = Object.keys(savePatch).length

  const handleSave = async () => {
    if (!dirtyCount) {
      clearVisualPreview()
      return
    }
    await onSave(savePatch, id, laneGapAuto)
    setOptNote(null)
    clearVisualPreview()
  }

  const proof = useMemo(() => proveVisualGeometry(id), [id])
  const currentLayout = useMemo(
    () =>
      evalLogLayout({
        W: vpW,
        H: vpH,
        scale: id.scale,
        density: id.density,
        geometry: id.geometry,
        showFourthLane: true,
      }),
    [vpW, vpH, id.scale, id.density, id.geometry],
  )
  const deviceSnapshots = useMemo(() => evalDeviceSnapshots(id), [id])

  return (
    <div className="flex flex-col gap-3 border-t border-border/60 pt-2.5" data-geometry-sliders-panel>
      {/* Calculus header + live interval proof badge + Optimize action */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
            <SlidersHorizontal className="size-3" />
            Live Layout Calculus
          </span>
          <span
            data-geometry-proof-badge={proof.status}
            title={`Continuous interval proof over W=[360,2560] × H=[480,1600] (${proof.boxesChecked} boxes in ${proof.elapsedMs.toFixed(1)}ms)`}
            className={cn(
              "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
              proof.safe
                ? "border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/40 dark:text-emerald-300"
                : "border-destructive/50 bg-destructive/10 text-destructive",
            )}
          >
            {proof.safe ? (
              <>
                <Check className="size-3 shrink-0" />
                <span>PROVEN safe</span>
                <span className="opacity-75">
                  slack {proof.minLaneSlack >= 0 ? `+${Math.round(proof.minLaneSlack)}` : Math.round(proof.minLaneSlack)}px
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="size-3 shrink-0" />
                <span>VIOLATION</span>
                {proof.witness && (
                  <span className="opacity-90">
                    {proof.witness.invariant} {Math.round(proof.witness.value)}px @ {proof.witness.W}×{proof.witness.H}
                  </span>
                )}
              </>
            )}
          </span>
        </div>

        <button
          type="button"
          data-optimize-devices
          disabled={busy}
          onClick={handleOptimize}
          title="Run optimizeProps() over LOG_LAYOUT_IR for Phone (390×844), Laptop (1440×900), and Studio (2560×1440)"
          className="inline-flex cursor-pointer items-center gap-1 rounded border border-border/80 bg-background px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
        >
          <Wand2 className="size-3" />
          <span>Optimize for my devices</span>
        </button>
      </div>

      {/* Live morph Save / Revert bar */}
      {(dirtyCount > 0 || visual.previewing || optNote) && (
        <div
          data-geometry-draft-bar
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-foreground/25 bg-muted/40 px-2.5 py-1.5 text-[11px]"
        >
          <div className="flex flex-wrap items-center gap-2 text-foreground">
            <span className="font-medium">
              {dirtyCount > 0
                ? `Live morphing (${dirtyCount} ${dirtyCount === 1 ? "param" : "params"} unsaved)`
                : "Live preview matches config"}
            </span>
            {optNote && <span className="text-muted-foreground">{optNote}</span>}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-geometry-revert
              disabled={busy}
              onClick={handleRevert}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              <RotateCcw className="size-3" />
              <span>Revert</span>
            </button>
            <button
              type="button"
              data-geometry-save
              disabled={busy || dirtyCount === 0}
              onClick={() => void handleSave()}
              className="inline-flex cursor-pointer items-center gap-1 rounded bg-foreground px-2.5 py-0.5 text-[11px] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <Save className="size-3" />
              <span>Save to config.json</span>
            </button>
          </div>
        </div>
      )}

      {/* Direct-manipulation inverse-render miniature (d.vary) + composable differentiable objectives & evolution */}
      <DesignCalculusStudio
        identity={id}
        liveViewport={[vpW, vpH]}
        onPatchLive={patchLive}
      />

      {/* Style & Density live-morph switches */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Style</span>
          <div className="flex rounded border border-border/70 p-0.5">
            {LAYOUTS.map((l) => (
              <button
                key={l.id}
                type="button"
                disabled={busy}
                onClick={() => patchLive({ layout: l.id })}
                className={cn(
                  "min-w-0 flex-1 cursor-pointer truncate rounded-[3px] px-1.5 py-1 text-[11px] transition-colors",
                  id.layout === l.id
                    ? "bg-foreground font-medium text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Density</span>
          <div className="flex rounded border border-border/70 p-0.5">
            {DENSITIES.map((d) => (
              <button
                key={d.id}
                type="button"
                data-density-btn={d.id}
                disabled={busy}
                onClick={() => patchLive({ density: d.id })}
                className={cn(
                  "min-w-0 flex-1 cursor-pointer truncate rounded-[3px] px-1.5 py-1 text-[11px] transition-colors",
                  id.density === d.id
                    ? "bg-foreground font-medium text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Surface rhythm sliders: Scale, Radius, Hairline */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="flex items-baseline justify-between text-[11px]">
            <span className="text-muted-foreground">Scale</span>
            <span className="font-mono text-foreground tabular-nums">{id.scale.toFixed(2)}×</span>
          </span>
          <input
            type="range"
            data-slider="visual.scale"
            min={0.85}
            max={1.2}
            step={0.05}
            value={id.scale}
            onChange={(e) => patchLive({ scale: Number(e.target.value) })}
            className="w-full cursor-pointer accent-foreground"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex items-baseline justify-between text-[11px]">
            <span className="text-muted-foreground">Radius</span>
            <span className="font-mono text-foreground tabular-nums">{id.radius}px</span>
          </span>
          <input
            type="range"
            data-slider="visual.radius"
            min={0}
            max={10}
            step={1}
            value={id.radius}
            onChange={(e) => patchLive({ radius: Number(e.target.value) })}
            className="w-full cursor-pointer accent-foreground"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex items-baseline justify-between text-[11px]">
            <span className="text-muted-foreground">Hairline</span>
            <span className="font-mono text-foreground tabular-nums">{id.hairline}px</span>
          </span>
          <input
            type="range"
            data-slider="visual.hairline"
            min={0.5}
            max={2}
            step={0.5}
            value={id.hairline}
            onChange={(e) => patchLive({ hairline: Number(e.target.value) })}
            className="w-full cursor-pointer accent-foreground"
          />
        </label>
      </div>

      {/* Continuous visual.geometry.* sliders */}
      <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 border-t border-border/50 pt-2.5 sm:grid-cols-2">
        {GEOMETRY_SLIDERS.map((s) => {
          const val = id.geometry[s.key]
          const isGap = s.key === "laneGap"
          const changed = !approxEq(val, committed.geometry[s.key])
          return (
            <label key={s.key} className="flex flex-col gap-1" title={s.hint}>
              <span className="flex items-center justify-between gap-2 text-[11px]">
                <span className={cn("truncate", changed ? "font-medium text-foreground" : "text-muted-foreground")}>
                  {s.label}
                </span>
                <span className="flex items-center gap-1.5 font-mono tabular-nums">
                  {isGap && (
                    <button
                      type="button"
                      data-lanegap-auto
                      onClick={(e) => {
                        e.preventDefault()
                        handleToggleLaneGapAuto()
                      }}
                      className={cn(
                        "cursor-pointer rounded border px-1 py-0 text-[9px] font-sans uppercase transition-colors",
                        laneGapAuto
                          ? "border-foreground/50 bg-foreground text-background"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Auto
                    </button>
                  )}
                  <span className="text-foreground">
                    {val}
                    {s.unit}
                  </span>
                </span>
              </span>
              <input
                type="range"
                data-slider={`visual.geometry.${s.key}`}
                min={s.min}
                max={s.max}
                step={s.step}
                value={val}
                onChange={(e) => handleGeometrySlider(s.key, Number(e.target.value))}
                className="w-full cursor-pointer accent-foreground"
              />
            </label>
          )
        })}
      </div>

      {/* Live Tufte 3-device proportional layout strip + current viewport telemetry */}
      <div className="flex flex-col gap-2 border-t border-border/50 pt-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-[10px] text-muted-foreground tabular-nums">
          <span>
            Now {vpW}×{vpH}
          </span>
          <div className="flex flex-wrap gap-3">
            <span>rail {Math.round(currentLayout.railW)}px</span>
            <span>chat {Math.round(currentLayout.chatInnerW)}px</span>
            <span>
              board {currentLayout.cols}×{Math.round(currentLayout.laneWidth)}px
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-device-geometry-strip>
          {deviceSnapshots.map(({ device, layout }) => {
            const bad = layout.laneSlack < 0 || layout.overflowSlack < 0
            const railPct = (layout.railW / device.W) * 100
            const boardPct = Math.min(100 - railPct, (layout.boardInnerW / device.W) * 100)
            const cols = Math.max(1, Math.round(layout.cols))
            return (
              <div
                key={device.id}
                data-device-preview={device.id}
                className={cn(
                  "flex flex-col gap-1.5 rounded border px-2 py-1.5",
                  bad ? "border-destructive/60 bg-destructive/5" : "border-border/60 bg-background/60",
                )}
              >
                <div className="flex items-baseline justify-between font-mono text-[10px] tabular-nums">
                  <span className="font-sans font-medium text-foreground">{device.label}</span>
                  <span className="text-muted-foreground">
                    {device.W}×{device.H}
                  </span>
                </div>
                <div className="flex h-6 w-full overflow-hidden rounded-[2px] border border-border/70 bg-muted/30">
                  {railPct > 0 && (
                    <div
                      className="h-full shrink-0 border-r border-border/70 bg-foreground/15"
                      style={{ width: `${Math.max(4, railPct)}%` }}
                      title={`Rail ${Math.round(layout.railW)}px`}
                    />
                  )}
                  <div className="flex flex-1 items-center justify-center px-1">
                    <div
                      className="grid h-4 items-stretch"
                      style={{
                        width: `${Math.max(30, Math.min(100, (boardPct / Math.max(1, 100 - railPct)) * 100))}%`,
                        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                        gap: `${Math.max(1, Math.min(5, Math.round(layout.laneGap / 6)))}px`,
                      }}
                    >
                      {Array.from({ length: cols }, (_, i) => (
                        <div
                          key={i}
                          className={cn(
                            "rounded-[1px]",
                            bad ? "bg-destructive/60" : "bg-foreground/30",
                          )}
                        />
                      ))}
                    </div>
                  </div>
                </div>
                <div className="flex items-baseline justify-between font-mono text-[10px] tabular-nums">
                  <span className="text-muted-foreground">
                    {cols}c × {Math.round(layout.laneWidth)}px
                  </span>
                  <span className={bad ? "font-medium text-destructive" : "text-muted-foreground"}>
                    {layout.laneSlack >= 0 ? `+${Math.round(layout.laneSlack)}` : Math.round(layout.laneSlack)}px
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
