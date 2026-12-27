// Draws one of How Log works' pictures from its graph (./graphs.ts) and ELK's layout of it (./layout.json, written by
// ./layout.ts): every position, bend and label place comes from ELK, and every box, path and arrowhead from
// ./scene.ts (buildDiagramScene), the one geometry the static docs serialize too (renderDiagramSvg); this file only
// turns the scene into React SVG. A name is text in its box, an edge is ELK's orthogonal route as a hairline path with
// a small arrowhead, a label sits where ELK put it, and a dot rides the routed path itself (kit Trip), in story order.
import type { Topic } from "@/lib/teach"
import { Flow, Live, MONO, Name as Text, PartLink, Pic, To, Trip } from "./kit"
import { GRAPH } from "./graphs"
import LAYOUT from "./layout.json"
import { buildDiagramScene, type Layout, type SceneNode, type SceneText } from "./scene"

const LAYOUTS = LAYOUT as unknown as Record<string, Layout>
const TONE = { sees: "fill-brand-text", muted: "fill-muted-foreground", fg: "fill-foreground" } as const

function Words({ t, link }: { t: SceneText; link?: boolean }) {
  return (
    <Text
      link={link}
      x={t.x}
      y={t.y}
      textAnchor={t.anchor}
      fontSize={t.size}
      fontWeight={t.weight}
      fontStyle={t.italic ? "italic" : undefined}
      fontFamily={t.mono ? MONO : undefined}
      className={TONE[t.tone]}
    >
      {t.text}
    </Text>
  )
}

function Name({ n }: { n: SceneNode }) {
  const body = (
    <g>
      <Words t={n.name} link={!!(n.part || n.topic)} />
      {n.sub.map((l) => (
        <text key={l.text} x={l.x} y={l.y} textAnchor={l.anchor} fontSize={l.size} fontFamily={l.mono ? MONO : undefined} className={TONE[l.tone]}>
          {l.text}
        </text>
      ))}
    </g>
  )
  if (n.part) return <PartLink id={n.part} b={n.box} rx={6}>{body}</PartLink>
  if (n.topic) return <To topic={n.topic as Topic} b={n.box} rx={6}>{body}</To>
  return body
}

// rates: requests in the last hour per edge, keyed "from>to" (the Services tab passes /api/services' counts).
export function Diagram({ id, rates }: { id: string; rates?: Record<string, number> }) {
  const scene = buildDiagramScene(GRAPH.get(id)!, LAYOUTS[id])
  return (
    <Pic h={scene.h} label={scene.label} T={scene.T}>
      {scene.groups.map((gr) => {
        const name = gr.name && <Words t={gr.name} link={!!gr.part} />
        return (
          <g key={gr.id}>
            {gr.outline && <rect x={gr.box.x} y={gr.box.y} width={gr.box.w} height={gr.box.h} rx={gr.outline.rx} strokeWidth={1.1} className="fill-none stroke-foreground/35" />}
            {gr.divider && <path d={gr.divider} strokeWidth={1.1} strokeDasharray="2 4" strokeLinecap="round" className="fill-none stroke-foreground/35" />}
            {name && gr.name && (gr.part ? <PartLink id={gr.part} b={gr.name.box} rx={6}>{name}</PartLink> : name)}
          </g>
        )
      })}
      {scene.edges.map((e) => (
        <Flow key={e.i} d={e.d} ends={e.ends} label={e.label?.text} at={e.label?.at} anchor={e.label?.anchor} mono={e.label?.mono} dotted={e.dotted} part={e.part} />
      ))}
      {scene.nodes.map((n) => (
        <Name key={n.id} n={n} />
      ))}
      {rates && scene.edges.map((e) => <Live key={`live${e.i}`} d={e.d} len={e.len} n={rates[`${e.from}>${e.to}`] ?? 0} />)}
      {scene.trips.map((t, i) => (
        <Trip key={i} d={t.d} at={t.at} />
      ))}
    </Pic>
  )
}
