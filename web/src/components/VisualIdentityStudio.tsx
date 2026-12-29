// Root Visual Identity editor (Log = f(config)) mounted inside System → Design Kit.
// Shows the ordered, coexisting scheme registry (custom schemes first, then the generic built-ins), switches the
// active scheme (`visual.preset`), edits it, and adds / duplicates / renames / reorders / removes custom schemes in
// `visual.schemes`. Every write goes through POST /api/config (immutable generations + 1-click Undo) and cascades live
// to /api/visual/tokens.css, chat `live` blocks, HTML/React/SVG artifacts, Markdown artifacts, and host components.
import { type ReactNode, useMemo, useState } from "react"
import { ChevronDown, ChevronUp, Copy, ExternalLink, Plus, RotateCcw, Trash2, Undo2 } from "lucide-react"
import { change, goBackTo, useConfig } from "@/components/settings/config"
import { useVisualIdentity } from "@/lib/visual"
import {
  FONT_CHOICES,
  parseVisualSchemes,
  schemeRankAlias,
  schemeRankLabel,
  schemeToJson,
  type ProviderColorKey,
  type VisualDensity,
  type VisualFonts,
  type VisualIdentity,
  type VisualLayout,
  type VisualPalette,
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
  "visual.light.alert",
  "visual.light.viz",
  "visual.light.provider.gemini",
  "visual.light.provider.anthropic",
  "visual.light.provider.openai",
  "visual.light.provider.local",
  "visual.dark.surface",
  "visual.dark.surface2",
  "visual.dark.fg",
  "visual.dark.muted",
  "visual.dark.border",
  "visual.dark.accent",
  "visual.dark.alert",
  "visual.dark.viz",
  "visual.dark.provider.gemini",
  "visual.dark.provider.anthropic",
  "visual.dark.provider.openai",
  "visual.dark.provider.local",
] as const
const NOT_OVERRIDES = new Set(["visual.preset", "visual.schemes"])

type ColorSlot = "surface" | "surface2" | "fg" | "muted" | "border" | "accent" | "alert"
const COLOR_SLOTS: { key: ColorSlot; label: string }[] = [
  { key: "surface", label: "Surface" },
  { key: "surface2", label: "Band" },
  { key: "fg", label: "Ink" },
  { key: "muted", label: "Muted" },
  { key: "border", label: "Rule" },
  { key: "accent", label: "Accent" },
  { key: "alert", label: "Alert" },
]

const PROVIDER_SLOTS: { key: ProviderColorKey; label: string }[] = [
  { key: "gemini", label: "Gemini" },
  { key: "anthropic", label: "Anthropic" },
  { key: "openai", label: "OpenAI" },
  { key: "local", label: "Local" },
]

const SOURCE_TAG: Record<string, string> = { instance: "Instance", config: "Custom", builtin: "Built-in" }

const toPickerHex = (c: string): string => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim())
  if (!m) return "#808080"
  if (m[1].length === 3) return `#${m[1][0]}${m[1][0]}${m[1][1]}${m[1][1]}${m[1][2]}${m[1][2]}`
  return `#${m[1]}`
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|-+$/g, "")
    .slice(0, 40) || "scheme"

const uniqueId = (base: string, taken: Set<string>) => {
  const root = slug(base)
  if (!taken.has(root)) return root
  for (let n = 2; ; n++) if (!taken.has(`${root}-${n}`)) return `${root}-${n}`
}

// The scheme as it is currently rendered (the active one includes any visual.* overrides).
const effective = (s: VisualScheme, active: string, id: VisualIdentity): VisualScheme => {
  if (s.id !== active) return s
  const { layout, density, radius, hairline, scale, light, dark, fonts } = id
  return { ...s, layout, density, radius, hairline, scale, light, dark, fonts }
}

const RankTag = ({ index }: { index: number }) => (
  <span
    className={cn(
      "rounded-[3px] px-1.5 py-px font-mono text-[10px] tracking-wide",
      index === 0 ? "bg-foreground text-background" : "border border-border/70 text-muted-foreground",
    )}
  >
    {schemeRankLabel(index)}
  </span>
)

const IconButton = ({
  title,
  onClick,
  disabled,
  children,
}: {
  title: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    disabled={disabled}
    onClick={onClick}
    className="inline-flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
  >
    {children}
  </button>
)

export function VisualIdentityStudio() {
  const cfg = useConfig()
  const visual = useVisualIdentity()
  const id = visual.identity
  const schemes = visual.schemes
  const active = visual.activeSchemeId
  const [mode, setMode] = useState<"light" | "dark">(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light",
  )
  const [busy, setBusy] = useState(false)

  const latestGen = cfg?.generations[0]
  const prevGen = cfg?.generations[1]
  const rawConfigSchemes = cfg?.settings.find((s) => s.path === "visual.schemes")?.value
  const configSchemes = useMemo(
    () => parseVisualSchemes(typeof rawConfigSchemes === "string" ? rawConfigSchemes : "", "config"),
    [rawConfigSchemes],
  )
  const configIds = useMemo(() => new Set(configSchemes.map((s) => s.id)), [configSchemes])
  const visualOverridesCount = useMemo(() => {
    if (!cfg) return 0
    return cfg.settings.filter(
      (s) => s.group === "visual" && !NOT_OVERRIDES.has(s.path) && JSON.stringify(s.value) !== JSON.stringify(s.default),
    ).length
  }, [cfg])

  const activeIndex = Math.max(
    0,
    schemes.findIndex((s) => s.id === active),
  )
  const activeScheme = schemes[activeIndex]
  // A custom (config) scheme is edited in place; built-in and instance schemes take visual.* overrides instead.
  const editingCustom = !!activeScheme && configIds.has(activeScheme.id)

  const commit = async (patch: Record<string, unknown>) => {
    setBusy(true)
    try {
      await change(patch)
    } finally {
      setBusy(false)
    }
  }

  const resetPatch = () => Object.fromEntries(VISUAL_OVERRIDE_KEYS.map((k) => [k, null]))

  const schemesPatch = (list: VisualScheme[]) => ({
    "visual.schemes": list.length ? JSON.stringify(list.map(schemeToJson)) : null,
  })

  const applyScheme = (schemeId: string) => void commit({ "visual.preset": schemeId, ...resetPatch() })
  const resetOverrides = () => void commit(resetPatch())

  // Edit one field: in place on a custom scheme (clearing the matching override), otherwise as a visual.* override.
  const editField = (overrideKey: string, value: unknown, mutate: (s: VisualScheme) => VisualScheme) => {
    if (!editingCustom) return void commit({ [overrideKey]: value })
    const next = configSchemes.map((s) => (s.id === active ? mutate(structuredClone(s)) : s))
    void commit({ ...schemesPatch(next), [overrideKey]: null })
  }

  const taken = () => new Set(schemes.map((s) => s.id))

  const addScheme = () => {
    const newId = uniqueId(`custom-${configSchemes.length + 1}`, taken())
    const fresh: VisualScheme = {
      ...effective(activeScheme, active, id),
      id: newId,
      label: `Custom ${configSchemes.length + 1}`,
      tagline: `Based on ${activeScheme?.label ?? "the active scheme"}`,
      source: "config",
    }
    void commit({ ...schemesPatch([...configSchemes, fresh]), "visual.preset": newId, ...resetPatch() })
  }

  const duplicateScheme = (s: VisualScheme) => {
    const copy: VisualScheme = {
      ...effective(s, active, id),
      id: uniqueId(`${s.id}-copy`, taken()),
      label: `${s.label} copy`.slice(0, 80),
      source: "config",
    }
    const at = configSchemes.findIndex((c) => c.id === s.id)
    const next = [...configSchemes]
    next.splice(at >= 0 ? at + 1 : next.length, 0, copy)
    void commit(schemesPatch(next))
  }

  const removeScheme = (schemeId: string) => {
    const next = configSchemes.filter((s) => s.id !== schemeId)
    void commit({ ...schemesPatch(next), ...(schemeId === active && { "visual.preset": null }) })
  }

  const moveScheme = (schemeId: string, dir: -1 | 1) => {
    const at = configSchemes.findIndex((s) => s.id === schemeId)
    const to = at + dir
    if (at < 0 || to < 0 || to >= configSchemes.length) return
    const next = [...configSchemes]
    ;[next[at], next[to]] = [next[to], next[at]]
    void commit(schemesPatch(next))
  }

  const renameScheme = (schemeId: string, label: string) => {
    const clean = label.trim().slice(0, 80)
    const cur = configSchemes.find((s) => s.id === schemeId)
    if (!clean || !cur || cur.label === clean) return
    void commit(schemesPatch(configSchemes.map((s) => (s.id === schemeId ? { ...s, label: clean } : s))))
  }

  const palette = mode === "dark" ? id.dark : id.light

  const updateColor = (slot: ColorSlot, value: string) =>
    editField(`visual.${mode}.${slot}`, value.trim() || null, (s) => {
      const p: VisualPalette = { ...s[mode], [slot]: value }
      if (slot === "accent") p.accentInk = value
      if (slot === "alert") p.alertInk = value
      return { ...s, [mode]: p }
    })

  const updateViz = (idx: number, value: string) => {
    const next = [...palette.viz] as VisualPalette["viz"]
    next[idx] = value
    editField(`visual.${mode}.viz`, next.join(","), (s) => ({ ...s, [mode]: { ...s[mode], viz: next } }))
  }

  const updateProvider = (slot: ProviderColorKey, value: string) =>
    editField(`visual.${mode}.provider.${slot}`, value.trim() || null, (s) => ({
      ...s,
      [mode]: { ...s[mode], providers: { ...s[mode].providers, [slot]: value } },
    }))

  const updateFont = (slot: keyof VisualFonts, value: string) =>
    editField(`visual.font.${slot}`, value, (s) => ({ ...s, fonts: { ...s.fonts, [slot]: value } }))

  const updateGeometry = <K extends "layout" | "density" | "radius" | "hairline" | "scale">(key: K, value: VisualScheme[K]) =>
    editField(`visual.${key}`, value, (s) => ({ ...s, [key]: value }))

  return (
    <section className="flex flex-col gap-3" data-visual-identity-studio>
      {/* Header strip */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="whitespace-nowrap text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
            Root Visual Identity
          </h2>
          <span className="font-mono text-[11px] text-muted-foreground">f(config)</span>
          {latestGen && <span className="font-mono text-[11px] text-muted-foreground tabular-nums">gen #{latestGen.n}</span>}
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

      {/* Coexisting scheme registry, in rank order */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
            Schemes in rank order
          </span>
          <button
            type="button"
            disabled={busy || !activeScheme}
            onClick={addScheme}
            className="inline-flex items-center gap-1 rounded border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            title="Save the active scheme (with its overrides) as a new custom scheme"
          >
            <Plus className="size-3" /> New scheme
          </button>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {schemes.map((raw, index) => {
            const s = effective(raw, active, id)
            const isActive = s.id === active
            const pal = mode === "dark" ? s.dark : s.light
            const custom = configIds.has(s.id)
            const cfgAt = configSchemes.findIndex((c) => c.id === s.id)
            return (
              <div
                key={s.id}
                data-visual-preset={s.id}
                className={cn(
                  "flex flex-col gap-1.5 rounded-md border p-2.5 transition-colors",
                  isActive ? "border-foreground/60 bg-muted/40" : "border-border/70 hover:border-foreground/30 hover:bg-muted/20",
                )}
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => applyScheme(s.id)}
                  aria-pressed={isActive}
                  className="flex flex-col gap-1.5 text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <RankTag index={index} />
                      <span className="truncate text-xs font-semibold tracking-tight">{s.label}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">{SOURCE_TAG[s.source ?? "builtin"]}</span>
                  </div>
                  <div className="grid grid-cols-4 gap-1" aria-label="surface, ink, accent, alert">
                    {[pal.surface, pal.fg, pal.accent, pal.alert].map((sw, i) => (
                      <span
                        key={i}
                        className="h-3 rounded-[2px] border border-black/15 dark:border-white/15"
                        style={{ background: sw }}
                      />
                    ))}
                  </div>
                  {s.tagline && <span className="line-clamp-1 text-[11px] text-muted-foreground">{s.tagline}</span>}
                </button>
                <div className="flex items-center justify-between gap-1 border-t border-border/50 pt-1">
                  <code className="truncate font-mono text-[10px] text-muted-foreground" title="Use on any element">
                    data-scheme="{index < 3 ? schemeRankAlias(index) : s.id}"
                  </code>
                  <span className="flex shrink-0 items-center">
                    {custom && (
                      <>
                        <IconButton title="Move up" disabled={busy || cfgAt <= 0} onClick={() => moveScheme(s.id, -1)}>
                          <ChevronUp className="size-3.5" />
                        </IconButton>
                        <IconButton
                          title="Move down"
                          disabled={busy || cfgAt >= configSchemes.length - 1}
                          onClick={() => moveScheme(s.id, 1)}
                        >
                          <ChevronDown className="size-3.5" />
                        </IconButton>
                      </>
                    )}
                    <IconButton title="Duplicate as custom scheme" disabled={busy} onClick={() => duplicateScheme(raw)}>
                      <Copy className="size-3" />
                    </IconButton>
                    {custom && (
                      <IconButton title="Remove custom scheme" disabled={busy} onClick={() => removeScheme(s.id)}>
                        <Trash2 className="size-3" />
                      </IconButton>
                    )}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Controls + Live Cascade Specimen */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        {/* Left: Controls */}
        <div className="flex flex-col gap-3 rounded-md border border-border/70 p-3">
          {/* What is being edited */}
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
            <RankTag index={activeIndex} />
            {editingCustom ? (
              <input
                key={`${activeScheme.id}:${activeScheme.label}`}
                defaultValue={activeScheme.label}
                aria-label="Scheme name"
                maxLength={80}
                onBlur={(e) => renameScheme(activeScheme.id, e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                className="h-7 min-w-0 rounded border border-border/70 bg-background px-1.5 text-xs font-semibold text-foreground"
              />
            ) : (
              <span className="truncate text-xs font-semibold">{activeScheme?.label ?? id.preset}</span>
            )}
            <span className="text-[10px] text-muted-foreground">
              {editingCustom ? "Edits save into this scheme" : "Edits apply as overrides"}
            </span>
          </div>

          {/* Arrangement */}
          <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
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
                      onClick={() => updateGeometry("layout", l.id)}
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
                      onClick={() => updateGeometry("density", d.id)}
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
                  onChange={(e) => updateGeometry("radius", Number(e.target.value))}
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
                  onChange={(e) => updateGeometry("hairline", Number(e.target.value))}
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
                  onChange={(e) => updateGeometry("scale", Number(e.target.value))}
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
                        if (e.target.value !== "__custom__") updateFont(slot, e.target.value)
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
                Palette ({mode})
              </span>
              <div className="flex rounded border border-border/70 p-0.5 text-[10px]">
                {(["light", "dark"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={cn(
                      "rounded-[2px] px-2 py-0.5 capitalize transition-colors",
                      mode === m ? "bg-foreground text-background font-medium" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {COLOR_SLOTS.map(({ key, label }) => {
                const val = palette[key]
                return (
                  <label key={key} className="flex items-center gap-1.5 rounded border border-border/60 px-1.5 py-1">
                    <input
                      type="color"
                      aria-label={`${mode} ${label}`}
                      value={toPickerHex(val)}
                      disabled={busy}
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
              <span className="text-[10px] text-muted-foreground">Data series (--viz-1 to --viz-7)</span>
              <div className="grid grid-cols-7 gap-1">
                {palette.viz.map((hex, i) => (
                  <label
                    key={i}
                    className="flex flex-col items-center gap-0.5 rounded border border-border/60 py-1"
                    title={`--viz-${i + 1}: ${hex}`}
                  >
                    <input
                      type="color"
                      aria-label={`${mode} viz ${i + 1}`}
                      value={toPickerHex(hex)}
                      disabled={busy}
                      onChange={(e) => updateViz(i, e.target.value)}
                      className="h-4 w-7 cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span className="font-mono text-[9px] text-muted-foreground">v{i + 1}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Model provider swatches */}
            <div className="flex flex-col gap-1">
              <span className="text-[10px] text-muted-foreground">Model providers (--provider-*)</span>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {PROVIDER_SLOTS.map(({ key, label }) => {
                  const val = palette.providers[key]
                  return (
                    <label
                      key={key}
                      className="flex items-center gap-1.5 rounded border border-border/60 px-1.5 py-1"
                      title={`--provider-${key}: ${val}`}
                    >
                      <input
                        type="color"
                        aria-label={`${mode} provider ${label}`}
                        value={toPickerHex(val)}
                        disabled={busy}
                        onChange={(e) => updateProvider(key, e.target.value)}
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
            </div>
          </div>
        </div>

        {/* Right: Live Editorial Specimen reflecting root visual identity */}
        <div
          data-visual-surface=""
          data-theme={mode}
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
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "8px",
                  fontFamily: "var(--font-mono)",
                  fontSize: "10px",
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  color: "var(--accent-ink)",
                }}
              >
                <span>Live Cascade Specimen</span>
                <span style={{ color: "var(--muted)" }}>
                  {id.preset} / {id.layout}
                </span>
              </div>
              <h3 style={{ margin: "2px 0 2px", fontSize: "1.18em", lineHeight: 1.2 }}>
                Artifact &amp; Chart Visual Consistency
              </h3>
              <p style={{ margin: 0, fontSize: "0.84em", color: "var(--muted)" }}>
                Every HTML, React, SVG, Markdown artifact and chat live block inherits these tokens automatically.
              </p>
            </div>

            {/* Direct-labeled multi-series chart */}
            <svg viewBox="0 0 385 108" className="w-full" role="img" aria-label="Sample multi-series chart">
              <line x1="0" y1="88" x2="310" y2="88" stroke="var(--border)" strokeWidth="1" />
              <line x1="0" y1="48" x2="310" y2="48" stroke="var(--border)" strokeWidth="0.5" strokeDasharray="2 3" />
              <polyline fill="none" stroke="var(--viz-1)" strokeWidth="2" points="0,76 52,66 104,58 156,42 208,34 260,24 308,16" />
              <polyline fill="none" stroke="var(--viz-2)" strokeWidth="1.75" points="0,62 52,68 104,54 156,60 208,49 260,55 308,44" />
              <polyline fill="none" stroke="var(--viz-3)" strokeWidth="1.75" points="0,82 52,79 104,74 156,69 208,66 260,62 308,58" />
              <circle cx="156" cy="60" r="3" fill="var(--alert)" />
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

            {/* Model provider tokens preview */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "10px",
                fontSize: "10px",
                fontFamily: "var(--font-mono)",
                color: "var(--muted)",
              }}
            >
              {PROVIDER_SLOTS.map(({ key, label }) => (
                <span key={key} style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                  <span
                    style={{
                      width: "8px",
                      height: "8px",
                      borderRadius: "2px",
                      background: `var(--provider-${key})`,
                      display: "inline-block",
                    }}
                  />
                  {label}
                </span>
              ))}
            </div>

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
                {(
                  [
                    ["HTML / React / SVG", "tokens.css + postMessage"],
                    ["Chat live blocks", "liveSend bridge"],
                    ["Markdown docs", "[data-visual-surface]"],
                    ["Host components", "[data-scheme] + --circuit-*"],
                  ] as const
                ).map(([surface, channel]) => (
                  <tr key={surface}>
                    <td>{surface}</td>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: "0.9em", color: "var(--muted)" }}>{channel}</td>
                    <td style={{ textAlign: "right", fontFamily: "var(--font-mono)", color: "var(--accent-ink)" }}>Live</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="ai-note">
              Optional AI annotation face (<code>.ai-note</code>) keeps model commentary visually distinct from primary prose.
            </div>
            <div className="alert">Alert ink (<code>--alert</code>) marks breaches, failures, and destructive actions.</div>

            {/* Coexisting schemes on one surface */}
            <div className="grid grid-cols-3 gap-1.5">
              {schemes.slice(0, 3).map((s, index) => (
                <div
                  key={s.id}
                  data-scheme={schemeRankAlias(index)}
                  data-theme={mode}
                  style={{
                    borderRadius: "var(--radius)",
                    border: "var(--hairline) solid var(--border)",
                    padding: "6px 8px",
                    fontSize: "0.78em",
                  }}
                >
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.85em", color: "var(--muted)" }}>
                    {schemeRankLabel(index)}
                  </div>
                  <div style={{ fontFamily: "var(--font-display)", fontWeight: 600 }}>{s.label}</div>
                  <div style={{ height: 3, marginTop: 4, background: "var(--accent)" }} />
                </div>
              ))}
            </div>
          </div>

          <div className="source-footer" style={{ display: "grid", gridTemplateColumns: "auto 1fr", columnGap: "10px", rowGap: "2px" }}>
            <span>Source</span>
            <span>
              Root config (<code>visual.*</code>), private <code>schemes.json</code>, and <code>visual.schemes</code>
            </span>
            <span>Overrides</span>
            <span>Per-room Clothes or explicit artifact CSS may still override selectively</span>
          </div>
        </div>
      </div>
    </section>
  )
}
