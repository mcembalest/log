// Canvas 2D painter for the devices and accounts beside the Timewire cable, laid out as in Organigram: Log web and the
// accounts in the column next to Log, devices beyond them. Every path has two hops — a device reaches Log web or an
// account, which reaches the threads — and no line ever jumps from a device over the accounts into the cable.
import {
  activityAt,
  LOG_WEB_KEY,
  mixRgb,
  rawCountAt,
  smoothActivityAt,
  TAU,
  type LabelBox,
  type Rgb,
  type SourceNode,
  type SourceTopology,
  type TopologyFocus,
} from "@/components/explorer/timewire-model"
import type { SourceHitPoint } from "@/components/explorer/timewire-canvas"

/** Drawn thickness of a device or account, on the scale of `CableBundle.fiberR`. */
const WIRE_R = 0.036

type Pt = [number, number, number, number]

export type SourceLayerEnv = {
  ctx: CanvasRenderingContext2D
  topo: SourceTopology
  /** Cable coordinates of each node, in `topo.nodes` order. */
  pos: Array<[number, number]>
  /** The device or account under the pointer, else the chosen one. */
  wire: SourceNode | null
  /** What a focused node or thread lights up; null when nothing is in focus. */
  focus: TopologyFocus | null
  /** A room is picked in the legend: sources step back. */
  isolated: boolean
  P: (x: number, y: number, z: number) => Pt
  X: (day: number) => number
  /** Where a thread's fiber is at day `t`, projected; null when it is not drawn. */
  fiberAt: (id: number, t: number) => Pt | null
  s0: number
  e: number
  dIdx: number
  step: number
  maxTD: number
  above: boolean
  bgRgb: Rgb
  subRgb: Rgb
  ink: string
  sub: string
  accent: Rgb
  deviceRgb: Rgb
  hits: SourceHitPoint[]
}

const linkKey = (from: string, to: string) => `${from}>${to}`

export function sourceLayer(env: SourceLayerEnv) {
  const { ctx, topo, pos, wire, focus, P, X, s0, e, dIdx, step, maxTD, above, bgRgb, subRgb, ink, sub, hits } = env
  const index = new Map(topo.nodes.map((n, i) => [n.key, i]))
  const along = (n: SourceNode, day: number) => {
    const p = pos[index.get(n.key)!]
    return P(X(day), p[0], p[1])
  }
  const rgbOf = (n: SourceNode): Rgb => (n.kind === "device" ? env.deviceRgb : env.accent)
  const nodeAlpha = (n: SourceNode) => (focus ? (focus.nodes.has(n.key) ? 1 : 0.15) : env.isolated ? 0.3 : 1)
  const linkAlpha = (lit: boolean, base: number) => (focus ? (lit ? 0.9 : 0.06) : env.isolated ? base * 0.4 : base)

  const stroke = (a: number[], b: number[], color: string, width: number, alpha: number, dash?: number[]) => {
    ctx.globalAlpha = alpha
    ctx.strokeStyle = color
    ctx.lineWidth = width
    // Round ends overlap, which shows as beads once a wire is faint.
    ctx.lineCap = alpha < 1 ? "butt" : "round"
    if (dash) ctx.setLineDash(dash)
    ctx.beginPath()
    ctx.moveTo(a[0], a[1])
    ctx.lineTo(b[0], b[1])
    ctx.stroke()
    if (dash) ctx.setLineDash([])
  }
  const curve = (from: Pt, to: Pt, color: string, width: number, alpha: number) => {
    ctx.globalAlpha = alpha
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.lineCap = "round"
    ctx.beginPath()
    ctx.moveTo(from[0], from[1])
    ctx.quadraticCurveTo(from[0] + (to[0] - from[0]) * 0.5, from[1], to[0], to[1])
    ctx.stroke()
  }
  const hit = (at: number[], halfW: number, halfH: number, z: number, n: SourceNode) =>
    hits.push({ x: at[0], y: at[1], halfW, halfH, z, wire: n })

  /** Each node as a straight wire along the cable, thick where it was busy; under focus, its path into threads by day. */
  const queueBody = (queue: Array<[number, () => void]>) => {
    for (const n of topo.nodes) {
      const rgb = rgbOf(n)
      const color = mixRgb(rgb, bgRgb, 0)
      const faint = mixRgb(rgb, bgRgb, 0.55)
      // From above the past lies behind the names at the cut, so it steps back.
      const alpha = nodeAlpha(n) * (above ? 0.2 : 1)
      const piece = Math.max(step, (e - s0) / 8)
      for (let d = s0; d < e - 1e-6; d += piece) {
        const a = along(n, d)
        const b = along(n, Math.min(e, d + piece))
        queue.push([(a[2] + b[2]) / 2, () => stroke(a, b, faint, 0.8, alpha * (n.total ? 0.8 : 0.45))])
        hit(b, 8, 6, b[2], n)
      }
      if (!n.total) continue
      for (let j = Math.round(s0 / step); j * step < e; j++) {
        const v = smoothActivityAt(n, j * step + step / 2, maxTD)
        if (v <= 0) continue
        const a = along(n, j * step)
        const b = along(n, Math.min(e, j * step + step))
        const wd = Math.max(1, WIRE_R * 1.85 * (0.32 + 0.68 * Math.sqrt(v)) * ((a[3] + b[3]) / 2))
        queue.push([(a[2] + b[2]) / 2 + 0.001, () => stroke(a, b, color, wd, alpha)])
        const half = Math.max(6, wd / 2 + 3)
        hit(b, half, half, b[2], n)
      }
    }
    if (!focus) return
    const visible = (day: number) => {
      const t = day + 0.5
      return t >= s0 && t <= e && day < dIdx ? t : null
    }
    // Devices into Log web on each day they wrote: the first hop, kept along the whole path.
    const web = topo.byKey.get(LOG_WEB_KEY)
    for (const l of topo.deviceLinks) {
      if (!web || l.to !== LOG_WEB_KEY || !focus.links.has(linkKey(l.from, l.to))) continue
      const dev = topo.byKey.get(l.from)
      if (!dev) continue
      const color = mixRgb(env.deviceRgb, bgRgb, 0)
      for (const [day, list] of dev.byDay) {
        const t = visible(day)
        if (t == null) continue
        const sent = list.filter((x) => focus.thread == null || x.to === focus.thread).reduce((s, x) => s + x.count, 0)
        if (!sent) continue
        const a = along(dev, t)
        const b = along(web, t)
        queue.push([(a[2] + b[2]) / 2, () => stroke(a, b, color, 0.6 + Math.sqrt(sent) * 0.2, 0.35)])
      }
    }
    // Then Log web and the accounts into the threads: the second hop.
    for (const [key, byDay] of focus.flows) {
      const n = topo.byKey.get(key)
      if (!n) continue
      const color = mixRgb(rgbOf(n), bgRgb, 0)
      for (const [day, list] of byDay) {
        const t = visible(day)
        if (t == null) continue
        const from = along(n, t)
        for (const { to, count } of list) {
          const at = env.fiberAt(to, t)
          if (at) queue.push([(from[2] + at[2]) / 2, () => stroke(from, at, color, 0.6 + Math.sqrt(count) * 0.2, 0.3)])
        }
      }
    }
  }

  /** The cut end of each node: devices joined to Log web and their accounts, those joined to the threads they wrote to that day. */
  const drawFace = (facePos: Map<number, Pt>) => {
    const ends = topo.nodes.map((n) => ({ node: n, at: along(n, e), day: activityAt(n, e, maxTD) }))
    const endOf = new Map(ends.map((x) => [x.node.key, x]))
    ctx.lineCap = "round"
    // First hop: Device -> Log web / account. Always there, faint; Log web brightens with what the device sent today.
    for (const l of topo.deviceLinks) {
      const a = endOf.get(l.from)
      const b = endOf.get(l.to)
      if (!a || !b) continue
      const today = l.kind === "web" ? rawCountAt(a.node, dIdx) : 0
      const lit = !!focus?.links.has(linkKey(l.from, l.to))
      const color = lit ? ink : mixRgb(env.deviceRgb, bgRgb, today ? 0 : 0.35)
      stroke(a.at, b.at, color, (lit ? 1.4 : 0.8) + (today ? Math.sqrt(today) * 0.4 : 0), linkAlpha(lit, today ? 0.6 : 0.22))
    }
    // Second hop: Log web and accounts fan into the threads they wrote to that day.
    for (const { node: n, at } of ends) {
      if (n.kind === "device") continue
      const color = mixRgb(rgbOf(n), bgRgb, 0)
      const lit = focus?.flows.get(n.key)?.get(dIdx)
      const list = lit ?? n.byDay.get(dIdx) ?? []
      for (const { to, count } of list) {
        const target = facePos.get(to)
        if (target) curve(at, target, color, 0.7 + Math.sqrt(count) * 0.35, lit ? 0.9 : focus ? 0.06 : nodeAlpha(n) * 0.5)
      }
    }
    // A model host serves the main chat: a soft dashed line, not messages.
    for (const h of topo.hostLinks) {
      const a = endOf.get(h.from)
      const b = facePos.get(h.to)
      if (!a || !b) continue
      const lit = !!focus?.links.has(`${h.from}>#${h.to}`)
      stroke(a.at, b, lit ? ink : mixRgb(env.accent, bgRgb, 0.3), lit ? 1.3 : 0.9, linkAlpha(lit, 0.35), [3, 4])
    }
    for (const { node: n, at, day } of ends) {
      const color = mixRgb(rgbOf(n), bgRgb, 0)
      const dot = Math.max(n.kind === "web" ? 4 : 3, WIRE_R * (n.kind === "web" ? 1.1 : 0.92) * (0.34 + 0.66 * Math.sqrt(day)) * at[3])
      ctx.globalAlpha = nodeAlpha(n)
      ctx.beginPath()
      if (n.kind === "web") ctx.roundRect(at[0] - dot, at[1] - dot, dot * 2, dot * 2, 2)
      else ctx.arc(at[0], at[1], dot, 0, TAU)
      ctx.fillStyle = day > 0 ? color : mixRgb(bgRgb, subRgb, 0.09)
      ctx.fill()
      ctx.strokeStyle = n === wire ? ink : n.total ? color : mixRgb(subRgb, bgRgb, 0.4)
      ctx.lineWidth = n === wire ? 2.1 : 1.2
      ctx.stroke()
      const half = Math.max(9, dot + 4)
      hit(at, half, half, 99, n)
    }
    return ends
  }

  /** Names beside the cut ends, then the column names over them once the columns stand apart. */
  const label = (
    ends: ReturnType<typeof drawFace>,
    write: (text: string, centres: Array<[number, number]>, color: string) => LabelBox | null,
    half: (text: string) => number,
    log: [number, number] | null,
  ) => {
    const named = [...ends].sort(
      (a, b) =>
        Number(b.node === wire) - Number(a.node === wire) ||
        Number(!!focus?.nodes.has(b.node.key)) - Number(!!focus?.nodes.has(a.node.key)) ||
        Number(b.day > 0) - Number(a.day > 0) ||
        b.node.total - a.node.total,
    )
    for (const { node: n, at } of named) {
      const text = n.label
      const box = write(text, [[at[0] + 9 + half(text), at[1]], [at[0] - 9 - half(text), at[1]]], n.total ? ink : sub)
      if (box) hits.push({ x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2, halfW: (box[2] - box[0]) / 2, halfH: (box[3] - box[1]) / 2, z: 98, wire: n })
    }
    const top = (list: typeof ends) => list.reduce<(typeof ends)[number] | null>((m, x) => (!m || x.at[1] < m.at[1] ? x : m), null)
    const acc = top(ends.filter((x) => x.node.kind !== "device"))
    const dev = top(ends.filter((x) => x.node.kind === "device"))
    if (!acc || !dev || Math.abs(acc.at[0] - dev.at[0]) < 60) return
    const heads: Array<[string, readonly number[]]> = [["Accounts", acc.at], ["Devices", dev.at]]
    if (log) heads.push(["Log", log])
    for (const [text, at] of heads) write(text, [[at[0], at[1] - 22], [at[0], at[1] - 36]], sub)
  }

  return { queueBody, drawFace, label }
}
