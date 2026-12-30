// 4D Timewire history view inside Topos (#topos/timewire).
// Renders Log's full history as a braided fiber-optic cable on live data from GET /api/explorer/timewire:
// Main chat is the core fiber, top-level rooms are outer wire bundles, threads are phyllotaxis fibers,
// AI worker jobs form the gold braid, shell jobs a faint grey braid outside it, and cross-talk arcs bridge active fibers on the cut face.
// Devices reach Log through Log web and their accounts, as in Organigram. One filter at a time (room, thread, pair, device or
// account); the filter bar, the Selected readout, Esc and a click on empty canvas all clear it.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { openArtifact } from "@/components/ArtifactCard"
import { Skeleton } from "@/components/ui/skeleton"
import {
  drawTimewireCanvas,
  pickBond,
  pickFiber,
  pickSource,
  type BondHitPoint,
  type DayLinkEntry,
  type HitPoint,
  type SourceHitPoint,
} from "@/components/explorer/timewire-canvas"
import {
  TimewireLegend,
  TimewireMoments,
  TimewireScrubber,
  TimewireSliders,
  TimewireStats,
  TimewireToolbar,
  type SlicePreset,
} from "@/components/explorer/TimewireControls"
import { useTimewireData } from "@/components/explorer/timewire-data"
import { TimewireDrilldown } from "@/components/explorer/TimewireDrilldown"
import {
  TimewireFilterBar,
  TimewireHoverPill,
  TimewireSourceDrilldown,
  TimewireSourceStrip,
  type FilterItem,
} from "@/components/explorer/TimewireSourceDrilldown"
import {
  buildBondsByDay,
  buildCableGeometry,
  buildSourceTopology,
  computeStrandAnalysis,
  formatIsoDay,
  shieldJobsAt,
  shieldJobsSummary,
  type DayBond,
  type PlacedFiber,
  type SourceNode,
  type SourceTopology,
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

const SIDE_VIEW = { yaw: 48, pitch: 16 }
/** Straight down the cable from its cut end, where the face reads as the Organigram. */
const FROM_ABOVE = { yaw: 90, pitch: 0 }
const CAMERA_MS = 700

const EMPTY_TOPOLOGY: SourceTopology = { nodes: [], byKey: new Map(), accounts: [], devices: [], deviceLinks: [], hostLinks: [] }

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
  const topo = useMemo(() => (data && topos ? buildSourceTopology(data, topos) : null), [data, topos])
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
      topo: topo ?? EMPTY_TOPOLOGY,
      // Hovering previews; the chosen device or account comes back the moment the pointer leaves.
      wire: topo?.byKey.get((hoveredWireRef.current ?? (hoveredRef.current ? null : wireRef.current)) ?? "") ?? null,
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
  }, [data, geom, linksByDay, bondsByDay, topo])

  useEffect(() => {
    drawFrame()
  }, [drawFrame, themeTick, pinnedFiber, partnerFiber, helixMode, bondsOn, hoverPartnerIds, chosenWire, isolatedGroup])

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

  const local = (clientX: number, clientY: number): [number, number] | null => {
    const rect = canvasRef.current?.getBoundingClientRect()
    return rect ? [clientX - rect.left, clientY - rect.top] : null
  }
  const pickWire = (clientX: number, clientY: number): SourceNode | null => {
    const at = local(clientX, clientY)
    return at ? pickSource(wireHitsRef.current, at[0], at[1]) : null
  }
  const pickHit = (clientX: number, clientY: number): PlacedFiber | null => {
    const at = local(clientX, clientY)
    return at ? pickFiber(hitPointsRef.current, at[0], at[1]) : null
  }

  const pickBondHit = (clientX: number, clientY: number): DayBond | null => {
    const at = local(clientX, clientY)
    return at ? pickBond(bondHitsRef.current, at[0], at[1]) : null
  }

  // One filter at a time: a room, a thread (or a pair of them), or a device or account. Choosing one drops the others,
  // so whatever was clicked last is always what the canvas shows.
  const setGroup = (next: number | null) => {
    isolatedGroupRef.current = next
    setIsolatedGroup(next)
  }
  const setWire = (key: string | null) => {
    wireRef.current = key
    setChosenWire(key)
  }
  const setStrand = (fiber: PlacedFiber | null, partner: PlacedFiber | null, nextHelix: boolean) => {
    pinnedRef.current = fiber
    partnerRef.current = partner
    helixRef.current = !!(fiber && partner && nextHelix)
    setPinnedFiber(fiber)
    setPartnerFiber(partner)
    setHelixMode(helixRef.current)
  }

  const selectStrandForAnalysis = (fiber: PlacedFiber | null, partner: PlacedFiber | null = null, nextHelix = false) => {
    if (fiber) {
      setWire(null)
      setGroup(null)
    }
    setStrand(fiber, partner, nextHelix)
    onFocusChange?.({
      threadId: fiber?.thread.id ?? null,
      dayIso: data?.days[Math.min(maxDay, Math.floor(cutRef.current))] ?? null,
    })
    if (!playRef.current) drawFrame()
  }

  const chooseWire = (key: string | null) => {
    const had = !!pinnedRef.current
    setWire(key)
    if (key) {
      setGroup(null)
      setStrand(null, null, false)
      if (had) onFocusChange?.({ threadId: null })
    }
    if (!playRef.current) drawFrame()
  }

  const toggleGroupIsolate = (groupIndex: number) => {
    const next = isolatedGroupRef.current === groupIndex ? null : groupIndex
    if (next !== null) {
      const had = !!pinnedRef.current
      setWire(null)
      setStrand(null, null, false)
      if (had) onFocusChange?.({ threadId: null })
    }
    setGroup(next)
    if (!playRef.current) drawFrame()
  }

  /** Drops every filter: room, thread, pair, device or account. */
  const clearSelection = () => {
    setGroup(null)
    setWire(null)
    setStrand(null, null, false)
    onFocusChange?.({ threadId: null })
    if (!playRef.current) drawFrame()
  }
  const clearRef = useRef(clearSelection)
  clearRef.current = clearSelection
  const anyFilter = isolatedGroup !== null || !!pinnedFiber || !!chosenWire
  useEffect(() => {
    if (!anyFilter) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return
      clearRef.current()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [anyFilter])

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
    const onWire = pickWire(e.clientX, e.clientY)?.key ?? null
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
      if (onWire) return chooseWire(wireRef.current === onWire.key ? null : onWire.key)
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
      // Empty canvas: back to everything.
      if (wireRef.current || pinnedRef.current || isolatedGroupRef.current !== null) clearSelection()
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

  const activeDay = Math.max(0, Math.min(maxDay, cutDay))
  const dayLabel = data ? formatIsoDay(data.days[activeDay]) : "—"
  const dayUser = data?.daily.user[activeDay] ?? 0
  const dayJobs = data ? shieldJobsAt(data.daily, activeDay) : { agent: 0, shell: 0 }
  const dayThreads = data?.daily.activeThreads[activeDay] ?? 0
  const dayCrossTalk = (linksByDay.get(activeDay) ?? []).reduce((sum, l) => sum + l.count, 0)

  const chosenNode = (chosenWire && topo?.byKey.get(chosenWire)) || null
  const hoverNode = (hoveredWire && topo?.byKey.get(hoveredWire)) || null
  const pickedGroup = isolatedGroup !== null ? geom?.groups[isolatedGroup] : undefined
  const filters: FilterItem[] = pickedGroup
    ? [{ kind: "Room", label: pickedGroup.title }]
    : pinnedFiber && partnerFiber
      ? [{ kind: "Comparing", label: `${pinnedFiber.thread.title} ⇄ ${partnerFiber.thread.title}` }]
      : pinnedFiber
        ? [{ kind: "Thread", label: pinnedFiber.thread.title }]
        : chosenNode
          ? [{ kind: chosenNode.kind === "device" ? "Device" : chosenNode.kind === "web" ? "Gateway" : "Account", label: chosenNode.label }]
          : []

  const isDark =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")

  const ariaSummary = data
    ? `Timewire: Log activity over time, focused on ${dayLabel}: ${dayUser} messages from Max, ${shieldJobsSummary(dayJobs)}, ${dayThreads} active threads.`
    : "Timewire: Log activity over time"

  return (
    <div className="log-mesh flex min-h-0 flex-1 flex-col overflow-hidden" data-timewire>
      <TimewireToolbar
        slice={slice}
        days={D}
        onSlice={(next) => {
          setSlice(next)
          animateSliceTo(next === "whole" ? D : Math.min(D, Number(next)))
        }}
        above={above}
        onAbove={() => lookFromAbove(!above)}
        bondsOn={bondsOn}
        onBonds={() => {
          bondsRef.current = !bondsRef.current
          setBondsOn(bondsRef.current)
          if (!playRef.current) drawFrame()
        }}
        workersOn={shieldOn}
        onWorkers={() => {
          shieldRef.current = !shieldRef.current
          setShieldOn(shieldRef.current)
          if (!playRef.current) drawFrame()
        }}
        onReset={resetCamera}
        onRefresh={() => setNonce((n) => n + 1)}
        loading={loading}
      />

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
          ) : data && geom && topo && data.days.length > 0 ? (
            <>
              <TimewireLegend groups={geom.groups} isDark={isDark} isolated={isolatedGroup} onIsolate={toggleGroupIsolate} />
              <TimewireFilterBar items={filters} onClear={clearSelection} />

              {/* 3D braided cable / double-helix canvas */}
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
                    "block h-[min(320px,82vw)] w-full touch-none select-none sm:h-[min(460px,52vh)]",
                    hoveredFiber || hoveredBond || hoveredWire ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
                  )}
                />
                <TimewireHoverPill topo={topo} geom={geom} days={data.days} activeDay={activeDay} node={hoverNode} fiber={hoveredFiber} bond={hoveredBond} />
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

              {chosenNode && (
                <TimewireSourceDrilldown
                  node={chosenNode}
                  topo={topo}
                  geom={geom}
                  days={data.days}
                  activeDay={activeDay}
                  isDark={isDark}
                  onSelectNode={(key) => chooseWire(key)}
                  onJumpDay={jumpToDay}
                  onSelectThread={(id) => {
                    const f = geom.fiberById.get(id)
                    if (f) selectStrandForAnalysis(f, null, false)
                  }}
                  onOpenThread={(id) => openThreadOrMain(id, data.root)}
                  onClose={() => chooseWire(null)}
                />
              )}

              <TimewireStats
                day={dayLabel}
                user={dayUser}
                jobs={dayJobs}
                threads={dayThreads}
                crossTalk={dayCrossTalk}
                selected={filters[0]?.label ?? null}
                onClear={clearSelection}
              />

              <TimewireSourceStrip
                topo={topo}
                activeDay={activeDay}
                dayLabel={dayLabel}
                chosen={chosenWire}
                onChoose={(key) => chooseWire(chosenWire === key ? null : key)}
              />

              <TimewireScrubber playing={playing} onPlay={togglePlay} day={activeDay} maxDay={maxDay} label={dayLabel} onDay={jumpToDay} />

              <TimewireSliders
                twist={layPct}
                onTwist={(v) => {
                  layRef.current = v / 100
                  setLayPct(v)
                  if (!playRef.current) drawFrame()
                }}
                turn={yawDeg}
                onTurn={(v) => {
                  stopCamera()
                  setAbove(false)
                  yawRef.current = v
                  setYawDeg(v)
                  if (!playRef.current) drawFrame()
                }}
                tilt={pitchDeg}
                onTilt={(v) => {
                  stopCamera()
                  setAbove(false)
                  pitchRef.current = v
                  setPitchDeg(v)
                  if (!playRef.current) drawFrame()
                }}
              />

              <TimewireMoments moments={moments} activeDay={activeDay} onDay={jumpToDay} />

              <p className="text-meta text-muted-foreground">
                {topos ? threadTally(topos.threads) : ""} {data.days.length} days, {formatIsoDay(data.days[0])} to{" "}
                {formatIsoDay(data.days[data.days.length - 1])}. Drag to rotate. Click any thread, line, device or account to inspect
                its history here; click empty space or press Esc to clear.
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
