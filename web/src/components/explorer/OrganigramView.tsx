// Unified Live Organigram for the Topos face of Todos ⟲ Topos:
// - Outer Membrane (Mesh / VSM S4): Devices x Accounts across 4 honest boundary states (active r/w, read-only,
//   historical no-grant, unconnected) wired directly to GET /api/mesh/snapshot + GET /api/mesh/stream (SSE).
// - Interior Organigram: Main, Organs (with VSM roles & McCallum real counts from /api/explorer/sheaf), active
//   project Rooms, and zoomable local chart φ recursion.
// - Overlays (not redundant tabs): Live SSE traffic & auto-expanding streaming thought cards, Obligations
//   (todos/gates/canonical PRs lit up on owning organs + Obligations x Organs matrix), and Overlaps (memory/todo).
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react"
import { ArrowUpRight, ChevronDown, ChevronUp, Maximize2, Minus, Pause, Play, Plus, Table2 } from "lucide-react"
import { ActivePlacesStrip } from "@/components/ActivePlacesStrip"
import { openArtifact } from "@/components/ArtifactCard"
import { BrandMark, BrandMarkSvg } from "@/components/BrandMarks"
import {
  buildMeshGraph,
  layoutThoughtCards,
  LOG_ENCLOSURE_ID,
  LOG_WEB_ID,
  quadControl,
  quadPath,
  quadPoint,
  VB_H,
  VB_W,
  type MeshEvent,
  type MeshLink,
  type MeshNode,
  type MeshPacketKind,
  type MeshSnapshot,
  type Point,
  type ThoughtObstacle,
} from "@/components/explorer/mesh-layout"
import {
  OrganigramMatrix,
  OrganInspector,
  type InspectorHistoryItem,
} from "@/components/explorer/OrganigramPanels"
import { RoomLocalChart } from "@/components/explorer/RoomLocalChart"
import { formatTruncationNotice, useSheaf } from "@/components/explorer/sheaf-layout"
import { EDGE_GRAMMAR } from "@/components/explorer/visual-grammar"
import { markerId, VisualGrammarDefs, VisualGrammarLegend } from "@/components/explorer/VisualGrammarSvg"
import type { Live, Todo } from "@/components/TodoModal"
import { TZ } from "@/lib/instance"
import { projectObligations, type ObligationTone, type OwnerObligations } from "@/lib/obligations"
import { useVisualIdentity } from "@/lib/visual"
import "@/components/explorer/mesh-styles.css"

type ChannelFilter = "all" | "mcp" | "mail" | "think"
type Speed = 0.5 | 1 | 2
type ConnState = "connecting" | "live" | "offline"

interface ActiveThought {
  nodeId: string
  headline: string
  text: string
  tool?: string
  t: string
  live?: boolean
  updatedAt: number
}

interface WireRow {
  id: string
  t: string
  kind: MeshPacketKind | "think"
  route: string
  text: string
  nodeId: string
}

interface AnimPacket {
  id: number
  from: Point
  to: Point
  ctrl: Point
  kind: MeshPacketKind
  progress: number
  dur: number
}

type VisualTone = "accent" | "alert" | "ink" | "request" | "support" | "scope"

interface AnimRipple {
  x: number
  y: number
  tone: VisualTone
  r: number
  maxR: number
  alpha: number
}

const SVG_NS = "http://www.w3.org/2000/svg"
const THOUGHT_TTL_MS = 32_000
const THOUGHT_FADE_MS = 5_000
const MAX_WIRE_ROWS = 80
const MAX_HISTORY_PER_NODE = 24
const SPEEDS: Speed[] = [0.5, 1, 2]
const MOBILE_VB = { x: 24, y: 44, w: 652, h: 572 }

const readWindowOrgans = (): Partial<Record<string, number>> => {
  const g = globalThis as { __log?: { organs?: Partial<Record<string, number>> } }
  return g.__log?.organs ?? {}
}

const fmtClock = (ms: number): string => {
  try {
    return new Date(ms).toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: TZ,
    })
  } catch {
    return new Date(ms).toISOString().slice(11, 16)
  }
}

const kindTone = (kind: MeshPacketKind | "think"): VisualTone => {
  if (kind === "think") return "accent"
  if (kind === "mcp") return "scope"
  if (kind === "ask" || kind === "worker") return "request"
  if (kind === "report") return "support"
  return "ink"
}

const toneVar = (tone: VisualTone): string => {
  if (tone === "accent") return "var(--mesh-accent)"
  if (tone === "alert") return "var(--mesh-alert)"
  if (tone === "request") return "var(--mesh-request)"
  if (tone === "support") return "var(--mesh-support)"
  if (tone === "scope") return "var(--mesh-scope)"
  return "var(--mesh-ink)"
}

const estimateThoughtHeight = (headline: string, text: string, width: number): number => {
  const charsPerLine = Math.max(22, Math.floor((width - 22) / 6.7))
  const lines = text.split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
  const headLines = headline ? Math.max(1, Math.ceil(headline.length / Math.max(20, charsPerLine - 2))) : 0
  return Math.min(280, Math.max(66, 36 + headLines * 16 + lines * 16.5))
}

const activateKey = (fn: () => void) => (e: ReactKeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault()
    e.stopPropagation()
    fn()
  }
}

export function OrganigramView({
  todos,
  todosLive,
  initialFocus,
  initialSelectedId,
  roomId = null,
  onZoomRoom,
  onZoomTodosRoom,
  onExitRoom,
  onFlipToOwnerTodos,
  onOpenAlmanac,
  onOpenInFiles,
}: {
  todos: Todo[]
  todosLive: Record<string, Live>
  initialFocus?: "membrane" | "obligations"
  initialSelectedId?: string | null
  roomId?: number | null
  onZoomRoom?: (roomId: number) => void
  onZoomTodosRoom?: (roomId: number) => void
  onExitRoom?: () => void
  onFlipToOwnerTodos: (ownerId: number, label: string) => void
  onOpenAlmanac?: () => void
  onOpenInFiles?: (targetId?: number) => void
}) {
  useVisualIdentity()

  const { data: sheaf } = useSheaf(7, 0)
  const [snapshot, setSnapshot] = useState<MeshSnapshot | null>(null)
  const [conn, setConn] = useState<ConnState>("connecting")
  const [clock, setClock] = useState<string>(() => fmtClock(Date.now()))
  const [filter, setFilter] = useState<ChannelFilter>("all")
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<Speed>(1)
  const [showThoughts, setShowThoughts] = useState(true)
  const [showObligations, setShowObligations] = useState(true)
  const [showOverlaps, setShowOverlaps] = useState(false)
  const [matrixOpen, setMatrixOpen] = useState(initialFocus === "obligations")
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [hoverPos, setHoverPos] = useState<Point | null>(null)
  const [wireOpen, setWireOpen] = useState(false)
  const [wireRows, setWireRows] = useState<WireRow[]>([])
  const [thoughts, setThoughts] = useState<Record<string, ActiveThought>>({})
  const [hoveredThoughtId, setHoveredThoughtId] = useState<string | null>(null)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [nowTick, setNowTick] = useState(() => Date.now())

  useEffect(() => {
    if (initialSelectedId) setSelectedId(initialSelectedId)
  }, [initialSelectedId])

  useEffect(() => {
    if (initialFocus === "membrane") {
      setShowThoughts(true)
      setFilter("all")
    } else if (initialFocus === "obligations") {
      setShowObligations(true)
      setMatrixOpen(true)
    }
  }, [initialFocus])

  const stageRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 1120, h: 600 })
  const [view, setView] = useState<{ tx: number; ty: number; scale: number }>({ tx: 0, ty: 0, scale: 1 })
  const [dragging, setDragging] = useState(false)

  const packetsLayerRef = useRef<SVGGElement>(null)
  const ripplesLayerRef = useRef<SVGGElement>(null)
  const haloRefs = useRef<Map<string, SVGElement>>(new Map())
  const packetsRef = useRef<AnimPacket[]>([])
  const ripplesRef = useRef<AnimRipple[]>([])
  const pktSeqRef = useRef(0)
  const seenEntryIdsRef = useRef<Set<number>>(new Set())
  const historyRef = useRef<Map<string, InspectorHistoryItem[]>>(new Map())
  const thoughtsRef = useRef<Record<string, ActiveThought>>({})
  const cardElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const cardHeightsRef = useRef<Map<string, number>>(new Map())
  const [cardHeightTick, setCardHeightTick] = useState(0)

  const playingRef = useRef(playing)
  playingRef.current = playing
  const speedRef = useRef(speed)
  speedRef.current = speed
  const filterRef = useRef(filter)
  filterRef.current = filter
  const hoveredThoughtRef = useRef(hoveredThoughtId)
  hoveredThoughtRef.current = hoveredThoughtId

  const windowOrgans = useMemo(() => readWindowOrgans(), [])
  const graph = useMemo(() => buildMeshGraph(snapshot, windowOrgans, sheaf), [sheaf, snapshot, windowOrgans])
  const graphRef = useRef(graph)
  graphRef.current = graph

  const obligations = useMemo(
    () => projectObligations(todos, todosLive, { rootId: 1, roomOf: (id) => graph.roomOf.get(id) }),
    [graph.roomOf, todos, todosLive],
  )
  const bucketFor = useCallback(
    (cid?: number): OwnerObligations | undefined => {
      if (!cid) return undefined
      return obligations.byOwner[cid] ?? obligations.byRoom[cid]
    },
    [obligations.byOwner, obligations.byRoom],
  )

  const isCompactStage = stageSize.w < 680
  const vb = isCompactStage ? MOBILE_VB : { x: 0, y: 0, w: VB_W, h: VB_H }

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const w = Math.floor(r.width)
      const h = Math.floor(r.height)
      if (w > 40 && h > 40) {
        setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      if (roomId != null) onExitRoom?.()
      else if (matrixOpen) setMatrixOpen(false)
      else if (selectedId) setSelectedId(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [matrixOpen, onExitRoom, roomId, selectedId])

  const resolveEndpoint = useCallback((rawId: string): MeshNode | undefined => {
    const g = graphRef.current
    const direct = g.byId.get(rawId)
    if (direct) return direct
    if (/^\d+$/.test(rawId)) {
      const rm = g.roomOf.get(Number(rawId))
      if (rm && g.byId.has(String(rm))) return g.byId.get(String(rm))
      return g.byId.get("1")
    }
    return undefined
  }, [])

  const labelFor = useCallback((rawId: string): string => {
    const direct = graphRef.current.byId.get(rawId)
    if (direct) return direct.label
    if (/^\d+$/.test(rawId)) return `#${rawId}`
    return rawId
  }, [])

  const pushHistory = useCallback((nodeId: string, item: InspectorHistoryItem) => {
    const list = historyRef.current.get(nodeId) ?? []
    if (list.length && list[0].id === item.id) list[0] = item
    else {
      list.unshift(item)
      if (list.length > MAX_HISTORY_PER_NODE) list.length = MAX_HISTORY_PER_NODE
    }
    historyRef.current.set(nodeId, list)
  }, [])

  const ingestEvent = useCallback(
    (ev: MeshEvent, opts: { animate?: boolean; seedThought?: boolean } = {}) => {
      const animate = opts.animate ?? true
      if (typeof ev.entryId === "number") {
        if (seenEntryIdsRef.current.has(ev.entryId)) return
        seenEntryIdsRef.current.add(ev.entryId)
        if (seenEntryIdsRef.current.size > 400) {
          const first = seenEntryIdsRef.current.values().next().value
          if (typeof first === "number") seenEntryIdsRef.current.delete(first)
        }
      }

      const stamp = ev.t || fmtClock(ev.at || Date.now())
      setClock(stamp)

      if (ev.type === "packet") {
        const fromId = String(ev.from)
        const toId = String(ev.to)
        const a = resolveEndpoint(fromId)
        const b = resolveEndpoint(toId)
        if (animate && a && b && a.id !== b.id) {
          const seq = ++pktSeqRef.current
          const bend = (seq % 2 === 0 ? 1 : -1) * (0.14 + (seq % 3) * 0.05)
          const ctrl = quadControl(a, b, bend)
          packetsRef.current.push({
            id: seq,
            from: { x: a.x, y: a.y },
            to: { x: b.x, y: b.y },
            ctrl,
            kind: ev.kind,
            progress: 0,
            dur: 2200,
          })
          ripplesRef.current.push({ x: a.x, y: a.y, tone: kindTone(ev.kind), r: a.r, maxR: a.r + 22, alpha: 0.52 })
        }
        const rowId = ev.entryId ? `e-${ev.entryId}` : `p-${ev.at}-${++pktSeqRef.current}`
        pushHistory(a?.id ?? fromId, { id: `${rowId}-out`, dir: "out", kind: ev.kind, peer: toId, text: ev.text, t: stamp })
        pushHistory(b?.id ?? toId, { id: `${rowId}-in`, dir: "in", kind: ev.kind, peer: fromId, text: ev.text, t: stamp })
        setHistoryVersion((v) => v + 1)
        setWireRows((prev) =>
          [
            {
              id: rowId,
              t: stamp,
              kind: ev.kind,
              route: `${labelFor(fromId)} → ${labelFor(toId)}`,
              text: ev.text,
              nodeId: b?.id ?? a?.id ?? toId,
            },
            ...prev,
          ].slice(0, MAX_WIRE_ROWS),
        )
      } else if (ev.type === "think") {
        const rawNode = String(ev.node)
        const node = resolveEndpoint(rawNode)
        const targetId = node?.id ?? rawNode
        const now = Date.now()
        const isFresh = ev.live || opts.seedThought || now - (ev.at || now) < 90_000
        if (node && isFresh) {
          const nextThought: ActiveThought = {
            nodeId: targetId,
            headline: ev.headline || "Thinking",
            text: ev.text || "",
            tool: ev.tool,
            t: stamp,
            live: ev.live,
            updatedAt: now,
          }
          thoughtsRef.current = { ...thoughtsRef.current, [targetId]: nextThought }
          setThoughts(thoughtsRef.current)
          if (animate) {
            ripplesRef.current.push({ x: node.x, y: node.y, tone: "accent", r: node.r, maxR: node.r + 18, alpha: 0.42 })
          }
        }
        const rowId = ev.entryId ? `e-${ev.entryId}` : `live-${targetId}`
        pushHistory(targetId, {
          id: rowId,
          dir: "think",
          kind: "think",
          headline: ev.headline,
          tool: ev.tool,
          text: ev.text,
          t: stamp,
        })
        setHistoryVersion((v) => v + 1)
        if (!ev.live) {
          setWireRows((prev) =>
            [
              {
                id: rowId,
                t: stamp,
                kind: "think" as const,
                route: labelFor(rawNode),
                text: ev.headline ? `${ev.headline}: ${ev.text}` : ev.text,
                nodeId: targetId,
              },
              ...prev,
            ].slice(0, MAX_WIRE_ROWS),
          )
        }
      }
    },
    [labelFor, pushHistory, resolveEndpoint],
  )

  const hydrateSnapshot = useCallback(
    (snap: MeshSnapshot) => {
      setSnapshot(snap)
      graphRef.current = buildMeshGraph(snap, windowOrgans, sheaf)
      const events = Array.isArray(snap.events) ? snap.events : []
      const recentStart = Math.max(0, events.length - 6)
      events.forEach((ev, idx) => {
        ingestEvent(ev, { animate: idx >= recentStart, seedThought: idx >= Math.max(0, events.length - 3) })
      })
    },
    [ingestEvent, sheaf, windowOrgans],
  )

  useEffect(() => {
    let alive = true
    let receivedSnapshot = false
    let es: EventSource | null = null

    if (typeof EventSource !== "undefined") {
      es = new EventSource("/api/mesh/stream")
      es.onopen = () => alive && setConn("live")
      es.onmessage = (msg) => {
        if (!alive) return
        try {
          const payload = JSON.parse(msg.data)
          if (payload?.type === "mesh:snapshot") {
            receivedSnapshot = true
            setConn("live")
            hydrateSnapshot(payload as MeshSnapshot)
          } else if (payload?.type === "mesh:event" && payload.event) {
            setConn("live")
            ingestEvent(payload.event as MeshEvent, { animate: true })
          }
        } catch {}
      }
      es.onerror = () => alive && setConn("offline")
    }

    const fallbackTimer = window.setTimeout(() => {
      if (!alive || receivedSnapshot) return
      fetch("/api/mesh/snapshot", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: MeshSnapshot | null) => {
          if (alive && data && !receivedSnapshot) hydrateSnapshot(data)
        })
        .catch(() => {})
    }, 650)

    return () => {
      alive = false
      window.clearTimeout(fallbackTimer)
      es?.close()
    }
  }, [hydrateSnapshot, ingestEvent])

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now()
      setNowTick(now)
      const current = thoughtsRef.current
      let changed = false
      const next: Record<string, ActiveThought> = {}
      for (const [id, th] of Object.entries(current)) {
        if (hoveredThoughtRef.current === id) {
          next[id] = { ...th, updatedAt: now }
          continue
        }
        if (now - th.updatedAt < THOUGHT_TTL_MS) next[id] = th
        else changed = true
      }
      if (changed) {
        thoughtsRef.current = next
        setThoughts(next)
      }
    }, 900)
    return () => window.clearInterval(timer)
  }, [])

  // 60fps imperative SVG packet/ripple/halo animation.
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

    const tick = (now: number) => {
      const dt = Math.min(60, now - last)
      last = now
      const mult = playingRef.current ? speedRef.current : 0
      const activeFilter = filterRef.current
      const pulse = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(now / 420)
      const wallNow = Date.now()

      for (const n of graphRef.current.nodes) {
        const halo = haloRefs.current.get(n.id)
        if (!halo) continue
        if (n.zone === "unconnected" || n.zone === "device" || n.zone === "enclosure" || n.status === "historical") {
          halo.setAttribute("opacity", "0")
          continue
        }
        const th = thoughtsRef.current[n.id]
        const thinkingNow = Boolean(th && wallNow - th.updatedAt < 14_000)
        if (thinkingNow) {
          halo.setAttribute("opacity", (0.28 + 0.36 * pulse).toFixed(2))
          if (n.shape === "circle") halo.setAttribute("r", (n.r + 5 + 3 * pulse).toFixed(1))
        } else if (n.zone === "hub") {
          halo.setAttribute("opacity", (0.14 + 0.14 * pulse).toFixed(2))
          halo.setAttribute("r", (n.r + 5.5).toFixed(1))
        } else {
          halo.setAttribute("opacity", "0")
        }
      }

      const pLayer = packetsLayerRef.current
      if (pLayer) {
        while (pLayer.firstChild) pLayer.removeChild(pLayer.firstChild)
        const pkts = packetsRef.current
        for (let i = pkts.length - 1; i >= 0; i--) {
          const p = pkts[i]
          if (mult > 0) p.progress += (dt * mult) / p.dur
          if (p.progress >= 1) {
            ripplesRef.current.push({ x: p.to.x, y: p.to.y, tone: kindTone(p.kind), r: 22, maxR: 48, alpha: 0.65 })
            pkts.splice(i, 1)
            continue
          }
          if (activeFilter === "think") continue
          if (activeFilter === "mcp" && p.kind !== "mcp") continue
          if (activeFilter === "mail" && p.kind === "mcp") continue

          const col = toneVar(kindTone(p.kind))
          const trailPts: string[] = []
          for (let s = 0; s <= 8; s++) {
            const tt = Math.max(0, p.progress - (0.16 * s) / 8)
            const pt = quadPoint(p.from, p.to, p.ctrl, tt)
            trailPts.push(`${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
          }
          const trail = document.createElementNS(SVG_NS, "polyline")
          trail.setAttribute("points", trailPts.join(" "))
          trail.setAttribute("fill", "none")
          trail.setAttribute("stroke", col)
          trail.setAttribute("stroke-width", "2.2")
          trail.setAttribute("stroke-linecap", "round")
          trail.setAttribute("opacity", "0.52")
          pLayer.appendChild(trail)

          const head = quadPoint(p.from, p.to, p.ctrl, p.progress)
          const dot = document.createElementNS(SVG_NS, "circle")
          dot.setAttribute("cx", head.x.toFixed(1))
          dot.setAttribute("cy", head.y.toFixed(1))
          dot.setAttribute("r", "4.2")
          dot.setAttribute("fill", col)
          pLayer.appendChild(dot)
        }
      }

      const rLayer = ripplesLayerRef.current
      if (rLayer) {
        while (rLayer.firstChild) rLayer.removeChild(rLayer.firstChild)
        const rips = ripplesRef.current
        for (let i = rips.length - 1; i >= 0; i--) {
          const rp = rips[i]
          if (mult > 0) {
            rp.r += dt * 0.032 * mult
            rp.alpha -= dt * 0.00072 * mult
          }
          if (rp.alpha <= 0.02 || rp.r >= rp.maxR) {
            rips.splice(i, 1)
            continue
          }
          const c = document.createElementNS(SVG_NS, "circle")
          c.setAttribute("cx", rp.x.toFixed(1))
          c.setAttribute("cy", rp.y.toFixed(1))
          c.setAttribute("r", rp.r.toFixed(1))
          c.setAttribute("fill", "none")
          c.setAttribute("stroke", toneVar(rp.tone))
          c.setAttribute("stroke-width", "1.4")
          c.setAttribute("opacity", Math.max(0, rp.alpha).toFixed(2))
          rLayer.appendChild(c)
        }
      }

      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  // Pan / zoom / pinch handlers.
  const pointersRef = useRef<Map<number, Point>>(new Map())
  const dragStartRef = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null)
  const pinchStartRef = useRef<{ dist: number; scale: number; midX: number; midY: number; tx: number; ty: number } | null>(null)

  const fitScale = Math.min(stageSize.w / vb.w, stageSize.h / vb.h) || 1
  const stageOffX = (stageSize.w - vb.w * fitScale) / 2
  const stageOffY = (stageSize.h - vb.h * fitScale) / 2

  const worldToScreen = useCallback(
    (wx: number, wy: number): Point => ({
      x: stageOffX + (wx * view.scale + view.tx - vb.x) * fitScale,
      y: stageOffY + (wy * view.scale + view.ty - vb.y) * fitScale,
    }),
    [fitScale, stageOffX, stageOffY, vb.x, vb.y, view.scale, view.tx, view.ty],
  )

  const zoomAt = useCallback(
    (factor: number, screenX?: number, screenY?: number) => {
      setView((prev) => {
        const nextScale = Math.max(0.55, Math.min(2.8, prev.scale * factor))
        const sx = screenX ?? stageSize.w / 2
        const sy = screenY ?? stageSize.h / 2
        const wx = ((sx - stageOffX) / fitScale + vb.x - prev.tx) / prev.scale
        const wy = ((sy - stageOffY) / fitScale + vb.y - prev.ty) / prev.scale
        return {
          scale: nextScale,
          tx: (sx - stageOffX) / fitScale + vb.x - wx * nextScale,
          ty: (sy - stageOffY) / fitScale + vb.y - wy * nextScale,
        }
      })
    },
    [fitScale, stageOffX, stageOffY, stageSize.h, stageSize.w, vb.x, vb.y],
  )

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".mesh-inspector, .mesh-thought-card, .mesh-matrix")) return
    e.preventDefault()
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return
    zoomAt(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - rect.left, e.clientY - rect.top)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".mesh-inspector, .mesh-thought-card, .mesh-node, .mesh-matrix")) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointersRef.current.size === 1) {
      dragStartRef.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false }
      setDragging(true)
    } else if (pointersRef.current.size === 2) {
      const [p1, p2] = Array.from(pointersRef.current.values())
      const rect = stageRef.current?.getBoundingClientRect()
      pinchStartRef.current = {
        dist: Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1,
        scale: view.scale,
        midX: (p1.x + p2.x) / 2 - (rect?.left ?? 0),
        midY: (p1.y + p2.y) / 2 - (rect?.top ?? 0),
        tx: view.tx,
        ty: view.ty,
      }
      dragStartRef.current = null
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const [p1, p2] = Array.from(pointersRef.current.values())
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1
      const ps = pinchStartRef.current
      const nextScale = Math.max(0.55, Math.min(2.8, ps.scale * (dist / ps.dist)))
      const wx = ((ps.midX - stageOffX) / fitScale + vb.x - ps.tx) / ps.scale
      const wy = ((ps.midY - stageOffY) / fitScale + vb.y - ps.ty) / ps.scale
      setView({
        scale: nextScale,
        tx: (ps.midX - stageOffX) / fitScale + vb.x - wx * nextScale,
        ty: (ps.midY - stageOffY) / fitScale + vb.y - wy * nextScale,
      })
      return
    }
    const ds = dragStartRef.current
    if (!ds) return
    const dx = e.clientX - ds.x
    const dy = e.clientY - ds.y
    if (Math.hypot(dx, dy) > 4) ds.moved = true
    setView((prev) => ({ ...prev, tx: ds.tx + dx / fitScale, ty: ds.ty + dy / fitScale }))
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const ds = dragStartRef.current
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchStartRef.current = null
    if (pointersRef.current.size === 0) {
      setDragging(false)
      if (ds && !ds.moved && selectedId) setSelectedId(null)
      dragStartRef.current = null
    }
  }

  const focusId = selectedId ?? hoveredId
  const connectedSet = useMemo(() => {
    if (!focusId) return null
    const set = new Set<string>([focusId])
    for (const lk of graph.links) {
      if (lk.from === focusId) {
        if (lk.scopeMode === "bundled-finite" && lk.bundledTargets?.length) {
          for (const tid of lk.bundledTargets) set.add(tid)
        } else {
          set.add(lk.to)
        }
      }
      if (lk.to === focusId) set.add(lk.from)
      if (lk.scopeMode === "bundled-finite" && lk.bundledTargets?.includes(focusId)) {
        set.add(lk.from)
      }
    }
    // When focusing a device with a direct web path, also highlight the whole enclosure portal via Log web.
    const focusedNode = graph.byId.get(focusId)
    if (focusedNode?.zone === "device" && set.has(LOG_WEB_ID)) {
      set.add(LOG_ENCLOSURE_ID)
    }
    if (showOverlaps) {
      for (const lk of graph.overlaps) {
        if (lk.from === focusId) set.add(lk.to)
        if (lk.to === focusId) set.add(lk.from)
      }
    }
    return set
  }, [focusId, graph.byId, graph.links, graph.overlaps, showOverlaps])

  const edgeVisible = (lk: MeshLink): { dim: boolean; emph: boolean } => {
    const focusedDeviceDirect =
      Boolean(focusId) &&
      graph.byId.get(focusId!)?.zone === "device" &&
      Boolean(connectedSet?.has(LOG_WEB_ID)) &&
      lk.from === LOG_WEB_ID &&
      lk.to === LOG_ENCLOSURE_ID
    const focusHit = !focusId || lk.from === focusId || lk.to === focusId || focusedDeviceDirect
    let filterHit = true
    if (filter === "mcp") {
      filterHit =
        lk.kind === "mcp" ||
        lk.kind === "scoped-read" ||
        lk.kind === "scoped-send" ||
        lk.kind === "direct" ||
        lk.kind === "host" ||
        lk.kind === "device" ||
        lk.kind === "pwa" ||
        lk.kind === "historical"
    } else if (filter === "mail") {
      filterHit = lk.kind === "mail" || lk.kind === "worker"
    } else if (filter === "think") {
      filterHit = false
    }
    return { dim: !focusHit || !filterHit, emph: Boolean(focusId && focusHit && filterHit) }
  }

  useEffect(() => {
    let changed = false
    for (const [id, el] of cardElsRef.current.entries()) {
      const h = Math.ceil(el.getBoundingClientRect().height)
      const prev = cardHeightsRef.current.get(id)
      if (h > 20 && (prev === undefined || Math.abs(prev - h) > 2)) {
        cardHeightsRef.current.set(id, h)
        changed = true
      }
    }
    if (changed) setCardHeightTick((t) => t + 1)
  }, [thoughts, stageSize.w, stageSize.h, showThoughts, filter, selectedId, matrixOpen])

  const activeThoughtList = useMemo(() => {
    if (!showThoughts || filter === "mcp" || filter === "mail" || selectedId || matrixOpen) return []
    return Object.values(thoughts)
      .filter((th) => graph.byId.has(th.nodeId))
      .sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)) || b.updatedAt - a.updatedAt)
      .slice(0, 3)
  }, [filter, graph.byId, matrixOpen, selectedId, showThoughts, thoughts])

  const placedThoughts = useMemo(() => {
    if (isCompactStage || !activeThoughtList.length) return []
    const maxCardW = 264
    const obstacles: ThoughtObstacle[] = graph.nodes.map((n) => {
      const p = worldToScreen(n.x, n.y)
      const rx = (n.shape === "circle" || n.shape === "portal" ? n.r : (n.w ?? 168) / 2) * view.scale * fitScale + 8
      const ry = (n.shape === "circle" || n.shape === "portal" ? n.r : (n.h ?? 42) / 2) * view.scale * fitScale + 8
      return { x: p.x, y: p.y, rx, ry }
    })
    const inputs = activeThoughtList.map((th) => {
      const n = graph.byId.get(th.nodeId)!
      const pos = worldToScreen(n.x, n.y)
      const measuredH = cardHeightsRef.current.get(th.nodeId)
      return {
        id: th.nodeId,
        anchorX: pos.x,
        anchorY: pos.y,
        anchorR: n.r * view.scale * fitScale,
        width: maxCardW,
        height: measuredH ?? estimateThoughtHeight(th.headline, th.text, maxCardW),
        zone: n.zone,
      }
    })
    return layoutThoughtCards(inputs, stageSize.w, stageSize.h, 12, obstacles)
  }, [activeThoughtList, cardHeightTick, fitScale, graph.byId, graph.nodes, isCompactStage, stageSize.h, stageSize.w, view.scale, worldToScreen])

  const measureThoughtCard = useCallback(
    (nodeId: string) => (el: HTMLDivElement | null) => {
      if (!el) {
        cardElsRef.current.delete(nodeId)
        return
      }
      cardElsRef.current.set(nodeId, el)
      const h = Math.ceil(el.getBoundingClientRect().height)
      const prev = cardHeightsRef.current.get(nodeId)
      if (h > 20 && (prev === undefined || Math.abs(prev - h) > 2)) {
        cardHeightsRef.current.set(nodeId, h)
        setCardHeightTick((t) => t + 1)
      }
    },
    [],
  )

  const membraneNodes = useMemo(
    () =>
      graph.nodes.filter(
        (n) =>
          n.zone === "web" ||
          n.zone === "external" ||
          n.zone === "host" ||
          n.zone === "unconnected" ||
          n.zone === "device",
      ),
    [graph.nodes],
  )

  const matrixOrgans = useMemo(() => {
    const out: { id: number; label: string; count: number; tone: ObligationTone }[] = []
    const seen = new Set<number>()
    for (const n of graph.nodes) {
      if (!n.cid) continue
      const b = bucketFor(n.cid)
      if (b && b.openCount > 0) {
        seen.add(n.cid)
        out.push({ id: n.cid, label: n.label, count: b.openCount, tone: b.tone })
      }
    }
    for (const b of Object.values(obligations.byOwner)) {
      if (b.openCount <= 0 || seen.has(b.ownerId)) continue
      seen.add(b.ownerId)
      const label = snapshot?.organNames?.[String(b.ownerId)] ?? sheaf?.nodes.find((n) => n.id === b.ownerId)?.title ?? `#${b.ownerId}`
      out.push({ id: b.ownerId, label, count: b.openCount, tone: b.tone })
    }
    return out.sort((a, b) => b.count - a.count)
  }, [bucketFor, graph.nodes, obligations.byOwner, sheaf?.nodes, snapshot?.organNames])

  const selectedNode = selectedId ? graph.byId.get(selectedId) ?? null : null
  const hoveredNode = !selectedId && hoveredId ? graph.byId.get(hoveredId) ?? null : null
  const selectedHistory = useMemo(
    () => (selectedId ? historyRef.current.get(selectedId) ?? [] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedId, historyVersion],
  )
  const latestWire = wireRows[0]
  const globalTruncationNotice = formatTruncationNotice(sheaf?.truncation, sheaf?.now)

  return (
    <div className="log-mesh" data-mesh-view data-organigram>
      {/* Compact toolbar */}
      <div className="mesh-bar">
        <div className="mesh-bar-group">
          <span className="mesh-status" data-state={conn} data-mesh-conn={conn} title="Browser SSE stream (UI observability)">
            <span className="mesh-dot" />
            <span>{conn === "live" ? "Live SSE" : conn === "connecting" ? "Connecting" : "Reconnecting"}</span>
          </span>
          <span className="mesh-clock">{clock}</span>
          {roomId == null && globalTruncationNotice && (
            <span
              data-truncation-badge
              className="mesh-pill"
              data-tone="amber"
              title="Global 7d query is capped; zoom into any room to inspect its full pre-cap subsite"
            >
              {globalTruncationNotice}
            </span>
          )}
          <div className="mesh-seg" role="group" aria-label="Channel filter">
            {(
              [
                ["all", "All"],
                ["mcp", "MCP"],
                ["mail", "Mail"],
                ["think", "Thinking"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="mesh-btn"
                data-active={filter === id}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mesh-bar-group">
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            data-active={showThoughts}
            onClick={() => setShowThoughts((v) => !v)}
            title="Toggle live streaming thought boxes"
          >
            Thoughts
          </button>
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            data-active={showObligations}
            onClick={() => setShowObligations((v) => !v)}
            title="Light up open todos, gates, and PRs on owning organs"
          >
            Obligations{obligations.rows.length > 0 ? ` (${obligations.rows.length})` : ""}
          </button>
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            data-active={matrixOpen}
            onClick={() => {
              setSelectedId(null)
              setMatrixOpen((v) => !v)
            }}
            title="Toggle Obligations × Organs matrix"
            data-matrix-toggle
          >
            <Table2 className="size-3" />
            <span>Matrix</span>
          </button>
          {graph.overlaps.length > 0 && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              data-active={showOverlaps}
              onClick={() => setShowOverlaps((v) => !v)}
              title="Show memory and todo mereotopological bridges"
            >
              Overlaps
            </button>
          )}
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? "Pause motion" : "Play motion"}
          >
            {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
          </button>
          <button
            type="button"
            className="mesh-btn mesh-btn-outline mesh-btn-mono"
            onClick={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])}
            title="Playback speed"
          >
            {speed}×
          </button>
          <div className="mesh-seg" role="group" aria-label="Zoom">
            <button type="button" className="mesh-btn" onClick={() => zoomAt(0.84)} aria-label="Zoom out">
              <Minus className="size-3" />
            </button>
            <button
              type="button"
              className="mesh-btn"
              onClick={() => setView({ tx: 0, ty: 0, scale: 1 })}
              aria-label="Reset zoom"
              title="Fit view"
            >
              <Maximize2 className="size-3" />
            </button>
            <button type="button" className="mesh-btn" onClick={() => zoomAt(1.18)} aria-label="Zoom in">
              <Plus className="size-3" />
            </button>
          </div>
          {onOpenAlmanac && (
            <button
              type="button"
              className="mesh-btn"
              onClick={onOpenAlmanac}
              title="Open Almanac & Tape broadsheet"
            >
              <span>Almanac</span>
              <ArrowUpRight className="size-3" />
            </button>
          )}
        </div>
      </div>

      {/* Persistent compact Active Places fast-jump ribbon so the Organigram never traps navigation */}
      {onOpenInFiles && (
        <ActivePlacesStrip
          todos={todos}
          onOpenFiles={onOpenInFiles}
          onSelectRoom={onZoomRoom}
          activeRoomId={roomId}
          compact
          showFilesButton={false}
        />
      )}

      {/* Zoomed URL-backed room subsite (#topos/room/<id>) keeps toolbar & ActivePlacesStrip visible */}
      {roomId != null ? (
        <RoomLocalChart
          roomId={roomId}
          days={7}
          onExitRoom={() => onExitRoom?.()}
          onZoomRoom={(nextId) => onZoomRoom?.(nextId)}
          onZoomTodosRoom={onZoomTodosRoom}
          onOpenInFiles={onOpenInFiles}
          onFlipToOwnerTodos={onFlipToOwnerTodos}
        />
      ) : (
        <>
      {/* Multi-principal activity strip renders ONLY when >1 distinct human principals exist */}
      {isCompactStage && graph.principals.length > 1 && (
        <div
          className="flex flex-wrap items-center gap-3 border-b border-border/60 bg-background/80 px-2.5 py-1.5 text-[11px]"
          aria-label="Human principal activity"
          data-principal-strip="horizontal"
        >
          <span className="font-mono text-[9.5px] uppercase tracking-wider text-muted-foreground">Principals</span>
          {graph.principals.map((pb) => (
            <span
              key={pb.principal.principalId ?? "unattributed"}
              className="inline-flex items-center gap-1.5"
              title={`${pb.principal.roleLabel}: ${pb.principal.observedCount} observed`}
            >
              <span className="font-medium text-foreground">{pb.principal.roleLabel}</span>
              <svg width={Math.max(12, Math.round(pb.extent * 0.65))} height={12} aria-hidden="true">
                {pb.hollow ? (
                  <rect x={0.75} y={0.75} width={10.5} height={10.5} fill="none" stroke="var(--mesh-ink)" strokeWidth={1.5} />
                ) : (
                  <rect
                    x={0}
                    y={0}
                    width={Math.max(3, Math.round(pb.extent * 0.65))}
                    height={12}
                    fill={pb.hatched ? "var(--mesh-muted)" : "var(--mesh-ink)"}
                    fillOpacity={pb.hatched ? 0.5 : 0.88}
                  />
                )}
              </svg>
              <span className="font-mono text-[10px] text-muted-foreground">{pb.principal.observedCount}</span>
            </span>
          ))}
        </div>
      )}

      {/* Compact 390px phone Membrane Boundary Strip (Devices x Accounts) */}
      {isCompactStage && membraneNodes.length > 0 && (
        <div className="mesh-membrane-strip" aria-label="Devices and accounts boundary" data-membrane-strip>
          {membraneNodes.map((n) => (
            <button
              key={n.id}
              type="button"
              className="mesh-membrane-chip inline-flex items-center gap-1.5"
              data-status={n.status}
              onClick={() => setSelectedId((prev) => (prev === n.id ? null : n.id))}
            >
              {n.brand && <BrandMark name={n.brand} size={14} />}
              <span>{n.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Interactive SVG Organigram stage */}
      <div
        ref={stageRef}
        className="mesh-stage"
        data-dragging={dragging}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => setView({ tx: 0, ty: 0, scale: 1 })}
      >
        <svg
          className="mesh-svg"
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="Log live organigram and membrane"
        >
          <VisualGrammarDefs prefix="org-vg" />
          <g transform={`translate(${view.tx.toFixed(1)}, ${view.ty.toFixed(1)}) scale(${view.scale.toFixed(3)})`}>
            {/* Zones */}
            <g>
              <ellipse cx={392} cy={334} rx={272} ry={236} className="mesh-zone-fill" />
              <ellipse cx={392} cy={334} rx={280} ry={244} className="mesh-zone-membrane" />
              <text x={392} y={76} textAnchor="middle" className="mesh-zone-title">
                LOG ORGANIGRAM
              </text>

              {/* Multi-principal rail renders ONLY when >1 distinct human principals exist */}
              {!isCompactStage && graph.principals.length > 1 && (
                <g data-principal-rail="vertical">
                  <rect x={-110} y={54} width={108} height={256} rx={12} className="mesh-zone-fill" />
                  <text x={-56} y={76} textAnchor="middle" className="mesh-zone-title">
                    PRINCIPALS
                  </text>
                  <text x={-56} y={91} textAnchor="middle" className="mesh-rail-sub">
                    OBSERVED
                  </text>
                  {(() => {
                    let py = 108
                    return graph.principals.map((pb) => {
                      const barY = py + 12
                      const barH = pb.hollow ? 12 : Math.min(82, pb.extent)
                      py = barY + barH + 20
                      const midY = barY + barH / 2
                      return (
                        <g key={pb.principal.principalId ?? "unattributed"}>
                          <title>{`${pb.principal.roleLabel}: ${pb.principal.observedCount} observed events`}</title>
                          <text x={-98} y={barY - 4} className="mesh-rail-sub">
                            {pb.principal.roleLabel}
                          </text>
                          {pb.hollow ? (
                            <rect
                              x={-98}
                              y={barY}
                              width={12}
                              height={12}
                              fill="var(--mesh-surface)"
                              stroke="var(--mesh-ink)"
                              strokeWidth={1.5}
                            />
                          ) : (
                            <rect
                              x={-98}
                              y={barY}
                              width={12}
                              height={barH}
                              fill={pb.hatched ? "url(#org-vg-unattributed-hatch)" : "var(--mesh-ink)"}
                              stroke={pb.hatched ? "var(--mesh-ink)" : "none"}
                              strokeWidth={pb.hatched ? 1 : 0}
                            />
                          )}
                          <text x={-80} y={barY + 10} className="mesh-node-sub">
                            {pb.principal.observedCount}
                          </text>
                          {pb.principal.strands.map((st) => {
                            const target = graph.byId.get(st.targetId)
                            if (!target) return null
                            return (
                              <path
                                key={`${pb.principal.principalId ?? "u"}-${st.targetId}`}
                                d={`M -86 ${midY.toFixed(1)} C 40 ${midY.toFixed(1)} ${(target.x - 130).toFixed(1)} ${target.y.toFixed(1)} ${target.x.toFixed(1)} ${target.y.toFixed(1)}`}
                                className="mesh-principal-strand"
                              />
                            )
                          })}
                        </g>
                      )
                    })
                  })()}
                </g>
              )}

              {!isCompactStage && (
                <>
                  <rect x={734} y={54} width={222} height={552} rx={12} className="mesh-zone-fill" />
                  <text x={845} y={76} textAnchor="middle" className="mesh-zone-title">
                    APPS
                  </text>
                  {graph.accountsSplitY !== null && (
                    <>
                      <line x1={752} y1={graph.accountsSplitY} x2={938} y2={graph.accountsSplitY} className="mesh-rail-divider" />
                      <text x={845} y={graph.accountsSplitY + 13} textAnchor="middle" className="mesh-rail-sub">
                        UNCONNECTED
                      </text>
                    </>
                  )}

                  <rect x={1000} y={54} width={164} height={552} rx={12} className="mesh-zone-fill" />
                  <g>
                    <title>Tailscale private mesh connecting devices and hosts</title>
                    <BrandMarkSvg name="tailscale" x={1038} y={64} size={14} color="var(--mesh-muted)" />
                    <text x={1090} y={75} textAnchor="middle" className="mesh-zone-title">
                      DEVICES
                    </text>
                  </g>
                </>
              )}
            </g>

            {/* Static topology links */}
            <g>
              {(() => {
                const labeledFiniteSources = new Set<string>()
                return graph.links.map((lk) => {
                  const a = graph.byId.get(lk.from)
                  const b = graph.byId.get(lk.to)
                  if (!a || !b) return null
                  if (isCompactStage && (a.external || b.external)) return null
                  const state = edgeVisible(lk)
                  const mId = markerId("org-vg", lk.flowKind)
                  const grammar = EDGE_GRAMMAR[lk.flowKind]
                  const expandFinite =
                    !isCompactStage &&
                    lk.scopeMode === "bundled-finite" &&
                    Boolean(lk.bundledTargets?.length) &&
                    Boolean(focusId) &&
                    (lk.from === focusId || lk.bundledTargets!.includes(focusId!))
                  if (expandFinite) {
                    const targets = lk.bundledTargets!
                      .filter((tid) => lk.from === focusId || tid === focusId)
                      .map((tid) => graph.byId.get(tid))
                      .filter((n): n is MeshNode => Boolean(n))
                    return (
                      <g key={lk.id} data-scope-mode="bundled-finite-expanded" data-bundled-count={lk.bundledCount}>
                        {targets.map((tb, idx) => {
                          const offset = (idx - (targets.length - 1) / 2) * 0.045
                          return (
                            <path
                              key={`${lk.id}->${tb.id}`}
                              d={quadPath(a, tb, lk.bend + offset)}
                              className={`mesh-edge mesh-edge--${lk.flowKind}`}
                              data-kind={lk.kind}
                              data-flow={lk.flowKind}
                              data-scope-mode="bundled-finite-expanded"
                              data-dim={false}
                              data-emph={true}
                              markerEnd={mId ? `url(#${mId})` : undefined}
                            >
                              <title>{`Permitted ${lk.kind === "scoped-read" ? "read" : "send"} endpoint (${lk.bundledCount} scoped total)`}</title>
                            </path>
                          )
                        })}
                      </g>
                    )
                  }
                  const showFinitePill =
                    !isCompactStage &&
                    lk.scopeMode === "bundled-finite" &&
                    Boolean(lk.bundledCount) &&
                    !state.dim &&
                    !labeledFiniteSources.has(lk.from)
                  if (showFinitePill) labeledFiniteSources.add(lk.from)
                  const mid = showFinitePill ? quadPoint(a, b, quadControl(a, b, lk.bend), 0.52) : null
                  return (
                    <g key={lk.id}>
                      <path
                        d={quadPath(a, b, lk.bend)}
                        className={`mesh-edge mesh-edge--${lk.flowKind}${lk.declared ? " mesh-edge--declared" : ""}`}
                        data-kind={lk.kind}
                        data-flow={lk.flowKind}
                        data-scope-mode={lk.scopeMode}
                        data-bundled-count={lk.bundledCount}
                        data-declared={lk.declared ? "true" : undefined}
                        data-dim={state.dim}
                        data-emph={state.emph}
                        markerEnd={mId ? `url(#${mId})` : undefined}
                      >
                        {lk.scopeMode === "bundled-finite" && lk.bundledCount ? (
                          <title>{`Finite scope (${lk.bundledCount} permitted ${lk.bundledCount === 1 ? "thread" : "threads"} — bundled on overview, not all threads)`}</title>
                        ) : null}
                      </path>
                      {showFinitePill && mid && (
                        <g data-finite-scope-badge={lk.from} pointerEvents="none">
                          <rect
                            x={mid.x - 30}
                            y={mid.y - 8}
                            width={60}
                            height={16}
                            rx={8}
                            fill="var(--mesh-surface)"
                            stroke="var(--mesh-scope, #2b5c8f)"
                            strokeWidth={1}
                          />
                          <text
                            x={mid.x}
                            y={mid.y + 3}
                            textAnchor="middle"
                            fontSize={8.5}
                            fontFamily="var(--font-mono)"
                            fill="var(--mesh-ink)"
                          >
                            {`${lk.bundledCount} scoped`}
                          </text>
                        </g>
                      )}
                      {lk.declared ? (
                        <circle
                          cx={a.x}
                          cy={a.y}
                          r={3}
                          fill="var(--mesh-surface)"
                          stroke="var(--mesh-muted)"
                          strokeWidth={1.3}
                          opacity={state.dim ? 0.15 : 0.65}
                        />
                      ) : grammar.startDot === "filled" ? (
                        <circle
                          cx={a.x}
                          cy={a.y}
                          r={2.8}
                          fill={grammar.strokeVar}
                          opacity={state.dim ? 0.15 : 0.88}
                        />
                      ) : null}
                    </g>
                  )
                })
              })()}
              {/* Separate per-thread observed client traffic overlay on client focus (strictly separate from declared/authorized links) */}
              {!isCompactStage &&
                focusId &&
                graph.observedTraffic
                  .filter((lk) => lk.from === focusId || lk.to === focusId)
                  .map((lk) => {
                    const a = graph.byId.get(lk.from)
                    const b = graph.byId.get(lk.to)
                    if (!a || !b) return null
                    return (
                      <path
                        key={lk.id}
                        d={quadPath(a, b, lk.bend)}
                        className="mesh-edge mesh-edge--observed"
                        data-kind="observed"
                        data-flow={lk.flowKind}
                        data-count={lk.edgeCount}
                      >
                        <title>{`${lk.edgeCount ?? 0} observed in window`}</title>
                      </path>
                    )
                  })}
              {showOverlaps &&
                graph.overlaps.map((lk) => {
                  const a = graph.byId.get(lk.from)
                  const b = graph.byId.get(lk.to)
                  if (!a || !b) return null
                  return (
                    <path
                      key={lk.id}
                      d={quadPath(a, b, lk.bend)}
                      className="mesh-edge"
                      data-kind="overlap"
                      data-ov={lk.overlapKind}
                    />
                  )
                })}
            </g>

            <g ref={ripplesLayerRef} />
            <g ref={packetsLayerRef} />

            {/* Nodes */}
            <g>
              {graph.nodes.map((n) => {
                if (isCompactStage && n.external) return null
                const dim = Boolean(connectedSet && !connectedSet.has(n.id))
                const selected = selectedId === n.id
                const w = n.w ?? 168
                const h = n.h ?? 42
                const bucket = showObligations ? bucketFor(n.cid) : undefined
                return (
                  <g
                    key={n.id}
                    className="mesh-node"
                    data-node-id={n.id}
                    data-zone={n.zone}
                    data-status={n.status}
                    data-dim={dim}
                    data-selected={selected}
                    tabIndex={0}
                    role="button"
                    aria-label={`${n.label} ${n.role}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setMatrixOpen(false)
                      setSelectedId((prev) => (prev === n.id ? null : n.id))
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      if (!n.cid) return
                      if (n.room && onZoomRoom) {
                        setSelectedId(null)
                        onZoomRoom(n.cid)
                      } else if (n.cid !== 1) {
                        openArtifact(n.cid)
                      }
                    }}
                    onKeyDown={activateKey(() => {
                      setMatrixOpen(false)
                      setSelectedId((prev) => (prev === n.id ? null : n.id))
                    })}
                    onMouseEnter={(e) => {
                      setHoveredId(n.id)
                      const rect = stageRef.current?.getBoundingClientRect()
                      if (rect) setHoverPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                    }}
                    onMouseMove={(e) => {
                      const rect = stageRef.current?.getBoundingClientRect()
                      if (rect) setHoverPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                    }}
                    onMouseLeave={() => {
                      setHoveredId((prev) => (prev === n.id ? null : prev))
                      setHoverPos(null)
                    }}
                  >
                    {n.shape === "portal" ? (
                      <>
                        <circle
                          ref={(el) => {
                            if (el) haloRefs.current.set(n.id, el)
                            else haloRefs.current.delete(n.id)
                          }}
                          cx={n.x}
                          cy={n.y}
                          r={n.r + 5}
                          opacity={0}
                          className="mesh-node-halo"
                        />
                        <circle cx={n.x} cy={n.y} r={n.r + 3.5} className="mesh-node-ring" />
                        <circle cx={n.x} cy={n.y} r={n.r} className="mesh-node-body" />
                        {n.brand && <BrandMarkSvg name={n.brand} x={n.x - 8} y={n.y - 8} size={16} />}
                        <text
                          x={n.x}
                          y={n.y + n.r + 11}
                          textAnchor="middle"
                          dominantBaseline="central"
                          className="mesh-node-badge"
                        >
                          {n.sub ?? n.label}
                        </text>
                      </>
                    ) : n.shape === "circle" ? (
                      <>
                        <circle
                          ref={(el) => {
                            if (el) haloRefs.current.set(n.id, el)
                            else haloRefs.current.delete(n.id)
                          }}
                          cx={n.x}
                          cy={n.y}
                          r={n.r + 6}
                          opacity={0}
                          className="mesh-node-halo"
                        />
                        {n.zone === "hub" && <circle cx={n.x} cy={n.y} r={n.r + 4.5} className="mesh-node-ring" />}
                        <circle cx={n.x} cy={n.y} r={n.r} className="mesh-node-body" />
                        {n.brand && (
                          <BrandMarkSvg
                            name={n.brand}
                            x={n.x - 9}
                            y={n.y - n.r + 5}
                            size={18}
                            color={n.brand === "rex" ? "var(--mesh-ink)" : undefined}
                          />
                        )}
                        <text
                          x={n.x}
                          y={n.brand ? n.y + 4 : n.y - (n.cid ? 3 : 0)}
                          textAnchor="middle"
                          dominantBaseline="central"
                          className="mesh-node-label"
                        >
                          {n.label}
                        </text>
                        {n.cid && (
                          <text x={n.x} y={n.brand ? n.y + 17 : n.y + 11} textAnchor="middle" dominantBaseline="central" className="mesh-node-badge">
                            {n.metrics && n.metrics.turns > 0 ? `${n.metrics.turns}t` : `#${n.cid}`}
                          </text>
                        )}
                        {!n.cid && n.sub && (
                          <text x={n.x} y={n.y + 16} textAnchor="middle" dominantBaseline="central" className="mesh-node-badge">
                            {n.sub}
                          </text>
                        )}
                        {bucket && bucket.openCount > 0 && (
                          <g className="mesh-ob-pip" data-tone={bucket.tone} transform={`translate(${n.x + n.r * 0.72}, ${n.y - n.r * 0.72})`}>
                            <circle r={9.5} className="mesh-ob-pip-bg" />
                            <text textAnchor="middle" dominantBaseline="central" className="mesh-ob-pip-text">
                              {bucket.openCount > 9 ? "9+" : bucket.openCount}
                            </text>
                          </g>
                        )}
                      </>
                    ) : (
                      <>
                        <rect
                          ref={(el) => {
                            if (el) haloRefs.current.set(n.id, el)
                            else haloRefs.current.delete(n.id)
                          }}
                          x={n.x - w / 2 - 4}
                          y={n.y - h / 2 - 4}
                          width={w + 8}
                          height={h + 8}
                          rx={n.shape === "device" || n.shape === "room" ? 8 : h / 2 + 4}
                          opacity={0}
                          className="mesh-node-halo"
                        />
                        <rect
                          x={n.x - w / 2}
                          y={n.y - h / 2}
                          width={w}
                          height={h}
                          rx={n.shape === "device" || n.shape === "room" ? 6 : h / 2}
                          className="mesh-node-body"
                          style={n.configError ? { stroke: "var(--mesh-alert)", strokeWidth: 2 } : undefined}
                        />
                        {n.brand && (
                          <BrandMarkSvg
                            name={n.brand}
                            x={n.x - w / 2 + 8}
                            y={n.y - 8}
                            size={16}
                            color="var(--mesh-ink)"
                          />
                        )}
                        {n.secondaryBrand && (
                          <BrandMarkSvg
                            name={n.secondaryBrand}
                            x={n.x + w / 2 - 22}
                            y={n.y - 7}
                            size={14}
                            mono
                            color="var(--mesh-ink)"
                          />
                        )}
                        <text
                          x={n.brand && !n.secondaryBrand ? n.x + 9 : n.x}
                          y={n.sub ? n.y - 6 : n.y}
                          textAnchor="middle"
                          dominantBaseline="central"
                          className="mesh-node-label"
                        >
                          {n.label}
                        </text>
                        {n.sub && (
                          <text
                            x={n.brand && !n.secondaryBrand ? n.x + 9 : n.x}
                            y={n.y + 9}
                            textAnchor="middle"
                            dominantBaseline="central"
                            className="mesh-node-sub"
                          >
                            {n.sub}
                          </text>
                        )}
                        {bucket && bucket.openCount > 0 && (
                          <g className="mesh-ob-pip" data-tone={bucket.tone} transform={`translate(${n.x + w / 2 - 4}, ${n.y - h / 2 + 2})`}>
                            <circle r={9} className="mesh-ob-pip-bg" />
                            <text textAnchor="middle" dominantBaseline="central" className="mesh-ob-pip-text">
                              {bucket.openCount > 9 ? "9+" : bucket.openCount}
                            </text>
                          </g>
                        )}
                      </>
                    )}
                  </g>
                )
              })}
            </g>
          </g>
        </svg>

        {/* Desktop auto-expanding HTML streaming thought cards + leader lines */}
        {placedThoughts.length > 0 && (
          <div className="mesh-thoughts-layer" data-mesh-thoughts>
            <svg className="mesh-thought-leaders" aria-hidden="true">
              {placedThoughts.map((card) => (
                <line
                  key={`leader-${card.id}`}
                  x1={card.lineX1}
                  y1={card.lineY1}
                  x2={card.lineX2}
                  y2={card.lineY2}
                  className="mesh-thought-leader"
                />
              ))}
            </svg>
            {placedThoughts.map((card) => {
              const th = thoughts[card.id]
              const node = graph.byId.get(card.id)
              if (!th || !node) return null
              const age = Math.max(0, nowTick - th.updatedAt)
              const fading = hoveredThoughtId !== card.id && age > THOUGHT_TTL_MS - THOUGHT_FADE_MS
              const opacity = fading ? Math.max(0.15, 1 - (age - (THOUGHT_TTL_MS - THOUGHT_FADE_MS)) / THOUGHT_FADE_MS) : 1
              return (
                <div
                  key={card.id}
                  ref={measureThoughtCard(card.id)}
                  className="mesh-thought-card"
                  data-thought-node={card.id}
                  style={{ left: card.x, top: card.y, width: card.width, opacity }}
                  onMouseEnter={() => setHoveredThoughtId(card.id)}
                  onMouseLeave={() => setHoveredThoughtId((prev) => (prev === card.id ? null : prev))}
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelectedId(card.id)
                  }}
                >
                  <div className="mesh-thought-head">
                    <span className="mesh-thought-node">{node.label}</span>
                    <span className="mesh-thought-tool">{th.tool ?? th.t}</span>
                  </div>
                  {th.headline && <div className="mesh-thought-title">{th.headline}</div>}
                  <div className="mesh-thought-body">
                    {th.text}
                    {th.live && <span className="mesh-cursor" aria-hidden="true" />}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Hover tooltip */}
        {hoveredNode && hoverPos && !isCompactStage && (
          <div
            className="mesh-tooltip"
            style={{
              left: Math.min(Math.max(10, hoverPos.x + 14), Math.max(10, stageSize.w - 270)),
              top: Math.min(Math.max(10, hoverPos.y + 14), Math.max(10, stageSize.h - 110)),
            }}
          >
            <div className="mesh-tooltip-name">
              <span>{hoveredNode.label}</span>
              <span className="mesh-tooltip-id">{hoveredNode.vsm ?? (hoveredNode.cid ? `#${hoveredNode.cid}` : "")}</span>
            </div>
            <div className="mesh-tooltip-role">{hoveredNode.role}</div>
            {(hoveredNode.scopeRead || hoveredNode.scopeSend) && (
              <div className="mesh-tooltip-scope">
                {hoveredNode.scopeRead && <span>{hoveredNode.scopeRead}</span>}
                {hoveredNode.scopeSend && <span>{hoveredNode.scopeSend}</span>}
              </div>
            )}
          </div>
        )}

        {/* Node Inspector */}
        {selectedNode && (
          <OrganInspector
            node={selectedNode}
            bucket={bucketFor(selectedNode.cid)}
            history={selectedHistory}
            links={graph.links}
            canZoom={Boolean(selectedNode.cid && selectedNode.room && onZoomRoom)}
            labelFor={labelFor}
            onClose={() => setSelectedId(null)}
            onZoomIn={(cid) => {
              setSelectedId(null)
              onZoomRoom?.(cid)
            }}
            onZoomTodosRoom={onZoomTodosRoom}
            onFilterTodos={onFlipToOwnerTodos}
            onOpenInFiles={onOpenInFiles}
          />
        )}

        {/* Obligations × Organs Matrix drawer */}
        {matrixOpen && !selectedNode && (
          <OrganigramMatrix
            rows={obligations.rows}
            organs={matrixOrgans}
            onSelectOrgan={(id) => {
              setMatrixOpen(false)
              setSelectedId(id)
            }}
            onFlipToOrganTodos={onFlipToOwnerTodos}
            onClose={() => setMatrixOpen(false)}
          />
        )}
      </div>

      {/* Compact mobile auto-expanding live thinking tray */}
      {isCompactStage && activeThoughtList.length > 0 && (
        <div className="mesh-mobile-thoughts" data-mesh-mobile-thoughts>
          {activeThoughtList.map((th) => {
            const node = graph.byId.get(th.nodeId)
            if (!node) return null
            return (
              <button
                key={th.nodeId}
                type="button"
                className="mesh-mobile-thought-card"
                data-thought-node={th.nodeId}
                onClick={() => setSelectedId(th.nodeId)}
              >
                <div className="mesh-thought-head">
                  <span className="mesh-thought-node">{node.label}</span>
                  <span className="mesh-thought-tool">{th.tool ?? th.t}</span>
                </div>
                {th.headline && <div className="mesh-thought-title">{th.headline}</div>}
                <div className="mesh-thought-body">
                  {th.text}
                  {th.live && <span className="mesh-cursor" aria-hidden="true" />}
                </div>
              </button>
            )
          })}
        </div>
      )}
        </>
      )}

      {/* Expandable Live Wire Log footer + Unified Visual Grammar Legend */}
      <footer className="mesh-footer">
        <div className="border-b border-border/50 px-3.5 py-1.5">
          <VisualGrammarLegend />
        </div>
        <button
          type="button"
          className="mesh-wire-bar"
          onClick={() => setWireOpen((o) => !o)}
          aria-expanded={wireOpen}
          data-mesh-wire-toggle
        >
          <span className="mesh-wire-badge" data-tone={latestWire ? kindTone(latestWire.kind) : "accent"}>
            {latestWire ? latestWire.kind : "WIRE"}
          </span>
          <span className="mesh-wire-latest">
            {latestWire ? (
              <>
                <span className="mesh-wire-route">{latestWire.route}</span>
                <span>{latestWire.text}</span>
              </>
            ) : (
              "Select any organ, room, account, or device to inspect scope, obligations, and traffic"
            )}
          </span>
          <span className="mesh-wire-toggle">
            <span>Log ({wireRows.length})</span>
            {wireOpen ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
          </span>
        </button>

        {wireOpen && (
          <div className="mesh-wire-log" data-mesh-wire-log>
            {wireRows.length === 0 ? (
              <div className="px-4 py-3 text-xs text-muted-foreground">Waiting for live events on /api/mesh/stream…</div>
            ) : (
              wireRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="mesh-wire-row"
                  onClick={() => setSelectedId(row.nodeId)}
                >
                  <span className="mesh-wire-t">{row.t}</span>
                  <span className="mesh-wire-kind" data-tone={kindTone(row.kind)}>
                    {row.kind}
                  </span>
                  <span className="truncate font-mono text-[11px]">{row.route}</span>
                  <span className="mesh-wire-msg">{row.text}</span>
                </button>
              ))
            )}
          </div>
        )}
      </footer>
    </div>
  )
}
