// Root Visual Identity editor (Log = f(config)) mounted inside System → Design Kit.
// Edits `visual.*` keys in server/config.ts via POST /api/config (immutable generations + 1-click Undo)
// and cascades live to /api/visual/tokens.css, chat `live` blocks, HTML/React/SVG artifacts, and Markdown artifacts.
import { useMemo, useState } from "react"
import { RotateCcw, Undo2, ExternalLink } from "lucide-react"
import { change, goBackTo, useConfig } from "@/components/settings/config"
import { useVisualIdentity } from "@/lib/visual"
import {
  FONT_CHOICES,
  VISUAL_PRESETS,
  type VisualDensity,
  type VisualLayout,
  type VisualPalette,
  type VisualPresetId,
} from "@/lib/visual-tokens"
import { cn } from "@/lib/utils"

const PRESET_ORDER: VisualPresetId[] = ["editorial", "studio", "high-contrast"]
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

const VISUAL_OVERRIDE_KEYS = [
  "visual.layout",
  "visual.density",
  "visual.radius",
  "visual.hairline",
  "visual.scale",
  "visual.font.display",
  "visual.font.body",
  "visual.font.mono",
  "visual.font.ai",
  "visual.light.surface",
  "visual.light.surface2",
  "visual.light.fg",
  "visual.light.muted",
  "visual.light.border",
  "visual.light.accent",
  "visual.light.viz",
  "visual.dark.surface",
  "visual.dark.surface2",
  "visual.dark.fg",
  "visual.dark.muted",
  "visual.dark.border",
  "visual.dark.accent",
  "visual.dark.viz",
] as const

const COLOR_SLOTS: { key: keyof Omit<VisualPalette, "viz" | "accentInk">; label: string }[] = [
  { key: "surface", label: "Surface" },
  { key: "surface2", label: "Band" },
  { key: "fg", label: "Ink" },
  { key: "muted", label: "Muted" },
  { key: "border", label: "Rule" },
  { key: "accent", label: "Accent" },
]

const toPickerHex = (c: string): string => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim())
  if (!m) return "#808080"
  if (m[1].length === 3) return `#${m[1][0]}${m[1][0]}${m[1][1]}${m[1][1]}${m[1][2]}${m[1][2]}`
  return `#${m[1]}`
}

export function VisualIdentityStudio() {
  const cfg = useConfig()
  const visual = useVisualIdentity()
  const id = visual.identity
  const [scheme, setScheme] = useState<"light" | "dark">(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light",
  )
  const [busy, setBusy] = useState(false)

  const latestGen = cfg?.generations[0]
  const prevGen = cfg?.generations[1]
  const visualOverridesCount = useMemo(() => {
    if (!cfg) return 0
    return cfg.settings.filter((s) => s.group === "visual" && s.path !== "visual.preset" && JSON.stringify(s.value) !== JSON.stringify(s.default)).length
  }, [cfg])

  const commit = async (patch: Record<string, unknown>) => {
    setBusy(true)
    try {
      await change(patch)
    } finally {
      setBusy(false)
    }
  }

  const applyPreset = (preset: VisualPresetId) => {
    const patch: Record<string, unknown> = { "visual.preset": preset }
    for (const k of VISUAL_OVERRIDE_KEYS) patch[k] = null
    void commit(patch)
  }

  const resetOverrides = () => {
    const patch: Record<string, unknown> = {}
    for (const k of VISUAL_OVERRIDE_KEYS) patch[k] = null
    void commit(patch)
  }

  const palette = scheme === "dark" ? id.dark : id.light

  const updateColor = (slot: string, value: string) => {
    void commit({ [`visual.${scheme}.${slot}`]: value.trim() || null })
  }

  const updateViz = (idx: number, value: string) => {
    const next = [...palette.viz]
    next[idx] = value
    void commit({ [`visual.${scheme}.viz`]: next.join(",") })
  }

  return (
    <section className="flex flex-col gap-3" data-visual-identity-studio>
      {/* Header strip */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="whitespace-nowrap text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
            Root Visual Identity
          </h2>
          <span className="font-mono text-[11px] text-muted-foreground">
            f(config){latestGen ? ` · gen #${latestGen.n}` : ""}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <a
            href="/api/visual/tokens.css"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded border border-border/70 px-2 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            tokens.css <ExternalLink className="size-2.5" />
          </a>
          {visualOverridesCount > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={resetOverrides}
              className="inline-flex items-center gap-1 rounded border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <RotateCcw className="size-3" /> Reset ({visualOverridesCount})
            </button>
          )}
          {prevGen && (
            <button
              type="button"
              disabled={busy}
              onClick={() => goBackTo(prevGen.n)}
              className="inline-flex items-center gap-1 rounded border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
              title={`Revert to generation #${prevGen.n}`}
            >
              <Undo2 className="size-3" /> Undo
            </button>
          )}
        </div>
      </div>

      {/* Preset strip */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {PRESET_ORDER.map((key) => {
          const p = VISUAL_PRESETS[key]
          const active = id.preset === key
          const pal = scheme === "dark" ? p.dark : p.light
          return (
            <button
              key={key}
              type="button"
              disabled={busy}
              onClick={() => applyPreset(key)}
              data-visual-preset={key}
              aria-pressed={active}
              className={cn(
                "flex flex-col gap-1.5 rounded-md border p-2.5 text-left transition-colors",
                active
                  ? "border-foreground/60 bg-muted/40"
                  : "border-border/70 hover:border-foreground/30 hover:bg-muted/20",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold tracking-tight">{p.label}</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {p.layout} · r{p.radius}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {[pal.surface, pal.surface2, pal.fg, pal.accent, ...pal.viz.slice(0, 4)].map((sw, i) => (
                  <span
                    key={i}
                    className="h-3 flex-1 rounded-[2px] border border-black/15 dark:border-white/15"
                    style={{ background: sw }}
                  />
                ))}
              </div>
              <span className="line-clamp-1 text-[11px] text-muted-foreground">{p.tagline}</span>
            </button>
          )
        })}
      </div>

      {/* Controls + Live Cascade Specimen */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        {/* Left: Controls */}
        <div className="flex flex-col gap-3 rounded-md border border-border/70 p-3">
          {/* Arrangement */}
          <div className="flex flex-col gap-2">
            <div className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
              Arrangement &amp; Geometry
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-[11px] text-muted-foreground">Style</span>
                <div className="flex rounded border border-border/70 p-0.5">
                  {LAYOUTS.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void commit({ "visual.layout": l.id })}
                      className={cn(
                        "min-w-0 flex-1 truncate rounded-[3px] px-1.5 py-1 text-[11px] transition-colors",
                        id.layout === l.id
                          ? "bg-foreground text-background font-medium"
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
                      disabled={busy}
                      onClick={() => void commit({ "visual.density": d.id })}
                      className={cn(
                        "min-w-0 flex-1 truncate rounded-[3px] px-1.5 py-1 text-[11px] transition-colors",
                        id.density === d.id
                          ? "bg-foreground text-background font-medium"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-0.5 font-mono text-[11px] tabular-nums">
              <label className="flex flex-col gap-1">
                <span className="flex justify-between font-sans text-muted-foreground">
                  <span>Radius</span>
                  <span className="font-mono">{id.radius}px</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={id.radius}
                  onChange={(e) => void commit({ "visual.radius": Number(e.target.value) })}
                  className="accent-foreground"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="flex justify-between font-sans text-muted-foreground">
                  <span>Hairline</span>
                  <span className="font-mono">{id.hairline}px</span>
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.5}
                  value={id.hairline}
                  onChange={(e) => void commit({ "visual.hairline": Number(e.target.value) })}
                  className="accent-foreground"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="flex justify-between font-sans text-muted-foreground">
                  <span>Scale</span>
                  <span className="font-mono">{id.scale.toFixed(2)}×</span>
                </span>
                <input
                  type="range"
                  min={0.85}
                  max={1.2}
                  step={0.05}
                  value={id.scale}
                  onChange={(e) => void commit({ "visual.scale": Number(e.target.value) })}
                  className="accent-foreground"
                />
              </label>
            </div>
          </div>

          {/* Typography */}
          <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
            <div className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
              Typography
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {(
                [
                  ["display", "Display", FONT_CHOICES.display, id.fonts.display],
                  ["body", "Body", FONT_CHOICES.body, id.fonts.body],
                  ["mono", "Mono / Tables", FONT_CHOICES.mono, id.fonts.mono],
                  ["ai", "AI Note (.ai-note)", FONT_CHOICES.ai, id.fonts.ai],
                ] as const
              ).map(([slot, label, choices, current]) => {
                const known = choices.some((c) => c.value === current)
                return (
                  <label key={slot} className="flex flex-col gap-0.5">
                    <span className="text-[11px] text-muted-foreground">{label}</span>
                    <select
                      value={known ? current : "__custom__"}
                      onChange={(e) => {
                        if (e.target.value !== "__custom__") void commit({ [`visual.font.${slot}`]: e.target.value })
                      }}
                      className="h-7 rounded border border-border/70 bg-background px-1.5 text-[11px] text-foreground"
                    >
                      {choices.map((c) => (
                        <option key={c.label} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                      {!known && <option value="__custom__">Custom ({current.slice(0, 22)})</option>}
                    </select>
                  </label>
                )
              })}
            </div>
          </div>

          {/* Palette */}
          <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
                Palette ({scheme})
              </span>
              <div className="flex rounded border border-border/70 p-0.5 text-[10px]">
                {(["light", "dark"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setScheme(m)}
                    className={cn(
                      "rounded-[2px] px-2 py-0.5 capitalize transition-colors",
                      scheme === m ? "bg-foreground text-background font-medium" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {COLOR_SLOTS.map(({ key, label }) => {
                const val = palette[key]
                return (
                  <label
                    key={key}
                    className="flex items-center gap-1.5 rounded border border-border/60 px-1.5 py-1"
                  >
                    <input
                      type="color"
                      aria-label={`${scheme} ${label}`}
                      value={toPickerHex(val)}
                      onChange={(e) => updateColor(key, e.target.value)}
                      className="size-4 shrink-0 cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[10px] leading-tight text-muted-foreground">{label}</span>
                      <span className="block truncate font-mono text-[10px]">{val}</span>
                    </span>
                  </label>
                )
              })}
            </div>

            {/* 7-series viz swatches */}
            <div className="flex flex-col gap-1">
              <span className="text-[10px] text-muted-foreground">Data series (--viz-1 … --viz-7)</span>
              <div className="grid grid-cols-7 gap-1">
                {palette.viz.map((hex, i) => (
                  <label
                    key={i}
                    className="flex flex-col items-center gap-0.5 rounded border border-border/60 py-1"
                    title={`--viz-${i + 1}: ${hex}`}
                  >
                    <input
                      type="color"
                      aria-label={`${scheme} viz ${i + 1}`}
                      value={toPickerHex(hex)}
                      onChange={(e) => updateViz(i, e.target.value)}
                      className="h-4 w-7 cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span className="font-mono text-[9px] text-muted-foreground">v{i + 1}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Live Editorial Specimen reflecting root visual identity */}
        <div
          data-visual-surface=""
          data-theme={scheme}
          data-visual-layout={id.layout}
          data-visual-density={id.density}
          style={{
            borderRadius: "var(--radius)",
            border: "var(--hairline) solid var(--border)",
            padding: "var(--visual-pad)",
          }}
          className="flex flex-col justify-between gap-3 transition-colors"
        >
          <div className="flex flex-col gap-2.5">
            <div
              style={{
                borderTop: "calc(var(--hairline) * 2) solid var(--accent)",
                paddingTop: "8px",
              }}
            >
              <div
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "10px",
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  color: "var(--accent-ink)",
                }}
              >
                Live Cascade Specimen · {id.preset} / {id.layout}
              </div>
              <h3 style={{ margin: "2px 0 2px", fontSize: "1.18em", lineHeight: 1.2 }}>
                Artifact &amp; Chart Visual Consistency
              </h3>
              <p style={{ margin: 0, fontSize: "0.84em", color: "var(--muted)" }}>
                Every HTML, React, SVG, Markdown artifact and chat live block inherits these tokens automatically.
              </p>
            </div>

            {/* Direct-labeled Tufte SVG multi-series chart */}
            <svg viewBox="0 0 385 108" className="w-full" role="img" aria-label="Sample multi-series chart">
              <line x1="0" y1="88" x2="310" y2="88" stroke="var(--border)" strokeWidth="1" />
              <line x1="0" y1="48" x2="310" y2="48" stroke="var(--border)" strokeWidth="0.5" strokeDasharray="2 3" />
              <polyline
                fill="none"
                stroke="var(--viz-1)"
                strokeWidth="2"
                points="0,76 52,66 104,58 156,42 208,34 260,24 308,16"
              />
              <polyline
                fill="none"
                stroke="var(--viz-2)"
                strokeWidth="1.75"
                points="0,62 52,68 104,54 156,60 208,49 260,55 308,44"
              />
              <polyline
                fill="none"
                stroke="var(--viz-3)"
                strokeWidth="1.75"
                points="0,82 52,79 104,74 156,69 208,66 260,62 308,58"
              />
              <text x="315" y="19" fill="var(--viz-1)" fontSize="9.5" fontFamily="var(--font-mono)" fontWeight="600">
                Core +38%
              </text>
              <text x="315" y="47" fill="var(--viz-2)" fontSize="9.5" fontFamily="var(--font-mono)">
                Peer +12%
              </text>
              <text x="315" y="61" fill="var(--viz-3)" fontSize="9.5" fontFamily="var(--font-mono)">
                Base +7%
              </text>
              <text x="0" y="102" fill="var(--muted)" fontSize="9" fontFamily="var(--font-mono)">
                Q1
              </text>
              <text x="150" y="102" fill="var(--muted)" fontSize="9" fontFamily="var(--font-mono)">
                Q3
              </text>
              <text x="296" y="102" fill="var(--muted)" fontSize="9" fontFamily="var(--font-mono)">
                Q4
              </text>
            </svg>

            {/* Tabular editorial table */}
            <table style={{ fontSize: "0.82em" }}>
              <thead>
                <tr>
                  <th>Surface</th>
                  <th>Channel</th>
                  <th style={{ textAlign: "right" }}>Cascade</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>HTML / React / SVG</td>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: "0.9em", color: "var(--muted)" }}>
                    tokens.css + postMessage
                  </td>
                  <td style={{ textAlign: "right", fontFamily: "var(--font-mono)", color: "var(--accent-ink)" }}>Live</td>
                </tr>
                <tr>
                  <td>Chat live blocks</td>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: "0.9em", color: "var(--muted)" }}>
                    liveSend bridge
                  </td>
                  <td style={{ textAlign: "right", fontFamily: "var(--font-mono)", color: "var(--accent-ink)" }}>Live</td>
                </tr>
                <tr>
                  <td>Markdown docs</td>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: "0.9em", color: "var(--muted)" }}>
                    [data-visual-surface]
                  </td>
                  <td style={{ textAlign: "right", fontFamily: "var(--font-mono)", color: "var(--accent-ink)" }}>Live</td>
                </tr>
              </tbody>
            </table>

            <div className="ai-note">
              Optional AI annotation face (<code>.ai-note</code>) — keeps model commentary visually distinct from primary prose.
            </div>
          </div>

          <div className="source-footer">
            Source: Root config (<code>visual.*</code>) · Per-room Clothes or explicit artifact CSS may still override selectively.
          </div>
        </div>
      </div>
    </section>
  )
}
