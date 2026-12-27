import test from "node:test"
import assert from "node:assert/strict"
import type { CodemodeCall } from "@/components/CodemodeBox"
import {
  LANE_DIMS,
  laneLabels,
  multiplicityGeometry,
  parallelBandWidth,
  sparseBandWidth,
  stackToMultiplicity,
  type MultiplicityGeometry,
} from "@/lib/circuit-geometry"
import { lodForScale } from "@/lib/circuit-subgraph"
import { layoutCircuit, renderedMultiplicity } from "@/lib/dataflow-layout"
import { buildJsDataflow, type DataflowNode, type JsDataflowGraph } from "@/lib/js-dataflow"
import { MULTIPLICITY_KINDS, multiplicityTag, type MultiplicitySpec } from "@/lib/js-dataflow-runtime"

const mkCall = (id: number, name: string, args: string, extra?: Partial<CodemodeCall>): CodemodeCall => ({
  id,
  name,
  args,
  status: "ok",
  durationMs: 12,
  outputBytes: 256,
  ...extra,
})

const QS = { a: { type: "bool" as const }, b: { type: "bool" as const }, c: { type: "bool" as const } }
const mkSys1 = (id: number, questions: Record<string, { type: "bool" }> = QS): CodemodeCall =>
  mkCall(id, "models.classify", `{"i":${id}}`, {
    effect: "model",
    start: id * 10,
    end: id * 10 + 8,
    sys1: { model: "m", hasImages: false, imageCount: 0, stateBytes: 32, questions },
  })

const toolNode = (g: JsDataflowGraph, re: RegExp): DataflowNode => {
  const n = g.nodes.find((x) => x.kind === "tool" && re.test(x.toolName ?? x.opLabel))
  assert.ok(n, `expected a tool node matching ${re}`)
  return n
}

/** x of a routed path's last point (its M / C / V commands, as dataflow-layout writes them) */
const endX = (d: string) => {
  let x = 0
  for (const m of d.matchAll(/([MCV])([^MCV]+)/g)) {
    const v = m[2].trim().split(/[\s,]+/).map(Number)
    if (m[1] !== "V") x = v[v.length - 2]
  }
  return x
}

// ---------------------------------------------------------------------------- inference

test("copy: an output fanning out to >= 2 consumers becomes a wire-level Δ spider, never a compute stack", () => {
  const code = `
const doc = await tools.read({ path: "notes.md" });
const lines = doc.split("\\n");
const size = doc.length;
return { lines, size };
`
  const g = buildJsDataflow(code, [mkCall(1, "read", '{"path":"notes.md"}')])
  const read = toolNode(g, /^read$/)
  assert.deepEqual(read.copy, { kind: "copy", copies: 2 })
  assert.equal(read.multiplicity, undefined, "a single read is not a compute multiplicity")
  assert.equal(renderedMultiplicity(read), undefined, "copy lives on the wire, not on the node")
})

test("parallel-1d: flat Promise.all(map) over N items", () => {
  const code = `
const paths = ["a.md", "b.md", "c.md"];
const docs = await Promise.all(paths.map((p) => tools.read({ path: p })));
return docs;
`
  const calls = [1, 2, 3].map((i) => mkCall(i, "read", `{"path":"${"abc"[i - 1]}.md"}`, { start: 0, end: 10 }))
  const g = buildJsDataflow(code, calls)
  assert.deepEqual(toolNode(g, /^read$/).multiplicity, { kind: "parallel-1d", count: 3 })
  // scatter (1 -> N) and gather (N -> 1) are boundary distributors, never repeated copies of the body
  const scatter = g.nodes.find((n) => n.opClass === "scatter")
  const gather = g.nodes.find((n) => n.opClass === "gather")
  assert.ok(scatter && gather, "Promise.all(map) over a tool emits scatter and gather")
  for (const b of [scatter, gather]) {
    assert.equal(b.multiplicity, undefined, `${b.opLabel} carries no compute multiplicity`)
    assert.ok(!b.stackDepth, `${b.opLabel} carries no stack depth`)
    assert.equal(renderedMultiplicity(b), undefined)
  }
  // Static-only (no telemetry yet): the pure Promise.all(map) chip still reads as a 1-D fan-out
  const s = buildJsDataflow(`
const xs = [1, 2, 3, 4];
const ys = await Promise.all(xs.map(async (x) => x * 2));
return ys;
`)
  const mapNode = s.nodes.find((n) => n.opLabel === "Promise.all(map)")
  assert.deepEqual(mapNode?.multiplicity, { kind: "parallel-1d", count: 4 })
})

test("tensor-2d: Promise.all over N items calling models.classify with Q questions", () => {
  const code = `
const items = ["w", "x", "y", "z"];
const qs = { a: { type: "bool" }, b: { type: "bool" }, c: { type: "bool" } };
const scored = await Promise.all(items.map((it) => models.classify(m, { state: it, questions: qs })));
return scored;
`
  // Static only: N from the literal array, Q from the const questions object
  const s = toolNode(buildJsDataflow(code), /classify/)
  assert.deepEqual(s.multiplicity, { kind: "tensor-2d", rows: 4, cols: 3, rowLabel: "items", colLabel: "qs" })
  // Runtime: N from the Sys1 fan-out, Q from its heads
  const rt = toolNode(buildJsDataflow(code, [1, 2, 3, 4].map((i) => mkSys1(i))), /classify/)
  assert.equal(rt.multiplicity?.kind, "tensor-2d")
  if (rt.multiplicity?.kind === "tensor-2d") {
    assert.equal(rt.multiplicity.rows, 4)
    assert.equal(rt.multiplicity.cols, 3)
  }
  assert.equal(multiplicityTag(rt.multiplicity), "[4×3]")
})

test("tensor-nd: nested Promise.all fan-out + classify with Q questions", () => {
  const code = `
const docs = ["d1", "d2"];
const pages = ["p1", "p2", "p3"];
const qs = { a: { type: "bool" }, b: { type: "bool" } };
const grid = await Promise.all(docs.map(async (d) => Promise.all(pages.map((p) => models.classify(m, { state: d + p, questions: qs })))));
return grid;
`
  const n = toolNode(buildJsDataflow(code), /classify/)
  assert.deepEqual(n.multiplicity, { kind: "tensor-nd", dims: [2, 3, 2], dimLabels: ["docs", "pages", "qs"] })
  assert.equal(multiplicityTag(n.multiplicity), "[2×3×2]")
  // Runtime back-fills one unknown axis from the total call count (12 = 4 × 3)
  const dyn = `
const pages = ["p1", "p2", "p3"];
const grid = await Promise.all(docs.map(async (d) => Promise.all(pages.map((p) => models.classify(m, { state: p, questions: { a: {}, b: {} } })))));
return grid;
`
  const calls = Array.from({ length: 12 }, (_, i) => mkSys1(i + 1, { a: { type: "bool" }, b: { type: "bool" } }))
  const r = toolNode(buildJsDataflow(dyn, calls), /classify/)
  assert.equal(r.multiplicity?.kind, "tensor-nd")
  if (r.multiplicity?.kind === "tensor-nd") assert.deepEqual(r.multiplicity.dims, [4, 3, 2])
})

test("sequential: for / while loops become spaced tiers with an outer feedback arc", () => {
  const code = `
const acc = [];
for (let i = 0; i < 5; i++) {
  const r = await tools.bash({ command: "echo " + i });
  acc.push(r);
}
return acc;
`
  const calls = [1, 2, 3, 4, 5].map((i) => mkCall(i, "bash", `{"command":"echo ${i}"}`, { start: i * 100, end: i * 100 + 10 }))
  const g = buildJsDataflow(code, calls)
  const loop = g.nodes.find((n) => n.kind === "loop")
  assert.deepEqual(loop?.multiplicity, { kind: "sequential", steps: 5, feedback: true })
  const bash = toolNode(g, /^bash$/)
  assert.deepEqual(bash.multiplicity, { kind: "sequential", steps: 5, feedback: false })
})

test("recursive: llm_query({ recursive: true }) and self-calling helpers", () => {
  const direct = toolNode(
    buildJsDataflow(`const r = await tools.llm_query({ prompt: "plan", recursive: true, depth: 3, branching: 2 });\nreturn r;`),
    /llm_query/,
  )
  assert.deepEqual(direct.multiplicity, { kind: "recursive", depth: 3, branching: 2 })
  // Runtime args alone are enough
  const rt = toolNode(
    buildJsDataflow(`const r = await tools.llm_query(opts);\nreturn r;`, [mkCall(1, "llm_query", '{"prompt":"x","recursive":true}')]),
    /llm_query/,
  )
  assert.equal(rt.multiplicity?.kind, "recursive")
  const helper = `
async function walk(dir, n) {
  const listing = await tools.ls({ path: dir });
  if (n <= 0) return listing;
  return walk(dir + "/sub", n - 1);
}
const tree = await walk("src", 2);
return tree;
`
  const g = buildJsDataflow(helper)
  assert.equal(toolNode(g, /^ls$/).multiplicity?.kind, "recursive")
})

test("sparse: Chow escalation lights m of N, filter feeding a fan-out lights m of N", () => {
  const chow = `
const items = ["a", "b", "c", "d", "e", "f", "g", "h"];
for (const it of items) {
  const c = await models.classify(m, { state: it, questions: { q: { type: "bool" } } });
  if (c.conf < 0.6) {
    await tools.llm_query({ prompt: it });
  }
}
return "ok";
`
  const calls = [
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => mkSys1(i, { q: { type: "bool" } })),
    ...[20, 21, 22].map((i) => mkCall(i, "llm_query", `{"prompt":"${i}"}`, { start: i * 10, end: i * 10 + 5 })),
  ]
  const g = buildJsDataflow(chow, calls)
  const sys2 = toolNode(g, /llm_query/)
  assert.deepEqual(sys2.multiplicity, { kind: "sparse", active: 3, total: 8, gateLabel: "Chow" })
  assert.equal(multiplicityTag(sys2.multiplicity), "3/8")

  const filter = `
const items = ["a", "b", "c", "d", "e", "f"];
const scored = await Promise.all(items.map((it) => models.classify(m, { state: it, questions: { q: { type: "bool" } } })));
const hard = scored.filter((s) => s.conf < 0.5);
const deep = await Promise.all(hard.map((h) => tools.llm_query({ prompt: h })));
return deep;
`
  const fcalls = [
    ...[1, 2, 3, 4, 5, 6].map((i) => mkSys1(i, { q: { type: "bool" } })),
    ...[20, 21].map((i) => mkCall(i, "llm_query", `{"prompt":"${i}"}`, { start: 200, end: 210 })),
  ]
  const fg = buildJsDataflow(filter, fcalls)
  assert.deepEqual(toolNode(fg, /llm_query/).multiplicity, { kind: "sparse", active: 2, total: 6, gateLabel: "filter" })

  // While calls are still running, m < N is progress, not sparsity
  const live = fcalls.map((c) => (c.name === "llm_query" ? { ...c, status: "running" as const } : c))
  assert.notEqual(toolNode(buildJsDataflow(filter, live), /llm_query/).multiplicity?.kind, "sparse")
})

test("compositions: a sequential deck around a tensor-2d Sys1 kernel, and a Chow gate into recursive Sys2", () => {
  const code = `
const rounds = [1, 2, 3];
const items = ["w", "x", "y", "z"];
const qs = { a: { type: "bool" }, b: { type: "bool" } };
for (const r of rounds) {
  const scored = await Promise.all(items.map((it) => models.classify(m, { state: it, questions: qs })));
  if (scored.conf < 0.5) {
    await tools.llm_query({ prompt: "refine", recursive: true });
  }
}
return "ok";
`
  const g = buildJsDataflow(code)
  const loop = g.nodes.find((n) => n.kind === "loop")
  assert.equal(loop?.multiplicity?.kind, "sequential")
  assert.deepEqual(toolNode(g, /classify/).multiplicity, { kind: "tensor-2d", rows: 4, cols: 2, rowLabel: "items", colLabel: "qs" })
  assert.equal(toolNode(g, /llm_query/).multiplicity?.kind, "recursive", "recursion outranks the gate's sparsity")
  // Layout reserves room for every primitive and keeps the loop deck
  const L = layoutCircuit(g, 900)
  assert.ok(L.placedLoops.length === 1)
  const cls = L.placedNodes.find((p) => /classify/.test(p.node.toolName ?? ""))!
  assert.ok(cls.padR > 0 && cls.padT > 0, "tensor lattice padding reserved")
})

// ---------------------------------------------------------------------------- geometry

const SPECS: Record<MultiplicitySpec["kind"], MultiplicitySpec> = {
  copy: { kind: "copy", copies: 3 },
  "parallel-1d": { kind: "parallel-1d", count: 5 },
  "tensor-2d": { kind: "tensor-2d", rows: 4, cols: 3 },
  "tensor-nd": { kind: "tensor-nd", dims: [2, 3, 4] },
  sequential: { kind: "sequential", steps: 4, feedback: true },
  recursive: { kind: "recursive", depth: 3, branching: 2 },
  sparse: { kind: "sparse", active: 3, total: 8, gateLabel: "Chow" },
}
const W = 168
const H = 50
const geomOf = (k: MultiplicitySpec["kind"]) => multiplicityGeometry(SPECS[k], W, H)!

test("geometry: every primitive has an orthogonal, text-free mark signature", () => {
  assert.deepEqual([...MULTIPLICITY_KINDS].sort(), Object.keys(SPECS).sort())
  const sigs = new Map<string, string>()
  for (const k of MULTIPLICITY_KINDS) {
    const g = geomOf(k)
    assert.equal(g.kind, k)
    assert.ok(g.marks.length >= 1, `${k} draws at least one geometric mark`)
    const sig = [...g.marks].sort().join("+")
    assert.ok(!sigs.has(sig), `${k} signature ${sig} collides with ${sigs.get(sig)}`)
    sigs.set(sig, k)
  }
  // Each primitive owns a mark no other primitive draws (tensor-2d is the bare lattice; tensor-nd adds slabs)
  for (const k of MULTIPLICITY_KINDS) {
    if (k === "tensor-2d") continue
    const others = new Set(MULTIPLICITY_KINDS.filter((o) => o !== k).flatMap((o) => geomOf(o).marks))
    assert.ok(geomOf(k).marks.some((m) => !others.has(m)), `${k} has a mark unique to it`)
  }
  assert.ok(!geomOf("tensor-2d").marks.includes("slabs") && geomOf("tensor-nd").marks.includes("slabs"))
})

test("geometry: width is space (parallel lanes, sparse slots), z-depth is time (sequential tiers)", () => {
  // parallel-1d: zero z-plates, count side-by-side lanes in a tray under the box
  const par = multiplicityGeometry({ kind: "parallel-1d", count: 3 }, 260, H, "box", ["a.md", "b.md", "c.md"])!
  assert.deepEqual(par.marks, ["lanes"])
  assert.equal(par.plates.length, 0, "no z-depth plates")
  assert.equal(par.padR, 0)
  assert.equal(par.padT, 0)
  assert.equal(par.relays, 0)
  assert.ok(par.bandH >= LANE_DIMS.LANE_H, "a tray under the box")
  assert.equal(par.lanes!.length, 3)
  assert.deepEqual(par.lanes!.map((l) => l.label), ["a.md", "b.md", "c.md"])
  for (let i = 1; i < par.lanes!.length; i++) {
    const a = par.lanes![i - 1]
    const b = par.lanes![i]
    assert.equal(a.y, b.y, "lanes share one row")
    const gap = b.x - (a.x + a.w)
    assert.ok(gap >= 8 && gap <= 10, `comfortable gap (${gap})`)
  }
  for (const l of par.lanes!) {
    assert.ok(l.x >= 0 && l.x + l.w <= 260, "inside the node width")
    assert.ok(l.y >= H && l.y + l.h <= H + par.bandH, "inside the tray")
    assert.ok(l.lit)
  }
  assert.deepEqual(multiplicityGeometry({ kind: "parallel-1d", count: 3 }, 260, H)!.lanes!.map((l) => l.label), ["#1", "#2", "#3"])
  // Wide fan-outs: #1, #2, an ellipsis band, #N
  const wide = multiplicityGeometry({ kind: "parallel-1d", count: 12 }, 320, H)!
  assert.deepEqual(wide.lanes!.map((l) => l.label), ["#1", "#2", "… ×12", "#12"])
  assert.ok(wide.lanes![2].ellipsis && !wide.lanes![2].lit)
  assert.ok(wide.lanes![2].w > wide.lanes![0].w, "the ellipsis band is the widest cell")
  assert.ok(wide.truncated)
  // Width helpers: parallel / sparse widen a node, nothing else does, and maxRoom caps them
  assert.ok(parallelBandWidth({ kind: "parallel-1d", count: 3 }, 168, 900) > 168)
  assert.ok(parallelBandWidth({ kind: "parallel-1d", count: 12 }, 168, 900) > parallelBandWidth({ kind: "parallel-1d", count: 3 }, 168, 900))
  assert.equal(parallelBandWidth({ kind: "parallel-1d", count: 12 }, 168, 200), 200)
  assert.equal(parallelBandWidth({ kind: "sequential", steps: 4 }, 168, 900), 168)
  assert.ok(sparseBandWidth({ kind: "sparse", active: 3, total: 8 }, 168, 900) > 168)
  assert.equal(sparseBandWidth({ kind: "copy", copies: 2 }, 168, 900), 168)
  assert.deepEqual(laneLabels([{ args: '{"path":"logs/a.jsonl"}' }, { args: '{"path":"logs/b.jsonl"}' }]), ["a.jsonl", "b.jsonl"])
  assert.equal(laneLabels([{ args: "{}" }]), undefined)

  // sequential keeps spaced z-depth tiers with relays and the feedback arc
  const seq = geomOf("sequential")
  assert.ok(seq.plates.length >= 2 && seq.padR > 0 && seq.padT > 0, "z-depth tiers")
  assert.ok(seq.airGap >= 5, "visible air gap between tiers")
  assert.equal(seq.relays, seq.plates.length, "one k→k+1 relay per tier step")
  assert.ok(seq.feedback && seq.marks.includes("feedback"))
  assert.equal(seq.bandH, 0, "time never takes the width tray")
  assert.ok(!multiplicityGeometry({ kind: "sequential", steps: 4 }, W, H)!.feedback)
  // Legacy stack inputs map onto the grammar
  assert.deepEqual(stackToMultiplicity(6, "parallel"), { kind: "parallel-1d", count: 6 })
  assert.equal(stackToMultiplicity(1, "parallel"), undefined)
})

test("geometry: tensor lattices, recursive frames and sparse slots", () => {
  const t2 = geomOf("tensor-2d")
  assert.equal(t2.lattice?.rows, 4)
  assert.equal(t2.lattice?.cols, 3)
  assert.equal(t2.lattice?.slabs, 1)
  assert.ok(t2.lattice!.x >= W, "lattice bonds to the node's right face")
  const tn = geomOf("tensor-nd")
  assert.ok(tn.lattice!.slabs >= 2, "extra axes recede as slabs")
  assert.equal(tn.lattice!.rows, 3)
  assert.equal(tn.lattice!.cols, 4)
  const big = multiplicityGeometry({ kind: "tensor-2d", rows: 40, cols: 12 }, W, H)!
  assert.ok(big.lattice!.rows <= 6 && big.lattice!.cols <= 6 && big.lattice!.moreRows && big.lattice!.moreCols)

  const rec = geomOf("recursive")
  assert.equal(rec.frames!.length, 3)
  for (let i = 1; i < rec.frames!.length; i++) {
    const o = rec.frames![i - 1]
    const n = rec.frames![i]
    assert.ok(n.x > o.x && n.y > o.y && n.x + n.w < o.x + o.w && n.y + n.h < o.y + o.h, "each frame strictly inside its parent")
  }
  assert.equal(rec.children!.length, 2, "branching child frames inside the innermost frame")

  const sp = geomOf("sparse")
  assert.deepEqual(sp.marks, ["slots", "ghost", "lit", "gate"])
  assert.equal(sp.plates.length, 0, "no z-depth plates")
  assert.equal(sp.padR, 0)
  assert.equal(sp.padT, 0)
  assert.equal(sp.lanes!.length, 8, "min(N, 8) side-by-side slots")
  const lit = sp.lanes!.filter((l) => l.lit).length
  assert.equal(lit, 3, "m of N lit")
  assert.ok(sp.lanes!.some((l) => !l.lit), "the rest ghosted")
  for (let i = 1; i < sp.lanes!.length; i++) assert.ok(sp.lanes![i].x > sp.lanes![i - 1].x + sp.lanes![i - 1].w, "side by side, no overlap")
  assert.ok(sp.gate && sp.gate.cy <= 0 + sp.gate.r && Math.abs(sp.gate.cx - W / 2) < 1, "diamond gate on the entry")
  // m/N ratio is preserved under slot clamping, and m < N never lights every slot
  const many = multiplicityGeometry({ kind: "sparse", active: 99, total: 100 }, W, H)!
  assert.ok(many.lanes!.some((l) => !l.lit))
  assert.ok(many.truncated)
  assert.ok(multiplicityGeometry({ kind: "sparse", active: 4, total: 4 }, W, H)!.lanes!.every((l) => l.lit))
})

test("schematic LOD invariants: marks survive with zero text and keep legible size", () => {
  const schematic = lodForScale(0.2)
  assert.equal(schematic, "schematic")
  for (const k of MULTIPLICITY_KINDS) {
    const g: MultiplicityGeometry = geomOf(k)
    // The shape tag is the only text a primitive owns; it is a label, never load-bearing geometry
    assert.ok(g.marks.every((m) => !/\d/.test(m)))
    if (k === "parallel-1d" || k === "sparse") {
      assert.ok(g.bandH > 0 && g.padR === 0 && g.padT === 0, `${k} reserves a width tray, never depth`)
      assert.ok(g.lanes!.every((l) => l.w > 0 && l.h >= 12), `${k} lanes stay resolvable`)
    } else if (k !== "copy") assert.ok(g.padR > 0 && g.padT > 0, `${k} reserves layout room`)
    if (g.lattice) assert.ok(g.lattice.cell >= 3.5, "lattice cells stay resolvable")
    if (g.frames) {
      const f = g.frames
      assert.ok(f[0].w - f[f.length - 1].w >= 6, "frames stay visibly concentric")
    }
    if (g.plates.length) assert.ok(g.plates.every((p) => p.w > 0 && p.h > 0))
  }
  // Tiny nodes still produce valid geometry for every primitive
  for (const k of MULTIPLICITY_KINDS) {
    const g = multiplicityGeometry(SPECS[k], 40, 20)
    assert.ok(g && g.marks.length > 0)
  }
})

test("layout: scatter -> parallel lanes -> gather is a narrow / wide / narrow hourglass wired strand by strand", () => {
  const code = `
const paths = ["logs/a.jsonl", "logs/b.jsonl", "logs/c.jsonl"];
const files = await Promise.all(paths.map((p) => tools.read({ path: p })));
const count = files.reduce((n, f) => n + f.length, 0);
return { count };
`
  const calls = [1, 2, 3].map((i) => mkCall(i, "read", `{"path":"logs/${"abc"[i - 1]}.jsonl"}`, { start: 0, end: 10 }))
  const g = buildJsDataflow(code, calls)
  const L = layoutCircuit(g, 900)
  const sc = L.placedNodes.find((p) => p.node.opClass === "scatter")!
  const ga = L.placedNodes.find((p) => p.node.opClass === "gather")!
  const rd = L.placedNodes.find((p) => p.node.toolName === "read")!
  assert.ok(sc && ga && rd)
  assert.ok(rd.w > sc.w && rd.w > ga.w, "the parallel body is wider than its scatter and gather")
  assert.equal(rd.padR, 0)
  assert.equal(rd.padT, 0)
  assert.ok(rd.padB > 0, "lane tray under the box")
  assert.equal(sc.padB, 0)
  assert.deepEqual(rd.lanes!.map((l) => l.label), ["a.jsonl", "b.jsonl", "c.jsonl"])
  for (const l of rd.lanes!) assert.ok(l.x >= rd.x && l.x + l.w <= rd.x + rd.w && l.y + l.h <= rd.y + rd.h, "lanes inside the footprint")
  // Fan-out: one strand from the scatter to each lane column; fan-in: one strand from each lane to the gather
  const out = L.wires.filter((w) => w.from === sc.node.id && w.to === rd.node.id)
  const inn = L.wires.filter((w) => w.from === rd.node.id && w.to === ga.node.id)
  assert.equal(out.length, 3)
  assert.equal(inn.length, 3)
  assert.ok(out.every((w) => w.strand === "lit") && inn.every((w) => w.strand === "lit"))
  const ends = out.map((w) => endX(w.d))
  rd.lanes!.forEach((l, i) => assert.ok(Math.abs(ends[i] - l.cx) < 0.2, "each strand lands on its lane's column"))
  const starts = inn.map((w) => Number(/^M([-\d.]+)/.exec(w.d)![1]))
  rd.lanes!.forEach((l, i) => assert.ok(Math.abs(starts[i] - l.cx) < 0.2, "each fan-in strand leaves its lane's bottom"))
})

test("layout: sparse slots fan out lit strands and faint ghost strands; loops keep z-depth", () => {
  const filter = `
const items = ["a", "b", "c", "d", "e", "f"];
const scored = await Promise.all(items.map((it) => models.classify(m, { state: it, questions: { q: { type: "bool" } } })));
const hard = scored.filter((s) => s.conf < 0.5);
const deep = await Promise.all(hard.map((h) => tools.llm_query({ prompt: h })));
return deep;
`
  const fcalls = [
    ...[1, 2, 3, 4, 5, 6].map((i) => mkSys1(i, { q: { type: "bool" } })),
    ...[20, 21].map((i) => mkCall(i, "llm_query", `{"prompt":"${i}"}`, { start: 200, end: 210 })),
  ]
  const L = layoutCircuit(buildJsDataflow(filter, fcalls), 900)
  const sp = L.placedNodes.find((p) => p.node.multiplicity?.kind === "sparse")!
  assert.ok(sp.lanes && sp.lanes.length === 6)
  assert.equal(sp.lanes.filter((l) => l.lit).length, 2)
  const into = L.wires.filter((w) => w.to === sp.node.id && w.strand)
  assert.equal(into.length, 6, "a strand per slot")
  assert.equal(into.filter((w) => w.strand === "ghost").length, 4)
  assert.ok(into.filter((w) => w.strand === "ghost").every((w) => w.dashed), "ghost strands are dashed")

  const loop = `
const acc = [];
for (let i = 0; i < 5; i++) {
  const r = await tools.bash({ command: "echo " + i });
  acc.push(r);
}
return acc;
`
  const calls = [1, 2, 3, 4, 5].map((i) => mkCall(i, "bash", `{"command":"echo ${i}"}`, { start: i * 100, end: i * 100 + 10 }))
  const LL = layoutCircuit(buildJsDataflow(loop, calls), 900)
  const bash = LL.placedNodes.find((p) => p.node.toolName === "bash")!
  assert.equal(bash.padB, 0, "sequential time never takes the width tray")
  assert.ok(bash.padR > 0 && bash.padT > 0, "sequential keeps receding z-depth tiers")
})
