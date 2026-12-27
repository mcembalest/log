import test from "node:test"
import assert from "node:assert/strict"
import type { CodemodeCall } from "@/components/CodemodeBox"
import { buildJsDataflow } from "@/lib/js-dataflow"
import { layoutCircuit, type CircuitLayout } from "@/lib/dataflow-layout"
import type { DataflowEdge, DataflowNode, JsDataflowGraph } from "@/lib/js-dataflow-types"
import {
  COMFORT_TOUCH_PX,
  extractSubgraph,
  lodForScale,
  lodStrokeBoost,
  partitionCircuitRegions,
  pickTouchTarget,
} from "@/lib/circuit-subgraph"

const mkCall = (id: number, name: string, args: string): CodemodeCall => ({ id, name, args, status: "ok", durationMs: 12, outputBytes: 256 })

const mkNode = (id: string, extra?: Partial<DataflowNode>): DataflowNode => ({
  id,
  kind: "transform",
  opClass: "map",
  sym: "ƒ",
  varName: id,
  opLabel: "map",
  source: id,
  line: 1,
  orderGroup: 0,
  ...extra,
})

function mkGraph(nodes: DataflowNode[], links: [string, string, string?][], returns: { from: string; key?: string }[]): JsDataflowGraph {
  const edges: DataflowEdge[] = links.map(([from, to, label], i) => ({ id: `e_${i + 1}`, from, to, kind: "data", label }))
  const outDegree: Record<string, number> = {}
  for (const e of edges) outDegree[e.from] = (outDegree[e.from] ?? 0) + 1
  for (const r of returns) outDegree[r.from] = (outDegree[r.from] ?? 0) + 1
  return {
    nodes,
    edges,
    returns,
    returnKeys: returns.map((r) => r.key).filter((k): k is string => !!k),
    pureNodeCount: nodes.filter((n) => n.kind !== "tool").length,
    joinCount: nodes.filter((n) => n.kind === "join").length,
    spiderCount: Object.values(outDegree).filter((d) => d >= 2).length,
    rich: true,
    outDegree,
    parsed: true,
  }
}

/** Every placed node must have an incoming wire (entry or edge) and an outgoing wire (edge or return). */
function assertNoOrphans(layout: CircuitLayout) {
  for (const p of layout.placedNodes) {
    const id = p.node.id
    assert.ok(layout.wires.some((w) => w.to === id), `${id} has an incoming wire`)
    assert.ok(layout.wires.some((w) => w.from === id), `${id} has an outgoing wire`)
  }
}

const LOOP_CODE = `
const run = async (cmd) => (await tools.bash({ command: cmd })).output;
const wt = "/tmp/demo-repo";
const files = ["a.ts", "b.ts", "c.ts"];
const out = {};
out.head = await run(\`git -C \${wt} rev-parse --short HEAD\`);
out.hits = {};
for (const f of files) {
  const raw = await run(\`git -C \${wt} grep -n todo -- \${f} | head -n 5\`);
  out.hits[f] = raw.split("\\n").filter(Boolean).map((l) => l.trim());
}
out.docs = await run(\`git -C \${wt} ls-files docs/\`);
return out;
`
const LOOP_CALLS: CodemodeCall[] = [
  mkCall(1, "bash", '{"command":"git -C /tmp/demo-repo rev-parse --short HEAD"}'),
  mkCall(2, "bash", '{"command":"git -C /tmp/demo-repo grep -n todo -- a.ts | head -n 5"}'),
  mkCall(3, "bash", '{"command":"git -C /tmp/demo-repo grep -n todo -- b.ts | head -n 5"}'),
  mkCall(4, "bash", '{"command":"git -C /tmp/demo-repo grep -n todo -- c.ts | head -n 5"}'),
  mkCall(5, "bash", '{"command":"git -C /tmp/demo-repo ls-files docs/"}'),
]

test("lodForScale thresholds and optical stroke compensation", () => {
  assert.equal(lodForScale(0.2), "schematic")
  assert.equal(lodForScale(0.449), "schematic")
  assert.equal(lodForScale(0.45), "compact")
  assert.equal(lodForScale(0.719), "compact")
  assert.equal(lodForScale(0.72), "full")
  assert.equal(lodForScale(2.5), "full")
  assert.equal(lodForScale(Number.NaN), "schematic")
  assert.equal(lodStrokeBoost("full", 0.3), 1)
  assert.equal(lodStrokeBoost("compact", 0.6), 1.15)
  assert.equal(lodStrokeBoost("schematic", 0.1), 2.4)
  assert.equal(lodStrokeBoost("schematic", 0.44), 0.75 / 0.44)
  assert.equal(lodStrokeBoost("schematic", 0.9), 1.15)
})

test("extractSubgraph keeps internal structure and exposes upstream/downstream/return boundary ports", () => {
  const g = mkGraph(
    [
      mkNode("src", { kind: "tool", toolName: "read", sym: "○" }),
      mkNode("a"),
      mkNode("b", { kind: "join", opClass: "join", sym: "⋈" }),
      mkNode("c"),
      mkNode("side"),
      mkNode("tail"),
    ],
    [
      ["src", "a", "raw"],
      ["src", "b", "raw"],
      ["a", "b"],
      ["b", "c"],
      ["c", "tail"],
      ["a", "side"],
    ],
    [{ from: "c", key: "joined" }, { from: "tail", key: "tail" }],
  )
  const sub = extractSubgraph(g, ["a", "b", "c", "side", "missing"], { title: "Stage 2" })
  assert.equal(sub.title, "Stage 2")
  assert.deepEqual(sub.memberIds, ["a", "b", "c", "side"])
  assert.deepEqual(
    sub.graph.edges.map((e) => `${e.from}>${e.to}`),
    ["a>b", "b>c", "a>side"],
  )
  assert.equal(sub.boundaryInputs.length, 1)
  assert.equal(sub.boundaryInputs[0].nodeId, "src")
  assert.deepEqual(sub.boundaryInputs[0].memberIds, ["a", "b"])
  assert.deepEqual(sub.boundaryInputs[0].edgeLabels, ["raw"])
  const outIds = sub.boundaryOutputs.map((p) => p.nodeId)
  assert.deepEqual(outIds, ["tail", "RETURN"])
  assert.deepEqual(sub.boundaryOutputs[1].edgeLabels, ["return.joined"])
  // c feeds both the downstream node and the script return; side is an internal sink
  assert.deepEqual(
    sub.graph.returns.map((r) => `${r.from}:${r.key ?? ""}`),
    ["c:tail", "c:return.joined", "side:"],
  )
  assert.equal(sub.graph.outDegree.c, 2)
  assert.equal(sub.graph.outDegree.a, 2)
  assert.equal(sub.graph.joinCount, 1)

  const layout = layoutCircuit(sub.graph, 600)
  assert.equal(layout.placedNodes.length, 4)
  assertNoOrphans(layout)
  // nodes fed only from outside become roots wired from the entry terminal
  assert.ok(layout.wires.some((w) => w.kind === "entry" && w.to === "a"))
})

test("loop decks become unpackable regions whose extracted subcircuit lays out as a standalone loop deck", () => {
  const g = buildJsDataflow(LOOP_CODE, LOOP_CALLS)
  const layout = layoutCircuit(g, 720)
  assert.ok(layout.placedLoops.length >= 1, "loop deck enclosure is placed")
  const regions = partitionCircuitRegions(g, layout)
  const loop = regions.find((r) => r.kind === "loop")
  assert.ok(loop, "loop region present")
  assert.ok(loop.nodeIds.length >= 2)
  assert.match(loop.title, /^Loop /)
  assert.match(loop.signature, /k=1→3/)

  const sub = extractSubgraph(g, loop.nodeIds, { title: loop.title })
  const loopNode = sub.graph.nodes.find((n) => n.kind === "loop")
  assert.ok(loopNode?.loopInfo)
  assert.ok(loopNode.loopInfo.bodyNodeIds.every((id) => loop.nodeIds.includes(id)), "loop body filtered to members")
  assert.ok(sub.boundaryOutputs.length >= 1, "loop output crosses the boundary")
  const subLayout = layoutCircuit(sub.graph, 600)
  assert.equal(subLayout.placedLoops.length, 1)
  assertNoOrphans(subLayout)
  // A region equal to the whole subgraph is not offered again inside the unpacked modal
  assert.ok(!partitionCircuitRegions(sub.graph, subLayout).some((r) => r.nodeIds.length === sub.graph.nodes.length))
})

function wideGraph() {
  // 3 roots -> 4 parallel transforms -> join -> 3 tails -> gather: 5 layers, 12 nodes
  const nodes = [
    mkNode("r1", { kind: "tool", toolName: "read", sym: "○" }),
    mkNode("r2", { kind: "tool", toolName: "read", sym: "○" }),
    mkNode("r3", { kind: "tool", toolName: "sql", sym: "○" }),
    mkNode("m1"),
    mkNode("m2", { opClass: "filter" }),
    mkNode("m3", { opClass: "regex" }),
    mkNode("m4"),
    mkNode("j", { kind: "join", opClass: "join", sym: "⋈" }),
    mkNode("t1"),
    mkNode("t2"),
    mkNode("t3"),
    mkNode("g", { kind: "bundle", opClass: "gather", sym: "∐" }),
  ]
  const links: [string, string][] = [
    ["r1", "m1"],
    ["r1", "m2"],
    ["r2", "m3"],
    ["r3", "m4"],
    ["m1", "j"],
    ["m2", "j"],
    ["m3", "j"],
    ["m4", "j"],
    ["j", "t1"],
    ["j", "t2"],
    ["j", "t3"],
    ["t1", "g"],
    ["t2", "g"],
    ["t3", "g"],
  ]
  return mkGraph(nodes, links, [{ from: "g", key: "out" }])
}

test("wide circuits partition into coherent layer stages with structural signatures", () => {
  const g = wideGraph()
  const layout = layoutCircuit(g, 600)
  const stages = partitionCircuitRegions(g, layout).filter((r) => r.kind === "stage")
  assert.ok(stages.length >= 2, "at least two stages")
  const covered = new Set(stages.flatMap((s) => s.nodeIds))
  assert.equal(covered.size, g.nodes.length, "stages cover every node exactly")
  assert.equal(stages.reduce((n, s) => n + s.nodeIds.length, 0), g.nodes.length)
  assert.equal(stages[0].title, "Stage 1")
  assert.match(stages[0].signature, /\d+ parallel/)
  assert.ok(stages.some((s) => /join/.test(s.signature)), "join stage is labelled")
  for (const s of stages) {
    const sub = extractSubgraph(g, s.nodeIds, { title: s.title })
    assertNoOrphans(layoutCircuit(sub.graph, 400))
  }
})

test("pickTouchTarget unpacks regions at bird's-eye scale and selects nodes at readable scale", () => {
  const g = buildJsDataflow(LOOP_CODE, LOOP_CALLS)
  const layout = layoutCircuit(g, 720)
  const regions = partitionCircuitRegions(g, layout)
  const deck = layout.placedLoops[0]
  const cx = deck.x + deck.w / 2
  const cy = deck.y + deck.h / 2
  const far = pickTouchTarget(cx, cy, 0.3, g, layout, regions)
  assert.equal(far?.kind, "region")
  assert.equal(far?.kind === "region" && far.region.kind, "loop")

  const member = layout.placedNodes.find((p) => deck.memberIds.includes(p.node.id))!
  const mx = member.x + (member.w - member.padR) / 2
  const my = member.y + member.padT + (member.h - member.padT) / 2
  const close = pickTouchTarget(mx, my, 1, g, layout, regions)
  assert.equal(close?.kind, "node")
  assert.equal(close?.kind === "node" && close.node.id, member.node.id)
  assert.equal(pickTouchTarget(-500, -500, 1, g, layout, regions), null)
})

test("pickTouchTarget resolves dense tiny clusters to their stage region", () => {
  const g = wideGraph()
  const layout = layoutCircuit(g, 600)
  const regions = partitionCircuitRegions(g, layout)
  const m1 = layout.placedNodes.find((p) => p.node.id === "m1")!
  const m2 = layout.placedNodes.find((p) => p.node.id === "m2")!
  const scale = 0.2
  assert.ok(Math.min(m1.w, m1.h) * scale < COMFORT_TOUCH_PX)
  const x = (m1.x + m1.w + m2.x) / 2
  const y = m1.y + m1.padT + (m1.h - m1.padT) / 2
  const pick = pickTouchTarget(x, y, scale, g, layout, regions)
  assert.equal(pick?.kind, "region")
  assert.ok(pick?.kind === "region" && pick.region.nodeIds.includes("m1") && pick.region.nodeIds.includes("m2"))
  // Same tap at readable scale is a precise single-node hit (or nothing between boxes)
  const precise = pickTouchTarget(m1.x + 4, y, 1, g, layout, regions)
  assert.equal(precise?.kind === "node" && precise.node.id, "m1")
})
