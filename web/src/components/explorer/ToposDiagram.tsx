// Topos Topology lens: a paper-clean commutative-diagram picture (tikz-cd / quiver ink) of Log's real multithread
// mereotopology. Main is the hub; top-level rooms are open regions around it with their sub-rooms nested inside
// (parthood). Directed cross-room morphisms come from real mail edges (solid = settled: read / incorporated; dashed =
// pending: submitted / queued); dotted contacts are real overlaps (memory topics written by ≥2 threads, cross-thread
// todo links). Selecting a region U tints it and projects it by φ onto a flat local chart of its threads, sub-rooms,
// internal arrows and boundary contacts; clicking a point opens that thread. Geometry lives in topos-layout.ts.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { RefreshCw } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useSheaf } from "@/components/explorer/sheaf-layout"
import {
  curvePath,
  defaultSelection,
  layoutTopos,
  polylinePath,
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

const INK = "var(--foreground)"
const PAPER = "var(--background)"
const MUTED = "var(--muted-foreground)"
const RULE = "var(--border)"
const WARM = "var(--topos-warm)"
const SERIF = "KaTeX_Main, 'Latin Modern Roman', 'STIX Two Text', 'Cambria Math', 'Times New Roman', Times, serif"
const STROKE = 1.25
const DASH = "5 3.5"
const DOTS = "0.01 3.4"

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

/** Halo segments (background under-strokes) for the curve `id`, drawn just before it so it bridges what it crosses. */
function Halos({ crossings, id }: { crossings: Crossing[]; id: string }) {
  return (
    <>
      {crossings
        .filter((c) => c.over === id)
        .map((c, i) => (
          <path key={i} d={polylinePath(c.halo)} fill="none" stroke={PAPER} strokeWidth={7} strokeLinecap="butt" />
        ))}
    </>
  )
}

/** Hairline arrow with an open TeX vee head; dashed body when pending. */
function Arrow({ curve, pending, dim, opacity, width = STROKE, head = 6.5 }: { curve: Curve; pending?: boolean; dim?: boolean; opacity?: number; width?: number; head?: number }) {
  return (
    <g opacity={opacity ?? (dim ? 0.22 : 1)} style={{ transition: "opacity 120ms" }}>
      <path d={curvePath(curve)} fill="none" stroke={INK} strokeWidth={width} strokeDasharray={pending ? DASH : undefined} strokeLinecap="round" />
      <path d={veeHead(curve, head)} fill="none" stroke={INK} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  )
}

function Label({ l, serif, muted, size, children }: { l: PlacedLabel; serif?: boolean; muted?: boolean; size: number; children?: ReactNode }) {
  return (
    <text
      x={l.x}
      y={l.y + l.h / 2}
      textAnchor={l.anchor}
      dominantBaseline="central"
      fontSize={size}
      fill={muted ? MUTED : INK}
      stroke={PAPER}
      strokeWidth={3}
      strokeLinejoin="round"
      paintOrder="stroke"
      style={serif ? { fontFamily: SERIF, fontStyle: "italic" } : undefined}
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
  const [picked, setPicked] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [hoverPort, setHoverPort] = useState<number | null>(null)
  const [hoverPoint, setHoverPoint] = useState<number | null>(null)
  const [nonce, setNonce] = useState(0)
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const wrapRef = useRef<HTMLDivElement>(null)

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
    }
  }

  const glabel = useMemo(() => new Map((L?.global.labels ?? []).map((l) => [l.id, l])), [L])
  const clabel = useMemo(() => new Map((L?.chart?.labels ?? []).map((l) => [l.id, l])), [L])
  const root = data?.root ?? 1
  const titleOf = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n.title])), [data])
  const topRooms = data ? data.nodes.filter((n) => n.home === data.root && n.room && n.id !== data.root).length : 0

  const focus = hover
  const incident = (a: number, b: number) => focus == null || a === focus || b === focus

  return (
    <div className="flex min-h-0 flex-1 flex-col [--topos-warm:#c2410c] dark:[--topos-warm:#fbbf24]" data-topos-diagram>
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 sm:px-5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={span}
          onValueChange={(v) => v && setSpan(v as Span)}
          className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:font-mono [&_button]:text-xs"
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
          }}
          className="[&_button]:h-7 [&_button]:px-2.5 [&_button]:text-xs"
          data-topos-scope
        >
          <ToggleGroupItem value="active">Active</ToggleGroupItem>
          <ToggleGroupItem value="all">All{data ? ` (${topRooms})` : ""}</ToggleGroupItem>
        </ToggleGroup>
        <button
          type="button"
          aria-pressed={grid}
          onClick={() => setGrid(!grid)}
          className={cn(
            "h-7 cursor-pointer rounded-md border px-2.5 text-xs transition-colors",
            grid ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
          data-topos-grid
        >
          Grid
        </button>
        <div className="ml-auto flex items-center gap-2">
          <Legend />
          <button
            type="button"
            onClick={() => setNonce((n) => n + 1)}
            title="Refresh"
            aria-label="Refresh"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      <div ref={wrapRef} className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain" data-topos-canvas>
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
            aria-label="Topology of Log's threads: rooms as regions around Main, cross-room morphisms, and a local chart of the selected region"
            tabIndex={-1}
            onKeyDown={onSvgKey}
            className="block select-none outline-none"
            style={{ textRendering: "geometricPrecision" }}
          >
            {/* Faint dashed coordinate grid on the global canvas */}
            {grid && (
              <g aria-hidden>
                {Array.from({ length: Math.floor(L.global.box.w / 28) + 1 }, (_, i) => L.global.box.x + i * 28).map((x) => (
                  <line key={`gx${x}`} x1={x} x2={x} y1={L.global.box.y} y2={L.global.box.y + L.global.box.h} stroke={RULE} strokeWidth={0.75} strokeDasharray="1.5 4" />
                ))}
                {Array.from({ length: Math.floor(L.global.box.h / 28) + 1 }, (_, i) => L.global.box.y + i * 28).map((y) => (
                  <line key={`gy${y}`} x1={L.global.box.x} x2={L.global.box.x + L.global.box.w} y1={y} y2={y} stroke={RULE} strokeWidth={0.75} strokeDasharray="1.5 4" />
                ))}
              </g>
            )}

            {/* Regions: Main hub + top-level rooms (open regions), sub-rooms nested inside */}
            {[L.global.main, ...L.global.regions].map((r) => {
              const on = r.id === L.selected
              const label = glabel.get(`r:${r.id}`)
              const dim = focus != null && focus !== r.id && !L.global.morphisms.some((m) => (m.from === focus && m.to === r.id) || (m.to === focus && m.from === r.id))
              return (
                <g
                  key={r.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={on}
                  aria-label={`${r.title}: ${r.threads} thread${r.threads === 1 ? "" : "s"}${r.subRoomCount ? `, ${r.subRoomCount} sub-room${r.subRoomCount === 1 ? "" : "s"}` : ""}`}
                  data-topos-region={r.id}
                  className="group cursor-pointer outline-none"
                  onClick={() => setPicked(r.id)}
                  onKeyDown={activate(() => setPicked(r.id))}
                  onMouseEnter={() => setHover(r.id)}
                  onMouseLeave={() => setHover(null)}
                  opacity={dim ? 0.45 : 1}
                  style={{ transition: "opacity 120ms" }}
                >
                  <title>{`${r.title} · ${r.threads} thread${r.threads === 1 ? "" : "s"}`}</title>
                  <ellipse
                    cx={r.cx}
                    cy={r.cy}
                    rx={r.rx}
                    ry={r.ry}
                    fill={on ? WARM : PAPER}
                    fillOpacity={on ? 0.11 : 1}
                    stroke={on ? WARM : INK}
                    strokeWidth={on ? 1.5 : STROKE}
                    strokeOpacity={on ? 0.9 : r.isMain ? 1 : r.active ? 0.85 : 0.45}
                    className="group-focus-visible:[stroke-dasharray:3_2]"
                  />
                  {r.isMain && <circle cx={r.cx} cy={r.cy + r.ry * 0.5} r={1.8} fill={INK} />}
                  {r.subRooms.map((sr) => (
                    <ellipse key={sr.id} cx={sr.cx} cy={sr.cy} rx={sr.rx} ry={sr.ry} fill="none" stroke={INK} strokeWidth={0.9} strokeOpacity={0.55}>
                      <title>{sr.title}</title>
                    </ellipse>
                  ))}
                  {r.subRoomCount > r.subRooms.length && r.subRooms.length > 0 && (
                    <text
                      x={r.subRooms[r.subRooms.length - 1].cx + r.subRooms[r.subRooms.length - 1].rx + 3}
                      y={r.subRooms[0].cy}
                      dominantBaseline="central"
                      fontSize={8.5}
                      fill={MUTED}
                      className="font-mono"
                    >
                      +{r.subRoomCount - r.subRooms.length}
                    </text>
                  )}
                  {label && <Label l={label} size={r.isMain ? 12 : 11} />}
                </g>
              )
            })}

            {/* Contacts (real overlaps) then morphisms; each later curve bridges earlier ones with a paper halo */}
            {L.global.contacts.map((c) => (
              <g key={c.id} opacity={incident(c.a, c.b) ? 1 : 0.22} pointerEvents="stroke">
                <title>{`${titleOf.get(c.a) ?? c.a} — ${titleOf.get(c.b) ?? c.b}: ${[c.memory ? `${c.memory} shared memory topic${c.memory === 1 ? "" : "s"}` : "", c.todo ? `${c.todo} todo link${c.todo === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ")}\n${c.labels.join("\n")}`}</title>
                <Halos crossings={L.global.crossings} id={c.id} />
                <path d={curvePath(c.curve)} fill="none" stroke={INK} strokeOpacity={0.7} strokeWidth={1.6} strokeDasharray={DOTS} strokeLinecap="round" />
                <path d={curvePath(c.curve)} fill="none" stroke="transparent" strokeWidth={10} />
              </g>
            ))}
            {L.global.morphisms.map((m) => {
              const l = glabel.get(m.id)
              const on = incident(m.from, m.to)
              return (
                <g key={m.id} data-topos-morphism={m.id}>
                  <title>{`${titleOf.get(m.from) ?? m.from} → ${titleOf.get(m.to) ?? m.to}: ${m.count} ${m.settled ? "(settled)" : "(pending)"}`}</title>
                  <Halos crossings={L.global.crossings} id={m.id} />
                  <Arrow curve={m.curve} pending={!m.settled} dim={!on} />
                  <path d={curvePath(m.curve)} fill="none" stroke="transparent" strokeWidth={10} />
                  {l && (
                    <g opacity={on ? 1 : 0.22}>
                      <Label l={l} serif size={11} />
                    </g>
                  )}
                </g>
              )
            })}

            {/* φ: the chart map U → local coordinate plane */}
            {L.phi && (
              <g data-topos-phi>
                <Halos crossings={L.phi.crossings} id="phi" />
                <Arrow curve={L.phi.curve} width={1.35} head={7.5} />
                <text
                  x={L.phi.labelAt.x}
                  y={L.phi.labelAt.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={16}
                  fill={INK}
                  stroke={PAPER}
                  strokeWidth={3}
                  paintOrder="stroke"
                  style={{ fontFamily: SERIF, fontStyle: "italic" }}
                >
                  φ
                </text>
              </g>
            )}

            {L.chart && (
              <g data-topos-chart={L.chart.u}>
                {/* Title: φ(U), U = room */}
                <text
                  x={L.stacked && L.phi && L.phi.curve.p1.x < L.chart.box.x + L.chart.box.w / 2 ? L.chart.box.x + L.chart.box.w : L.chart.box.x}
                  y={L.chart.box.y - 10}
                  textAnchor={L.stacked && L.phi && L.phi.curve.p1.x < L.chart.box.x + L.chart.box.w / 2 ? "end" : "start"}
                  fontSize={12}
                  fill={INK}
                >
                  <tspan style={{ fontFamily: SERIF, fontStyle: "italic" }}>φ(U)</tspan>
                  <tspan dx={8} fill={MUTED} className="font-sans" fontSize={11}>
                    U = {L.chart.title.length > 22 ? `${L.chart.title.slice(0, 21)}…` : L.chart.title}
                  </tspan>
                </text>
                {/* Flat chart frame + coordinate grid */}
                <rect x={L.chart.box.x} y={L.chart.box.y} width={L.chart.box.w} height={L.chart.box.h} fill={PAPER} stroke={INK} strokeWidth={STROKE} />
                <g aria-hidden>
                  {L.chart.grid.xs.map((x) => (
                    <line key={`cx${x}`} x1={x} x2={x} y1={L.chart!.plane.y} y2={L.chart!.plane.y + L.chart!.plane.h} stroke={RULE} strokeWidth={0.75} />
                  ))}
                  {L.chart.grid.ys.map((y) => (
                    <line key={`cy${y}`} x1={L.chart!.plane.x} x2={L.chart!.plane.x + L.chart!.plane.w} y1={y} y2={y} stroke={RULE} strokeWidth={0.75} />
                  ))}
                </g>

                {/* Boundary contacts: ports on the frame facing outside regions; click to chart that region, hover to highlight rays */}
                {L.chart.ports.map((p) => {
                  const l = clabel.get(p.id)
                  const portActive = hoverPort === p.region
                  return (
                    <g key={p.id} data-topos-port={p.region}>
                      {p.arrows.map((a) => {
                        const active = portActive || hoverPoint === a.inner
                        const op = active ? 0.92 : hoverPort != null || hoverPoint != null ? 0.06 : 0.16
                        return (
                          <g key={a.id} pointerEvents="none">
                            <Arrow curve={a.curve} pending={!a.settled} opacity={op} width={active ? STROKE : 0.85} head={active ? 6 : 4.5} />
                          </g>
                        )
                      })}
                      <g
                        role="button"
                        tabIndex={0}
                        aria-label={`Boundary with ${p.title}: chart it`}
                        className="group cursor-pointer outline-none"
                        onClick={() => setPicked(p.region)}
                        onKeyDown={activate(() => setPicked(p.region))}
                        onMouseEnter={() => setHoverPort(p.region)}
                        onMouseLeave={() => setHoverPort(null)}
                      >
                        <title>{`${p.title}: ${p.arrows.reduce((s, a) => s + a.count, 0)} morphism${p.arrows.length === 1 ? "" : "s"}${p.overlaps ? `, ${p.overlaps} shared overlap${p.overlaps === 1 ? "" : "s"}` : ""}`}</title>
                        <circle cx={p.x} cy={p.y} r={10} fill="transparent" className="group-hover:fill-foreground/5 group-focus-visible:stroke-ring" />
                        <circle cx={p.x} cy={p.y} r={portActive ? 4 : 3.2} fill={PAPER} stroke={INK} strokeWidth={portActive ? 1.5 : STROKE} strokeDasharray={p.arrows.length ? undefined : "1.2 1.4"} />
                        {l && <Label l={l} muted={!portActive} size={9.5} />}
                      </g>
                    </g>
                  )
                })}

                {/* Internal commutative arrows among U's parts */}
                {L.chart.arrows.map((a) => {
                  const l = clabel.get(a.id)
                  const dim = hoverPort != null || (hoverPoint != null && a.from !== hoverPoint && a.to !== hoverPoint)
                  return (
                    <g key={a.id}>
                      <title>{`${titleOf.get(a.from) ?? a.from} → ${titleOf.get(a.to) ?? a.to}: ${a.count} ${a.settled ? "(settled)" : "(pending)"}`}</title>
                      {!dim && <Halos crossings={L.chart!.crossings} id={a.id} />}
                      <Arrow curve={a.curve} pending={!a.settled} dim={dim} head={6} />
                      {l && (
                        <g opacity={dim ? 0.22 : 1} style={{ transition: "opacity 120ms" }}>
                          <Label l={l} serif size={10} />
                        </g>
                      )}
                    </g>
                  )
                })}

                {/* Points: U's own thread (circled dot), sub-rooms (open circles), threads (filled dots) */}
                {L.chart.points.map((p) => {
                  const l = clabel.get(`pt:${p.id}`)
                  const open = () => openThreadId(p.id, root)
                  return (
                    <g
                      key={p.id}
                      role="link"
                      tabIndex={0}
                      aria-label={`Open ${p.title}`}
                      data-topos-point={p.id}
                      className="group cursor-pointer outline-none"
                      onClick={open}
                      onKeyDown={activate(open)}
                      onMouseEnter={() => setHoverPoint(p.id)}
                      onMouseLeave={() => setHoverPoint(null)}
                    >
                      <title>{`Open ${p.title}${p.id === root ? " (main chat)" : ` (#artifact/${p.id})`} · ${p.state}`}</title>
                      <circle cx={p.x} cy={p.y} r={11} fill="transparent" className="group-hover:fill-foreground/5 group-focus-visible:stroke-ring" />
                      {p.self ? (
                        <>
                          <circle cx={p.x} cy={p.y} r={5} fill={PAPER} stroke={INK} strokeWidth={STROKE} />
                          <circle cx={p.x} cy={p.y} r={1.7} fill={INK} />
                        </>
                      ) : p.room ? (
                        <circle cx={p.x} cy={p.y} r={4.2} fill={PAPER} stroke={INK} strokeWidth={STROKE} />
                      ) : (
                        <circle cx={p.x} cy={p.y} r={3} fill={INK} opacity={p.state === "muted" ? 0.45 : 1} />
                      )}
                      {l && (
                        <g className="group-hover:[&_text]:underline">
                          <Label l={l} size={p.self ? 11 : 10} muted={p.state === "muted"} />
                        </g>
                      )}
                    </g>
                  )
                })}

                {L.chart.hiddenPoints > 0 && (
                  <text
                    x={L.chart.box.x + L.chart.box.w - 6}
                    y={L.chart.box.y + L.chart.box.h - 6}
                    textAnchor="end"
                    fontSize={9}
                    fill={MUTED}
                    className="font-mono"
                  >
                    +{L.chart.hiddenPoints} quiet{scope === "active" ? " · All shows more" : ""}
                  </text>
                )}
              </g>
            )}

            {L.global.hiddenRooms > 0 && (
              <text x={L.global.box.x + 4} y={L.global.box.y + L.global.box.h - 4} fontSize={9} fill={MUTED} className="font-mono">
                +{L.global.hiddenRooms} quiet rooms
              </text>
            )}
          </svg>
        )}
      </div>
    </div>
  )
}

/** Plain ink legend: solid = settled morphism, dashed = pending, dotted = shared overlap. */
function Legend() {
  const sample = (dash?: string, head = true, w = 1.25) => (
    <svg width={26} height={10} viewBox="0 0 26 10" aria-hidden className="shrink-0">
      <path d="M1 5 L23 5" stroke={INK} strokeWidth={w} strokeDasharray={dash} strokeLinecap="round" fill="none" />
      {head && <path d="M19.5 2.6 Q22.3 4.4 24 5 Q22.3 5.6 19.5 7.4" stroke={INK} strokeWidth={1.25} fill="none" strokeLinecap="round" />}
    </svg>
  )
  return (
    <div className="hidden items-center gap-3 text-[11px] text-muted-foreground md:flex" data-topos-legend>
      <span className="inline-flex items-center gap-1">{sample()}settled</span>
      <span className="inline-flex items-center gap-1">{sample(DASH)}pending</span>
      <span className="inline-flex items-center gap-1">{sample(DOTS, false, 1.6)}shared memory / todo</span>
    </div>
  )
}
