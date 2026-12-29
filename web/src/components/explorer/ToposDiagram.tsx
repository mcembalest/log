// Topos Topology lens: serene paper-ink mereotopology (tikz-cd / quiver morphisms + manifold chart φ) with
// progressive discovery. At rest, only regions, nested sub-rooms, clean weighted curves, φ, and local thread points
// appear; arrow labels, boundary port names, and overlap details reveal smoothly on hover, focus, or via the View menu.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { ArrowUpRight, RefreshCw, SlidersHorizontal } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useSheaf } from "@/components/explorer/sheaf-layout"
import {
  curvePath,
  defaultSelection,
  emptyTruths,
  formatTruths,
  layoutTopos,
  morphismLabel,
  polylinePath,
  TRUTH_ORDER,
  veeHead,
  type Crossing,
  type Curve,
  type PlacedLabel,
  type ToposScope,
} from "@/components/explorer/topos-layout"
import { closeAll, openModal } from "@/lib/modals"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

type Span = "1" | "7" | "30"

type Inspect =
  | { kind: "region"; id: number }
  | { kind: "morphism"; id: string }
  | { kind: "contact"; id: string }
  | { kind: "port"; region: number }
  | { kind: "point"; id: number }
  | { kind: "chartArrow"; id: string }

const INK = "var(--foreground)"
const PAPER = "var(--background)"
const MUTED = "var(--muted-foreground)"
const RULE = "var(--border)"
const WARM = "var(--topos-warm)"
const SERIF = "KaTeX_Main, 'Latin Modern Roman', 'STIX Two Text', 'Cambria Math', 'Times New Roman', Times, serif"
const STROKE = 1.2
const DASH = "4.5 3.5"
const DOTS = "0.01 3.6"
const EASE = "opacity 180ms cubic-bezier(0.22, 1, 0.36, 1), stroke-opacity 180ms cubic-bezier(0.22, 1, 0.36, 1), fill-opacity 180ms cubic-bezier(0.22, 1, 0.36, 1)"

const openThreadId = (id: number, root: number) => {
  if (id === root) closeAll()
  else openModal({ kind: "artifact", id })
}

const activate = (fn: () => void) => (e: ReactKeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault()
    e.stopPropagation()
    fn()
  }
}

const sameInspect = (a: Inspect | null, b: Inspect | null): boolean => {
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === "port" && b.kind === "port") return a.region === b.region
  return "id" in a && "id" in b && a.id === b.id
}

/** Weight curves gently by traffic so main channels read visually without text annotations. */
const flowWidth = (count: number) => Math.min(1.85, 1.0 + Math.log2(Math.max(1, count)) * 0.2)
const flowOpacity = (count: number) => Math.min(0.86, 0.48 + Math.log2(Math.max(1, count)) * 0.09)

/** Background-colored halo segments so foreground curves bridge cleanly over crossed strokes. */
function Halos({ crossings, id, width = 6.5 }: { crossings: Crossing[]; id: string; width?: number }) {
  return (
    <>
      {crossings
        .filter((c) => c.over === id)
        .map((c, i) => (
          <path key={i} d={polylinePath(c.halo)} fill="none" stroke={PAPER} strokeWidth={width} strokeLinecap="butt" />
        ))}
    </>
  )
}

/** Hairline arrow with an open TeX vee head; dashed body when unsettled or mixed. */
function Arrow({
  curve,
  pending,
  opacity = 1,
  width = STROKE,
  head = 6,
  color = INK,
}: {
  curve: Curve
  pending?: boolean
  opacity?: number
  width?: number
  head?: number
  color?: string
}) {
  return (
    <g opacity={opacity} style={{ transition: EASE }}>
      <path
        d={curvePath(curve)}
        fill="none"
        stroke={color}
        strokeWidth={width}
        strokeDasharray={pending ? DASH : undefined}
        strokeLinecap="round"
      />
      <path d={veeHead(curve, head)} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  )
}

function Label({
  l,
  serif,
  muted,
  size,
  opacity = 1,
  children,
}: {
  l: PlacedLabel
  serif?: boolean
  muted?: boolean
  size: number
  opacity?: number
  children?: ReactNode
}) {
  return (
    <text
      x={l.x}
      y={l.y + l.h / 2}
      textAnchor={l.anchor}
      dominantBaseline="central"
      fontSize={size}
      fill={muted ? MUTED : INK}
      fillOpacity={opacity}
      stroke={PAPER}
      strokeOpacity={opacity}
      strokeWidth={3.2}
      strokeLinejoin="round"
      paintOrder="stroke"
      style={{ ...(serif ? { fontFamily: SERIF, fontStyle: "italic" } : {}), transition: EASE }}
      className={serif ? undefined : "font-sans"}
      pointerEvents="none"
    >
      {children ?? l.text}
    </text>
  )
}

export function ToposDiagram() {
  const [savedSpan, setSpan] = useView<string>("topos.days", "7")
  const [savedScope, setScope] = useView<string>("topos.scope", "active")
  const [grid, setGrid] = useView<boolean>("topos.grid", true)
  const [showLabels, setShowLabels] = useView<boolean>("topos.labels", false)
  const [picked, setPicked] = useState<number | null>(null)
  const [hovered, setHovered] = useState<Inspect | null>(null)
  const [pinned, setPinned] = useState<Inspect | null>(null)
  const inspect = hovered ?? pinned
  const [nonce, setNonce] = useState(0)
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const wrapRef = useRef<HTMLDivElement>(null)

  const clearInspect = () => {
    setHovered(null)
    setPinned(null)
  }
  const togglePin = (target: Inspect) => {
    setPinned((cur) => {
      const off = sameInspect(cur, target)
      if (off) setHovered(null)
      return off ? null : target
    })
  }
  const hoverProps = (target: Inspect) => ({
    onMouseEnter: () => setHovered(target),
    onMouseLeave: () => setHovered((cur) => (sameInspect(cur, target) ? null : cur)),
    onFocus: () => setHovered(target),
    onBlur: () => setHovered((cur) => (sameInspect(cur, target) ? null : cur)),
  })

  const span: Span = savedSpan === "1" || savedSpan === "30" ? savedSpan : "7"
  const scope: ToposScope = savedScope === "all" ? "all" : "active"
  const { data, loading, failed } = useSheaf(Number(span), nonce)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => {
      const w = Math.floor(el.clientWidth)
      const h = Math.floor(el.clientHeight)
      if (w > 40) setSize((p) => (p.w === w && p.h === h ? p : { w, h }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const fallbackSel = useMemo(() => (data ? defaultSelection(data, scope) : null), [data, scope])
  const selected = picked ?? fallbackSel
  const L = useMemo(
    () => (data && size.w > 40 ? layoutTopos({ data, scope, selected, width: size.w, height: size.h - 4 }) : null),
    [data, scope, selected, size],
  )

  const regionOrder = useMemo(() => (L ? [L.global.main.id, ...L.global.regions.map((r) => r.id)] : []), [L])
  const cycle = (dir: 1 | -1) => {
    if (!regionOrder.length) return
    const i = Math.max(0, regionOrder.indexOf(L?.selected ?? regionOrder[0]))
    setPicked(regionOrder[(i + dir + regionOrder.length) % regionOrder.length])
  }
  const onSvgKey = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault()
      cycle(1)
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault()
      cycle(-1)
    } else if (e.key === "l" || e.key === "L") {
      e.preventDefault()
      setShowLabels(!showLabels)
    } else if (e.key === "g" || e.key === "G") {
      e.preventDefault()
      setGrid(!grid)
    } else if (e.key === "Escape") {
      clearInspect()
    }
  }

  const glabel = useMemo(() => new Map((L?.global.labels ?? []).map((l) => [l.id, l])), [L])
  const clabel = useMemo(() => new Map((L?.chart?.labels ?? []).map((l) => [l.id, l])), [L])
  const root = data?.root ?? 1
  const titleOf = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n.title])), [data])

  const hoverRegion = inspect?.kind === "region" ? inspect.id : null
  const hoverMorphism = inspect?.kind === "morphism" ? inspect.id : null
  const hoverContact = inspect?.kind === "contact" ? inspect.id : null
  const hoverPort = inspect?.kind === "port" ? inspect.region : null
  const hoverPoint = inspect?.kind === "point" ? inspect.id : null
  const hoverChartArrow = inspect?.kind === "chartArrow" ? inspect.id : null

  const activeMorphismObj = useMemo(
    () => (hoverMorphism && L ? L.global.morphisms.find((m) => m.id === hoverMorphism) ?? null : null),
    [hoverMorphism, L],
  )
  const activeContactObj = useMemo(
    () => (hoverContact && L ? L.global.contacts.find((c) => c.id === hoverContact) ?? null : null),
    [hoverContact, L],
  )
  const activeChartArrowObj = useMemo(
    () => (hoverChartArrow && L?.chart ? L.chart.arrows.find((a) => a.id === hoverChartArrow) ?? null : null),
    [hoverChartArrow, L],
  )

  const globalFocus = hoverRegion != null || hoverMorphism != null || hoverContact != null
  const chartFocus = hoverPort != null || hoverPoint != null || hoverChartArrow != null

  const regionHighlighted = (id: number) => {
    if (!globalFocus) return true
    if (hoverRegion != null) {
      if (id === hoverRegion) return true
      return Boolean(
        L?.global.morphisms.some((m) => (m.from === hoverRegion && m.to === id) || (m.to === hoverRegion && m.from === id)) ||
          L?.global.contacts.some((c) => (c.a === hoverRegion && c.b === id) || (c.b === hoverRegion && c.a === id)),
      )
    }
    if (activeMorphismObj) return id === activeMorphismObj.from || id === activeMorphismObj.to
    if (activeContactObj) return id === activeContactObj.a || id === activeContactObj.b
    return true
  }

  // Progressive-discovery floating status pill content (hidden completely at rest).
  const pill = useMemo(() => {
    if (!inspect || !L) return null
    if (inspect.kind === "region") {
      const r = [L.global.main, ...L.global.regions].find((x) => x.id === inspect.id)
      if (!r) return null
      const contacts = L.global.contacts.filter((c) => c.a === r.id || c.b === r.id)
      const shared = contacts.reduce((s, c) => s + c.memory + c.todo, 0)
      const parts = [
        `${r.threads} thread${r.threads === 1 ? "" : "s"}`,
        r.subRoomCount ? `${r.subRoomCount} subfolder${r.subRoomCount === 1 ? "" : "s"}` : "",
        shared ? `${shared} shared overlap${shared === 1 ? "" : "s"}` : "",
      ].filter(Boolean)
      return {
        head: r.title,
        body: parts.join(" · "),
        hint: r.id === L.selected ? "Double-click to open" : "Click to project φ",
      }
    }
    if (inspect.kind === "morphism" && activeMorphismObj) {
      const m = activeMorphismObj
      return {
        head: `${titleOf.get(m.from) ?? m.from} → ${titleOf.get(m.to) ?? m.to}`,
        body: `${m.label} · ${formatTruths(m.truths, m.count)}`,
        hint: null,
      }
    }
    if (inspect.kind === "contact" && activeContactObj) {
      const c = activeContactObj
      const sample = c.labels.slice(0, 3).join(", ")
      const more = c.memory + c.todo - Math.min(3, c.labels.length)
      return {
        head: `${titleOf.get(c.a) ?? c.a} ∩ ${titleOf.get(c.b) ?? c.b}`,
        body: sample ? `${sample}${more > 0 ? ` (+${more})` : ""}` : `${c.memory + c.todo} shared`,
        hint: null,
      }
    }
    if (inspect.kind === "port" && L.chart) {
      const p = L.chart.ports.find((x) => x.region === inspect.region)
      if (!p) return null
      const total = p.arrows.reduce((s, a) => s + a.count, 0)
      const portTruths = emptyTruths()
      for (const a of p.arrows) for (const k of TRUTH_ORDER) portTruths[k] += a.truths[k]
      const parts = [
        total ? `${total} morphism${total === 1 ? "" : "s"} (${formatTruths(portTruths, total)})` : "",
        p.overlaps ? `${p.overlaps} shared overlap${p.overlaps === 1 ? "" : "s"}` : "",
      ].filter(Boolean)
      return {
        head: p.title,
        body: parts.join(" · ") || "Boundary contact",
        hint: "Click to project φ",
      }
    }
    if (inspect.kind === "point" && L.chart) {
      const p = L.chart.points.find((x) => x.id === inspect.id)
      if (!p) return null
      const internal = L.chart.arrows.filter((a) => a.from === p.id || a.to === p.id).length
      const external = L.chart.ports.filter((port) => port.arrows.some((a) => a.inner === p.id)).length
      const parts = [
        p.state,
        internal ? `${internal} internal` : "",
        external ? `${external} cross-folder` : "",
      ].filter(Boolean)
      return {
        head: p.title,
        body: parts.join(" · "),
        hint: "Click to open",
      }
    }
    if (inspect.kind === "chartArrow" && activeChartArrowObj) {
      const a = activeChartArrowObj
      return {
        head: `${titleOf.get(a.from) ?? a.from} → ${titleOf.get(a.to) ?? a.to}`,
        body: `${morphismLabel(a.kind, a.count)} · ${formatTruths(a.truths, a.count)}`,
        hint: null,
      }
    }
    return null
  }, [inspect, L, activeMorphismObj, activeContactObj, activeChartArrowObj, titleOf])

  return (
    <div
      className="flex min-h-0 flex-1 flex-col [--topos-warm:#c2410c] dark:[--topos-warm:#fbbf24]"
      data-topos-diagram
    >
      {/* Minimal Apple-grade control strip: window, scope, and a single View popover */}
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5 sm:px-5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={span}
          onValueChange={(v) => {
            if (!v) return
            setSpan(v as Span)
            clearInspect()
          }}
          className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:font-mono [&_button]:text-[11px]"
          data-topos-span
        >
          <ToggleGroupItem value="1">24h</ToggleGroupItem>
          <ToggleGroupItem value="7">7d</ToggleGroupItem>
          <ToggleGroupItem value="30">30d</ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={scope}
          onValueChange={(v) => {
            if (!v) return
            setScope(v)
            setPicked(null)
            clearInspect()
          }}
          className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:text-[11.5px]"
          data-topos-scope
        >
          <ToggleGroupItem value="active">Active</ToggleGroupItem>
          <ToggleGroupItem value="all">All</ToggleGroupItem>
        </ToggleGroup>

        <div className="ml-auto flex items-center gap-1.5">
          {loading && <RefreshCw className="size-3 animate-spin text-muted-foreground/70" aria-hidden />}
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label="View options"
                data-topos-view-trigger
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-[11.5px] transition-colors",
                  showLabels
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                )}
              >
                <SlidersHorizontal className="size-3.5" />
                <span className="hidden sm:inline">View</span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 gap-3 p-3 text-xs">
              <div className="flex flex-col gap-2.5">
                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-foreground">Annotations</div>
                    <div className="text-[11px] text-muted-foreground">Show arrow &amp; port labels at rest</div>
                  </div>
                  <Switch size="sm" checked={showLabels} onCheckedChange={setShowLabels} data-topos-labels />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-foreground">Coordinate grid</div>
                    <div className="text-[11px] text-muted-foreground">Subtle reference ticks</div>
                  </div>
                  <Switch size="sm" checked={grid} onCheckedChange={setGrid} data-topos-grid />
                </label>
              </div>
              <div className="border-t pt-2.5">
                <LegendKey />
              </div>
              <div className="flex items-center justify-between border-t pt-2 text-[11px] text-muted-foreground">
                <span>
                  {L
                    ? L.global.hiddenRooms > 0
                      ? `+${L.global.hiddenRooms} quiet folder${L.global.hiddenRooms === 1 ? "" : "s"} in All`
                      : `${L.global.regions.length + 1} regions`
                    : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setNonce((n) => n + 1)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-foreground hover:bg-muted"
                >
                  <RefreshCw className={cn("size-3", loading && "animate-spin")} />
                  <span>Refresh</span>
                </button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={wrapRef}
        className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
        data-topos-canvas
        onMouseLeave={() => setHovered(null)}
      >
        {failed ? (
          <div className="py-16 text-center text-xs text-muted-foreground">Couldn’t load the topology.</div>
        ) : !L ? (
          <div className="p-6">
            <Skeleton className="h-[360px] w-full" />
          </div>
        ) : (
          <svg
            width={L.w}
            height={L.h}
            viewBox={`0 0 ${L.w} ${L.h}`}
            role="group"
            aria-label="Log threads grouped into folders around Main, with connections between folders and a detail view of the selected folder"
            tabIndex={-1}
            onClick={() => clearInspect()}
            onKeyDown={onSvgKey}
            className="block select-none outline-none"
            style={{ textRendering: "geometricPrecision" }}
          >
            {/* Ultra-faint dashed coordinate grid on the global canvas */}
            {grid && (
              <g aria-hidden opacity={0.45}>
                {Array.from({ length: Math.floor(L.global.box.w / 32) + 1 }, (_, i) => L.global.box.x + i * 32).map((x) => (
                  <line
                    key={`gx${x}`}
                    x1={x}
                    x2={x}
                    y1={L.global.box.y}
                    y2={L.global.box.y + L.global.box.h}
                    stroke={RULE}
                    strokeWidth={0.75}
                    strokeDasharray="1.2 4.5"
                  />
                ))}
                {Array.from({ length: Math.floor(L.global.box.h / 32) + 1 }, (_, i) => L.global.box.y + i * 32).map((y) => (
                  <line
                    key={`gy${y}`}
                    x1={L.global.box.x}
                    x2={L.global.box.x + L.global.box.w}
                    y1={y}
                    y2={y}
                    stroke={RULE}
                    strokeWidth={0.75}
                    strokeDasharray="1.2 4.5"
                  />
                ))}
              </g>
            )}

            {/* Regions: Main hub + top-level rooms (open regions), delicate nested sub-rooms inside */}
            {[L.global.main, ...L.global.regions].map((r) => {
              const on = r.id === L.selected
              const isHovered = hoverRegion === r.id
              const label = glabel.get(`r:${r.id}`)
              const hi = regionHighlighted(r.id)
              return (
                <g
                  key={r.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={on}
                  aria-label={`${r.title}: ${r.threads} thread${r.threads === 1 ? "" : "s"}`}
                  data-topos-region={r.id}
                  className="group cursor-pointer outline-none"
                  onClick={(e) => {
                    e.stopPropagation()
                    setPinned(null)
                    setPicked(r.id)
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    openThreadId(r.id, root)
                  }}
                  onKeyDown={activate(() => {
                    setPinned(null)
                    setPicked(r.id)
                  })}
                  {...hoverProps({ kind: "region", id: r.id })}
                  opacity={hi ? 1 : 0.28}
                  style={{ transition: EASE }}
                >
                  <ellipse
                    cx={r.cx}
                    cy={r.cy}
                    rx={r.rx}
                    ry={r.ry}
                    fill={on ? WARM : isHovered ? INK : PAPER}
                    fillOpacity={on ? 0.09 : isHovered ? 0.035 : 0.96}
                    stroke={on ? WARM : INK}
                    strokeWidth={on ? 1.55 : isHovered ? 1.35 : r.isMain ? 1.25 : 1.05}
                    strokeOpacity={on ? 0.92 : isHovered ? 0.95 : r.isMain ? 0.9 : r.active ? 0.65 : 0.34}
                    className="group-focus-visible:[stroke-dasharray:3_2]"
                    style={{ transition: EASE }}
                  />
                  {r.isMain && <circle cx={r.cx} cy={r.cy + r.ry * 0.5} r={1.7} fill={INK} fillOpacity={0.75} />}
                  {r.subRooms.map((sr) => (
                    <ellipse
                      key={sr.id}
                      cx={sr.cx}
                      cy={sr.cy}
                      rx={sr.rx}
                      ry={sr.ry}
                      fill="none"
                      stroke={on ? WARM : INK}
                      strokeWidth={0.8}
                      strokeOpacity={on ? 0.42 : 0.32}
                    />
                  ))}
                  {label && <Label l={label} size={r.isMain ? 12 : 11} />}
                </g>
              )
            })}

            {/* Dotted overlap contacts: whisper-quiet at rest, crisp on hover, tap, or keyboard focus */}
            {L.global.contacts.map((c) => {
              const target: Inspect = { kind: "contact", id: c.id }
              const direct = hoverContact === c.id
              const byRegion = hoverRegion != null && (c.a === hoverRegion || c.b === hoverRegion)
              const active = direct || byRegion
              const op = active ? 0.92 : globalFocus ? 0.06 : 0.28
              const aTitle = titleOf.get(c.a) ?? String(c.a)
              const bTitle = titleOf.get(c.b) ?? String(c.b)
              return (
                <g
                  key={c.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={sameInspect(pinned, target)}
                  aria-label={`${aTitle} and ${bTitle} overlap: ${c.memory + c.todo} shared`}
                  data-topos-contact={c.id}
                  className="cursor-pointer outline-none"
                  onClick={(e) => {
                    e.stopPropagation()
                    togglePin(target)
                  }}
                  onKeyDown={activate(() => togglePin(target))}
                  {...hoverProps(target)}
                >
                  {active && <Halos crossings={L.global.crossings} id={c.id} width={5.5} />}
                  <path
                    d={curvePath(c.curve)}
                    fill="none"
                    stroke={direct ? WARM : INK}
                    strokeOpacity={op}
                    strokeWidth={active ? 1.85 : 1.35}
                    strokeDasharray={DOTS}
                    strokeLinecap="round"
                    style={{ transition: EASE }}
                  />
                  <path d={curvePath(c.curve)} fill="none" stroke="transparent" strokeWidth={16} />
                </g>
              )
            })}

            {/* Cross-room morphisms: weight encodes traffic; labels & truth breakdown reveal on hover, tap, or focus */}
            {L.global.morphisms.map((m) => {
              const target: Inspect = { kind: "morphism", id: m.id }
              const l = glabel.get(m.id)
              const direct = hoverMorphism === m.id
              const byRegion = hoverRegion != null && (m.from === hoverRegion || m.to === hoverRegion)
              const active = direct || byRegion
              const op = active ? 0.96 : globalFocus ? 0.08 : flowOpacity(m.count)
              const w = active ? Math.max(1.35, flowWidth(m.count)) : flowWidth(m.count)
              const revealLabel = showLabels || active
              const fromTitle = titleOf.get(m.from) ?? String(m.from)
              const toTitle = titleOf.get(m.to) ?? String(m.to)
              return (
                <g
                  key={m.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={sameInspect(pinned, target)}
                  aria-label={`${fromTitle} to ${toTitle}: ${m.label}, ${formatTruths(m.truths, m.count)}`}
                  data-topos-morphism={m.id}
                  className="cursor-pointer outline-none"
                  onClick={(e) => {
                    e.stopPropagation()
                    togglePin(target)
                  }}
                  onKeyDown={activate(() => togglePin(target))}
                  {...hoverProps(target)}
                >
                  {(!globalFocus || active) && <Halos crossings={L.global.crossings} id={m.id} />}
                  <Arrow
                    curve={m.curve}
                    pending={!m.settled}
                    opacity={op}
                    width={w}
                    head={active ? 6.5 : 5.5}
                    color={direct ? WARM : INK}
                  />
                  <path d={curvePath(m.curve)} fill="none" stroke="transparent" strokeWidth={16} />
                  {l && revealLabel && <Label l={l} serif size={10.5} opacity={active ? 1 : 0.85} />}
                </g>
              )
            })}

            {/* φ: the smooth chart projection U → local coordinate plane */}
            {L.phi && (
              <g data-topos-phi opacity={globalFocus && hoverRegion !== L.selected ? 0.25 : 0.92} style={{ transition: EASE }}>
                <Halos crossings={L.phi.crossings} id="phi" />
                <Arrow curve={L.phi.curve} width={1.3} head={7} />
                <text
                  x={L.phi.labelAt.x}
                  y={L.phi.labelAt.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={15.5}
                  fill={INK}
                  stroke={PAPER}
                  strokeWidth={3.5}
                  paintOrder="stroke"
                  style={{ fontFamily: SERIF, fontStyle: "italic" }}
                >
                  φ
                </text>
              </g>
            )}

            {/* Local coordinate chart φ(U) */}
            {L.chart && (
              <g data-topos-chart={L.chart.u}>
                {/* Minimal header: φ(Room) + quiet Open affordance */}
                {(() => {
                  const rightAlign = L.stacked && L.phi && L.phi.curve.p1.x < L.chart.box.x + L.chart.box.w / 2
                  const titleX = rightAlign ? L.chart.box.x + L.chart.box.w : L.chart.box.x + 2
                  const openX = rightAlign ? L.chart.box.x + 2 : L.chart.box.x + L.chart.box.w - 2
                  const shortTitle = L.chart.title.length > 24 ? `${L.chart.title.slice(0, 23)}…` : L.chart.title
                  return (
                    <>
                      <text
                        x={titleX}
                        y={L.chart.box.y - 10}
                        textAnchor={rightAlign ? "end" : "start"}
                        fontSize={12}
                        fill={INK}
                      >
                        <tspan style={{ fontFamily: SERIF, fontStyle: "italic" }}>φ(</tspan>
                        <tspan className="font-sans font-medium" fontSize={11.5}>
                          {shortTitle}
                        </tspan>
                        <tspan style={{ fontFamily: SERIF, fontStyle: "italic" }}>)</tspan>
                      </text>
                      <g
                        role="button"
                        tabIndex={0}
                        aria-label={`Open ${L.chart.title}`}
                        className="group cursor-pointer outline-none"
                        onClick={() => openThreadId(L.chart!.u, root)}
                        onKeyDown={activate(() => openThreadId(L.chart!.u, root))}
                      >
                        <text
                          x={openX}
                          y={L.chart.box.y - 10}
                          textAnchor={rightAlign ? "start" : "end"}
                          fontSize={10.5}
                          fill={MUTED}
                          className="font-sans transition-colors group-hover:fill-foreground"
                        >
                          Open ↗
                        </text>
                      </g>
                    </>
                  )
                })()}

                {/* Subtle rounded chart plane + ultra-faint coordinate grid */}
                <rect
                  x={L.chart.box.x}
                  y={L.chart.box.y}
                  width={L.chart.box.w}
                  height={L.chart.box.h}
                  rx={8}
                  fill={PAPER}
                  stroke={INK}
                  strokeOpacity={0.34}
                  strokeWidth={1}
                />
                {grid && (
                  <g aria-hidden opacity={0.45}>
                    {L.chart.grid.xs.map((x) => (
                      <line
                        key={`cx${x}`}
                        x1={x}
                        x2={x}
                        y1={L.chart!.plane.y}
                        y2={L.chart!.plane.y + L.chart!.plane.h}
                        stroke={RULE}
                        strokeWidth={0.75}
                      />
                    ))}
                    {L.chart.grid.ys.map((y) => (
                      <line
                        key={`cy${y}`}
                        x1={L.chart!.plane.x}
                        x2={L.chart!.plane.x + L.chart!.plane.w}
                        y1={y}
                        y2={y}
                        stroke={RULE}
                        strokeWidth={0.75}
                      />
                    ))}
                  </g>
                )}

                {/* Boundary ports on frame: whisper-quiet at rest; hover reveals port name and incident cross-room rays */}
                {L.chart.ports.map((p) => {
                  const l = clabel.get(p.id)
                  const portActive = hoverPort === p.region
                  const connectedToHoverPoint = hoverPoint != null && p.arrows.some((a) => a.inner === hoverPoint)
                  const revealPortLabel = showLabels || portActive || connectedToHoverPoint
                  return (
                    <g key={p.id} data-topos-port={p.region}>
                      {p.arrows.map((a) => {
                        const active = portActive || hoverPoint === a.inner
                        const op = active ? 0.85 : chartFocus ? 0.03 : 0.08
                        return (
                          <g key={a.id} pointerEvents="none">
                            <Arrow
                              curve={a.curve}
                              pending={!a.settled}
                              opacity={op}
                              width={active ? 1.15 : 0.8}
                              head={active ? 5.5 : 4}
                            />
                          </g>
                        )
                      })}
                      <g
                        role="button"
                        tabIndex={0}
                        aria-label={`Boundary with ${p.title}: chart it`}
                        className="group cursor-pointer outline-none"
                        onClick={(e) => {
                          e.stopPropagation()
                          setPinned(null)
                          setPicked(p.region)
                        }}
                        onKeyDown={activate(() => {
                          setPinned(null)
                          setPicked(p.region)
                        })}
                        {...hoverProps({ kind: "port", region: p.region })}
                      >
                        <circle cx={p.x} cy={p.y} r={11} fill="transparent" className="group-hover:fill-foreground/5" />
                        <circle
                          cx={p.x}
                          cy={p.y}
                          r={portActive || connectedToHoverPoint ? 3.8 : 2.8}
                          fill={PAPER}
                          stroke={portActive ? WARM : INK}
                          strokeOpacity={portActive || connectedToHoverPoint ? 0.95 : 0.5}
                          strokeWidth={portActive ? 1.45 : 1.05}
                          strokeDasharray={p.arrows.length ? undefined : "1.2 1.4"}
                          style={{ transition: EASE }}
                        />
                        {l && revealPortLabel && <Label l={l} muted={!portActive} size={9.5} />}
                      </g>
                    </g>
                  )
                })}

                {/* Internal commutative arrows: clean ink geometry; breakdown reveals on hover, tap, or focus */}
                {L.chart.arrows.map((a) => {
                  const target: Inspect = { kind: "chartArrow", id: a.id }
                  const l = clabel.get(a.id)
                  const direct = hoverChartArrow === a.id
                  const byPoint = hoverPoint != null && (a.from === hoverPoint || a.to === hoverPoint)
                  const active = direct || byPoint
                  const dim = chartFocus && !active
                  const op = active ? 0.96 : dim ? 0.1 : flowOpacity(a.count)
                  const revealLabel = showLabels || active
                  const fromTitle = titleOf.get(a.from) ?? String(a.from)
                  const toTitle = titleOf.get(a.to) ?? String(a.to)
                  return (
                    <g
                      key={a.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={sameInspect(pinned, target)}
                      aria-label={`${fromTitle} to ${toTitle}: ${morphismLabel(a.kind, a.count)}, ${formatTruths(a.truths, a.count)}`}
                      data-topos-chart-arrow={a.id}
                      className="cursor-pointer outline-none"
                      onClick={(e) => {
                        e.stopPropagation()
                        togglePin(target)
                      }}
                      onKeyDown={activate(() => togglePin(target))}
                      {...hoverProps(target)}
                    >
                      {!dim && <Halos crossings={L.chart!.crossings} id={a.id} width={6} />}
                      <Arrow
                        curve={a.curve}
                        pending={!a.settled}
                        opacity={op}
                        width={active ? Math.max(1.3, flowWidth(a.count)) : flowWidth(a.count)}
                        head={active ? 6 : 5.2}
                        color={direct ? WARM : INK}
                      />
                      <path d={curvePath(a.curve)} fill="none" stroke="transparent" strokeWidth={14} />
                      {l && revealLabel && <Label l={l} serif size={9.5} opacity={active ? 1 : 0.82} />}
                    </g>
                  )
                })}

                {/* Thread & sub-room points inside φ(U) */}
                {L.chart.points.map((p) => {
                  const l = clabel.get(`pt:${p.id}`)
                  const open = () => openThreadId(p.id, root)
                  const isFocused = hoverPoint === p.id
                  const isConnected =
                    !chartFocus ||
                    isFocused ||
                    (hoverPort != null && L.chart!.ports.some((port) => port.region === hoverPort && port.arrows.some((a) => a.inner === p.id))) ||
                    (hoverPoint != null && L.chart!.arrows.some((a) => (a.from === hoverPoint && a.to === p.id) || (a.to === hoverPoint && a.from === p.id))) ||
                    (activeChartArrowObj != null && (activeChartArrowObj.from === p.id || activeChartArrowObj.to === p.id))
                  return (
                    <g
                      key={p.id}
                      role="link"
                      tabIndex={0}
                      aria-label={`Open ${p.title}`}
                      data-topos-point={p.id}
                      className="group cursor-pointer outline-none"
                      onClick={(e) => {
                        e.stopPropagation()
                        open()
                      }}
                      onKeyDown={activate(open)}
                      {...hoverProps({ kind: "point", id: p.id })}
                      opacity={isConnected ? 1 : 0.28}
                      style={{ transition: EASE }}
                    >
                      <circle cx={p.x} cy={p.y} r={12} fill="transparent" className="group-hover:fill-foreground/5" />
                      {p.self ? (
                        <>
                          <circle cx={p.x} cy={p.y} r={isFocused ? 5.8 : 5} fill={PAPER} stroke={isFocused ? WARM : INK} strokeWidth={1.25} style={{ transition: EASE }} />
                          <circle cx={p.x} cy={p.y} r={1.8} fill={isFocused ? WARM : INK} />
                        </>
                      ) : p.room ? (
                        <circle cx={p.x} cy={p.y} r={isFocused ? 5 : 4.1} fill={PAPER} stroke={isFocused ? WARM : INK} strokeWidth={1.2} style={{ transition: EASE }} />
                      ) : (
                        <circle
                          cx={p.x}
                          cy={p.y}
                          r={isFocused ? 3.8 : 2.9}
                          fill={isFocused ? WARM : INK}
                          opacity={p.state === "muted" ? 0.42 : 0.92}
                          style={{ transition: EASE }}
                        />
                      )}
                      {l && (
                        <g className="group-hover:[&_text]:underline">
                          <Label l={l} size={p.self ? 11 : 10} muted={p.state === "muted" && !isFocused} />
                        </g>
                      )}
                    </g>
                  )
                })}
              </g>
            )}
          </svg>
        )}

      </div>

        {/* Progressive-discovery frosted glass pill: zero layout shift, invisible at rest, fades in on hover/focus */}
        <div
          aria-live="polite"
          data-topos-pill
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3 transition-all duration-150",
            pill ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0",
          )}
        >
          {pill && (
            <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-2xl bg-background/85 px-3.5 py-1.5 text-xs shadow-sm ring-1 ring-foreground/10 backdrop-blur-md sm:flex-nowrap sm:rounded-full">
              <span className="max-w-full truncate font-medium text-foreground">{pill.head}</span>
              {pill.body && <span className="max-w-full text-muted-foreground sm:truncate">{pill.body}</span>}
              {pill.hint && (
                <span className="hidden shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground/80 sm:inline-flex">
                  <span>·</span>
                  <span>{pill.hint}</span>
                  {pill.hint.includes("open") && <ArrowUpRight className="size-3" />}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** Compact ink key tucked inside the View popover (hidden from the resting toolbar). */
function LegendKey() {
  const sample = (dash?: string, head = true, w = 1.2) => (
    <svg width={24} height={10} viewBox="0 0 24 10" aria-hidden className="shrink-0">
      <path d="M1 5 L21 5" stroke={INK} strokeWidth={w} strokeDasharray={dash} strokeLinecap="round" fill="none" />
      {head && <path d="M17.5 2.6 Q20.3 4.4 22 5 Q20.3 5.6 17.5 7.4" stroke={INK} strokeWidth={1.2} fill="none" strokeLinecap="round" />}
    </svg>
  )
  return (
    <div className="flex flex-col gap-1.5 text-[11px] text-muted-foreground" data-topos-legend>
      <div className="flex items-center gap-2">{sample()}<span>All incorporated (weight = volume)</span></div>
      <div className="flex items-center gap-2">{sample(DASH)}<span>Unsettled / mixed (read, queued, …)</span></div>
      <div className="flex items-center gap-2">{sample(DOTS, false, 1.5)}<span>Shared memory or todo overlap</span></div>
    </div>
  )
}
