// 4D Timewire history view inside Topos (#topos/timewire).
// Renders Log's full history as a braided fiber-optic cable on live data from GET /api/explorer/timewire:
// Main chat is the core fiber, top-level rooms are outer wire bundles, threads are phyllotaxis fibers,
// AI worker jobs form the gold shield, shell jobs a faint grey braid outside it, and cross-talk arcs bridge active fibers on the cut face.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { Dna, Info, Orbit, Pause, Play, RefreshCw, RotateCcw, Shield, ShieldOff } from "lucide-react"
import { openArtifact } from "@/components/ArtifactCard"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  drawTimewireCanvas,
  type BondHitPoint,
  type DayLinkEntry,
  type HitPoint,
  type SourceHitPoint,
} from "@/components/explorer/timewire-canvas"
import { useTimewireData } from "@/components/explorer/timewire-data"
import { TimewireDrilldown } from "@/components/explorer/TimewireDrilldown"
import {
  buildBondsByDay,
  buildCableGeometry,
  buildSourceWires,
  computeStrandAnalysis,
  formatIsoDay,
  formatMomentLabel,
  groupHueRgb,
  rawCountAt,
  sharesOf,
  SHELL_SHIELD_COLOR_DARK,
  SHELL_SHIELD_COLOR_LIGHT,
  SHIELD_COLOR_DARK,
  SHIELD_COLOR_LIGHT,
  shieldJobsAt,
  shieldJobsSummary,
  type DayBond,
  type PlacedFiber,
  type SourceWire,
  type TimewireLink,
} from "@/components/explorer/timewire-model"
import { useTopos } from "@/components/explorer/topos-data"
import { threadTally } from "@/components/explorer/topos-ring"
import { MAIN } from "@/lib/instance"
import { closeAll } from "@/lib/modals"
import { cn } from "@/lib/utils"
import { useVisualIdentity } from "@/lib/visual"
import "@/components/explorer/mesh-styles.css"

export type SharedTimeFocus = {
  dayIso?: string | null
  threadId?: number | null
}

type SlicePreset = "whole" | "14" | "3"

const SIDE_VIEW = { yaw: 48, pitch: 16 }
/** Straight down the cable from its cut end, where the face reads as the Organigram. */
const FROM_ABOVE = { yaw: 90, pitch: 0 }
const CAMERA_MS = 700

const STATUS_TEXT = { active: "connected, nothing sent yet", host: "serves the models", unconnected: "not connected", past: "no longer connected" } as const

const openThreadOrMain = (id: number, root = MAIN) => {
  if (id === root || id === MAIN) closeAll()
  else openArtifact(id)
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false
  return (
    document.documentElement.hasAttribute("data-reduce-motion") ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

export function TimewireView({
  sharedFocus,
  onFocusChange,
}: {
  sharedFocus?: SharedTimeFocus
  onFocusChange?: (patch: Partial<SharedTimeFocus>) => void
} = {}) {
  const [nonce, setNonce] = useState(0)
  const { data, loading, error } = useTimewireData(nonce)

  const reducedMotion = useMemo(() => prefersReducedMotion(), [])
  const D = Math.max(1, data?.days.length ?? 1)
  const maxDay = Math.max(0, D - 1)

  const topos = useTopos()
  const order = useVisualIdentity().organigram.order
  const geom = useMemo(() => (data && topos ? buildCableGeometry(data, topos, order) : null), [data, topos, order])
  const wires = useMemo(() => (data && topos ? buildSourceWires(data, topos) : []), [data, topos])
  const moments = useMemo(() => data?.moments ?? [], [data])

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const cutRef = useRef<number>(reducedMotion ? maxDay + 0.9 : 0)
  const playRef = useRef<boolean>(!reducedMotion)
  const yawRef = useRef<number>(SIDE_VIEW.yaw)
  const pitchRef = useRef<number>(SIDE_VIEW.pitch)
  const layRef = useRef<number>(0.6)
  const shieldRef = useRef<boolean>(true)
  const bondsRef = useRef<boolean>(true)
  const helixRef = useRef<boolean>(false)
  const winRef = useRef<number>(D)
  const winTargetRef = useRef<number>(D)
  const hoveredRef = useRef<PlacedFiber | null>(null)
  const pinnedRef = useRef<PlacedFiber | null>(null)
  const partnerRef = useRef<PlacedFiber | null>(null)
  const wireRef = useRef<string | null>(null)
  const hoveredWireRef = useRef<string | null>(null)
  const wireHitsRef = useRef<SourceHitPoint[]>([])
  const isolatedGroupRef = useRef<number | null>(null)
  const hitPointsRef = useRef<HitPoint[]>([])
  const bondHitsRef = useRef<BondHitPoint[]>([])
  const initializedRef = useRef<boolean>(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    yaw0: number
    pitch0: number
    moved: boolean
  } | null>(null)

  const [playing, setPlaying] = useState<boolean>(!reducedMotion)
  const [cutDay, setCutDay] = useState<number>(reducedMotion ? maxDay : 0)
  const [layPct, setLayPct] = useState<number>(60)
  const [yawDeg, setYawDeg] = useState<number>(SIDE_VIEW.yaw)
  const [pitchDeg, setPitchDeg] = useState<number>(SIDE_VIEW.pitch)
  const [shieldOn, setShieldOn] = useState<boolean>(true)
  const [bondsOn, setBondsOn] = useState<boolean>(true)
  const [helixMode, setHelixMode] = useState<boolean>(false)
  const [slice, setSlice] = useState<SlicePreset>("whole")
  const [hoveredFiber, setHoveredFiber] = useState<PlacedFiber | null>(null)
  const [hoveredBond, setHoveredBond] = useState<DayBond | null>(null)
  const [pinnedFiber, setPinnedFiber] = useState<PlacedFiber | null>(null)
  const [partnerFiber, setPartnerFiber] = useState<PlacedFiber | null>(null)
  const [chosenWire, setChosenWire] = useState<string | null>(null)
  const [hoveredWire, setHoveredWire] = useState<string | null>(null)
  const [above, setAbove] = useState<boolean>(false)
  const [isolatedGroup, setIsolatedGroup] = useState<number | null>(null)
  const [themeTick, setThemeTick] = useState<number>(0)

  // A refresh rebuilds the geometry; what was chosen stays chosen on the new one.
  useEffect(() => {
    if (!geom) return
    const again = (f: PlacedFiber | null) => (f ? (geom.fiberById.get(f.thread.id) ?? null) : null)
    pinnedRef.current = again(pinnedRef.current)
    partnerRef.current = again(partnerRef.current)
    hoveredRef.current = again(hoveredRef.current)
    setPinnedFiber(pinnedRef.current)
    setPartnerFiber(partnerRef.current)
    setHoveredFiber(hoveredRef.current)
  }, [geom])

  useEffect(() => {
    if (!data || !geom) return
    const nextD = Math.max(1, data.days.length)
    const nextMax = Math.max(0, nextD - 1)
    if (!initializedRef.current) {
      initializedRef.current = true
      winRef.current = nextD
      winTargetRef.current = nextD
      const sharedIdx = sharedFocus?.dayIso ? data.days.indexOf(sharedFocus.dayIso) : -1
      if (sharedIdx >= 0) {
        cutRef.current = sharedIdx + 0.9
        playRef.current = false
        setPlaying(false)
        setCutDay(sharedIdx)
      } else if (reducedMotion || nextD <= 1) {
        cutRef.current = nextMax + 0.9
        playRef.current = false
        setPlaying(false)
        setCutDay(nextMax)
      } else {
        cutRef.current = 0
        playRef.current = true
        setPlaying(true)
        setCutDay(0)
      }
      if (sharedFocus?.threadId != null && geom) {
        const match = geom.fiberById.get(sharedFocus.threadId)
        if (match) {
          pinnedRef.current = match
          setPinnedFiber(match)
        }
      }
    } else {
      if (slice === "whole") {
        winRef.current = nextD
        winTargetRef.current = nextD
      }
      if (cutRef.current > nextMax + 0.9) {
        cutRef.current = nextMax + 0.9
        setCutDay(nextMax)
      }
    }
  }, [data, geom, reducedMotion, slice, sharedFocus])

  useEffect(() => {
    if (typeof document === "undefined") return
    const bump = () => setThemeTick((n) => n + 1)
    const obs = new MutationObserver(bump)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-scheme"] })
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    mq.addEventListener?.("change", bump)
    return () => {
      obs.disconnect()
      mq.removeEventListener?.("change", bump)
    }
  }, [])

  const linksByDay = useMemo(() => {
    const map = new Map<number, DayLinkEntry[]>()
    if (!data || !geom) return map
    for (const l of data.links as TimewireLink[]) {
      if (l.fromKind !== "thread" || typeof l.from !== "number") continue
      if (!geom.fiberById.has(l.from) || !geom.fiberById.has(l.to)) continue
      let arr = map.get(l.day)
      if (!arr) {
        arr = []
        map.set(l.day, arr)
      }
      arr.push({ from: l.from, to: l.to, count: l.count })
    }
    return map
  }, [data, geom])

  const bondsByDay = useMemo(() => {
    if (!data || !geom) return new Map<number, DayBond[]>()
    return buildBondsByDay(data.links as TimewireLink[], geom.fiberById)
  }, [data, geom])

  const strandAnalysis = useMemo(() => {
    if (!data || !geom || !pinnedFiber) return null
    return computeStrandAnalysis(
      pinnedFiber.thread.id,
      geom,
      data.links as TimewireLink[],
      data.days.length,
      partnerFiber?.thread.id ?? null,
    )
  }, [data, geom, pinnedFiber, partnerFiber])

  const hoverPartnerIds = useMemo(() => {
    if (!data || !geom) return null
    const focus = pinnedFiber ?? hoveredFiber
    if (!focus) return null
    if (strandAnalysis && focus.thread.id === strandAnalysis.fiber.thread.id) return strandAnalysis.partnerIds
    const set = new Set<number>()
    for (const l of data.links as TimewireLink[]) {
      if (l.fromKind !== "thread" || typeof l.from !== "number" || l.from === l.to) continue
      if (l.from === focus.thread.id && geom.fiberById.has(l.to)) set.add(l.to)
      else if (l.to === focus.thread.id && geom.fiberById.has(l.from)) set.add(l.from)
    }
    return set
  }, [data, geom, pinnedFiber, hoveredFiber, strandAnalysis])

  const hoverPartnerIdsRef = useRef<Set<number> | null>(null)
  hoverPartnerIdsRef.current = hoverPartnerIds

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !data || !geom) return
    const result = drawTimewireCanvas({
      canvas,
      data,
      geom,
      linksByDay,
      bondsByDay,
      wires,
      wire: wires.find((w) => w.source.key === (hoveredWireRef.current ?? wireRef.current)) ?? null,
      cutT: cutRef.current,
      win: winRef.current,
      yawDeg: yawRef.current,
      pitchDeg: pitchRef.current,
      lay: layRef.current,
      shield: shieldRef.current,
      bonds: bondsRef.current,
      helixMode: helixRef.current,
      hovered: hoveredRef.current,
      selected: pinnedRef.current,
      partner: partnerRef.current,
      partnerIds: hoverPartnerIdsRef.current,
      isolatedGroup: isolatedGroupRef.current,
    })
    hitPointsRef.current = result.fibers
    bondHitsRef.current = result.bonds
    wireHitsRef.current = result.sources
  }, [data, geom, linksByDay, bondsByDay, wires])

  useEffect(() => {
    drawFrame()
  }, [drawFrame, themeTick, pinnedFiber, partnerFiber, helixMode, bondsOn, hoverPartnerIds])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ro = new ResizeObserver(() => drawFrame())
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [drawFrame])

  useEffect(() => {
    if (!playing || !data || !geom) return
    const totalDays = Math.max(1, data.days.length)
    const endT = Math.max(0.9, totalDays - 0.1)
    let rafId = 0
    let last = performance.now()
    const tick = (now: number) => {
      if (!playRef.current) return
      const dt = Math.max(0, Math.min(60, now - last))
      last = now
      const nextT = Math.min(endT, cutRef.current + dt * 0.0042)
      cutRef.current = nextT
      const nextDay = Math.min(totalDays - 1, Math.floor(nextT))
      setCutDay((prev) => (prev === nextDay ? prev : nextDay))
      drawFrame()
      if (nextT >= endT) {
        playRef.current = false
        setPlaying(false)
      } else {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [playing, data, geom, drawFrame])

  const easeWinRafRef = useRef<number | null>(null)
  const animateSliceTo = useCallback(
    (targetDays: number) => {
      winTargetRef.current = targetDays
      if (reducedMotion) {
        winRef.current = targetDays
        drawFrame()
        return
      }
      if (easeWinRafRef.current != null) cancelAnimationFrame(easeWinRafRef.current)
      const stepEase = () => {
        winRef.current += (winTargetRef.current - winRef.current) * 0.2
        if (Math.abs(winTargetRef.current - winRef.current) < 0.25) {
          winRef.current = winTargetRef.current
          easeWinRafRef.current = null
          drawFrame()
          return
        }
        drawFrame()
        easeWinRafRef.current = requestAnimationFrame(stepEase)
      }
      easeWinRafRef.current = requestAnimationFrame(stepEase)
    },
    [drawFrame, reducedMotion],
  )

  useEffect(() => {
    return () => {
      if (easeWinRafRef.current != null) cancelAnimationFrame(easeWinRafRef.current)
    }
  }, [])

  const sideView = useRef(SIDE_VIEW)
  const cameraRun = useRef<{ raf: number; land: number } | null>(null)
  const stopCamera = () => {
    if (!cameraRun.current) return
    cancelAnimationFrame(cameraRun.current.raf)
    window.clearTimeout(cameraRun.current.land)
    cameraRun.current = null
  }
  useEffect(() => stopCamera, [])
  const turnCamera = (to: { yaw: number; pitch: number }) => {
    stopCamera()
    const from = { yaw: yawRef.current, pitch: pitchRef.current }
    const turn = ((to.yaw - from.yaw + 540) % 360) - 180
    const put = (u: number) => {
      yawRef.current = u >= 1 ? to.yaw : (from.yaw + turn * u + 360) % 360
      pitchRef.current = from.pitch + (to.pitch - from.pitch) * u
      drawFrame()
    }
    const land = () => {
      stopCamera()
      put(1)
      setYawDeg(Math.round(to.yaw))
      setPitchDeg(Math.round(to.pitch))
    }
    if (reducedMotion) return land()
    const t0 = performance.now()
    const step = (now: number) => {
      const u = Math.max(0, (now - t0) / CAMERA_MS)
      if (u >= 1) return land()
      put(u * u * (3 - 2 * u))
      cameraRun.current!.raf = requestAnimationFrame(step)
    }
    // A page in the background gets no frames; the camera must still arrive.
    cameraRun.current = { raf: requestAnimationFrame(step), land: window.setTimeout(land, CAMERA_MS + 200) }
  }
  const lookFromAbove = (on: boolean) => {
    if (on) sideView.current = { yaw: yawRef.current, pitch: pitchRef.current }
    setAbove(on)
    turnCamera(on ? FROM_ABOVE : sideView.current)
  }

  const pickWire = (clientX: number, clientY: number): SourceWire | null => {
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return null
    let best: SourceHitPoint | null = null
    for (const pt of wireHitsRef.current) {
      const near = Math.abs(pt.x - (clientX - rect.left)) < pt.radius && Math.abs(pt.y - (clientY - rect.top)) < Math.min(pt.radius, 12)
      if (near && (!best || pt.z > best.z)) best = pt
    }
    return best?.wire ?? null
  }
  const chooseWire = (key: string | null) => {
    wireRef.current = key
    setChosenWire(key)
    if (key) selectStrandForAnalysis(null, null, false)
    else if (!playRef.current) drawFrame()
  }

  const pickHit = (clientX: number, clientY: number): PlacedFiber | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    let bestZ = -Infinity
    let best: PlacedFiber | null = null
    for (const pt of hitPointsRef.current) {
      if (pt.z > bestZ && Math.hypot(pt.x - mx, pt.y - my) < pt.radius) {
        bestZ = pt.z
        best = pt.fiber
      }
    }
    return best
  }

  const pickBondHit = (clientX: number, clientY: number): DayBond | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    let bestZ = -Infinity
    let best: DayBond | null = null
    for (const pt of bondHitsRef.current) {
      if (pt.z > bestZ && Math.hypot(pt.x - mx, pt.y - my) < pt.radius) {
        bestZ = pt.z
        best = pt.bond
      }
    }
    return best
  }

  const selectStrandForAnalysis = useCallback(
    (fiber: PlacedFiber | null, partner: PlacedFiber | null = null, nextHelix = false) => {
      if (fiber) {
        wireRef.current = null
        setChosenWire(null)
      }
      pinnedRef.current = fiber
      partnerRef.current = partner
      helixRef.current = !!(fiber && partner && nextHelix)
      setPinnedFiber(fiber)
      setPartnerFiber(partner)
      setHelixMode(helixRef.current)
      onFocusChange?.({
        threadId: fiber?.thread.id ?? null,
        dayIso: data?.days[Math.min(maxDay, Math.floor(cutRef.current))] ?? null,
      })
      if (!playRef.current) drawFrame()
    },
    [data, maxDay, onFocusChange, drawFrame],
  )

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    stopCamera()
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      yaw0: yawRef.current,
      pitch0: pitchRef.current,
      moved: false,
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    if (drag && drag.pointerId === e.pointerId) {
      const dx = e.clientX - drag.startX
      const dy = e.clientY - drag.startY
      if (Math.hypot(dx, dy) >= 5) drag.moved = true
      if (drag.moved) {
        setAbove(false)
        const nextYaw = (drag.yaw0 - dx * 0.4 + 720) % 360
        const nextPitch = Math.max(-70, Math.min(70, drag.pitch0 + dy * 0.3))
        yawRef.current = nextYaw
        pitchRef.current = nextPitch
        setYawDeg(Math.round(nextYaw))
        setPitchDeg(Math.round(nextPitch))
        if (!playRef.current) drawFrame()
      }
      return
    }
    const onWire = pickWire(e.clientX, e.clientY)?.source.key ?? null
    if (onWire !== hoveredWireRef.current) {
      hoveredWireRef.current = onWire
      setHoveredWire(onWire)
      if (!playRef.current) drawFrame()
    }
    const hit = onWire ? null : pickHit(e.clientX, e.clientY)
    if (hit !== hoveredRef.current) {
      hoveredRef.current = hit
      setHoveredFiber(hit)
      if (!playRef.current) drawFrame()
    }
    const bHit = hit || onWire ? null : pickBondHit(e.clientX, e.clientY)
    setHoveredBond((prev) =>
      prev && bHit && prev.a === bHit.a && prev.b === bHit.b && prev.day === bHit.day ? prev : bHit,
    )
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    dragRef.current = null
    if (!drag.moved) {
      const onWire = pickWire(e.clientX, e.clientY)
      if (onWire) return chooseWire(wireRef.current === onWire.source.key ? null : onWire.source.key)
      const hit = pickHit(e.clientX, e.clientY)
      if (hit) {
        // Click drills down on analysis in place — never transports away to artifacts.
        const cur = pinnedRef.current
        const curPartner = partnerRef.current
        if (!cur) {
          selectStrandForAnalysis(hit, null, false)
        } else if (cur.thread.id === hit.thread.id) {
          if (curPartner) selectStrandForAnalysis(cur, null, false)
          else selectStrandForAnalysis(null, null, false)
        } else if (curPartner && curPartner.thread.id === hit.thread.id) {
          selectStrandForAnalysis(cur, null, false)
        } else if (strandAnalysis?.partnerIds.has(hit.thread.id)) {
          // Clicking an interacting partner locks the DNA pair in place.
          selectStrandForAnalysis(cur, hit, helixRef.current)
        } else {
          selectStrandForAnalysis(hit, null, false)
        }
        return
      }
      // Clicking a DNA base-pair rung directly drills into that pair on that day.
      const bondHit = pickBondHit(e.clientX, e.clientY)
      if (bondHit && geom) {
        const fa = geom.fiberById.get(bondHit.a)
        const fb = geom.fiberById.get(bondHit.b)
        if (fa && fb) {
          playRef.current = false
          setPlaying(false)
          cutRef.current = Math.max(0, Math.min(maxDay, bondHit.day)) + 0.9
          setCutDay(Math.max(0, Math.min(maxDay, bondHit.day)))
          selectStrandForAnalysis(fa, fb, helixRef.current)
          return
        }
      }
      if (wireRef.current) chooseWire(null)
      if (pinnedRef.current) {
        selectStrandForAnalysis(null, null, false)
      }
    }
  }

  const onPointerCancel = () => {
    dragRef.current = null
  }

  const onPointerLeave = () => {
    if (hoveredWireRef.current) {
      hoveredWireRef.current = null
      setHoveredWire(null)
      if (!playRef.current) drawFrame()
    }
    if (hoveredRef.current) {
      hoveredRef.current = null
      setHoveredFiber(null)
      if (!playRef.current) drawFrame()
    }
    setHoveredBond(null)
  }

  const togglePlay = () => {
    if (playRef.current) {
      playRef.current = false
      setPlaying(false)
    } else {
      if (cutRef.current >= maxDay) {
        cutRef.current = 0
        setCutDay(0)
      }
      playRef.current = true
      setPlaying(true)
    }
  }

  const jumpToDay = (day: number) => {
    const clamped = Math.max(0, Math.min(maxDay, day))
    playRef.current = false
    setPlaying(false)
    cutRef.current = clamped + 0.9
    setCutDay(clamped)
    if (data?.days[clamped]) onFocusChange?.({ dayIso: data.days[clamped] })
    drawFrame()
  }

  const resetCamera = () => {
    layRef.current = 0.6
    setLayPct(60)
    setAbove(false)
    turnCamera(SIDE_VIEW)
  }

  const toggleGroupIsolate = (groupIndex: number) => {
    const next = isolatedGroupRef.current === groupIndex ? null : groupIndex
    isolatedGroupRef.current = next
    setIsolatedGroup(next)
    if (!playRef.current) drawFrame()
  }

  const activeFiber = hoveredFiber ?? pinnedFiber
  const activeDay = Math.max(0, Math.min(maxDay, cutDay))
  const dayLabel = data ? formatIsoDay(data.days[activeDay]) : "—"
  const dayUser = data?.daily.user[activeDay] ?? 0
  const dayJobs = data ? shieldJobsAt(data.daily, activeDay) : { agent: 0, shell: 0 }
  const dayThreads = data?.daily.activeThreads[activeDay] ?? 0
  const dayCrossTalk = (linksByDay.get(activeDay) ?? []).reduce((sum, l) => sum + l.count, 0)
  const activeFiberCount = activeFiber ? rawCountAt(activeFiber.thread, activeDay) : 0
  const activeFiberGroup = activeFiber && geom ? geom.groups[activeFiber.groupIndex]?.title : undefined

  const shownWire = wires.find((w) => w.source.key === (hoveredWire ?? chosenWire)) ?? null
  const writers = wires.filter((w) => w.total > 0)
  const silent = wires.filter((w) => w.total === 0)
  const dayCounts = writers.map((w) => rawCountAt(w, activeDay))
  const dayShares = sharesOf(dayCounts)
  const allShares = sharesOf(writers.map((w) => w.total))

  const isDark =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")

  const ariaSummary = data
    ? `Timewire: Log as a braided cable, cut open at ${dayLabel}: ${dayUser} messages from Max, ${shieldJobsSummary(dayJobs)}, ${dayThreads} active threads.`
    : "Timewire braided cable visualization of Log history"

  return (
    <div className="log-mesh flex min-h-0 flex-1 flex-col overflow-hidden" data-timewire>
      {/* Top control strip matching Timeweave toolbar height */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-1 sm:gap-2 sm:px-5 sm:py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={slice}
            onValueChange={(v) => {
              if (!v) return
              const next = v as SlicePreset
              setSlice(next)
              animateSliceTo(next === "whole" ? D : Math.min(D, Number(next)))
            }}
            className="[&_button]:h-7 [&_button]:px-2 [&_button]:text-meta sm:[&_button]:px-2.5 sm:[&_button]:text-xs"
            data-timewire-slice
          >
            <ToggleGroupItem value="whole">Whole cable</ToggleGroupItem>
            <ToggleGroupItem value="14" disabled={D < 4}>
              2 weeks
            </ToggleGroupItem>
            <ToggleGroupItem value="3" disabled={D < 2}>
              3 days
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => lookFromAbove(!above)}
            aria-pressed={above}
            title="Look straight down the cable: the cut face is the Organigram on that day"
            data-timewire-above
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-meta font-medium transition-colors sm:px-2.5 sm:text-xs",
              above
                ? "border-foreground/40 bg-muted/60 text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            <Orbit className="size-3.5 shrink-0" />
            <span>From above</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !bondsRef.current
              bondsRef.current = next
              setBondsOn(next)
              if (!playRef.current) drawFrame()
            }}
            aria-pressed={bondsOn}
            data-timewire-bonds
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-meta font-medium transition-colors sm:px-2.5 sm:text-xs",
              bondsOn
                ? "border-foreground/40 bg-muted/60 text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            <Dna className="size-3.5 shrink-0" />
            <span>{bondsOn ? "DNA bonds" : "Bonds off"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !shieldRef.current
              shieldRef.current = next
              setShieldOn(next)
              if (!playRef.current) drawFrame()
            }}
            aria-pressed={shieldOn}
            data-timewire-shield
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-meta font-medium transition-colors sm:px-2.5 sm:text-xs",
              shieldOn
                ? "border-foreground/40 bg-muted/60 text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {shieldOn ? <Shield className="size-3.5 shrink-0" /> : <ShieldOff className="size-3.5 shrink-0" />}
            <span>{shieldOn ? "Shield on" : "Shield off"}</span>
          </button>

          <button
            type="button"
            onClick={resetCamera}
            title="Reset camera angle and twist"
            aria-label="Reset camera angle and twist"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <RotateCcw className="size-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setNonce((n) => n + 1)}
            title="Refresh live history"
            aria-label="Refresh live history"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {/* Main scrollable body */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-5 sm:py-4">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-3">
          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              Could not load Timewire history: {error}
            </div>
          )}

          {!error && (loading || data) && !(data && geom) ? (
            <div className="space-y-3 py-4">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-[360px] w-full rounded-lg" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : data && geom && data.days.length > 0 ? (
            <>
              {/* Legend + honest missing-data note */}
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted-foreground sm:gap-x-3.5 sm:gap-y-1 sm:text-xs" data-timewire-legend>
                  {geom.groups.map((g, idx) => {
                    const rgb = groupHueRgb(g, isDark)
                    const color = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`
                    const active = isolatedGroup === idx
                    return (
                      <button
                        key={`${g.id}-${idx}`}
                        type="button"
                        onClick={() => toggleGroupIsolate(idx)}
                        aria-pressed={active}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:text-foreground",
                          active && "bg-muted font-medium text-foreground ring-1 ring-foreground/25",
                          isolatedGroup !== null && !active && "opacity-45",
                        )}
                      >
                        <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                        <span>{g.title}</span>
                      </button>
                    )
                  })}
                  <span className="inline-flex items-center gap-1.5 px-1 py-0.5">
                    <span
                      className="inline-block size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: isDark ? SHIELD_COLOR_DARK : SHIELD_COLOR_LIGHT }}
                    />
                    <span>AI worker jobs (gold shield)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-1 py-0.5">
                    {/* Hollow, so it can't be mistaken for the solid grey "Other" room dot. */}
                    <span
                      className="inline-block size-2.5 shrink-0 rounded-full border-[1.5px] border-dotted"
                      style={{ borderColor: isDark ? SHELL_SHIELD_COLOR_DARK : SHELL_SHIELD_COLOR_LIGHT }}
                    />
                    <span>Shell jobs (faint grey shield)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-1 py-0.5">
                    <Dna className="size-3 shrink-0 opacity-80" />
                    <span>Base-pair rungs (cross-talk over time; twin = bidirectional)</span>
                  </span>
                </div>

                <p className="flex items-start gap-1.5 text-meta leading-snug text-muted-foreground" data-timewire-missing-note>
                  <Info className="mt-0.5 size-3 shrink-0 opacity-75" />
                  <span>
                    Cross-talk rungs recover links back to Nov 8 and are uniform from Dec 25 onward — earlier gaps reflect
                    missing sender metadata, not absence of messaging.
                  </span>
                </p>
              </div>

              {/* 3D braided cable / DNA double-helix canvas */}
              <div className="relative w-full">
                <canvas
                  ref={canvasRef}
                  role="img"
                  aria-label={ariaSummary}
                  data-timewire-canvas
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerCancel}
                  onPointerLeave={onPointerLeave}
                  className={cn(
                    "block h-[min(320px,82vw)] w-full select-none touch-pan-y sm:h-[min(460px,52vh)]",
                    hoveredFiber || hoveredBond || hoveredWire ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
                  )}
                />
                {shownWire && !hoveredFiber ? (
                  <div
                    className="pointer-events-none absolute top-2 left-2 inline-flex max-w-[min(320px,88%)] items-center gap-1.5 rounded-md border bg-background/90 px-2.5 py-1 text-xs text-foreground"
                    data-timewire-source-pill
                  >
                    <span className="truncate font-medium">{shownWire.source.label}</span>
                    <span className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">
                      {shownWire.total
                        ? `${rawCountAt(shownWire, activeDay)} on ${dayLabel}, ${shownWire.total.toLocaleString("en-US")} in all`
                        : STATUS_TEXT[shownWire.source.status]}
                    </span>
                  </div>
                ) : null}
                {hoveredBond && !hoveredFiber ? (
                  <div
                    className="pointer-events-none absolute top-2 right-2 inline-flex max-w-[min(320px,88%)] items-center gap-1.5 rounded-md border bg-background/90 px-2.5 py-1 text-xs text-foreground shadow-xs backdrop-blur-xs"
                    data-timewire-bond-pill
                  >
                    <Dna className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium">
                      {geom.fiberById.get(hoveredBond.a)?.thread.title ?? `#${hoveredBond.a}`} ⇄{" "}
                      {geom.fiberById.get(hoveredBond.b)?.thread.title ?? `#${hoveredBond.b}`}
                    </span>
                    <span className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">
                      {hoveredBond.total} on {formatIsoDay(data.days[hoveredBond.day])}
                    </span>
                  </div>
                ) : activeFiber ? (
                  <button
                    type="button"
                    onClick={() => selectStrandForAnalysis(activeFiber, partnerFiber, helixMode)}
                    className="absolute top-2 right-2 inline-flex max-w-[min(300px,88%)] cursor-pointer items-center gap-1.5 rounded-md border bg-background/90 px-2.5 py-1 text-xs text-foreground shadow-xs backdrop-blur-xs hover:bg-muted"
                    data-timewire-hover-pill
                    title="Inspect this strand's DNA interactions"
                  >
                    <span className="truncate font-medium">{activeFiber.thread.title}</span>
                    {activeFiberGroup && (
                      <span className="shrink-0 text-meta text-muted-foreground">{activeFiberGroup}</span>
                    )}
                    <span className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">
                      {activeFiberCount} on {dayLabel}
                    </span>
                  </button>
                ) : null}
              </div>

              {/* In-place analytical drill-down when a strand or DNA pair is selected */}
              {strandAnalysis && (
                <TimewireDrilldown
                  analysis={strandAnalysis}
                  geom={geom}
                  days={data.days}
                  activeDay={activeDay}
                  isDark={isDark}
                  helixMode={helixMode}
                  onToggleHelix={(next) => {
                    helixRef.current = next
                    setHelixMode(next)
                    if (!playRef.current) drawFrame()
                  }}
                  onSelectPartner={(p) => {
                    partnerRef.current = p
                    setPartnerFiber(p)
                    if (!p) {
                      helixRef.current = false
                      setHelixMode(false)
                    }
                    if (!playRef.current) drawFrame()
                  }}
                  onSelectStrand={(f) => selectStrandForAnalysis(f, null, false)}
                  onJumpDay={jumpToDay}
                  onClear={() => selectStrandForAnalysis(null, null, false)}
                  onOpenThread={(id) => openThreadOrMain(id, data.root)}
                />
              )}

              {/* Tufte hairline typographic readout (no boxed stat cards) */}
              <div
                className="grid grid-cols-2 gap-x-4 gap-y-2 border-y border-border/70 py-2.5 sm:grid-cols-3 lg:grid-cols-6"
                data-timewire-stats
              >
                <div>
                  <span className="block text-meta text-muted-foreground">Day</span>
                  <strong className="block truncate text-lg font-medium tabular-nums">{dayLabel}</strong>
                </div>
                <div>
                  <span className="block text-meta text-muted-foreground">Your messages</span>
                  <strong className="block truncate text-lg font-medium tabular-nums">{dayUser}</strong>
                </div>
                <div>
                  <span className="block text-meta text-muted-foreground">AI worker jobs</span>
                  <strong className="block truncate text-lg font-medium tabular-nums">{dayJobs.agent}</strong>
                </div>
                <div>
                  <span className="block text-meta text-muted-foreground">Shell jobs</span>
                  <strong className="block truncate text-lg font-medium tabular-nums">{dayJobs.shell}</strong>
                </div>
                <div>
                  <span className="block text-meta text-muted-foreground">Active threads</span>
                  <strong className="block truncate text-lg font-medium tabular-nums">
                    {dayThreads}
                    {dayCrossTalk > 0 && (
                      <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                        {dayCrossTalk} arcs
                      </span>
                    )}
                  </strong>
                </div>
                <div>
                  <span className="block text-meta text-muted-foreground">Strand</span>
                  {activeFiber ? (
                    <button
                      type="button"
                      onClick={() => selectStrandForAnalysis(activeFiber, partnerFiber, helixMode)}
                      className="inline-flex max-w-full cursor-pointer items-center gap-1 text-left text-lg font-medium text-foreground hover:underline"
                      title="Inspect strand interactions in place"
                    >
                      <span className="truncate">{activeFiber.thread.title}</span>
                    </button>
                  ) : (
                    <strong className="block truncate text-sm font-normal leading-7 text-muted-foreground">
                      Click strand or bond
                    </strong>
                  )}
                </div>
              </div>

              {/* Who wrote to Log: each device's and account's share of that day and of the whole history */}
              {wires.length > 0 && (
                <div className="text-meta text-muted-foreground" data-timewire-shares>
                  <p>
                    Messages into Log by device and account: {dayLabel} (top bar) and the whole history (lower bar)
                  </p>
                  <div className="mt-1 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-4 gap-y-1.5">
                    {writers.map((w, i) => (
                      <button
                        key={w.source.key}
                        type="button"
                        onClick={() => chooseWire(chosenWire === w.source.key ? null : w.source.key)}
                        aria-pressed={chosenWire === w.source.key}
                        className="min-w-0 cursor-pointer text-left hover:text-foreground aria-pressed:text-foreground"
                      >
                        <span className="flex items-baseline justify-between gap-1.5">
                          <span className="truncate font-medium text-foreground">{w.source.label}</span>
                          <span className="shrink-0 font-mono tabular-nums">
                            {dayCounts[i]} / {w.total.toLocaleString("en-US")}
                          </span>
                        </span>
                        {[dayShares[i], allShares[i]].map((share, k) => (
                          <span key={k} className="mt-0.5 flex items-center gap-1.5">
                            <span className="h-[3px] min-w-0 flex-1 bg-muted">
                              <span
                                className="block h-full"
                                style={{
                                  width: `${share}%`,
                                  background: w.source.kind === "account" ? "var(--mesh-accent)" : "var(--mesh-scope)",
                                  opacity: k ? 0.45 : 1,
                                }}
                              />
                            </span>
                            <span className="w-7 shrink-0 text-right font-mono leading-none tabular-nums">{share}%</span>
                          </span>
                        ))}
                      </button>
                    ))}
                  </div>
                  {silent.length > 0 && (
                    <p className="mt-1">
                      No messages: {silent.map((w) => `${w.source.label} (${STATUS_TEXT[w.source.status]})`).join(", ")}
                    </p>
                  )}
                </div>
              )}

              {/* Play + Cut-at scrubber */}
              <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
                <button
                  type="button"
                  onClick={togglePlay}
                  data-timewire-play
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                >
                  {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  <span>{playing ? "Pause" : "Play"}</span>
                </button>
                <label htmlFor="tw-cut" className="shrink-0">
                  Cut at
                </label>
                <input
                  id="tw-cut"
                  type="range"
                  min={0}
                  max={maxDay}
                  step={1}
                  value={activeDay}
                  onChange={(e) => jumpToDay(Number(e.target.value))}
                  className="h-6 min-w-0 flex-1 accent-foreground"
                  data-timewire-scrub
                />
                <span className="w-14 shrink-0 text-right font-mono text-meta tabular-nums">{dayLabel}</span>
              </div>

              {/* Live-morphing geometry & camera sliders (Twist, Turn, Tilt) */}
              <div className="grid grid-cols-1 gap-2.5 text-xs text-muted-foreground sm:grid-cols-3">
                <label className="flex items-center gap-2">
                  <span className="w-10 shrink-0">Twist</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={layPct}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      layRef.current = v / 100
                      setLayPct(v)
                      if (!playRef.current) drawFrame()
                    }}
                    className="h-6 min-w-0 flex-1 accent-foreground"
                    data-timewire-twist
                  />
                  <span className="w-8 shrink-0 text-right font-mono text-meta tabular-nums">{layPct}%</span>
                </label>

                <label className="flex items-center gap-2">
                  <span className="w-10 shrink-0">Turn</span>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    step={1}
                    value={yawDeg}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      stopCamera()
                      setAbove(false)
                      yawRef.current = v
                      setYawDeg(v)
                      if (!playRef.current) drawFrame()
                    }}
                    className="h-6 min-w-0 flex-1 accent-foreground"
                    data-timewire-turn
                  />
                  <span className="w-8 shrink-0 text-right font-mono text-meta tabular-nums">{yawDeg}°</span>
                </label>

                <label className="flex items-center gap-2">
                  <span className="w-10 shrink-0">Tilt</span>
                  <input
                    type="range"
                    min={-70}
                    max={70}
                    step={1}
                    value={pitchDeg}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      stopCamera()
                      setAbove(false)
                      pitchRef.current = v
                      setPitchDeg(v)
                      if (!playRef.current) drawFrame()
                    }}
                    className="h-6 min-w-0 flex-1 accent-foreground"
                    data-timewire-tilt
                  />
                  <span className="w-8 shrink-0 text-right font-mono text-meta tabular-nums">{pitchDeg}°</span>
                </label>
              </div>

              {/* Server-derived jump moments (zero hardcoded dates) */}
              {moments.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs" data-timewire-milestones>
                  <span className="mr-1 text-meta text-muted-foreground">Moments</span>
                  {moments.map((m) => (
                    <button
                      key={`${m.id}-${m.day}`}
                      type="button"
                      onClick={() => jumpToDay(m.day)}
                      aria-pressed={activeDay === m.day}
                      className={cn(
                        "cursor-pointer rounded-md border px-2 py-1 text-meta transition-colors",
                        activeDay === m.day
                          ? "border-foreground/50 bg-muted font-medium text-foreground"
                          : "border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                      )}
                    >
                      {formatMomentLabel(m)}
                    </button>
                  ))}
                </div>
              )}

              <p className="text-meta text-muted-foreground">
                {topos ? threadTally(topos.threads) : ""} {data.days.length} days, {formatIsoDay(data.days[0])} to{" "}
                {formatIsoDay(data.days[data.days.length - 1])}. Drag to orbit. Click a strand, a rung, a device or an account to follow it.
              </p>
            </>
          ) : (
            <div className="py-12 text-center text-xs text-muted-foreground">No history recorded yet.</div>
          )}
        </div>
      </div>
    </div>
  )
}
