// One picture's geometry, once: a How Log works graph (./graphs.ts) and ELK's layout of it (./layout.json) become a
// DiagramScene of plain boxes, paths, arrowheads, label boxes and trips. ./Diagram.tsx draws the scene in React (with
// its links, dots and reduced motion) and scripts/build-docs.ts serializes the same scene to static SVG
// (renderDiagramSvg), so the app and the docs can't draw one picture two ways.
//
// Pure TypeScript: no React, no JSX, no DOM, no imports outside this folder, so Node and Bun import it directly.
// Narrow screens: a picture is 440 units wide and its smallest word is 14 units, so it is legible (11px, lib/teach
// MIN_TEXT_PX) only in a frame at least legibleWidth(scene) px wide. Below that the docs draw the same scene as a
// ladder (renderDiagramSvg(scene, { narrow: true })): one row per name, top to bottom, each line a lane on the left,
// 280 units wide so its 14-unit words stay over 11px in a 260px frame, and nothing scrolls sideways.
import { LINE, PAD, SIZE, SUB, textWidth, type EdgeEvidence, type GEdge, type GGroup, type GNode, type Graph } from "./graphs.ts"

export type Pt = [number, number]
export type Box = { x: number; y: number; w: number; h: number }
export type Layout = { w: number; h: number; boxes: Record<string, Box & { label?: Box }>; edges: { points: Pt[]; label?: Box }[] }
export type Dir = "r" | "d" | "l" | "u"
export type Anchor = "start" | "middle" | "end"

export const W = 440 // a picture's width in units (layout.ts FRAME)
export const SMALL = SIZE.small
export const LABEL_GAP = 4 // between a label's lines
export const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace"
export const FONT_FLOOR_PX = 11 // lib/teach MIN_TEXT_PX: no word is drawn smaller
export const NARROW_W = 280 // the ladder's width in units

// ---- Paths ----

export const pathOf = (pts: Pt[]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x},${y}`).join(" ")
export const length = (pts: Pt[]) => pts.slice(1).reduce((s, [x, y], i) => s + Math.hypot(x - pts[i][0], y - pts[i][1]), 0)
// The way the path is heading as it arrives at its last point.
export const heading = ([x0, y0]: Pt, [x1, y1]: Pt): Dir => (Math.abs(x1 - x0) > Math.abs(y1 - y0) ? (x1 > x0 ? "r" : "l") : y1 > y0 ? "d" : "u")

// The points of a path of M, L, H and V commands (absolute), for a line's hit box.
export function absolute(d: string): Pt[] {
  const out: Pt[] = []
  let x = 0
  let y = 0
  for (const m of d.matchAll(/([MLHV])\s*([-\d.,\s]+)/g)) {
    const n = m[2].trim().split(/[\s,]+/).map(Number)
    if (m[1] === "H") for (const v of n) out.push([(x = v), y])
    else if (m[1] === "V") for (const v of n) out.push([x, (y = v)])
    else for (let i = 0; i + 1 < n.length; i += 2) out.push([(x = n[i]), (y = n[i + 1])])
  }
  return out
}

// A small arrowhead's three points, its tip at (x, y).
export function arrowPoints(x: number, y: number, dir: Dir): Pt[] {
  const k = 4.5
  return dir === "r"
    ? [[x, y], [x - k * 1.4, y - k * 0.8], [x - k * 1.4, y + k * 0.8]]
    : dir === "l"
      ? [[x, y], [x + k * 1.4, y - k * 0.8], [x + k * 1.4, y + k * 0.8]]
      : dir === "d"
        ? [[x, y], [x - k * 0.8, y - k * 1.4], [x + k * 0.8, y - k * 1.4]]
        : [[x, y], [x - k * 0.8, y + k * 1.4], [x + k * 0.8, y + k * 1.4]]
}

// Average advance per character, for hit boxes.
const adv = (size: number, mono?: boolean) => size * (mono ? 0.61 : 0.53)
// The box around a label (its estimated width), to make a labelled line a part. A label may break with \n.
export function around(x: number, y: number, text: string, size: number, anchor: Anchor = "start", mono?: boolean): Box {
  const lines = text.split("\n")
  const w = Math.max(...lines.map((l) => l.length)) * adv(size, mono) + 12
  const left = anchor === "start" ? x - 6 : anchor === "middle" ? x - w / 2 : x - w + 6
  return { x: left, y: y - size - 4, w, h: size + 10 + (lines.length - 1) * (size + LABEL_GAP) }
}

// A line as a part: its own span and its label, at least a finger wide.
export function flowBox(d: string, label?: string, at?: Pt, anchor: Anchor = "start", mono?: boolean): { box: Box; label?: Box } {
  const pts = absolute(d)
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const lb = label && at ? around(at[0], at[1], label, SMALL, anchor, mono) : undefined
  const x0 = Math.min(...xs, lb?.x ?? Infinity) - 6
  const y0 = Math.min(...ys, lb?.y ?? Infinity) - 4
  const x1 = Math.max(...xs, lb ? lb.x + lb.w : -Infinity) + 6
  const y1 = Math.max(...ys, lb ? lb.y + lb.h : -Infinity) + 4
  return { box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, label: lb }
}

// The story: trips with the same number play together, each number after the last.
export function schedule(g: Graph, L: Layout) {
  const legs: { d: string; n: number; len: number }[] = []
  g.edges.forEach((e, i) => {
    const pts = L.edges[i].points
    if (e.trip) legs.push({ d: pathOf(pts), n: e.trip, len: length(pts) })
    if (e.back) legs.push({ d: pathOf([...pts].reverse()), n: e.back, len: length(pts) })
  })
  const out: { d: string; at: [number, number] }[] = []
  let t = 0.3
  for (const n of [...new Set(legs.map((l) => l.n))].sort((a, b) => a - b)) {
    const group = legs.filter((l) => l.n === n)
    const dur = Math.max(...group.map((l) => 0.5 + l.len / 180))
    for (const l of group) out.push({ d: l.d, at: [t, t + dur] })
    t += dur + 0.35
  }
  return { trips: out, T: out.length ? Math.ceil(t + 0.8) : 0 }
}

// ---- The scene ----

export type Tone = "sees" | "fg" | "muted"
export type SceneText = { text: string; x: number; y: number; size: number; anchor: Anchor; weight?: number; italic?: boolean; mono?: boolean; tone: Tone }
export type SceneNode = { id: string; node: GNode; box: Box; name: SceneText; sub: SceneText[]; part?: string; topic?: string }
export type SceneGroup = { id: string; group: GGroup; box: Box; outline?: { rx: number }; divider?: string; name?: SceneText & { box: Box }; part?: string }
export type SceneEdge = {
  i: number
  from: string
  to: string
  edge: GEdge
  points: Pt[]
  d: string
  len: number
  ends: { x: number; y: number; dir: Dir }[]
  label?: { text: string; at: Pt; anchor: Anchor; mono?: boolean; box?: Box }
  dotted?: boolean
  part?: string
  ev?: EdgeEvidence[]
}
export type DiagramScene = {
  id: string
  label: string
  w: number
  h: number
  groups: SceneGroup[]
  edges: SceneEdge[]
  nodes: SceneNode[]
  trips: { d: string; at: [number, number] }[]
  T: number
  minFont: number // the smallest word, in units
}

export function buildDiagramScene(g: Graph, L: Layout): DiagramScene {
  const groups: SceneGroup[] = (g.groups ?? []).map((gr): SceneGroup => {
    const b = L.boxes[gr.id]
    // A divider's name: in the top padding ELK keeps for it (layout.ts), at the group's left.
    const lb = b.label ?? (gr.name ? { x: b.x + 2, y: b.y + 2, w: gr.name.length * SIZE.small * 0.55 + 8, h: SIZE.small + 6 } : undefined)
    const outline = gr.style === "outline"
    const name =
      gr.name && lb
        ? {
            text: gr.name,
            x: outline ? lb.x + lb.w / 2 : lb.x + 2,
            y: lb.y + lb.h - 4,
            size: SIZE.small,
            anchor: (outline ? "middle" : "start") as Anchor,
            italic: !outline,
            mono: gr.mono,
            tone: "muted" as Tone,
            box: lb,
          }
        : undefined
    return {
      id: gr.id,
      group: gr,
      box: { x: b.x, y: b.y, w: b.w, h: b.h },
      outline: outline ? { rx: gr.round ?? 6 } : undefined,
      divider: gr.style === "divider" ? `M${b.x},${b.y + b.h} H${b.x + b.w}` : undefined,
      name,
      part: gr.part,
    }
  })
  const edges: SceneEdge[] = g.edges.map((e, i): SceneEdge => {
    const pts = L.edges[i].points
    const n = pts.length
    const ends: SceneEdge["ends"] = []
    if (!e.plain) ends.push({ x: pts[n - 1][0], y: pts[n - 1][1], dir: heading(pts[n - 2], pts[n - 1]) })
    if (e.both) ends.push({ x: pts[0][0], y: pts[0][1], dir: heading(pts[1], pts[0]) })
    const lb = L.edges[i].label
    const at: Pt | undefined = lb && [lb.x + lb.w / 2, lb.y + SIZE.small + 1]
    return {
      i,
      from: e.from,
      to: e.to,
      edge: e,
      points: pts,
      d: pathOf(pts),
      len: length(pts),
      ends,
      label: e.label && at ? { text: e.label, at, anchor: "middle", mono: e.mono, box: lb } : undefined,
      dotted: e.dotted,
      part: e.part,
      ev: e.ev,
    }
  })
  const nodes: SceneNode[] = g.nodes.map((n): SceneNode => {
    const b = L.boxes[n.id]
    const size = n.size ?? SIZE.name
    const cx = b.x + b.w / 2
    const y = b.y + PAD.down + size * 0.8
    return {
      id: n.id,
      node: n,
      box: { x: b.x, y: b.y, w: b.w, h: b.h },
      name: { text: n.name, x: cx, y, size, anchor: "middle", weight: n.view ? 400 : 600, italic: !!n.view && !n.mono, mono: n.mono, tone: n.sees ? "sees" : n.view ? "muted" : "fg" },
      sub: (n.sub ?? []).map((l, i): SceneText => ({ text: l, x: cx, y: y + (i + 1) * LINE, size: SUB, anchor: "middle", mono: n.mono || n.view, tone: "muted" })),
      part: n.part,
      topic: n.topic,
    }
  })
  const { trips, T } = schedule(g, L)
  const sizes = [...nodes.flatMap((n) => [n.name.size, ...n.sub.map((s) => s.size)]), ...edges.filter((e) => e.label).map(() => SMALL), ...groups.filter((gr) => gr.name).map(() => SIZE.small)]
  return { id: g.id, label: g.label, w: W, h: Math.ceil(L.h), groups, edges, nodes, trips, T, minFont: Math.min(...sizes) }
}

// The narrowest frame, in px, at which the scene's smallest word is still FONT_FLOOR_PX.
export const legibleWidth = (vbW: number, minFont: number) => Math.ceil((vbW * FONT_FLOOR_PX) / minFont)

// ---- Static SVG ----

export const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
// An id that is safe in XML, CSS and a URL fragment.
export const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_")
const num = (v: number) => String(Math.round(v * 100) / 100)
const attrs = (o: Record<string, string | number | undefined | false>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => ` ${k}="${escapeXml(typeof v === "number" ? num(v) : String(v))}"`)
    .join("")
const textEl = (t: SceneText, cls: string, extra: Record<string, string | number | undefined> = {}) =>
  `<text${attrs({ x: t.x, y: t.y, "font-size": t.size, "text-anchor": t.anchor, "font-weight": t.weight, "font-style": t.italic ? "italic" : undefined, class: `${cls}${t.mono ? " ts-mono" : ""} ts-${t.tone}`, ...extra })}>${escapeXml(t.text)}</text>`

// The scene's styles, scoped to its own svg: CSS custom properties from the page (--fg, --muted, --accent, --border,
// --surface), each with a fallback that is crisp without them (currentColor, Canvas).
const sceneStyle = (id: string) =>
  `<style>#${id}{font-family:var(--font-sans,system-ui,-apple-system,"Segoe UI",sans-serif);color:var(--fg,currentColor)}` +
  `#${id} .ts-fg{fill:var(--fg,currentColor)}#${id} .ts-muted{fill:var(--muted,currentColor)}#${id} .ts-sees{fill:var(--accent,currentColor)}` +
  `#${id} .ts-mono{font-family:var(--font-mono,${MONO})}#${id} .ts-line{fill:none;stroke:var(--fg,currentColor);stroke-opacity:.4;stroke-width:1.1;stroke-linecap:round;stroke-linejoin:round}` +
  `#${id} .ts-dotted{stroke-dasharray:2 4}#${id} .ts-arrow{fill:var(--fg,currentColor);fill-opacity:.55}` +
  `#${id} .ts-label{stroke:var(--surface,Canvas);stroke-width:5;stroke-linejoin:round;paint-order:stroke}` +
  `#${id} .ts-group{fill:none;stroke:var(--border,currentColor);stroke-width:1.1}#${id} .ts-divider{stroke-dasharray:2 4;stroke-linecap:round}` +
  `#${id} .ts-link{text-decoration:underline;text-decoration-color:var(--border,currentColor);text-underline-offset:3px}</style>`

export type SvgOptions = { idPrefix?: string; narrow?: boolean; title?: string }

// The scene as one static, accessible SVG string: every text escaped, every node and edge marked with what it is
// (data-node, data-edge, data-ev), no script and no React. narrow: the ladder (see the top of this file).
export function renderDiagramSvg(scene: DiagramScene, opts: SvgOptions = {}): string {
  if (opts.narrow) return renderLadderSvg(sceneLadder(scene), { ...opts, title: opts.title ?? scene.label })
  const id = safeId(opts.idPrefix ?? `scene-${scene.id}`)
  const title = opts.title ?? scene.label
  const out: string[] = []
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg"${attrs({ id, viewBox: `0 0 ${W} ${scene.h}`, role: "img", "aria-labelledby": `${id}-title`, class: "teach-scene", "data-scene": scene.id, "data-vbw": W, "data-min-font": scene.minFont, "data-legible-px": legibleWidth(W, scene.minFont) })}>`,
    `<title id="${id}-title">${escapeXml(title)}</title>`,
    sceneStyle(id),
  )
  for (const gr of scene.groups) {
    out.push(`<g${attrs({ "data-group": gr.id })}>`)
    if (gr.outline) out.push(`<rect${attrs({ x: gr.box.x, y: gr.box.y, width: gr.box.w, height: gr.box.h, rx: gr.outline.rx, class: "ts-group" })}/>`)
    if (gr.divider) out.push(`<path${attrs({ d: gr.divider, class: "ts-group ts-divider" })}/>`)
    if (gr.name) out.push(textEl(gr.name, gr.part ? "ts-link" : ""))
    out.push(`</g>`)
  }
  for (const e of scene.edges) {
    const pins = (e.ev ?? []).map((x) => x.pin).join(" ")
    out.push(`<g${attrs({ "data-edge": `${e.from}>${e.to}`, "data-ev": pins || undefined, "data-part": e.part })}>`)
    out.push(`<path${attrs({ d: e.d, class: `ts-line${e.dotted ? " ts-dotted" : ""}` })}/>`)
    for (const a of e.ends) out.push(`<polygon${attrs({ points: arrowPoints(a.x, a.y, a.dir).map((p) => p.map(num).join(",")).join(" "), class: "ts-arrow" })}/>`)
    if (e.label) {
      const lines = e.label.text.split("\n")
      const [x, y] = e.label.at
      const t = { text: "", x, y, size: SMALL, anchor: e.label.anchor, mono: e.label.mono, tone: "muted" as Tone }
      if (lines.length === 1) out.push(textEl({ ...t, text: lines[0] }, "ts-label"))
      else
        out.push(
          textEl({ ...t, text: "" }, "ts-label").replace(
            "></text>",
            `>${lines.map((l, i) => `<tspan${attrs({ x, dy: i ? SMALL + LABEL_GAP : 0 })}>${escapeXml(l)}</tspan>`).join("")}</text>`,
          ),
        )
    }
    out.push(`</g>`)
  }
  for (const n of scene.nodes) {
    out.push(`<g${attrs({ id: `${id}-n-${safeId(n.id)}`, "data-node": n.id, "data-part": n.part, "data-topic": n.topic })}>`)
    out.push(textEl(n.name, n.part || n.topic ? "ts-link" : ""))
    for (const s of n.sub) out.push(textEl(s, ""))
    out.push(`</g>`)
  }
  out.push(`</svg>`)
  return out.join("")
}

// ---- The ladder: any picture, legible in a narrow frame ----

export type LadderItem = { id: string; name: string; sub?: string[]; tone?: Tone | "accent" | "alert"; mono?: boolean; role?: string }
export type LadderLink = { from: string; to: string; label?: string; both?: boolean; plain?: boolean; dotted?: boolean; role?: string; ev?: string }
export type Ladder = { id: string; label: string; items: LadderItem[]; links: LadderLink[] }

// A scene as a ladder: its names top to bottom (by partition, then as the graph lists them), its lines as lanes.
export function sceneLadder(scene: DiagramScene): Ladder {
  const order = scene.nodes.map((n, i) => ({ n, i })).sort((a, b) => (a.n.node.p ?? 0) - (b.n.node.p ?? 0) || a.i - b.i)
  return {
    id: scene.id,
    label: scene.label,
    items: order.map(({ n }): LadderItem => ({ id: n.id, name: n.node.name, sub: n.node.sub, tone: n.name.tone, mono: n.node.mono })),
    links: scene.edges.map((e): LadderLink => ({ from: e.from, to: e.to, label: e.edge.label?.replace(/\n/g, " "), both: e.edge.both, plain: e.edge.plain, dotted: e.dotted, ev: (e.ev ?? []).map((x) => x.pin).join(" ") || undefined })),
  }
}

const NAME = 15
const SMALLER = 14
const ROW_LINE = 19
const MIN_ROW = 44 // a row is at least a finger tall
const LANE = 8

// Words broken onto lines no wider than w units (a word longer than w is split by characters).
export function wrapText(s: string, w: number, size: number, mono?: boolean): string[] {
  const fits = (t: string) => textWidth(t, size, mono) <= w
  const out: string[] = []
  let cur = ""
  for (const word of s.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word
    if (fits(next)) {
      cur = next
      continue
    }
    if (cur) out.push(cur)
    cur = word
    while (!fits(cur) && cur.length > 1) {
      let k = cur.length - 1
      while (k > 1 && !fits(cur.slice(0, k))) k--
      out.push(cur.slice(0, k))
      cur = cur.slice(k)
    }
  }
  if (cur) out.push(cur)
  return out.length ? out : [""]
}

export type LadderLayout = {
  w: number
  h: number
  textX: number
  rows: { item: LadderItem; y: number; h: number; nameLines: { text: string; y: number }[]; subLines: { text: string; y: number }[]; linkLines: { link: number; text: string; y: number }[] }[]
  lanes: { link: LadderLink; i: number; x: number; y0: number; y1: number; d: string; ends: { x: number; y: number; dir: Dir }[] }[]
}

export function layoutLadder(l: Ladder, w = NARROW_W): LadderLayout {
  const index = new Map(l.items.map((it, i) => [it.id, i]))
  const links = l.links.map((k, i) => ({ k, i, a: index.get(k.from) ?? -1, b: index.get(k.to) ?? -1 })).filter((x) => x.a >= 0 && x.b >= 0 && x.a !== x.b)
  // Lanes: shortest spans nearest the names; a lane is shared by spans that don't touch.
  const lanesOf: number[] = []
  const used: [number, number][][] = []
  for (const x of [...links].sort((p, q) => Math.abs(p.a - p.b) - Math.abs(q.a - q.b) || p.i - q.i)) {
    const lo = Math.min(x.a, x.b)
    const hi = Math.max(x.a, x.b)
    let k = 0
    while (used[k]?.some(([s, t]) => !(hi < s || lo > t))) k++
    ;(used[k] ??= []).push([lo, hi])
    lanesOf[x.i] = k
  }
  const nLanes = used.length
  const textX = 8 + nLanes * LANE + 10
  const room = w - textX - 6
  let y = 4
  const rows: LadderLayout["rows"] = l.items.map((item, r) => {
    const top = y
    let cy = top + 8
    const nameLines = wrapText(item.name, room, NAME, item.mono).map((text) => ({ text, y: (cy += ROW_LINE) - 4 }))
    const subLines = (item.sub ?? []).flatMap((s) => wrapText(s, room, SMALLER, item.mono)).map((text) => ({ text, y: (cy += ROW_LINE - 1) - 4 }))
    const linkLines = links
      .filter((x) => x.a === r && x.k.label)
      .flatMap((x) => wrapText(x.k.label!, room - 12, SMALLER).map((text) => ({ link: x.i, text, y: (cy += ROW_LINE - 1) - 4 })))
    const h = Math.max(MIN_ROW, cy - top + 8)
    y = top + h
    return { item, y: top, h, nameLines, subLines, linkLines }
  })
  const anchorY = (r: number) => rows[r].nameLines[0].y - 5
  const lanes = links.map((x) => {
    const lx = textX - 10 - lanesOf[x.i] * LANE
    const start = rows[x.a].linkLines.find((t) => t.link === x.i)
    const y0 = start ? start.y - 5 : anchorY(x.a)
    const y1 = anchorY(x.b)
    // A line leaves its label (indented under its source's name) or the name itself, and arrives at the target's name.
    const x0 = textX - 4
    const d = `M${num(x0)},${num(y0)} H${num(lx)} V${num(y1)} H${num(x0)}`
    const ends: { x: number; y: number; dir: Dir }[] = []
    if (!x.k.plain) ends.push({ x: x0, y: y1, dir: "r" })
    if (x.k.both) ends.push({ x: x0, y: y0, dir: "r" })
    return { link: x.k, i: x.i, x: lx, y0, y1, d, ends }
  })
  return { w, h: Math.ceil(y + 4), textX, rows, lanes }
}

export function renderLadderSvg(l: Ladder, opts: SvgOptions = {}): string {
  const id = safeId(opts.idPrefix ?? `ladder-${l.id}`)
  const L = layoutLadder(l)
  const out: string[] = []
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg"${attrs({ id, viewBox: `0 0 ${L.w} ${L.h}`, role: "img", "aria-labelledby": `${id}-title`, class: "teach-scene teach-ladder", "data-scene": l.id, "data-vbw": L.w, "data-min-font": SMALLER, "data-legible-px": legibleWidth(L.w, SMALLER) })}>`,
    `<title id="${id}-title">${escapeXml(opts.title ?? l.label)}</title>`,
    sceneStyle(id),
    `<style>#${id} .ts-accent{fill:var(--accent,currentColor)}#${id} .ts-alert{fill:var(--alert,currentColor)}#${id} .ts-rule{stroke:var(--border,currentColor);stroke-opacity:.5;stroke-width:1}</style>`,
  )
  L.rows.forEach((row, r) => {
    if (r) out.push(`<path${attrs({ d: `M${L.textX},${row.y} H${L.w - 6}`, class: "ts-rule" })}/>`)
  })
  for (const lane of L.lanes)
    out.push(
      `<g${attrs({ "data-edge": `${lane.link.from}>${lane.link.to}`, "data-ev": lane.link.ev, "data-role": lane.link.role })}><path${attrs({ d: lane.d, class: `ts-line${lane.link.dotted || lane.link.plain ? " ts-dotted" : ""}` })}/>${lane.ends.map((a) => `<polygon${attrs({ points: arrowPoints(a.x, a.y, a.dir).map((p) => p.map(num).join(",")).join(" "), class: "ts-arrow" })}/>`).join("")}</g>`,
    )
  for (const row of L.rows) {
    const tone = row.item.tone ?? "fg"
    out.push(`<g${attrs({ id: `${id}-n-${safeId(row.item.id)}`, "data-node": row.item.id, "data-role": row.item.role })}>`)
    for (const t of row.nameLines) out.push(textEl({ text: t.text, x: L.textX, y: t.y, size: NAME, anchor: "start", weight: 600, mono: row.item.mono, tone: tone as Tone }, ""))
    for (const t of row.subLines) out.push(textEl({ text: t.text, x: L.textX, y: t.y, size: SMALLER, anchor: "start", mono: row.item.mono, tone: "muted" }, ""))
    for (const t of row.linkLines) out.push(textEl({ text: t.text, x: L.textX + 12, y: t.y, size: SMALLER, anchor: "start", tone: "muted" }, ""))
    out.push(`</g>`)
  }
  out.push(`</svg>`)
  return out.join("")
}
