// Interactive Calculus of Interfaces + Declarative Dragging (D2) studio for System → Design Kit.
// Combines direct-manipulation inverse rendering (`InverseRenderMiniature`) with a composable
// differentiable objective engine: live weight sliders, custom target terms, real viewport telemetry
// from GET /api/config/evidence, animated gradient flow (`Flow ∇L`), and hybrid evolutionary search.
import { names } from "@/lib/vocabulary"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Activity, ChevronDown, ChevronRight, GitBranch, Play, Plus, Sliders, X } from "lucide-react"
import { InverseRenderMiniature } from "@/components/InverseRenderMiniature"
import { PhaseManifold } from "@/components/PhaseManifold"
import { evalLogLayout } from "@/lib/layout-calc"
import {
  CANONICAL_DEVICES,
  DEFAULT_OBJECTIVE_SPEC,
  OBJECTIVE_RECIPES,
  applyParamsToIdentity,
  devicesFromEvidence,
  evalObjectiveLoss,
  evolveVisualConfigs,
  paramsFromIdentity,
  runGradientFlow,
  type ConfigEvidenceLite,
  type CustomObjectiveMetric,
  type CustomObjectiveTarget,
  type EvolvedVariant,
  type FocusSurface,
  type GradientFlowResult,
  type ObjectiveSpec,
  type ObjectiveWeights,
} from "@/lib/layout-objectives"
import type { VisualLiveDraft } from "@/lib/visual"
import type { VisualIdentity } from "@/lib/visual-tokens"
import { cn } from "@/lib/utils"

const FOCUS_OPTIONS: readonly { id: FocusSurface; label: string }[] = [
  { id: "balanced", label: "Balanced" },
  { id: "chat", label: "Chat" },
  { id: "board", label: "Board" },
  { id: "artifacts", label: names.files },
]

const WEIGHT_CONTROLS: readonly { key: keyof ObjectiveWeights; label: string }[] = [
  { key: "readingComfort", label: "Reading" },
  { key: "boardThroughput", label: "Board" },
  { key: "mobileErgonomics", label: "Mobile" },
  { key: "informationDensity", label: "Density" },
  { key: "overflowSafety", label: "Safety" },
]

const CUSTOM_METRICS: readonly { id: CustomObjectiveMetric; label: string; defTarget: number; unit: string }[] = [
  { id: "chatInnerW", label: "Chat width", defTarget: 920, unit: "px" },
  { id: "laneWidth", label: "Lane width", defTarget: 310, unit: "px" },
  { id: "railW", label: "Rail width", defTarget: 68, unit: "px" },
  { id: "cols", label: "Board cols", defTarget: 4, unit: "" },
  { id: "boardInnerW", label: "Board width", defTarget: 1440, unit: "px" },
  { id: "artifactDocW", label: "File doc", defTarget: 760, unit: "px" },
]

function LossSparkline({ values }: { values: readonly number[] }) {
  if (values.length < 2) return null
  const w = 112
  const h = 22
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = Math.max(1e-6, max - min)
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * (w - 4) + 2
      const y = h - 3 - ((v - min) / span) * (h - 6)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(" ")
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0" aria-label="Loss trajectory">
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts}
        className="text-brand"
      />
    </svg>
  )
}

function VariantSilhouette({ identity }: { identity: VisualIdentity }) {
  const ev = evalLogLayout({ W: 1440, H: 900, scale: identity.scale, geometry: identity.geometry })
  const w = 112
  const h = 42
  const sx = w / 1440
  const railPx = Math.max(4, ev.railW * sx)
  const contentX = railPx + 2
  const contentW = w - contentX - 2
  const cols = Math.max(1, Math.min(4, Math.round(ev.cols)))
  const gapPx = Math.max(1.5, ev.laneGap * sx * 1.4)
  const lanePx = Math.max(6, (contentW - gapPx * (cols - 1)) / cols)
  const chatW = Math.min(contentW, ev.chatInnerW * sx)
  const chatX = contentX + (contentW - chatW) * 0.5
  const rx = Math.min(3, identity.radius * 0.4)

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="w-full rounded border border-border/60 bg-background/80">
      <rect x={1} y={1} width={railPx} height={h - 2} rx={rx * 0.5} className="fill-muted stroke-border" strokeWidth={0.75} />
      <rect x={chatX} y={3} width={chatW} height={11} rx={rx} className="fill-brand/15 stroke-brand/60" strokeWidth={0.75} />
      {Array.from({ length: cols }).map((_, i) => (
        <rect
          key={i}
          x={contentX + i * (lanePx + gapPx)}
          y={17}
          width={lanePx}
          height={h - 20}
          rx={rx}
          className="fill-muted/70 stroke-border"
          strokeWidth={0.75}
        />
      ))}
    </svg>
  )
}

export function DesignCalculusStudio({
  identity,
  liveViewport,
  onPatchLive,
}: {
  identity: VisualIdentity
  liveViewport: readonly [number, number]
  onPatchLive: (delta: VisualLiveDraft) => void
}) {
  const [recipeId, setRecipeId] = useState<string>("balanced")
  const [spec, setSpec] = useState<ObjectiveSpec>(DEFAULT_OBJECTIVE_SPEC)
  const [useEvidence, setUseEvidence] = useState(false)
  const [evidence, setEvidence] = useState<ConfigEvidenceLite | null>(null)
  const [showWeights, setShowWeights] = useState(false)
  const [showCustomForm, setShowCustomForm] = useState(false)
  const [customMetric, setCustomMetric] = useState<CustomObjectiveMetric>("chatInnerW")
  const [customTargetVal, setCustomTargetVal] = useState<number>(920)
  const [customViewportW, setCustomViewportW] = useState<number>(1440)
  const [flowResult, setFlowResult] = useState<GradientFlowResult | null>(null)
  const [flowing, setFlowing] = useState(false)
  const [evolved, setEvolved] = useState<readonly EvolvedVariant[]>([])
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null)

  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    let alive = true
    fetch("/api/config/evidence?days=7")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ConfigEvidenceLite | null) => {
        if (!alive || !data) return
        setEvidence(data)
        if ((data.viewport?.samples ?? 0) >= 2) setUseEvidence(true)
      })
      .catch(() => {})
    return () => {
      alive = false
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  const evidenceDevices = useMemo(() => devicesFromEvidence(evidence), [evidence])
  const activeDevices = useEvidence && evidenceDevices.fromEvidence ? evidenceDevices.devices : CANONICAL_DEVICES

  const currentLoss = useMemo(
    () => evalObjectiveLoss(paramsFromIdentity(identity), spec, activeDevices),
    [identity, spec, activeDevices],
  )

  const handleRunFlow = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    const res = runGradientFlow(identity, spec, { devices: activeDevices, steps: 26, optimizeScale: true })
    setFlowResult(res)
    setSelectedVariantId(null)
    setFlowing(true)

    const traj = res.trajectory
    const totalMs = 420
    const startTs = performance.now()
    const tick = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - startTs) / totalMs))
      const idx = Math.max(0, Math.min(traj.length - 1, Math.floor(t * (traj.length - 1))))
      if (t < 1) {
        const morphed = applyParamsToIdentity(identity, traj[idx].params)
        onPatchLive({
          scale: Math.round(morphed.scale * 100) / 100,
          laneGapAuto: false,
          geometry: morphed.geometry,
        })
        rafRef.current = requestAnimationFrame(tick)
      } else {
        rafRef.current = null
        setFlowing(false)
        onPatchLive({
          scale: res.finalIdentity.scale,
          laneGapAuto: false,
          geometry: res.finalIdentity.geometry,
        })
      }
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [identity, spec, activeDevices, onPatchLive])

  const handleEvolve = useCallback(() => {
    const variants = evolveVisualConfigs(identity, spec, { devices: activeDevices, topK: 4 })
    setEvolved(variants)
    if (variants[0]) {
      setSelectedVariantId(variants[0].id)
      const best = variants[0].identity
      onPatchLive({
        density: best.density,
        layout: best.layout,
        radius: best.radius,
        hairline: best.hairline,
        scale: best.scale,
        laneGapAuto: false,
        geometry: best.geometry,
      })
    }
  }, [identity, spec, activeDevices, onPatchLive])

  const applyVariant = useCallback(
    (v: EvolvedVariant) => {
      setSelectedVariantId(v.id)
      onPatchLive({
        density: v.identity.density,
        layout: v.identity.layout,
        radius: v.identity.radius,
        hairline: v.identity.hairline,
        scale: v.identity.scale,
        laneGapAuto: false,
        geometry: v.identity.geometry,
      })
    },
    [onPatchLive],
  )

  const selectRecipe = (id: string) => {
    const r = OBJECTIVE_RECIPES.find((x) => x.id === id)
    if (!r) return
    setRecipeId(id)
    setSpec((prev) => ({ ...r.spec, customTargets: prev.customTargets }))
  }

  const updateWeight = (key: keyof ObjectiveWeights, val: number) => {
    setRecipeId("custom")
    setSpec((prev) => ({ ...prev, weights: { ...prev.weights, [key]: val } }))
  }

  const addCustomTarget = () => {
    const mSpec = CUSTOM_METRICS.find((m) => m.id === customMetric) ?? CUSTOM_METRICS[0]
    const target: CustomObjectiveTarget = {
      id: `ct-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: `${mSpec.label} = ${customTargetVal}${mSpec.unit} @ ${customViewportW}px`,
      metric: customMetric,
      viewportW: customViewportW,
      targetValue: customTargetVal,
      weight: 1.5,
    }
    setSpec((prev) => ({ ...prev, customTargets: [...prev.customTargets, target] }))
    setShowCustomForm(false)
  }

  const removeCustomTarget = (id: string) => {
    setSpec((prev) => ({ ...prev, customTargets: prev.customTargets.filter((t) => t.id !== id) }))
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-background/50 p-3" data-calculus-studio>
      <PhaseManifold
        identity={identity}
        spec={spec}
        devices={activeDevices}
        externalTrajectory={flowResult?.trajectory}
        onPatchLive={onPatchLive}
      />

      <InverseRenderMiniature
        identity={identity}
        liveViewport={liveViewport}
        onPatchLive={onPatchLive}
      />

      <div className="flex flex-col gap-2.5 border-t border-border/60 pt-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sliders className="size-3.5 text-muted-foreground" />
            <span className="font-mono text-[10px] font-medium tracking-wide text-foreground uppercase">
              Differentiable Objectives
            </span>
            <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground tabular-nums">
              L = {currentLoss.total.toFixed(2)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setUseEvidence((v) => !v)}
              disabled={!evidenceDevices.fromEvidence}
              data-evidence-toggle
              title={
                evidenceDevices.fromEvidence
                  ? `Weight objective using ${evidenceDevices.samples} recorded viewport samples from /api/config/evidence`
                  : "No live viewport evidence recorded yet; using canonical Phone / Laptop / Studio devices"
              }
              className={cn(
                "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors disabled:opacity-50",
                useEvidence && evidenceDevices.fromEvidence
                  ? "border-brand bg-brand/15 text-foreground"
                  : "border-border/70 text-muted-foreground hover:text-foreground",
              )}
            >
              <Activity className="size-3" />
              {evidenceDevices.fromEvidence ? `Evidence (${evidenceDevices.samples})` : "3 devices"}
            </button>
            <button
              type="button"
              onClick={handleRunFlow}
              disabled={flowing}
              data-flow-gradient-btn
              className="inline-flex items-center gap-1 rounded border border-foreground bg-foreground px-2 py-0.5 font-mono text-[10px] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Play className="size-3" />
              {flowing ? "Flowing…" : "Flow ∇L"}
            </button>
            <button
              type="button"
              onClick={handleEvolve}
              data-evolve-ui-btn
              className="inline-flex items-center gap-1 rounded border border-border/80 bg-background px-2 py-0.5 font-mono text-[10px] font-medium text-foreground transition-colors hover:bg-muted"
            >
              <GitBranch className="size-3" />
              Evolve UI
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {OBJECTIVE_RECIPES.map((r) => (
              <button
                key={r.id}
                type="button"
                title={r.summary}
                onClick={() => selectRecipe(r.id)}
                data-objective-recipe={r.id}
                className={cn(
                  "rounded border px-2 py-0.5 text-[11px] transition-colors",
                  recipeId === r.id
                    ? "border-foreground bg-foreground text-background"
                    : "border-border/70 text-muted-foreground hover:text-foreground",
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowWeights((v) => !v)}
            aria-expanded={showWeights}
            data-toggle-objective-weights
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-border/70 px-2 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:text-foreground"
          >
            {showWeights ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            <span>Tune weights</span>
          </button>
        </div>

        {showWeights && (
          <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-md border border-border/50 bg-muted/20 p-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {WEIGHT_CONTROLS.map((wc) => {
              const val = spec.weights[wc.key]
              return (
                <label key={wc.key} className="flex flex-col gap-0.5">
                  <span className="flex items-center justify-between text-[11px]">
                    <span className="text-muted-foreground">{wc.label}</span>
                    <span className="font-mono text-[10px] text-foreground tabular-nums">{val.toFixed(1)}×</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.1}
                    value={val}
                    data-objective-weight={wc.key}
                    onChange={(e) => updateWeight(wc.key, Number(e.target.value))}
                    className="h-1.5 w-full cursor-pointer accent-foreground"
                  />
                </label>
              )
            })}

            <div className="flex flex-col justify-between gap-1">
              <span className="text-[11px] text-muted-foreground">Focus surface</span>
              <div className="flex flex-wrap gap-1">
                {FOCUS_OPTIONS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setRecipeId("custom")
                      setSpec((prev) => ({ ...prev, focusSurface: f.id }))
                    }}
                    className={cn(
                      "rounded border px-1.5 py-0.5 text-[10px] transition-colors",
                      spec.focusSurface === f.id
                        ? "border-foreground bg-foreground text-background"
                        : "border-border/70 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {spec.customTargets.map((ct) => (
            <span
              key={ct.id}
              data-custom-objective={ct.id}
              className="inline-flex items-center gap-1 rounded border border-brand/50 bg-brand/10 px-1.5 py-0.5 font-mono text-[10px] text-foreground"
            >
              {ct.label}
              <button
                type="button"
                aria-label={`Remove ${ct.label}`}
                onClick={() => removeCustomTarget(ct.id)}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          {!showCustomForm ? (
            <button
              type="button"
              onClick={() => setShowCustomForm(true)}
              data-add-objective-btn
              className="inline-flex items-center gap-1 rounded border border-dashed border-border px-2 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:border-foreground/50 hover:text-foreground"
            >
              <Plus className="size-3" />
              Add objective term
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 rounded border border-border/80 bg-muted/30 px-2 py-1 text-[11px]">
              <select
                value={customMetric}
                onChange={(e) => {
                  const m = e.target.value as CustomObjectiveMetric
                  setCustomMetric(m)
                  const found = CUSTOM_METRICS.find((x) => x.id === m)
                  if (found) setCustomTargetVal(found.defTarget)
                }}
                className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]"
              >
                {CUSTOM_METRICS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <span className="font-mono text-[10px] text-muted-foreground">=</span>
              <input
                type="number"
                value={customTargetVal}
                onChange={(e) => setCustomTargetVal(Number(e.target.value))}
                className="w-16 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
              />
              <span className="font-mono text-[10px] text-muted-foreground">@ W</span>
              <input
                type="number"
                min={360}
                max={2560}
                step={20}
                value={customViewportW}
                onChange={(e) => setCustomViewportW(Number(e.target.value))}
                className="w-16 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
              />
              <button
                type="button"
                onClick={addCustomTarget}
                data-confirm-objective-btn
                className="rounded bg-foreground px-2 py-0.5 font-mono text-[10px] text-background"
              >
                Add
              </button>
              <button
                type="button"
                onClick={() => setShowCustomForm(false)}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}
        </div>

        {flowResult && (
          <div
            data-flow-readout
            className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 bg-muted/25 px-2.5 py-1.5 font-mono text-[10px]"
          >
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <span className="font-medium text-foreground">∇L flow ({flowResult.trajectory.length - 1} steps)</span>
              <span className="tabular-nums">
                L {flowResult.beforeLoss.toFixed(2)} → {flowResult.afterLoss.toFixed(2)}
              </span>
              <span className="tabular-nums">scale {flowResult.finalIdentity.scale.toFixed(2)}×</span>
              <span className="tabular-nums">rail {Math.round(flowResult.finalIdentity.geometry.railW)}px</span>
              <span className="tabular-nums">chat {Math.round(flowResult.finalIdentity.geometry.maxChatW)}px</span>
            </div>
            <LossSparkline values={flowResult.trajectory.map((s) => s.loss)} />
          </div>
        )}

        {evolved.length > 0 && (
          <div className="grid grid-cols-2 gap-2" data-evolved-variants>
            {evolved.map((v) => {
              const selected = selectedVariantId === v.id
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => applyVariant(v)}
                  data-evolved-variant={v.id}
                  className={cn(
                    "flex flex-col gap-1.5 rounded-md border p-2 text-left transition-colors",
                    selected
                      ? "border-brand bg-brand/10"
                      : "border-border/70 bg-background/60 hover:border-foreground/40",
                  )}
                >
                  <VariantSilhouette identity={v.identity} />
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[11px] font-medium text-foreground">{v.label}</span>
                    <span className="shrink-0 font-mono text-[9.5px] text-brand tabular-nums">
                      L {v.loss.toFixed(2)}
                    </span>
                  </div>
                  <span className="font-mono text-[9.5px] text-muted-foreground tabular-nums">
                    {v.identity.density} / {v.identity.layout} / {v.identity.scale.toFixed(2)}×
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
