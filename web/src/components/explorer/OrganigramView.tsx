// Unified Live Organigram for the Topos face of Todos ⟲ Topos:
// - Outer Membrane (Mesh / VSM S4): Devices x Accounts across 4 honest boundary states (active r/w, read-only,
//   historical no-grant, unconnected) wired directly to GET /api/mesh/snapshot + GET /api/mesh/stream (SSE).
// - Interior Organigram: Main, Organs (with VSM roles & McCallum real counts from /api/explorer/sheaf), active
//   project Rooms, and zoomable local chart φ recursion.
// - Overlays (not redundant tabs): Live SSE traffic & auto-expanding streaming thought cards, Obligations
//   (todos/gates/canonical PRs lit up on owning organs + Obligations x Organs matrix), and Overlaps (memory/todo).
// - Layout: compiled from config by lib/organigram-layout. Drag an organ to reorder the ring, or the ring to resize it;
//   both preview live and save to `visual.organigram`.
import { ThreadLedger } from "@/components/explorer/ThreadLedger"
import type { ToposFocus } from "@/lib/modals"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react"
import { ChevronDown, ChevronUp, Maximize2, Minus, MoreHorizontal, Plus } from "lucide-react"
import { ActivePlacesStrip } from "@/components/ActivePlacesStrip"
import { openArtifact } from "@/components/ArtifactCard"
import { BrandMarkSvg } from "@/components/BrandMarks"
import {
  buildMeshGraph,
  withHeldNode,
  LOG_ENCLOSURE_ID,
  LOG_WEB_ID,
  quadControl,
  quadPath,
  quadPoint,
  type MeshEvent,
  type MeshLink,
  type MeshNode,
  type MeshPacketKind,
  type MeshSnapshot,
  type Point,
} from "@/components/explorer/mesh-layout"
import {
  OrganigramMatrix,
  OrganInspector,
  type InspectorHistoryItem,
} from "@/components/explorer/OrganigramPanels"
import { RoomLocalChart } from "@/components/explorer/RoomLocalChart"
import { formatTruncationNotice, useSheaf } from "@/components/explorer/sheaf-layout"
import { useTopos } from "@/components/explorer/topos-data"
import { threadTally } from "@/components/explorer/topos-ring"
import { EDGE_GRAMMAR } from "@/components/explorer/visual-grammar"
import { markerId, VisualGrammarDefs, VisualGrammarLegend } from "@/components/explorer/VisualGrammarSvg"
import type { Live, Todo } from "@/components/TodoModal"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { d } from "@/lib/declarative-drag"
import { TZ } from "@/lib/instance"
import { projectObligations, type ObligationTone, type OwnerObligations } from "@/lib/obligations"
import {
  folderClearance,
  MIN_FOLDER_CLEARANCE,
  ORGANIGRAM_BOUNDS,
  ORGANIGRAM_DEFAULTS,
  ORGANIGRAM_PROOF_BOX,
  RAILS_MIN_W,
  ringAt,
  ringGeometry,
  ringPoint,
  swapOrgans,
  type OrganigramConfig,
  type OrganigramStage,
} from "@/lib/organigram-layout"
import { useDeclarativeDrag } from "@/lib/use-declarative-drag"
import { saveOrganigram, useVisualIdentity } from "@/lib/visual"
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
/** A phone hides the rails, so it only explains the lines it draws. */
const COMPACT_LEGEND: ComponentProps<typeof VisualGrammarLegend>["items"] = ["request", "support", "handoff"]
const fmtCount = (n: number): string => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`)
/** A month of messages as bars standing on a node's lower edge. Height is the square root of the count. */
const volumePath = (days: readonly number[], busiest: number, w: number, h: number): string => {
  const inset = Math.min(h / 2, 12)
  const step = (w - 2 * inset) / days.length
  const tall = (h - 4) / Math.sqrt(busiest)
  return days
    .map((n, i) => (n ? `M${(inset - w / 2 + i * step).toFixed(1)} ${h / 2 - 1}v${(-Math.sqrt(n) * tall).toFixed(1)}h${Math.max(0.8, step - 0.6).toFixed(1)}V${h / 2 - 1}Z` : ""))
    .join("")
}

const fitLabel = (label: string, px: number): string => {
  const max = Math.max(4, Math.floor(px / 6.6))
  return label.length > max ? `${label.replace(/…$/, "").slice(0, max - 1).trimEnd()}…` : label
}
/** Mail lines thicken with the messages they carried in the window. */
const mailWidth = (count = 0): number => 1.25 + Math.min(3, Math.log2(1 + count) * 0.45)

type DragMeta = { kind: "organ"; id: string } | { kind: "ring" }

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
  onThreadsOpen,
  onOpenInFiles,
}: {
  todos: Todo[]
  todosLive: Record<string, Live>
  initialFocus?: ToposFocus
  initialSelectedId?: string | null
  roomId?: number | null
  onZoomRoom?: (roomId: number) => void
  onZoomTodosRoom?: (roomId: number) => void
  onExitRoom?: () => void
  onFlipToOwnerTodos: (ownerId: number, label: string) => void
  onThreadsOpen?: (open: boolean) => void
  onOpenInFiles?: (targetId?: number) => void
}) {
  const visual = useVisualIdentity()

  const { data: sheaf } = useSheaf(7, 0)
  const topos = useTopos()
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
  const threadsOpen = initialFocus === "threads"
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

  const playingRef = useRef(playing)
  playingRef.current = playing
  const speedRef = useRef(speed)
  speedRef.current = speed
  const filterRef = useRef(filter)
  filterRef.current = filter
  const hoveredThoughtRef = useRef(hoveredThoughtId)
  hoveredThoughtRef.current = hoveredThoughtId

  const windowOrgans = useMemo(() => readWindowOrgans(), [])
  const drag = useDeclarativeDrag<OrganigramConfig, DragMeta>()
  const morph = drag.session
  const config = morph?.frame.previewState ?? visual.organigram
  const stage = useMemo<OrganigramStage>(
    () => ({
      w: Math.max(ORGANIGRAM_PROOF_BOX.W[0], stageSize.w),
      h: Math.max(ORGANIGRAM_PROOF_BOX.H[0], stageSize.h),
      scale: visual.identity.scale,
      config,
    }),
    [config, stageSize.h, stageSize.w, visual.identity.scale],
  )
  const stageOptsRef = useRef(stage)
  stageOptsRef.current = stage
  const restGraph = useMemo(() => buildMeshGraph(snapshot, windowOrgans, sheaf, { stage, topos }), [sheaf, snapshot, stage, topos, windowOrgans])
  // The organ in hand follows the pointer; its lines follow it, and the rest of the ring previews the drop.
  const heldId = morph?.meta.kind === "organ" ? morph.meta.id : null
  const graph = heldId && morph ? withHeldNode(restGraph, heldId, morph.pointer) : restGraph
  const held = heldId ? graph.byId.get(heldId) : undefined
  const heldSlot = held?.organKey
    ? ringPoint(graph.geometry, graph.shape.organs, graph.organOrder.indexOf(held.organKey), "organ")
    : null
  const toposRef = useRef(topos)
  toposRef.current = topos
  const graphRef = useRef(graph)
  graphRef.current = graph

  const busiestDay = useMemo(() => Math.max(1, ...graph.nodes.flatMap((n) => n.volume?.days ?? [])), [graph.nodes])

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

  const isCompactStage = stageSize.w < RAILS_MIN_W
  const vb = { x: 0, y: 0, w: stage.w, h: stage.h }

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
      else if (threadsOpen) onThreadsOpen?.(false)
      else if (matrixOpen) setMatrixOpen(false)
      else if (selectedId) setSelectedId(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [matrixOpen, onExitRoom, onThreadsOpen, roomId, selectedId, threadsOpen])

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
      graphRef.current = buildMeshGraph(snap, windowOrgans, sheaf, { stage: stageOptsRef.current, topos: toposRef.current })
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
    if ((e.target as HTMLElement).closest(".mesh-inspector, .mesh-matrix")) return
    e.preventDefault()
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return
    zoomAt(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - rect.left, e.clientY - rect.top)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".mesh-inspector, .mesh-node, .mesh-ring-handle, .mesh-matrix")) return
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

  // Declarative dragging: each drag states the layouts it can reach, and the pointer picks or solves for one.
  const justDraggedRef = useRef(false)
  const toStage = useCallback(
    (client: Point): Point => {
      const rect = stageRef.current?.getBoundingClientRect()
      return {
        x: ((client.x - (rect?.left ?? 0) - stageOffX) / fitScale + vb.x - view.tx) / view.scale,
        y: ((client.y - (rect?.top ?? 0) - stageOffY) / fitScale + vb.y - view.ty) / view.scale,
      }
    },
    [fitScale, stageOffX, stageOffY, vb.x, vb.y, view.scale, view.tx, view.ty],
  )
  const commitLayout = (next: OrganigramConfig) => {
    justDraggedRef.current = true
    window.setTimeout(() => (justDraggedRef.current = false), 0)
    if (JSON.stringify(next) !== JSON.stringify(visual.organigram)) void saveOrganigram(next)
  }
  const startOrganDrag = (e: ReactPointerEvent, n: MeshNode) => {
    const from = graph.organOrder.indexOf(n.organKey ?? "")
    if (from < 0 || e.button !== 0) return
    drag.startDrag({
      event: e,
      meta: { kind: "organ", id: n.id },
      originAnchor: { x: n.x, y: n.y },
      toSpace: toStage,
      spec: d.closest<OrganigramConfig>(
        graph.organOrder.map((key, slot) => ({
          id: key,
          anchor: ringPoint(graph.geometry, graph.shape.organs, slot, "organ"),
          state: slot === from ? visual.organigram : { ...visual.organigram, order: swapOrgans(graph.organOrder, from, slot) },
        })),
        { stickyPx: 10, initialId: n.organKey },
      ),
      onCommit: commitLayout,
    })
  }
  const spread = config.spread ?? ORGANIGRAM_DEFAULTS.spread
  const startRingDrag = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    const spread = graph.geometry.ringX / graph.geometry.outerX
    const p = toStage({ x: e.clientX, y: e.clientY })
    const g = graph.geometry
    const angle = Math.atan2((p.y - g.cy) / g.ringY, (p.x - g.cx) / g.ringX)
    const at = (s: number) => ringAt(graph.shape, { ...stage, config: { ...visual.organigram, spread: s } }, angle)
    const evalExactAt = (s: number) => ringGeometry(graph.shape, { ...stage, config: { ...visual.organigram, spread: s } })
    drag.startDrag({
      event: e,
      meta: { kind: "ring" },
      originAnchor: at(spread).point,
      toSpace: toStage,
      spec: d.vary<OrganigramConfig, { spread: number }>({
        initial: { spread },
        bounds: { spread: ORGANIGRAM_BOUNDS.spread },
        step: { spread: 0.01 },
        anchor: (q) => at(q.spread).point,
        constraint: (q) => folderClearance(evalExactAt(q.spread), graph.shape.organs) >= MIN_FOLDER_CLEARANCE,
        grad: (q) => ({ spread: at(q.spread).perSpread }),
        toState: (q) => ({ ...visual.organigram, spread: Number(q.spread.toFixed(2)) }),
      }),
      onCommit: commitLayout,
    })
  }
  const nudgeSpread = (by: number) => {
    const [lo, hi] = ORGANIGRAM_BOUNDS.spread
    commitLayout({ ...visual.organigram, spread: Number(Math.min(hi, Math.max(lo, spread + by)).toFixed(2)) })
  }
  const nudgeOrgan = (n: MeshNode, by: 1 | -1) => {
    const len = graph.organOrder.length
    const from = graph.organOrder.indexOf(n.organKey ?? "")
    if (from >= 0) commitLayout({ ...visual.organigram, order: swapOrgans(graph.organOrder, from, (from + by + len) % len) })
  }
  const layoutChanged = Object.keys(visual.organigram).length > 0

  const focusId = heldId ?? selectedId ?? hoveredId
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

  const activeThoughtList = useMemo(() => {
    if (!showThoughts || filter === "mcp" || filter === "mail") return []
    return Object.values(thoughts)
      .filter((th) => graph.byId.has(th.nodeId))
      .sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)) || b.updatedAt - a.updatedAt)
      .slice(0, 3)
  }, [filter, graph.byId, showThoughts, thoughts])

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
    <div className="log-mesh" data-mesh-view data-organigram data-compact={isCompactStage || undefined}>
      {/* One row: what is live, what to look at, and everything else behind the menu */}
      <div className="mesh-bar">
        <span
          className="mesh-status"
          data-state={conn}
          data-mesh-conn={conn}
          title={conn === "live" ? "Updates arrive as they happen" : "Waiting for the live connection"}
        >
          <span className="mesh-dot" />
          <span>{conn === "live" ? "Live" : conn === "connecting" ? "Connecting" : "Reconnecting"}</span>
          <span className="mesh-clock">{clock}</span>
        </span>
        <div className="mesh-seg" role="group" aria-label="Show traffic">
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
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        {onThreadsOpen && (
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            data-active={threadsOpen}
            aria-pressed={threadsOpen}
            onClick={() => {
              setSelectedId(null)
              setMatrixOpen(false)
              onThreadsOpen(!threadsOpen)
            }}
            title="Every active thread: turns, spend, and who talks to whom"
            data-threads-toggle
          >
            Threads
          </button>
        )}
        <button
          type="button"
          className="mesh-btn mesh-btn-outline"
          data-active={matrixOpen}
          aria-pressed={matrixOpen}
          onClick={() => {
            setSelectedId(null)
            if (threadsOpen) onThreadsOpen?.(false)
            setMatrixOpen((v) => !v)
          }}
          title="Open todos by organ"
          data-matrix-toggle
        >
          Todos{obligations.rows.length > 0 ? ` ${obligations.rows.length}` : ""}
        </button>
        <div className="mesh-seg mesh-zoom" role="group" aria-label="Zoom">
          <button type="button" className="mesh-btn" onClick={() => zoomAt(0.84)} aria-label="Zoom out">
            <Minus className="size-3" />
          </button>
          <button
            type="button"
            className="mesh-btn"
            onClick={() => setView({ tx: 0, ty: 0, scale: 1 })}
            aria-label="Fit view"
            title="Fit view"
          >
            <Maximize2 className="size-3" />
          </button>
          <button type="button" className="mesh-btn" onClick={() => zoomAt(1.18)} aria-label="Zoom in">
            <Plus className="size-3" />
          </button>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="mesh-btn mesh-btn-outline" aria-label="Organigram options" data-organigram-menu>
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuCheckboxItem checked={showThoughts} onCheckedChange={setShowThoughts}>
              Thoughts
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={showObligations} onCheckedChange={setShowObligations}>
              Todo counts
            </DropdownMenuCheckboxItem>
            {graph.overlaps.length > 0 && (
              <DropdownMenuCheckboxItem checked={showOverlaps} onCheckedChange={setShowOverlaps}>
                Shared memory and todos
              </DropdownMenuCheckboxItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={playing} onCheckedChange={setPlaying}>
              Motion
            </DropdownMenuCheckboxItem>
            <DropdownMenuRadioGroup value={String(speed)} onValueChange={(v) => setSpeed(Number(v) as Speed)}>
              {SPEEDS.map((v) => (
                <DropdownMenuRadioItem key={v} value={String(v)} disabled={!playing}>
                  {v}× speed
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!layoutChanged}
              onSelect={() => void saveOrganigram({}, "Organigram layout reset")}
            >
              Reset layout
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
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
      {graph.principals.length > 1 && (
        <div
          className="flex flex-wrap items-center gap-3 border-b border-border/60 bg-background/80 px-2.5 py-1.5 text-meta"
          aria-label="Human principal activity"
          data-principal-strip="horizontal"
        >
          <span className="font-mono text-meta uppercase tracking-wider text-muted-foreground">Principals</span>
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
              <span className="font-mono text-meta text-muted-foreground">{pb.principal.observedCount}</span>
            </span>
          ))}
        </div>
      )}

      {/* Interactive SVG Organigram stage */}
      <div
        ref={stageRef}
        className="mesh-stage"
        data-dragging={dragging}
        data-morphing={morph ? "true" : undefined}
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
              <ellipse
                cx={graph.geometry.cx}
                cy={graph.geometry.cy}
                rx={graph.geometry.ringX}
                ry={graph.geometry.ringY}
                className="mesh-ring-handle"
                data-ring-handle
                role="slider"
                tabIndex={0}
                aria-label="Ring size"
                aria-valuemin={ORGANIGRAM_BOUNDS.spread[0]}
                aria-valuemax={ORGANIGRAM_BOUNDS.spread[1]}
                aria-valuenow={spread}
                onPointerDown={startRingDrag}
                onKeyDown={(e) => {
                  const by = e.key === "ArrowUp" || e.key === "ArrowRight" ? 0.02 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -0.02 : 0
                  if (!by) return
                  e.preventDefault()
                  nudgeSpread(by)
                }}
              >
                <title>Drag to resize the ring</title>
              </ellipse>
              <ellipse
                cx={graph.geometry.cx}
                cy={graph.geometry.cy}
                rx={graph.geometry.ringX}
                ry={graph.geometry.ringY}
                className="mesh-ring"
              />
              {heldSlot && <circle cx={heldSlot.x} cy={heldSlot.y} r={graph.geometry.organR + 4} className="mesh-slot" />}

              {isCompactStage && (
                <rect
                  x={graph.geometry.appX - graph.geometry.appHW - 3}
                  y={6}
                  width={graph.geometry.appHW * 2 + 6}
                  height={stage.h - 12}
                  rx={10}
                  className="mesh-zone-fill"
                />
              )}
              {(
                [
                  ["Accounts", graph.geometry.appX, graph.geometry.appHW, graph.geometry.appTop, graph.geometry.appHH],
                  ["Devices", graph.geometry.devX, graph.geometry.devHW, graph.geometry.devTop, graph.geometry.devHH],
                ] as const
              ).map(([title, x, hw, top, hh]) => (
                <g key={title}>
                  {!isCompactStage && <rect x={x - hw - 10} y={14} width={hw * 2 + 20} height={stage.h - 28} rx={12} className="mesh-zone-fill" />}
                  <text x={x} y={isCompactStage ? top - hh - 9 : 34} textAnchor="middle" className="mesh-zone-title">
                    {title}
                  </text>
                </g>
              ))}
              {graph.accountsSplitY !== null && (
                <text x={graph.geometry.appX} y={graph.accountsSplitY} textAnchor="middle" className="mesh-rail-sub">
                  Not connected
                </text>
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
                  // One column holds both ends on a phone, so this line would run behind the names; choosing either end shows it.
                  if (isCompactStage && a.external && b.external && a.zone !== "enclosure" && b.zone !== "enclosure" && focusId !== a.id && focusId !== b.id) return null
                  const state = edgeVisible(lk)
                  const mId = markerId("org-vg", lk.flowKind)
                  const grammar = EDGE_GRAMMAR[lk.flowKind]
                  const expandFinite =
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
                        style={lk.kind === "mail" ? ({ "--edge-w": mailWidth(lk.edgeCount) } as CSSProperties) : undefined}
                        data-live={morph && (morph.meta.kind === "ring" || lk.from === heldId || lk.to === heldId) ? "true" : undefined}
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
                            x={mid.x - 36}
                            y={mid.y - 8}
                            width={72}
                            height={18}
                            rx={8}
                            fill="var(--mesh-surface)"
                            stroke="var(--mesh-scope)"
                            strokeWidth={1}
                          />
                          <text
                            x={mid.x}
                            y={mid.y + 3}
                            textAnchor="middle"
                            className="mesh-node-badge"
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
              {focusId &&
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
                const dim = Boolean(connectedSet && !connectedSet.has(n.id))
                const selected = selectedId === n.id
                const w = n.w ?? 168
                const h = n.h ?? 42
                const roomy = n.r >= 28
                const sub = n.volume && n.volume.total > 0 ? `${fmtCount(n.volume.total)} sent` : n.sub
                const showSub = Boolean(sub) && h >= 32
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
                    data-volume={n.volume?.total ? "" : undefined}
                    data-draggable={n.organKey ? "true" : undefined}
                    data-live={morph && (morph.meta.kind === "ring" || n.id === heldId) ? "true" : undefined}
                    style={{ transform: `translate(${n.x.toFixed(1)}px, ${n.y.toFixed(1)}px)` }}
                    tabIndex={0}
                    role="button"
                    aria-label={`${n.label} ${n.role}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (justDraggedRef.current) return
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
                    onPointerDown={n.organKey ? (e) => startOrganDrag(e, n) : undefined}
                    onKeyDown={(e) => {
                      if (n.organKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                        e.preventDefault()
                        nudgeOrgan(n, e.key === "ArrowLeft" ? 1 : -1)
                        return
                      }
                      activateKey(() => {
                        setMatrixOpen(false)
                        setSelectedId((prev) => (prev === n.id ? null : n.id))
                      })(e)
                    }}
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
                          cx={0}
                          cy={0}
                          r={n.r + 5}
                          opacity={0}
                          className="mesh-node-halo"
                        />
                        <circle cx={0} cy={0} r={n.r + 3.5} className="mesh-node-ring" />
                        <circle cx={0} cy={0} r={n.r} className="mesh-node-body" />
                        {n.brand && <BrandMarkSvg name={n.brand} x={-8} y={-8} size={16} />}
                        <text
                          x={0}
                          y={n.r + 11}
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
                          cx={0}
                          cy={0}
                          r={n.r + 6}
                          opacity={0}
                          className="mesh-node-halo"
                        />
                        {n.zone === "hub" && <circle cx={0} cy={0} r={n.r + 4.5} className="mesh-node-ring" />}
                        <circle cx={0} cy={0} r={n.r} className="mesh-node-body" />
                        {n.brand && roomy && (
                          <BrandMarkSvg
                            name={n.brand}
                            x={-9}
                            y={-n.r + 5}
                            size={18}
                            color={n.brand === "rex" ? "var(--mesh-ink)" : undefined}
                          />
                        )}
                        <text
                          x={0}
                          y={n.brand && roomy ? 4 : roomy && n.cid ? -4 : 0}
                          textAnchor="middle"
                          dominantBaseline="central"
                          className="mesh-node-label"
                        >
                          {n.label}
                        </text>
                        {n.cid && roomy && (
                          <text x={0} y={n.brand ? 18 : 11} textAnchor="middle" dominantBaseline="central" className="mesh-node-badge">
                            {n.metrics && n.metrics.turns > 0 ? `${fmtCount(n.metrics.turns)} turns` : `#${n.cid}`}
                          </text>
                        )}
                        {!n.cid && n.sub && roomy && (
                          <text x={0} y={16} textAnchor="middle" dominantBaseline="central" className="mesh-node-badge">
                            {n.sub}
                          </text>
                        )}
                        {bucket && bucket.openCount > 0 && (
                          <g className="mesh-ob-pip" data-tone={bucket.tone} transform={`translate(${n.r * 0.72}, ${-n.r * 0.72})`}>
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
                          x={-w / 2 - 4}
                          y={-h / 2 - 4}
                          width={w + 8}
                          height={h + 8}
                          rx={n.shape === "device" || n.shape === "room" ? 8 : h / 2 + 4}
                          opacity={0}
                          className="mesh-node-halo"
                        />
                        <rect
                          x={-w / 2}
                          y={-h / 2}
                          width={w}
                          height={h}
                          rx={n.shape === "device" || n.shape === "room" ? 6 : h / 2}
                          className="mesh-node-body"
                          style={n.configError ? { stroke: "var(--mesh-alert)", strokeWidth: 2 } : undefined}
                        />
                        {n.volume && n.volume.total > 0 && (
                          <path className="mesh-spark" d={volumePath(n.volume.days, busiestDay, w, h)}>
                            <title>{`${fmtCount(n.volume.total)} messages in all. Bars: each of the last 30 days, one scale for every device and account.`}</title>
                          </path>
                        )}
                        {n.brand && !isCompactStage && (
                          <BrandMarkSvg
                            name={n.brand}
                            x={-w / 2 + 8}
                            y={-8}
                            size={16}
                            color="var(--mesh-ink)"
                          />
                        )}
                        {n.secondaryBrand && !isCompactStage && (
                          <BrandMarkSvg
                            name={n.secondaryBrand}
                            x={w / 2 - 22}
                            y={-7}
                            size={14}
                            mono
                            color="var(--mesh-ink)"
                          />
                        )}
                        <text
                          x={n.brand && !n.secondaryBrand && !isCompactStage ? 9 : 0}
                          y={showSub ? -6 : 0}
                          textAnchor="middle"
                          dominantBaseline="central"
                          className="mesh-node-label"
                        >
                          {fitLabel(n.label, w - (isCompactStage ? 6 : n.brand ? 40 : 12))}
                        </text>
                        {showSub && sub && (
                          <text
                            x={n.brand && !n.secondaryBrand ? 9 : 0}
                            y={9}
                            textAnchor="middle"
                            dominantBaseline="central"
                            className="mesh-node-sub"
                          >
                            {fitLabel(sub, w - (n.brand ? 30 : 8))}
                          </text>
                        )}
                        {bucket && bucket.openCount > 0 && (
                          <g className="mesh-ob-pip" data-tone={bucket.tone} transform={`translate(${w / 2 - 4}, ${-h / 2 + 2})`}>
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

        {/* Hover tooltip */}
        {hoveredNode && hoverPos && !morph && !isCompactStage && (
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
            {hoveredNode.volume && (
              <div className="mesh-tooltip-role">
                {hoveredNode.volume.total.toLocaleString("en-US")} messages sent, {hoveredNode.volume.days.reduce((a, b) => a + b, 0).toLocaleString("en-US")} in the last 30 days
              </div>
            )}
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
        {threadsOpen && !selectedNode && (
          <ThreadLedger
            onSelect={(id) => {
              const node = graph.nodes.find((n) => n.cid === id)
              if (!node) return false
              onThreadsOpen?.(false)
              setSelectedId(node.id)
              return true
            }}
            onClose={() => onThreadsOpen?.(false)}
          />
        )}
        {matrixOpen && !threadsOpen && !selectedNode && (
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

      {/* Who is thinking, beside the map and never over it */}
      {showThoughts && filter !== "mcp" && filter !== "mail" && (
        <div className="mesh-dock" data-mesh-thoughts>
          {activeThoughtList.length === 0 && <span className="mesh-dock-empty">No thread is thinking right now.</span>}
          {activeThoughtList.map((th) => {
            const age = nowTick - th.updatedAt
            const fading = hoveredThoughtId !== th.nodeId && age > THOUGHT_TTL_MS - THOUGHT_FADE_MS
            return (
              <button
                key={th.nodeId}
                type="button"
                className="mesh-thought-card"
                data-thought-node={th.nodeId}
                style={fading ? { opacity: Math.max(0.15, (THOUGHT_TTL_MS - age) / THOUGHT_FADE_MS) } : undefined}
                onMouseEnter={() => {
                  setHoveredThoughtId(th.nodeId)
                  setHoveredId(th.nodeId)
                }}
                onMouseLeave={() => {
                  setHoveredThoughtId((prev) => (prev === th.nodeId ? null : prev))
                  setHoveredId((prev) => (prev === th.nodeId ? null : prev))
                }}
                onClick={() => setSelectedId(th.nodeId)}
              >
                <div className="mesh-thought-head">
                  <span className="mesh-thought-node">{graph.byId.get(th.nodeId)?.label}</span>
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
        <div className="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1 border-b border-border/50 px-3.5 py-1.5">
          <VisualGrammarLegend items={isCompactStage ? COMPACT_LEGEND : undefined} />
          {roomId == null && topos && (
            <span className="text-meta text-muted-foreground" data-topos-tally>{threadTally(topos.threads)}</span>
          )}
          {roomId == null && globalTruncationNotice && (
            <span
              data-truncation-badge
              className="text-meta text-muted-foreground"
              title="The seven-day view is limited. Open a folder to see its full activity."
            >
              {globalTruncationNotice}
            </span>
          )}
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
              "Select anything on the map to see what it can reach and what it did"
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
              <div className="px-4 py-3 text-xs text-muted-foreground">Nothing has happened yet.</div>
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
                  <span className="truncate font-mono text-meta">{row.route}</span>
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
