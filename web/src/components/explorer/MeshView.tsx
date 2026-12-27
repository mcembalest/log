// Native Topos Mesh lens: live bird's-eye view of Log's membrane between external Devices x Accounts
// and internal threads/organs. Connects directly to GET /api/mesh/snapshot and GET /api/mesh/stream (SSE)
// via EventSource (zero iframe/postMessage bridge), with auto-expanding HTML streaming thought cards.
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
import { ArrowUpRight, ChevronDown, ChevronUp, Maximize2, Minus, Pause, Play, Plus, X } from "lucide-react"
import {
  buildMeshGraph,
  layoutThoughtCards,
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
import { TZ } from "@/lib/instance"
import { closeAll, openModal } from "@/lib/modals"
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

interface HistoryItem {
  id: string
  dir: "in" | "out" | "think"
  kind: MeshPacketKind | "think"
  peer?: string
  headline?: string
  tool?: string
  text: string
  t: string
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

interface AnimRipple {
  x: number
  y: number
  tone: "accent" | "alert" | "ink"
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

const kindTone = (kind: MeshPacketKind | "think"): "accent" | "alert" | "ink" => {
  if (kind === "mcp" || kind === "think") return "accent"
  if (kind === "ask" || kind === "worker") return "alert"
  return "ink"
}

const toneVar = (tone: "accent" | "alert" | "ink"): string =>
  tone === "accent" ? "var(--mesh-accent)" : tone === "alert" ? "var(--mesh-alert)" : "var(--mesh-ink)"

const estimateThoughtHeight = (headline: string, text: string, width: number): number => {
  const charsPerLine = Math.max(22, Math.floor((width - 22) / 6.7))
  const lines = text.split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
  const headLines = headline ? Math.max(1, Math.ceil(headline.length / Math.max(20, charsPerLine - 2))) : 0
  return Math.min(224, Math.max(66, 36 + headLines * 16 + lines * 16.5))
}

const activateKey = (fn: () => void) => (e: ReactKeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault()
    e.stopPropagation()
    fn()
  }
}

const openThreadId = (cid: number) => {
  if (cid === 1) closeAll()
  else openModal({ kind: "artifact", id: cid })
}

export function MeshView() {
  // Ensure root visual tokens stylesheet (#log-visual-surface) is loaded and live.
  useVisualIdentity()

  const [snapshot, setSnapshot] = useState<MeshSnapshot | null>(null)
  const [conn, setConn] = useState<ConnState>("connecting")
  const [clock, setClock] = useState<string>(() => fmtClock(Date.now()))
  const [filter, setFilter] = useState<ChannelFilter>("all")
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<Speed>(1)
  const [showThoughts, setShowThoughts] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [hoverPos, setHoverPos] = useState<Point | null>(null)
  const [wireOpen, setWireOpen] = useState(false)
  const [wireRows, setWireRows] = useState<WireRow[]>([])
  const [thoughts, setThoughts] = useState<Record<string, ActiveThought>>({})
  const [hoveredThoughtId, setHoveredThoughtId] = useState<string | null>(null)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [nowTick, setNowTick] = useState(() => Date.now())

  // Stage geometry and pan/zoom state.
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 1120, h: 600 })
  const [view, setView] = useState<{ tx: number; ty: number; scale: number }>({ tx: 0, ty: 0, scale: 1 })
  const [dragging, setDragging] = useState(false)

  // Animation refs (zero React re-renders per frame).
  const packetsLayerRef = useRef<SVGGElement>(null)
  const ripplesLayerRef = useRef<SVGGElement>(null)
  const haloRefs = useRef<Map<string, SVGElement>>(new Map())
  const packetsRef = useRef<AnimPacket[]>([])
  const ripplesRef = useRef<AnimRipple[]>([])
  const pktSeqRef = useRef(0)
  const seenEntryIdsRef = useRef<Set<number>>(new Set())
  const historyRef = useRef<Map<string, HistoryItem[]>>(new Map())
  const thoughtsRef = useRef<Record<string, ActiveThought>>({})
  const cardElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const cardHeightsRef = useRef<Map<string, number>>(new Map())
  const [cardHeightTick, setCardHeightTick] = useState(0)

  // Refs mirroring live controls for the rAF and SSE callbacks.
  const playingRef = useRef(playing)
  playingRef.current = playing
  const speedRef = useRef(speed)
  speedRef.current = speed
  const filterRef = useRef(filter)
  filterRef.current = filter
  const hoveredThoughtRef = useRef(hoveredThoughtId)
  hoveredThoughtRef.current = hoveredThoughtId

  const windowOrgans = useMemo(() => readWindowOrgans(), [])
  const graph = useMemo(() => buildMeshGraph(snapshot, windowOrgans), [snapshot, windowOrgans])
  const graphRef = useRef(graph)
  graphRef.current = graph

  // Measure stage dimensions for exact world-to-screen thought card overlay alignment.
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

  // Keyboard Escape clears selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectedId) setSelectedId(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [selectedId])

  const resolveEndpoint = useCallback((rawId: string): MeshNode | undefined => {
    const g = graphRef.current
    const direct = g.byId.get(rawId)
    if (direct) return direct
    // Route unmapped internal numeric threads visually to Main so live traffic stays visible.
    if (/^\d+$/.test(rawId)) return g.byId.get("1")
    return undefined
  }, [])

  const labelFor = useCallback((rawId: string): string => {
    const direct = graphRef.current.byId.get(rawId)
    if (direct) return direct.label
    if (/^\d+$/.test(rawId)) return `#${rawId}`
    return rawId
  }, [])

  const pushHistory = useCallback((nodeId: string, item: HistoryItem) => {
    const list = historyRef.current.get(nodeId) ?? []
    if (list.length && list[0].id === item.id) {
      list[0] = item
    } else {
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
          ripplesRef.current.push({
            x: a.x,
            y: a.y,
            tone: kindTone(ev.kind),
            r: a.r,
            maxR: a.r + 22,
            alpha: 0.52,
          })
        }
        const rowId = ev.entryId ? `e-${ev.entryId}` : `p-${ev.at}-${++pktSeqRef.current}`
        pushHistory(a?.id ?? fromId, { id: `${rowId}-out`, dir: "out", kind: ev.kind, peer: toId, text: ev.text, t: stamp })
        pushHistory(b?.id ?? toId, { id: `${rowId}-in`, dir: "in", kind: ev.kind, peer: fromId, text: ev.text, t: stamp })
        setHistoryVersion((v) => v + 1)
        setWireRows((prev) => [
          {
            id: rowId,
            t: stamp,
            kind: ev.kind,
            route: `${labelFor(fromId)} → ${labelFor(toId)}`,
            text: ev.text,
            nodeId: b?.id ?? a?.id ?? toId,
          },
          ...prev,
        ].slice(0, MAX_WIRE_ROWS))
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
            ripplesRef.current.push({
              x: node.x,
              y: node.y,
              tone: "accent",
              r: node.r,
              maxR: node.r + 18,
              alpha: 0.42,
            })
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
        // Avoid spamming wire log with 250ms live deltas; record committed thinking entries or new headlines.
        if (!ev.live) {
          setWireRows((prev) => [
            {
              id: rowId,
              t: stamp,
              kind: "think" as const,
              route: labelFor(rawNode),
              text: ev.headline ? `${ev.headline}: ${ev.text}` : ev.text,
              nodeId: targetId,
            },
            ...prev,
          ].slice(0, MAX_WIRE_ROWS))
        }
      }
    },
    [labelFor, pushHistory, resolveEndpoint],
  )

  const hydrateSnapshot = useCallback(
    (snap: MeshSnapshot) => {
      setSnapshot(snap)
      // Update graphRef immediately so initial snapshot events resolve against the fresh organ/client map.
      graphRef.current = buildMeshGraph(snap, windowOrgans)
      const events = Array.isArray(snap.events) ? snap.events : []
      const recentStart = Math.max(0, events.length - 6)
      events.forEach((ev, idx) => {
        const isTail = idx >= recentStart
        ingestEvent(ev, { animate: isTail, seedThought: idx >= Math.max(0, events.length - 3) })
      })
    },
    [ingestEvent, windowOrgans],
  )

  // Direct native EventSource stream + initial snapshot fetch fallback.
  useEffect(() => {
    let alive = true
    let receivedSnapshot = false
    let es: EventSource | null = null

    if (typeof EventSource !== "undefined") {
      es = new EventSource("/api/mesh/stream")
      es.onopen = () => {
        if (alive) setConn("live")
      }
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
        } catch {
          // Ignore malformed SSE frames.
        }
      }
      es.onerror = () => {
        if (alive) setConn("offline")
      }
    }

    // Fallback fetch if SSE takes more than a moment or is unavailable in a static preview.
    const fallbackTimer = window.setTimeout(() => {
      if (!alive || receivedSnapshot) return
      fetch("/api/mesh/snapshot", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: MeshSnapshot | null) => {
          if (alive && data && !receivedSnapshot) {
            hydrateSnapshot(data)
          }
        })
        .catch(() => {})
    }, 650)

    return () => {
      alive = false
      window.clearTimeout(fallbackTimer)
      es?.close()
    }
  }, [hydrateSnapshot, ingestEvent])

  // Periodic thought expiration & fade ticker (every 1s, never per-frame).
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now()
      setNowTick(now)
      const current = thoughtsRef.current
      let changed = false
      const next: Record<string, ActiveThought> = {}
      for (const [id, th] of Object.entries(current)) {
        const pinned = hoveredThoughtRef.current === id
        if (pinned) {
          next[id] = { ...th, updatedAt: now }
          continue
        }
        if (now - th.updatedAt < THOUGHT_TTL_MS) {
          next[id] = th
        } else {
          changed = true
        }
      }
      if (changed) {
        thoughtsRef.current = next
        setThoughts(next)
      }
    }, 900)
    return () => window.clearInterval(timer)
  }, [])

  // 60fps imperative SVG layer animation for packet trails, ripples, and thinking halos.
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

      // Pulse halos on thinking & membrane nodes.
      for (const n of graphRef.current.nodes) {
        const halo = haloRefs.current.get(n.id)
        if (!halo) continue
        if (n.zone === "unconnected" || n.zone === "device") {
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

      // Update & draw packets.
      const pLayer = packetsLayerRef.current
      if (pLayer) {
        while (pLayer.firstChild) pLayer.removeChild(pLayer.firstChild)
        const pkts = packetsRef.current
        for (let i = pkts.length - 1; i >= 0; i--) {
          const p = pkts[i]
          if (mult > 0) p.progress += (dt * mult) / p.dur
          if (p.progress >= 1) {
            ripplesRef.current.push({
              x: p.to.x,
              y: p.to.y,
              tone: kindTone(p.kind),
              r: 22,
              maxR: 48,
              alpha: 0.65,
            })
            pkts.splice(i, 1)
            continue
          }
          if (activeFilter === "think") continue
          if (activeFilter === "mcp" && p.kind !== "mcp") continue
          if (activeFilter === "mail" && p.kind === "mcp") continue

          const col = toneVar(kindTone(p.kind))
          const trailPts: string[] = []
          const steps = 8
          for (let s = 0; s <= steps; s++) {
            const tt = Math.max(0, p.progress - (0.16 * s) / steps)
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

      // Update & draw ripples.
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

  // Pan / zoom / touch-pinch handlers.
  const pointersRef = useRef<Map<number, Point>>(new Map())
  const dragStartRef = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null)
  const pinchStartRef = useRef<{ dist: number; scale: number; midX: number; midY: number; tx: number; ty: number } | null>(null)

  const fitScale = Math.min(stageSize.w / VB_W, stageSize.h / VB_H) || 1
  const stageOffX = (stageSize.w - VB_W * fitScale) / 2
  const stageOffY = (stageSize.h - VB_H * fitScale) / 2

  const worldToScreen = useCallback(
    (wx: number, wy: number): Point => ({
      x: stageOffX + (wx * view.scale + view.tx) * fitScale,
      y: stageOffY + (wy * view.scale + view.ty) * fitScale,
    }),
    [fitScale, stageOffX, stageOffY, view.scale, view.tx, view.ty],
  )

  const zoomAt = useCallback(
    (factor: number, screenX?: number, screenY?: number) => {
      setView((prev) => {
        const nextScale = Math.max(0.55, Math.min(2.8, prev.scale * factor))
        const sx = screenX ?? stageSize.w / 2
        const sy = screenY ?? stageSize.h / 2
        const wx = ((sx - stageOffX) / fitScale - prev.tx) / prev.scale
        const wy = ((sy - stageOffY) / fitScale - prev.ty) / prev.scale
        return {
          scale: nextScale,
          tx: (sx - stageOffX) / fitScale - wx * nextScale,
          ty: (sy - stageOffY) / fitScale - wy * nextScale,
        }
      })
    },
    [fitScale, stageOffX, stageOffY, stageSize.h, stageSize.w],
  )

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".mesh-inspector, .mesh-thought-card")) return
    e.preventDefault()
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return
    const factor = e.deltaY < 0 ? 1.12 : 0.89
    zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".mesh-inspector, .mesh-thought-card, .mesh-node")) return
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
      const wx = ((ps.midX - stageOffX) / fitScale - ps.tx) / ps.scale
      const wy = ((ps.midY - stageOffY) / fitScale - ps.ty) / ps.scale
      setView({
        scale: nextScale,
        tx: (ps.midX - stageOffX) / fitScale - wx * nextScale,
        ty: (ps.midY - stageOffY) / fitScale - wy * nextScale,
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

  // Focus dimming set when a node is selected or hovered.
  const focusId = selectedId ?? hoveredId
  const connectedSet = useMemo(() => {
    if (!focusId) return null
    const set = new Set<string>([focusId])
    for (const lk of graph.links) {
      if (lk.from === focusId) set.add(lk.to)
      if (lk.to === focusId) set.add(lk.from)
    }
    return set
  }, [focusId, graph.links])

  const edgeVisible = (lk: MeshLink): { dim: boolean; emph: boolean } => {
    const focusHit = !focusId || lk.from === focusId || lk.to === focusId
    let filterHit = true
    if (filter === "mcp") filterHit = lk.kind === "mcp" || lk.kind === "host" || lk.kind === "device" || lk.kind === "pwa"
    else if (filter === "mail") filterHit = lk.kind === "mail" || lk.kind === "worker"
    else if (filter === "think") filterHit = false
    return { dim: !focusHit || !filterHit, emph: Boolean(focusId && focusHit && filterHit) }
  }

  // Re-measure mounted streaming thought cards whenever text grows or stage resizes so collision avoidance stays exact.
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
  }, [thoughts, stageSize.w, stageSize.h, showThoughts, filter, selectedId])

  const isCompactStage = stageSize.w < 680

  const activeThoughtList = useMemo(() => {
    if (!showThoughts || filter === "mcp" || filter === "mail" || selectedId) return []
    return Object.values(thoughts)
      .filter((th) => graph.byId.has(th.nodeId))
      .sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)) || b.updatedAt - a.updatedAt)
      .slice(0, 3)
  }, [filter, graph.byId, selectedId, showThoughts, thoughts])

  // Compute obstacle-aware, collision-free screen placements for desktop floating thought cards.
  // On compact phone screens (<680px), cards dock into a dedicated auto-expanding tray below the SVG so the
  // topology stays 100% visible and tappable.
  const placedThoughts = useMemo(() => {
    if (isCompactStage || !activeThoughtList.length) return []
    const maxCardW = 264
    const obstacles: ThoughtObstacle[] = graph.nodes.map((n) => {
      const p = worldToScreen(n.x, n.y)
      const rx = (n.shape === "circle" ? n.r : (n.w ?? 168) / 2) * view.scale * fitScale + 8
      const ry = (n.shape === "circle" ? n.r : (n.h ?? 42) / 2) * view.scale * fitScale + 8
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

  const selectedNode = selectedId ? graph.byId.get(selectedId) ?? null : null
  const hoveredNode = !selectedId && hoveredId ? graph.byId.get(hoveredId) ?? null : null
  const selectedHistory = useMemo(
    () => (selectedId ? historyRef.current.get(selectedId) ?? [] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedId, historyVersion],
  )
  const selectedThoughts = selectedHistory.filter((h) => h.dir === "think").slice(0, 6)
  const selectedTraffic = selectedHistory.filter((h) => h.dir !== "think").slice(0, 12)
  const latestWire = wireRows[0]

  return (
    <div className="log-mesh" data-mesh-view>
      {/* Compact toolbar */}
      <div className="mesh-bar">
        <div className="mesh-bar-group">
          <span className="mesh-status" data-state={conn} data-mesh-conn={conn}>
            <span className="mesh-dot" />
            <span>{conn === "live" ? "Live" : conn === "connecting" ? "Connecting" : "Reconnecting"}</span>
          </span>
          <span className="mesh-clock">{clock}</span>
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
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? "Pause motion" : "Play motion"}
          >
            {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
            <span>{playing ? "Pause" : "Play"}</span>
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
        </div>
      </div>

      {/* Interactive SVG stage + HTML streaming thought overlay + inspector */}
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
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="Live Mesh intranet topology"
        >
          <g transform={`translate(${view.tx.toFixed(1)}, ${view.ty.toFixed(1)}) scale(${view.scale.toFixed(3)})`}>
            {/* Zones */}
            <g>
              <ellipse cx={392} cy={334} rx={272} ry={236} className="mesh-zone-fill" />
              <ellipse cx={392} cy={334} rx={280} ry={244} className="mesh-zone-membrane" />
              <text x={392} y={76} textAnchor="middle" className="mesh-zone-title">
                LOG INTRANET
              </text>

              <rect x={734} y={54} width={222} height={552} rx={12} className="mesh-zone-fill" />
              <text x={845} y={76} textAnchor="middle" className="mesh-zone-title">
                ACCOUNTS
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
              <text x={1082} y={76} textAnchor="middle" className="mesh-zone-title">
                DEVICES
              </text>
            </g>

            {/* Static topology links */}
            <g>
              {graph.links.map((lk) => {
                const a = graph.byId.get(lk.from)
                const b = graph.byId.get(lk.to)
                if (!a || !b) return null
                const state = edgeVisible(lk)
                return (
                  <path
                    key={lk.id}
                    d={quadPath(a, b, lk.bend)}
                    className="mesh-edge"
                    data-kind={lk.kind}
                    data-dim={state.dim}
                    data-emph={state.emph}
                  />
                )
              })}
            </g>

            {/* Animated ripples and moving packet trails (driven by rAF) */}
            <g ref={ripplesLayerRef} />
            <g ref={packetsLayerRef} />

            {/* Nodes */}
            <g>
              {graph.nodes.map((n) => {
                const dim = Boolean(connectedSet && !connectedSet.has(n.id))
                const selected = selectedId === n.id
                const w = n.w ?? 148
                const h = n.h ?? 42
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
                      setSelectedId((prev) => (prev === n.id ? null : n.id))
                    }}
                    onKeyDown={activateKey(() => setSelectedId((prev) => (prev === n.id ? null : n.id)))}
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
                    {n.shape === "circle" ? (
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
                        <text x={n.x} y={n.y - (n.cid ? 2 : 0)} textAnchor="middle" dominantBaseline="central" className="mesh-node-label">
                          {n.label}
                        </text>
                        {n.cid && (
                          <text x={n.x} y={n.y + 12} textAnchor="middle" dominantBaseline="central" className="mesh-node-badge">
                            #{n.cid}
                          </text>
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
                          rx={n.shape === "device" ? 8 : h / 2 + 4}
                          opacity={0}
                          className="mesh-node-halo"
                        />
                        <rect
                          x={n.x - w / 2}
                          y={n.y - h / 2}
                          width={w}
                          height={h}
                          rx={n.shape === "device" ? 6 : h / 2}
                          className="mesh-node-body"
                        />
                        <text x={n.x} y={n.sub ? n.y - 6 : n.y} textAnchor="middle" dominantBaseline="central" className="mesh-node-label">
                          {n.label}
                        </text>
                        {n.sub && (
                          <text x={n.x} y={n.y + 9} textAnchor="middle" dominantBaseline="central" className="mesh-node-sub">
                            {n.sub}
                          </text>
                        )}
                      </>
                    )}
                  </g>
                )
              })}
            </g>
          </g>
        </svg>

        {/* Auto-expanding HTML streaming thought cards + leader lines */}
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
                    {th.tool ? <span className="mesh-thought-tool">{th.tool}</span> : <span className="mesh-thought-tool">{th.t}</span>}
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
        {hoveredNode && hoverPos && (
          <div
            className="mesh-tooltip"
            style={{
              left: Math.min(Math.max(10, hoverPos.x + 14), Math.max(10, stageSize.w - 270)),
              top: Math.min(Math.max(10, hoverPos.y + 14), Math.max(10, stageSize.h - 110)),
            }}
          >
            <div className="mesh-tooltip-name">
              <span>{hoveredNode.label}</span>
              {hoveredNode.cid && <span className="mesh-tooltip-id">#{hoveredNode.cid}</span>}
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

        {/* Node Inspector drawer / mobile sheet */}
        {selectedNode && (
          <aside className="mesh-inspector" aria-label={`${selectedNode.label} inspector`} data-mesh-inspector>
            <div className="mesh-ins-head">
              <div className="min-w-0">
                <div className="mesh-ins-title">
                  {selectedNode.label}
                  {selectedNode.cid ? <span className="ml-1.5 font-mono text-xs text-muted-foreground">#{selectedNode.cid}</span> : null}
                </div>
                <div className="mesh-ins-sub">{selectedNode.role}</div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {selectedNode.cid && (
                  <button
                    type="button"
                    className="mesh-btn mesh-btn-outline"
                    onClick={() => openThreadId(selectedNode.cid!)}
                    title="Open thread"
                  >
                    <span>Open</span>
                    <ArrowUpRight className="size-3" />
                  </button>
                )}
                <button
                  type="button"
                  className="mesh-btn"
                  onClick={() => setSelectedId(null)}
                  aria-label="Close inspector"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>

            {(selectedNode.scopeRead || selectedNode.scopeSend || selectedNode.zone === "unconnected") && (
              <div className="mesh-ins-scopes">
                {selectedNode.scopeRead && <span className="mesh-pill" data-tone="accent">{selectedNode.scopeRead}</span>}
                {selectedNode.scopeSend && <span className="mesh-pill">{selectedNode.scopeSend}</span>}
                {selectedNode.zone === "unconnected" && <span className="mesh-pill">unconnected</span>}
              </div>
            )}

            <div className="mesh-ins-body">
              {selectedThoughts.length > 0 && (
                <div>
                  <div className="mesh-sec-label">Thinking stream ({selectedThoughts.length})</div>
                  <div className="flex flex-col gap-2">
                    {selectedThoughts.map((th) => (
                      <div key={th.id} className="mesh-card" data-kind="think">
                        <div className="mesh-card-meta">
                          <span className="mesh-card-tag" data-tone="accent">
                            {th.headline || "Thinking"}
                          </span>
                          <span>{th.tool ? `${th.tool}  ${th.t}` : th.t}</span>
                        </div>
                        {th.text}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="mesh-sec-label">Mesh traffic ({selectedTraffic.length})</div>
                {selectedTraffic.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    {selectedTraffic.map((m) => (
                      <div key={m.id} className="mesh-card" data-kind={m.kind}>
                        <div className="mesh-card-meta">
                          <span className="mesh-card-tag" data-tone={kindTone(m.kind)}>
                            {m.kind.toUpperCase()} {m.dir === "out" ? `→ ${labelFor(m.peer ?? "")}` : `← ${labelFor(m.peer ?? "")}`}
                          </span>
                          <span>{m.t}</span>
                        </div>
                        {m.text}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mesh-card text-muted-foreground">
                    {selectedNode.zone === "unconnected"
                      ? "Not connected to Log."
                      : "Quiet in the current stream window."}
                  </div>
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Compact mobile auto-expanding live thinking tray (keeps SVG 100% visible & tappable on 390px) */}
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

      {/* Expandable Live Wire Log footer */}
      <footer className="mesh-footer">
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
              "Select any thread, account, or device to inspect live scope and traffic"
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
