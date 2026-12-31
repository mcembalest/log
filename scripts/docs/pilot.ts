// The docs' figures, drawn by the app's own code instead of a hand-written docs copy (Docs Phase B: the Phase A pilot,
// at parity, replacing scripts/docs/circuit.ts, codemode-wiring.ts and architecture-graph.ts's viewpoints):
//   - Teach graphs: How Log works' graphs (web/src/components/teach/graphs.ts, laid out in layout.json) through the same
//     scene.ts geometry the app's Diagram.tsx draws, each with its typed edge evidence (GEdge.ev). The Whole on
//     #system-map; the #architecture viewpoints draw the canonical graphs for their subject (TEACH_FIGURES).
//   - Code Mode circuits: synthetic scripts and synthetic calls (CIRCUITS), parsed by the real web/src/lib/js-dataflow.ts,
//     laid out by dataflow-layout.ts, their multiplicity marks from circuit-geometry.ts (#73's grammar), in
//     circuit-styles.css's classes (ink, --accent for model calls, --alert for writes and gates). codemode-map.ts
//     draws docs/codemode-map.svg (README.md) from scripts of its own.
// Each figure is inline SVG plus a <details> text alternative (names, lines, evidence pins), and a ladder for narrow
// frames, so no word is under 11px at 320px and nothing scrolls sideways. The docs never chain words with middots: a
// source's " · " list (a graph name, a SQL plan label) is drawn with commas (noMiddot). Deterministic: no clock, no
// randomness, no home folder, no database; build-docs.ts --check verifies it (verifyFigures).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GRAPH, type GEdge, type Graph } from "../../web/src/components/teach/graphs.ts";
import {
	buildDiagramScene,
	escapeXml as esc,
	FONT_FLOOR_PX,
	legibleWidth,
	renderDiagramSvg,
	renderLadderSvg,
	safeId,
	type Layout,
	type Ladder,
	type LadderItem,
} from "../../web/src/components/teach/scene.ts";
import { buildJsDataflow, type DataflowNode, type JsDataflowGraph } from "../../web/src/lib/js-dataflow.ts";
import { layoutCircuit, nodeDepthVariant, renderedMultiplicity, type CircuitLayout } from "../../web/src/lib/dataflow-layout.ts";
import { boundaryShape, laneLabels, multiplicityGeometry, SQL_DIMS, SYS1_DIMS, TRAP_INSET, trapezoidPath } from "../../web/src/lib/circuit-geometry.ts";
import { multiplicityTag } from "../../web/src/lib/js-dataflow-runtime.ts";
import type { CodemodeCall, Sys1Fanout } from "../../web/src/lib/js-dataflow-types.ts";
import type { SqlPlan, SqlPlanNode } from "../../web/src/lib/sql-plan.ts";
import { OVERVIEW_LAYOUT, overviewLayout } from "./inputs.ts";
import { codemodeMapProblems, drawCodemodeMap, type MapView } from "./codemode-map.ts";
import { placeSqlPlan, placeSys1Heads, role } from "./placement.ts";
import { codeLines, highlightJs } from "./highlight.ts";
import { docsThemeCss, FRAME_EDGE, PROFILE, type PublicationProfile, standaloneTokens } from "./theme.ts";

const ROOT = join(import.meta.dirname, "../..");
const n2 = (v: number) => String(Math.round(v * 100) / 100);
// A source's middot list, as the docs write a list: with commas.
export const noMiddot = (s: string) => s.replace(/\s*·\s*/g, ", ");

// ---- Shared: a figure with a wide drawing, a narrow ladder, and its text alternative ----

// The docs frame at a 320px viewport: .wrap is 91% wide under 760px (style.css), main has no side padding, and
// the scheme's hairline takes one edge on either side. verifyFigures checks the CSS uses the same token.
export const NARROW_VIEWPORT = 320;
export const frameAt = (viewport: number) => Math.floor(viewport * 0.91) - 2 * FRAME_EDGE;

// A Code Mode figure also shows its script: a header bar of Both | Diagram | Code toggles (client.js flips data-mode),
// the source left of the diagram in Both on a wide screen, stacked on a narrow one, each alone at full width otherwise.
export type FigureCode = { label: string; source: string };
export const FIGURE_VIEWS = ["both", "diagram", "code"] as const;

export type FigureScheme = "secondary";

// Both puts the script beside its diagram only where each keeps its room: the code at least CODE_MIN_PX, the diagram its
// own legible width (so the wide drawing, not the ladder, shows beside the code). Narrower, the code stacks above a
// full-width diagram. One rule per figure, because each circuit's legible width is its own.
export const CODE_MIN_PX = 280;
export const sideBySideAt = (legiblePx: number) => Math.max(640, CODE_MIN_PX + legiblePx + FRAME_EDGE);
const bothRule = (id: string, legiblePx: number) =>
	`@container (min-width: ${sideBySideAt(legiblePx)}px) { #${id}[data-mode="both"] .fig-split { grid-template-columns: minmax(${CODE_MIN_PX}px, 2fr) minmax(${legiblePx}px, 3fr); } #${id}[data-mode="both"] .fig-pane-code { border-bottom: 0; border-right: var(--hairline) solid var(--frame); } }`;

const figure = (id: string, kind: "teach" | "circuit", wide: string, narrow: string, legiblePx: number, details: string, caption?: string, code?: FigureCode, scheme?: FigureScheme) => {
	// The wide drawing only where its smallest word is at least 11px (measured on its own pane); the ladder elsewhere.
	const drawing = `<div class="fig-wide">${wide}</div><div class="fig-narrow">${narrow}</div>`;
	const body = code
		? `<div class="fig-bar"><span class="fig-bar-label">${esc(code.label)}</span><div class="fig-views" role="group" aria-label="Show">` +
			FIGURE_VIEWS.map((v) => `<button type="button" data-view="${v}" aria-pressed="${v === "both"}">${v[0].toUpperCase()}${v.slice(1)}</button>`).join("") +
			`</div></div><div class="fig-split"><div class="fig-pane-code" data-pane="code"><pre><code>${codeLines(highlightJs(code.source))}</code></pre></div><div class="fig-pane-diagram" data-pane="diagram">${drawing}</div></div>`
		: drawing;
	return (
		`<figure class="fig" id="${id}" data-fig="${kind}" data-legible-px="${legiblePx}"${code ? ' data-mode="both"' : ""}${scheme ? ` data-scheme="${scheme}"` : ""}>` +
		`<style>@container (min-width: ${legiblePx}px) { #${id} .fig-wide { display: block; } #${id} .fig-narrow { display: none; } }${code ? bothRule(id, legiblePx) : ""}</style>` +
		body +
		details +
		(caption ? `<figcaption>${esc(caption)}</figcaption>` : "") +
		`</figure>`
	);
};

const repoLink = (repo: string, pin: string) => {
	const [file, sym] = pin.split(/[#:]/);
	return `<a href="${esc(`${repo}/blob/main/${file}`)}"><code>${esc(file)}</code> <code>${esc(sym ?? "")}</code></a>`;
};

// ---- Teach graphs ----

const LAYOUTS = JSON.parse(readFileSync(join(ROOT, "web/src/components/teach/layout.json"), "utf8")) as Record<string, Layout>;

// Which canonical graph each docs figure draws: the Whole on #system-map, then the #architecture viewpoints.
export const TEACH_FIGURES = [
	{ id: "pilot-whole", graph: "log" },
	{ id: "fig-artifacts", graph: "artifacts" },
	{ id: "fig-todos", graph: "todos" },
	{ id: "fig-usage", graph: "usage" },
	{ id: "fig-workers", graph: "workers" },
	{ id: "fig-job", graph: "job" },
	{ id: "fig-memory", graph: "memory" },
	{ id: "fig-message", graph: "message" },
	{ id: "fig-services-in", graph: "services-in" },
	{ id: "fig-services-up", graph: "services-up" },
] as const;

// A graph as the docs draw it: the same names, edges, evidence and layout, its middot lists with commas.
export function teachGraph(id: string): Graph {
	const g = GRAPH.get(id);
	if (!g) throw new Error(`teach graph ${id} is missing`);
	if (!LAYOUTS[id]) throw new Error(`teach graph ${id} has no layout in layout.json`);
	return {
		...g,
		label: noMiddot(g.label),
		nodes: g.nodes.map((n) => ({ ...n, name: noMiddot(n.name), sub: n.sub?.map(noMiddot) })),
		edges: g.edges.map((e) => ({ ...e, label: e.label === undefined ? undefined : noMiddot(e.label) })),
		groups: g.groups?.map((gr) => ({ ...gr, name: gr.name === undefined ? undefined : noMiddot(gr.name) })),
	};
}

// The glyph between an edge's ends in a text alternative: a plain edge is a home, not a flow, so an em dash; an arrow
// only for a real flow, ↔ when it runs both ways.
export const edgeGlyph = (e: Pick<GEdge, "plain" | "both">) => (e.plain ? "—" : e.both ? "↔" : "→");
export const edgeText = (from: string, to: string, e: Pick<GEdge, "plain" | "both" | "label">) =>
	`${from} ${edgeGlyph(e)} ${to}${e.label ? `: ${e.label.replace(/\n/g, " ")}` : e.plain ? " (a home, not a flow)" : ""}`;

export function teachFigure(figId: string, graphId: string, repo: string, caption?: string): string {
	const g = teachGraph(graphId);
	const scene = buildDiagramScene(g, LAYOUTS[g.id]);
	const wide = renderDiagramSvg(scene, { idPrefix: `${figId}-svg` });
	const narrow = renderDiagramSvg(scene, { idPrefix: `${figId}-ladder`, narrow: true });
	const name = new Map(g.nodes.map((n) => [n.id, n.name]));
	const nodes = g.nodes
		.map((n) => `<li data-node="${esc(n.id)}"><span>${esc(n.name)}</span>${n.part ? ` <code>${esc(n.part)}</code>` : n.topic ? ` <code>${esc(n.topic)}</code>` : ""}</li>`)
		.join("");
	const edges = g.edges
		.map((e) => {
			const pins = (e.ev ?? [])
				.map((x) => `<li data-pin="${esc(x.pin)}">${repoLink(repo, x.pin)} <span>${esc(x.rel)}, ${esc(x.level)}</span>${x.witness ? ` <span>witness</span> ${repoLink(repo, x.witness)}` : ""}</li>`)
				.join("");
			const glyph = edgeGlyph(e);
			return `<li data-edge="${esc(`${e.from}>${e.to}`)}" data-glyph="${glyph}"><span>${esc(edgeText(name.get(e.from) ?? e.from, name.get(e.to) ?? e.to, e))}</span>${pins ? `<ul class="fig-pins">${pins}</ul>` : ""}</li>`;
		})
		.join("");
	const details = `<details class="fig-details"><summary>Names and evidence (${g.nodes.length} names, ${g.edges.length} lines)</summary><h3>Names</h3><ul class="fig-list">${nodes}</ul><h3>Lines and their evidence</h3><ul class="fig-list">${edges}</ul><p class="fig-pins">${repoLink(repo, `web/src/components/teach/graphs.ts#${graphId === "log" ? "log" : "GRAPHS"}`)}</p></details>`;
	return figure(figId, "teach", wide, narrow, legibleWidth(scene.w, scene.minFont), details, caption);
}

export const wholeFigure = (repo: string) => teachFigure("pilot-whole", "log", repo);

// ---- Code Mode circuits: synthetic scripts through the real parser ----

const call = (id: number, name: string, args: object, extra: Partial<CodemodeCall> = {}): CodemodeCall => ({
	id,
	name,
	args: JSON.stringify(args),
	status: "ok",
	durationMs: 12,
	outputBytes: 256,
	start: id * 10,
	end: id * 10 + 8,
	...extra,
});
type Questions = NonNullable<CodemodeCall["sys1"]>["questions"];
const sys1 = (id: number, questions: Questions, extra: Partial<CodemodeCall> = {}) =>
	call(id, "models.classify", { item: id }, { effect: "model", sys1: { model: "sys1", hasImages: false, imageCount: 0, stateBytes: 64, questions }, ...extra });

const triageQuestions = `  urgent: { type: "bool", instructions: "Urgent?", criteria: { true: "Now", false: "Later" } },
  topic: { type: "choice", instructions: "Pick a topic",
    criteria: { bug: "Defect", idea: "Suggestion", chore: "Maintenance" } }`;

// Synthetic and public: no real paths, people or data. It exercises fork/join (Promise.all over reads), a parallel
// Sys1 classify that is a tensor (items × questions), a sequential refinement loop, a write, and a sparse escalation
// of the uncertain cases only (a confidence threshold, Chow's rule), each a primitive of #73's grammar.
export const CODEMODE_FIXTURE = `const paths = ["notes/a.md", "notes/b.md", "notes/c.md"];
const docs = await Promise.all(paths.map((p) => tools.read({ path: p })));
const items = docs.flatMap((d) => d.split("\\n\\n"));
const qs = {
${triageQuestions}
};
const scored = await Promise.all(items.map((it) => models.classify(m, { state: { item: it }, questions: qs })));
let draft = scored.map((s) => s.answers.topic.choice).join("\\n");
for (let round = 0; round < 3; round++) {
  draft = await tools.llm_query({ prompt: "refine: " + draft });
}
await tools.write({ path: "triage.md", content: draft });
const topics = scored.map((s, i) => ({ item: items[i], ...s.answers.topic }));
const hard = topics.filter((t) => t.confidence < 0.6);
const escalated = await Promise.all(hard.map((t) => tools.llm_query({ prompt: t.item })));
return { draft, escalated };`;

const QUESTIONS: Questions = { urgent: { type: "bool" }, topic: { type: "choice", labels: ["bug", "idea", "chore"] } };
// The calls a run of the fixture would record, with fixed ids and times (no clock).
export const CODEMODE_CALLS: CodemodeCall[] = [
	...[1, 2, 3].map((i) => call(i, "read", { path: `notes/${"abc"[i - 1]}.md` }, { effect: "read", start: 0, end: 10 })),
	...[4, 5, 6, 7, 8, 9].map((i) => sys1(i, QUESTIONS, { start: 10, end: 20 })),
	...[20, 21, 22].map((i) => call(i, "llm_query", { prompt: `refine ${i - 19}` }, { effect: "model" })),
	call(30, "write", { path: "triage.md" }, { effect: "write" }),
	...[40, 41].map((i) => call(i, "llm_query", { prompt: `item ${i - 39}` }, { effect: "model", start: 400, end: 430 })),
];

export type CircuitSpec = { script: string; calls: CodemodeCall[]; caption: string; label: string; maxNodeWidth?: number; scheme?: FigureScheme; expect: { tools: string[]; multiplicity?: string[]; effects?: string[] } };

// The Code Mode guide's circuits, one per section (build-docs.ts places each under its heading). Every caption says
// what the parsed circuit shows; --check proves each script still parses and draws what its caption claims (expect).
export const CIRCUITS: Record<string, CircuitSpec> = {
	boundary: {
		label: "context boundary",
		script: `const notes = await tools.read({ path: "notes/inbox.md" });
const rows = await tools.sql({ query: "select id, title from issues where open" });
const log = await tools.bash({ command: "git log --oneline -20" });
const open = rows.filter((r) => notes.includes(r.title));
return { summary: open.length + " open, " + log.split("\\n").length + " commits" };`,
		calls: [call(1, "read", { path: "notes/inbox.md" }, { effect: "read" }), call(2, "sql", { query: "select id, title from issues where open" }, { effect: "read" }), call(3, "bash", { command: "git log --oneline -20" }, { effect: "read" })],
		caption: "The script reads a file, queries a table and runs a command inside the sandbox, then joins them there. Only the one-line summary it returns enters the thread’s context.",
		expect: { tools: ["read", "sql", "bash"], effects: ["read"] },
	},
	parallel: {
		label: "scatter, gather and reduce",
		script: `const paths = ["logs/a.jsonl", "logs/b.jsonl", "logs/c.jsonl"];
const files = await Promise.all(paths.map((p) => tools.read({ path: p })));
const count = files.reduce((n, f) => n + f.split("\\n").filter((l) => l.includes("error")).length, 0);
return { count };`,
		calls: [1, 2, 3].map((i) => call(i, "read", { path: `logs/${"abc"[i - 1]}.jsonl` }, { effect: "read", start: 0, end: 10 })),
		caption: "Read three files in parallel. Promise.all gathers the results in input order, then reduce counts the matching records.",
		expect: { tools: ["read"], multiplicity: ["parallel-1d"] },
	},
	sql: {
		label: "SQL inside JavaScript",
		script: `const top = await tools.sql({ query: "select i.id, i.title, count(c.sha) as n from issues i join commits c on c.issue = i.id group by i.id order by n desc limit 12" });
return { top };`,
		calls: [call(1, "sql", { query: "select i.id, i.title, count(c.sha) as n from issues i join commits c on c.issue = i.id group by i.id order by n desc limit 12" }, { effect: "read" })],
		caption: "This query joins issues with commits and keeps the 12 most active issues. The parser unpacks it into its relational plan inside the node and in the list below; with DuckDB profiling on, Log also shows row counts and timing for each operation.",
		expect: { tools: ["sql"] },
	},
	sys1: {
		label: "System One typed questions",
		script: `const items = await tools.read({ path: "inbox.json" }).then(JSON.parse);
const qs = {
${triageQuestions},
  effort: { type: "score", instructions: "Estimate effort", criteria: ["Small", "Medium", "Large"] }
};
const answers = await Promise.all(items.map((it) => models.classify(m, { state: { item: it }, questions: qs })));
const ranked = items.map((item, i) => ({ item, ...answers[i].answers }))
  .sort((a, b) => b.urgent.probability - a.urgent.probability).slice(0, 5);
return { ranked };`,
		calls: [
			call(1, "read", { path: "inbox.json" }, { effect: "read" }),
			...[2, 3, 4, 5].map((i) => sys1(i, { ...QUESTIONS, effort: { type: "score" } }, { start: 20, end: 30 })),
		],
		caption: "Ask three independent questions about every item: System One answers each item and question, a tensor of typed answers and probabilities, and the script ranks the records by them.",
		expect: { tools: ["models.classify"], multiplicity: ["tensor-2d"], effects: ["model"] },
	},
	branch: {
		label: "escalate only uncertain cases",
		// Keep both fan-outs in the same circuit view as scatter and replay at the 320px font floor.
		maxNodeWidth: 228,
		script: `const items = ["a", "b", "c", "d", "e", "f", "g", "h"];
const keep = { type: "bool", instructions: "Keep this item?",
  criteria: { true: "Useful", false: "Irrelevant" } };
const scores = await Promise.all(items.map(item =>
  models.classify(m, { state: { item }, questions: { keep } })));
const uncertain = items.filter((item, i) => {
  const p = scores[i].answers.keep.probability;
  return Math.max(p, 1 - p) < 0.6;
});
const out = await Promise.all(uncertain.map(prompt => tools.llm_query({ prompt })));
return { out };`,
		calls: [
			...[1, 2, 3, 4, 5, 6, 7, 8].map(i => sys1(i, { keep: { type: "bool" } }, { start: 0, end: 10 })),
			...["a", "h"].map((prompt, i) => call(9 + i, "llm_query", { prompt }, { effect: "model", start: 10, end: 20 })),
		],
		caption: "The script checks the classifier’s confidence against a threshold. Only the uncertain cases, 2 of 8 here, go to the second model.",
		expect: { tools: ["models.classify", "llm_query"], multiplicity: ["parallel-1d", "sparse"] },
	},
	recursive: {
		label: "recursive sub-calls",
		script: `const plan = await tools.llm_query({ prompt: "split the audit into parts", recursive: true, depth: 3, branching: 2 });
return { plan };`,
		calls: [call(1, "llm_query", { prompt: "split the audit into parts", recursive: true }, { effect: "model" })],
		caption: "A recursive System Two call: a child can run its own script, three levels deep and two wide here, and every call shares the original script’s limits on calls and spending.",
		expect: { tools: ["llm_query"], multiplicity: ["recursive"] },
	},
	replay: {
		label: "durable execution and replay",
		script: `const a = await tools.read({ path: "notes/a.md" });
const b = await tools.read({ path: "notes/b.md" });
await tools.write({ path: "notes/merged.md", content: a + b });
return { merged: true };`,
		calls: [
			call(1, "read", { path: "notes/a.md" }, { effect: "read" }),
			call(2, "read", { path: "notes/b.md" }, { effect: "read" }),
			call(3, "write", { path: "notes/merged.md" }, { effect: "write", status: "cancelled", error: "interrupted by a restart" }),
		],
		caption: "After a restart, Log reuses the saved results of both reads and can retry an unfinished read. The write was interrupted, so the script receives an interruption notice instead of a second write.",
		expect: { tools: ["read", "write"], effects: ["read", "write"] },
	},
	pilot: {
		label: "synthetic triage script",
		script: CODEMODE_FIXTURE,
		calls: CODEMODE_CALLS,
		caption: "A synthetic script and its synthetic calls, drawn by Log’s own parser and layout: three reads in parallel, a classifier over every item and question, three refinement rounds, one write, and a second model only for the uncertain items.",
		expect: { tools: ["read", "models.classify", "llm_query", "write"], multiplicity: ["parallel-1d", "tensor-2d", "sequential", "sparse"], effects: ["read", "write", "model"] },
	},
};

// The classify section draws harness/llm-query.test.ts's own script (build-docs.ts reads it), with the two calls that
// test records: the classifier chooses "yes", and the second model gets "Synthesize: yes".
export const classifySpec = (script: string): CircuitSpec => ({
	label: "models.classify and models.complete",
	script,
	calls: [
		sys1(1, { keep: { type: "choice", labels: ["yes", "no"] } }),
		call(2, "models.complete", { prompt: "Synthesize: yes" }, { effect: "model" }),
	],
	caption: "In this test the classifier chooses “yes”. The script sends “Synthesize: yes” to a second model and returns the choice, reply and model ID.",
	expect: { tools: ["models.classify", "models.complete"], effects: ["model"] },
});

export function circuitGraph(spec: CircuitSpec): { g: JsDataflowGraph; L: CircuitLayout } {
	const g = buildJsDataflow(spec.script, spec.calls);
	return { g, L: layoutCircuit(g, 900, undefined, false, spec.maxNodeWidth) };
}
export const codemodeGraph = () => circuitGraph(CIRCUITS.pilot);

const FONT = 13;
const effectOf = (n: DataflowNode) => (n.kind === "tool" ? (n.call?.effect ?? (role(n) === "write" ? "write" : "read")) : "pure");
const title = (n: DataflowNode) => noMiddot(n.kind === "tool" ? (n.toolName ?? n.opLabel) : n.opLabel);
// A call that didn't finish (a replay's interrupted write): its status, drawn under its name and in the list.
const statusOf = (n: DataflowNode) => (n.call && n.call.status !== "ok" ? n.call.status : undefined);
const fit = (s: string, w: number, size = FONT) => {
	const max = Math.max(3, Math.floor((w - 12) / (size * 0.6)));
	return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
};

// Every absolute coordinate of a path of M, L, C, H and V commands (the layout's wires), for the drawing's extent.
const pathPoints = (d: string): [number, number][] => {
	const out: [number, number][] = [];
	let x = 0;
	let y = 0;
	for (const m of d.matchAll(/([MLCHV])\s*([-\d.,\s]+)/g)) {
		const v = m[2].trim().split(/[\s,]+/).map(Number);
		if (m[1] === "H") for (const a of v) out.push([(x = a), y]);
		else if (m[1] === "V") for (const a of v) out.push([x, (y = a)]);
		else for (let i = 0; i + 1 < v.length; i += 2) out.push([(x = v[i]), (y = v[i + 1])]);
	}
	return out;
};

function nodeSvg(p: CircuitLayout["placedNodes"][number], loopHasEnclosure: boolean): string {
	const n = p.node;
	// The front box: depth pads (padR, padT: sequential tiers, tensor slabs) sit up-right of it, the width tray
	// (padB: parallel lanes, sparse slots) under it, exactly as the app's renderers read a placed node.
	const x = p.x;
	const y = p.y + p.padT;
	const w = p.w - p.padR;
	const h = p.h - p.padT - p.padB;
	const r = role(n);
	const spec = renderedMultiplicity(n, loopHasEnclosure);
	const geom = multiplicityGeometry(spec, w, h, nodeDepthVariant(n), laneLabels(n.batchCalls));
	const shape = boundaryShape(n.opClass);
	const out: string[] = [];
	out.push(
		`<g data-node="${esc(n.id)}" data-kind="${n.kind}" data-role="${r}" data-effect="${effectOf(n)}" data-line="${n.line}"${spec ? ` data-multiplicity="${spec.kind}"` : ""}${shape ? ` data-shape="${shape === "widen" ? "scatter" : "gather"}"` : ""}${statusOf(n) ? ` data-status="${statusOf(n)}"` : ""}>`,
	);
	if (geom) {
		for (const pl of [...geom.plates].reverse()) {
			const cls = pl.ghost ? "cx-ghost" : pl.lit ? "cx-lit" : "cx-plate";
			out.push(`<rect x="${n2(x + pl.dx + 0.6)}" y="${n2(y - pl.dy + 0.6)}" width="${n2(pl.w - 1.2)}" height="${n2(pl.h - 1.2)}" rx="7" class="${cls}" stroke-width="1"/>`);
		}
		if (geom.lattice) {
			const L = geom.lattice;
			for (let s = L.slabs - 1; s >= 0; s--)
				out.push(`<rect x="${n2(x + L.x + s * L.slabStep)}" y="${n2(y + L.y - s * L.slabStep)}" width="${n2(L.w)}" height="${n2(L.h)}" rx="2" class="cx-plate" stroke-width="0.9"/>`);
			const lines: string[] = [];
			for (let i = 1; i < L.rows; i++) lines.push(`M${n2(x + L.x)},${n2(y + L.y + i * L.cell)} H${n2(x + L.x + L.w)}`);
			for (let i = 1; i < L.cols; i++) lines.push(`M${n2(x + L.x + i * L.cell)},${n2(y + L.y)} V${n2(y + L.y + L.h)}`);
			if (lines.length) out.push(`<path d="${lines.join(" ")}" class="cx-lattice" stroke-width="0.6"/>`);
		}
		if (spec?.kind === "sequential")
			geom.plates.forEach((pl, i) => {
				const prev = i ? geom.plates[i - 1] : { dx: 0, dy: 0 };
				const fx = x + pl.dx + w;
				const fy = y - pl.dy + Math.min(18, h * 0.34);
				const tx = x + prev.dx + w + 1;
				const ty = y - prev.dy + Math.min(24, h * 0.46);
				const ax = Math.max(fx, tx) + 7.5;
				out.push(`<path d="M${n2(fx)},${n2(fy)} C${n2(ax)},${n2(fy)} ${n2(ax)},${n2(ty)} ${n2(tx)},${n2(ty)}" class="cx-relay" stroke-width="1.1"/>`);
			});
		if (geom.feedback && geom.plates.length) {
			const last = geom.plates[geom.plates.length - 1];
			const fx = x + w + last.dx + 4;
			out.push(`<path d="M${n2(fx)},${n2(y + h - 6)} C${n2(fx + 10)},${n2(y + h - 6)} ${n2(fx + 10)},${n2(y - last.dy + 6)} ${n2(fx)},${n2(y - last.dy + 6)}" class="cx-relay" stroke-width="1.2" stroke-dasharray="3 2"/>`);
		}
		for (const f of geom.frames ?? []) out.push(`<rect x="${n2(x + f.x)}" y="${n2(y + f.y)}" width="${n2(f.w)}" height="${n2(f.h)}" rx="2" class="cx-mark" stroke-width="0.9"/>`);
		// Width primitives: side-by-side lane / slot cards hung under the box (text only where a word fits whole)
		for (const l of geom.lanes ?? []) {
			const lx = x + l.x;
			const ly = y + l.y;
			const ghost = spec?.kind === "sparse" && !l.lit;
			if (!l.ellipsis) out.push(`<path d="M${n2(lx + l.w / 2)},${n2(y + h)} V${n2(ly)}" class="cx-lane-comb${ghost ? " cx-lane-comb-ghost" : ""}" stroke-width="1"/>`);
			const cls = ["cx-lane", l.ellipsis && "cx-lane-ellipsis", ghost && "cx-lane-ghost", spec?.kind === "sparse" && l.lit && "cx-lane-lit"].filter(Boolean).join(" ");
			out.push(`<rect x="${n2(lx)}" y="${n2(ly)}" width="${n2(l.w)}" height="${n2(l.h)}" rx="3" class="${cls}" stroke-width="1" data-lane="${l.ellipsis ? "ellipsis" : l.k}"${spec?.kind === "sparse" ? ` data-lit="${l.lit}"` : ""}/>`);
			const word = spec?.kind === "sparse" ? "" : fit(l.label, l.w + 6);
			if (word && !(word.endsWith("…") && word.length < 3))
				out.push(`<text x="${n2(lx + l.w / 2)}" y="${n2(ly + l.h / 2 + FONT * 0.35)}" font-size="${FONT}" text-anchor="middle" class="${l.ellipsis ? "cx-lane-ellipsis-text" : "cx-lane-text"} cx-mono">${esc(word)}</text>`);
		}
	}
	if (shape) {
		out.push(`<path d="${trapezoidPath(shape, x, y, w, h, TRAP_INSET)}" class="cx-f-surface"/>`);
		out.push(`<path d="${trapezoidPath(shape, x, y, w, h, TRAP_INSET)}" class="cx-trap cx-s-role" stroke-width="1.3"/>`);
	} else {
		out.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" rx="8" class="cx-f-surface"/>`);
		out.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" rx="8" class="cx-f-role-soft cx-s-role" stroke-width="${n.kind === "tool" ? 1.4 : 1}"${n.kind === "loop" ? ' stroke-dasharray="4 3"' : ""}/>`);
	}
	if (geom?.gate) {
		const { cx, cy, r: gr } = geom.gate;
		out.push(`<path d="M${n2(x + cx)},${n2(y + cy - gr)} L${n2(x + cx + gr)},${n2(y + cy)} L${n2(x + cx)},${n2(y + cy + gr)} L${n2(x + cx - gr)},${n2(y + cy)} Z" class="cx-gate" stroke-width="1"/>`);
	}
	const tag = multiplicityTag(spec);
	const sqlPlan = n.call?.sqlPlan ?? n.sqlPlan;
	const fan = n.call?.sys1Fanout;
	if (sqlPlan && h > SQL_DIMS.SQL_HEADER_H + SQL_DIMS.OP_H) {
		out.push(...sqlBodySvg(sqlPlan, x, y, w, title(n)));
	} else if (fan && h > SYS1_DIMS.HEADER_H + SYS1_DIMS.HEAD_H) {
		out.push(...sys1BodySvg(fan, x, y, w, h, title(n), tag));
	} else {
		const lines = [title(n)];
		if (fan) lines.push(`Sys1 ${tag}`.trim(), ...fan.heads.map((hd) => hd.id));
		else if (tag) lines.push(tag);
		if (statusOf(n)) lines.push(n.call?.error ? "interrupted" : (statusOf(n) as string));
		const room = Math.max(1, Math.floor((h - 8) / 16));
		// A trapezoid's words keep to its narrow side
		const tw = shape ? w - 2 * TRAP_INSET : w;
		lines.slice(0, room).forEach((t, i) => {
			const ty = y + (room === 1 ? h / 2 + FONT * 0.35 : 18 + i * 16);
			out.push(`<text x="${n2(x + w / 2)}" y="${n2(ty)}" font-size="${FONT}" text-anchor="middle" class="${i ? (statusOf(n) && i === lines.length - 1 ? "cx-f-role cx-mono" : "cx-f-muted cx-mono") : "cx-f-ink"}"${i ? "" : ' font-weight="600"'}>${esc(fit(t, tw))}</text>`);
		});
	}
	out.push(`</g>`);
	return out.join("");
}

// Nested SQL relational-algebra operator DAG inside a sql compound node, using circuit-geometry.ts's SQL_DIMS + measurePlan.
function sqlBodySvg(plan: SqlPlan, x: number, y: number, w: number, label: string): string[] {
	const { SQL_HEADER_H } = SQL_DIMS;
	const { ops, wires } = placeSqlPlan(plan, x, y, w);
	const out: string[] = [
		`<text x="${n2(x + 12)}" y="${n2(y + 21)}" font-size="${FONT}" class="cx-f-ink" font-weight="600">${esc(label)}</text>`,
		`<text x="${n2(x + w - 12)}" y="${n2(y + 21)}" font-size="${FONT}" text-anchor="end" class="cx-f-muted cx-mono">${esc(plan.engine)}</text>`,
		`<line x1="${n2(x + 8)}" y1="${n2(y + SQL_HEADER_H)}" x2="${n2(x + w - 8)}" y2="${n2(y + SQL_HEADER_H)}" class="cx-s-border" stroke-width="1"/>`,
	];
	for (const { x1, y1, x2, y2 } of wires) {
		const dy = Math.max(6, (y2 - y1) * 0.55);
		out.push(`<path d="M${n2(x1)} ${n2(y1)}C${n2(x1)} ${n2(y1 + dy)} ${n2(x2)} ${n2(y2 - dy)} ${n2(x2)} ${n2(y2)}" class="cx-wire" data-role="structure" fill="none" stroke-width="1.2"/>`);
	}
	for (const p of ops) {
		const dash = p.node.op === "filter" ? ' stroke-dasharray="3 2"' : p.node.op === "sort" || p.node.op === "limit" ? ' stroke-dasharray="1.5 2"' : "";
		const txt = `${p.node.sym} ${noMiddot(p.node.label)}`;
		out.push(`<rect x="${n2(p.x)}" y="${n2(p.y)}" width="${n2(p.w)}" height="${n2(p.h)}" rx="6" class="cx-f-surface cx-s-role" stroke-width="1"${dash}/>`);
		out.push(`<text x="${n2(p.x + p.w / 2)}" y="${n2(p.y + p.h / 2 + FONT * 0.35)}" font-size="${FONT}" text-anchor="middle" class="cx-f-ink cx-mono">${esc(fit(txt, p.w))}</text>`);
	}
	return out;
}

// Nested System One parallel question heads inside a models.classify compound node, using circuit-geometry.ts's SYS1_DIMS + sys1HeadGrid.
function sys1BodySvg(fan: Sys1Fanout, x: number, y: number, w: number, h: number, label: string, tag: string): string[] {
	const { HEADER_H, HEAD_H } = SYS1_DIMS;
	const { cx, busTopY, busBotY, fanH: FAN_H, heads } = placeSys1Heads(fan.heads.length, x, y, w, h);
	const out: string[] = [
		`<text x="${n2(x + 12)}" y="${n2(y + 21)}" font-size="${FONT}" class="cx-f-ink" font-weight="600">${esc(label)}</text>`,
		`<text x="${n2(x + w - 12)}" y="${n2(y + 21)}" font-size="${FONT}" text-anchor="end" class="cx-f-muted cx-mono">${esc(`Sys1 ${tag}`.trim())}</text>`,
		`<line x1="${n2(x + 8)}" y1="${n2(y + HEADER_H)}" x2="${n2(x + w - 8)}" y2="${n2(y + HEADER_H)}" class="cx-s-border" stroke-width="1"/>`,
	];
	fan.heads.forEach((hd, idx) => {
		const { x: hx, y: hy, w: cellW } = heads[idx];
		const hcx = hx + cellW / 2;
		out.push(`<path d="M${n2(cx)} ${n2(busTopY)}C${n2(cx)} ${n2(busTopY + FAN_H * 0.55)} ${n2(hcx)} ${n2(hy - FAN_H * 0.45)} ${n2(hcx)} ${n2(hy)}" class="cx-wire" data-role="model" fill="none" stroke-width="1.15"/>`);
		out.push(`<path d="M${n2(hcx)} ${n2(hy + HEAD_H)}C${n2(hcx)} ${n2(hy + HEAD_H + FAN_H * 0.5)} ${n2(cx)} ${n2(busBotY - FAN_H * 0.45)} ${n2(cx)} ${n2(busBotY)}" class="cx-wire" data-role="model" fill="none" stroke-width="1.15"/>`);
		out.push(`<rect x="${n2(hx)}" y="${n2(hy)}" width="${n2(cellW)}" height="${n2(HEAD_H)}" rx="6" class="cx-f-surface cx-s-role" stroke-width="1"/>`);
		const sub = hd.type === "choice" && hd.labels.length ? hd.labels.join(" / ") : hd.type;
		out.push(`<text x="${n2(hcx)}" y="${n2(hy + 22)}" font-size="${FONT}" text-anchor="middle" class="cx-f-ink" font-weight="600">${esc(fit(hd.id, cellW))}</text>`);
		out.push(`<text x="${n2(hcx)}" y="${n2(hy + 42)}" font-size="${FONT}" text-anchor="middle" class="cx-f-muted cx-mono">${esc(fit(sub, cellW))}</text>`);
	});
	return out;
}

// Count the graph edges listed in the details. The renderer adds input and output lines.
const circuitCounts = (g: JsDataflowGraph) =>
	`${g.nodes.length} node${g.nodes.length === 1 ? "" : "s"}, ${g.edges.length} internal wire${g.edges.length === 1 ? "" : "s"}`;

export type CircuitSvgOptions = { label: string };
export function renderCircuitSvg(g: JsDataflowGraph, L: CircuitLayout, idPrefix: string, opts: CircuitSvgOptions): { svg: string; vbW: number; minFont: number } {
	const id = safeId(idPrefix);
	const xs: number[] = [];
	const ys: number[] = [];
	for (const p of L.placedNodes) xs.push(p.x, p.x + p.w + 16), ys.push(p.y - 4, p.y + p.h);
	for (const lp of L.placedLoops) xs.push(lp.x, lp.x + lp.w), ys.push(lp.y, lp.y + lp.h);
	for (const wr of L.wires) for (const [px, py] of pathPoints(wr.d)) xs.push(px), ys.push(py);
	ys.push(L.retY + 18);
	const x0 = Math.floor(Math.min(...xs) - 14);
	const y0 = Math.floor(Math.min(...ys) - 22);
	const vbW = Math.ceil(Math.max(...xs) + 14 - x0);
	const vbH = Math.ceil(Math.max(...ys) + 10 - y0);
	const loopIds = new Set(L.placedLoops.map((lp) => lp.loopNode.id));
	const byId = new Map(g.nodes.map((n) => [n.id, n]));
	const out: string[] = [];
	// Inline, a circuit is drawn at most a little over its own size (a three-node script isn't blown up to the column),
	// never under its legible width (verifyFigures checks).
	const size = ` style="max-width: ${Math.round(vbW * 1.2)}px"`;
	out.push(
		`<svg xmlns="http://www.w3.org/2000/svg" id="${id}" class="log-circuit fig-circuit" viewBox="${x0} ${y0} ${vbW} ${vbH}"${size} role="img" aria-labelledby="${id}-title" data-vbw="${vbW}" data-min-font="${FONT}" data-legible-px="${legibleWidth(vbW, FONT)}">`,
		`<title id="${id}-title">${esc(`Code Mode circuit: ${opts.label} (${circuitCounts(g)})`)}</title>`,
	);
	for (const lp of L.placedLoops)
		out.push(
			`<g data-loop="${esc(lp.loopNode.id)}" data-role="loop" data-multiplicity="sequential"><rect x="${n2(lp.x)}" y="${n2(lp.y)}" width="${n2(lp.w)}" height="${n2(lp.h)}" rx="10" class="cx-f-none cx-s-role" stroke-width="1" stroke-dasharray="5 4"/></g>`,
		);
	for (const wr of L.wires) {
		const from = byId.get(wr.from);
		const r = wr.kind === "return" ? "return" : wr.kind === "effect" || wr.kind === "control" ? "gate" : from && (role(from) === "sys1" || role(from) === "sys2") ? "model" : "structure";
		out.push(
			`<g data-wire="${esc(wr.id)}" data-from="${esc(wr.from)}" data-to="${esc(wr.to)}" data-kind="${wr.kind}"${wr.strand ? ` data-strand="${wr.strand}"` : ""}><path d="${esc(wr.d)}" class="cx-wire" data-role="${wr.strand === "ghost" ? "gate" : wr.strand ? (r === "gate" ? "structure" : r) : r}" fill="none" stroke-width="${n2(wr.strokeW)}"${wr.kind === "effect" || wr.dashed ? ' stroke-dasharray="3 3"' : ""}${wr.kind === "effect" || wr.strand === "ghost" ? ` stroke-opacity="${wr.strand === "ghost" ? "0.35" : "0.5"}"` : ""}/>` +
				(wr.label && wr.lx !== undefined && wr.ly !== undefined
					? `<text x="${n2(wr.lx)}" y="${n2(wr.ly)}" font-size="${FONT}" class="cx-f-muted cx-mono fig-halo">${esc(noMiddot(wr.label))}</text>`
					: "") +
				`</g>`,
		);
	}
	for (const p of L.placedNodes) out.push(nodeSvg(p, loopIds.has(p.node.id)));
	// The script's two ends: where it starts, and what it returns to the thread (accent: what crosses back).
	out.push(`<text x="${n2(x0 + 8)}" y="${n2(y0 + 16)}" font-size="${FONT}" class="cx-f-muted cx-mono">script</text>`);
	out.push(
		`<g data-return="${esc(g.returnKeys.join(" "))}" data-role="return"><path d="M${n2(x0 + 8)},${n2(L.retY)} H${n2(x0 + vbW - 8)}" class="cx-s-role" stroke-width="1.4"/><text x="${n2(x0 + 8)}" y="${n2(L.retY + 16)}" font-size="${FONT}" class="cx-f-role cx-mono">${esc(`return { ${g.returnKeys.join(", ")} }`)}</text></g>`,
	);
	out.push(`</svg>`);
	return { svg: out.join(""), vbW, minFont: FONT };
}

// The same circuit as a ladder (scene.ts), for frames too narrow for the wide drawing to keep 11px words.

// The same circuit as a ladder (scene.ts), for frames too narrow for the wide drawing to keep 11px words.
export function circuitLadder(g: JsDataflowGraph, L: CircuitLayout, figId: string, label: string): Ladder {
	const order = [...L.placedNodes].sort((a, b) => a.y - b.y || a.x - b.x).map((p) => p.node);
	const tone = (n: DataflowNode): LadderItem["tone"] => (role(n) === "write" || role(n) === "gate" ? "alert" : role(n) === "sys1" || role(n) === "sys2" ? "accent" : "fg");
	return {
		id: figId,
		label: `Code Mode circuit: ${label} (${circuitCounts(g)}). Read from top to bottom. Wires run down the left.`,
		items: order.map((n): LadderItem => {
			const tag = multiplicityTag(renderedMultiplicity(n, L.placedLoops.some((lp) => lp.loopNode.id === n.id)));
			return { id: n.id, name: title(n), sub: [[n.varName, tag, statusOf(n)].filter(Boolean).join(" ")].filter(Boolean), tone: tone(n), mono: true, role: role(n) };
		}),
		links: g.edges.map((e) => ({ from: e.from, to: e.to, label: e.label && e.kind === "data" ? noMiddot(e.label) : undefined, dotted: e.kind !== "data", role: e.kind })),
	};
}

// A SQL call's relational plan, root first, one operator a line (the parser's own labels, middots as commas).
const planLines = (p: SqlPlanNode, depth = 0): string[] => [`${"  ".repeat(depth)}${p.sym} ${noMiddot(p.label)}`, ...p.children.flatMap((c) => planLines(c, depth + 1))];

export function circuitFigure(figId: string, spec: CircuitSpec, repo: string, scheme?: FigureScheme): string {
	const { g, L } = circuitGraph(spec);
	const { svg, vbW, minFont } = renderCircuitSvg(g, L, `${figId}-svg`, { label: spec.label });
	const narrow = renderLadderSvg(circuitLadder(g, L, figId, spec.label), { idPrefix: `${figId}-ladder` });
	const srcLines = spec.script.split("\n");
	const nodes = g.nodes
		.map((n) => {
			const m = renderedMultiplicity(n, L.placedLoops.some((lp) => lp.loopNode.id === n.id));
			const bits = [n.kind, effectOf(n), m ? `${m.kind} ${multiplicityTag(m)}`.trim() : "", statusOf(n) ? `${statusOf(n)}${n.call?.error ? `: ${n.call.error}` : ""}` : ""].filter(Boolean).join(", ");
			const plan = n.sqlPlan ? `<pre class="fig-plan" data-plan="${esc(n.id)}"><code>${esc(planLines(n.sqlPlan.root).join("\n"))}</code></pre>` : "";
			return `<li data-node="${esc(n.id)}"><code>${esc(n.id)}</code> <span>${esc(title(n))}</span> <span>${esc(bits)}</span> <span>line ${n.line}: <code>${esc(srcLines[n.line - 1]?.trim() ?? "")}</code></span>${plan}</li>`;
		})
		.join("");
	const wires = g.edges
		.map((e) => `<li data-wire="${esc(e.id)}"><code>${esc(e.from)}</code> → <code>${esc(e.to)}</code> <span>${esc(e.kind)}${e.label ? `: ${esc(noMiddot(e.label))}` : ""}</span></li>`)
		.join("");
	const details =
		`<details class="fig-details"><summary>Nodes and wires (${circuitCounts(g)})</summary>` +
		`<h3>Nodes</h3><ol class="fig-list">${nodes}</ol><h3>Wires</h3><ul class="fig-list">${wires}</ul>` +
		`<p class="fig-pins">${repoLink(repo, "web/src/lib/js-dataflow.ts#buildJsDataflow")} ${repoLink(repo, "web/src/lib/dataflow-layout.ts#layoutCircuit")} ${repoLink(repo, "web/src/lib/circuit-geometry.ts#multiplicityGeometry")}</p></details>`;
	return figure(figId, "circuit", svg, narrow, legibleWidth(vbW, minFont), details, spec.caption, { label: spec.label, source: spec.script }, scheme ?? spec.scheme);
}

export const codemodeFigure = (repo: string, scheme?: FigureScheme) => circuitFigure("pilot-codemode", CIRCUITS.pilot, repo, scheme);

// docs/codemode-map.svg: README.md's second picture (codemode-map.ts), with circuit-styles.css inlined under the headline
// diagram's colors.
// themed: the detail drawn for the page (codemode-map.ts), in its --d-* roles and circuit-styles.css as the page loads it.
export function codemodeMapSvg(headline: string, profile: PublicationProfile = PROFILE, view: MapView = "full", themed = false): string {
	const css = readFileSync(join(ROOT, "web/src/components/circuit-styles.css"), "utf8")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\n\s*\n+/g, "\n")
		.trim();
	const layout = overviewLayout(readFileSync(join(ROOT, OVERVIEW_LAYOUT), "utf8"));
	if (!layout) throw new Error(`${OVERVIEW_LAYOUT}: expected integer scalePercent (38–45) and turnGap (44–55)`);
	return drawCodemodeMap(headline, themed ? "" : `${css}\n${standaloneTokens(profile)}`, layout, profile, view, themed);
}

// ---- Verification (build-docs.ts --check) ----

const attrAll = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map((m) => m[1].replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
const figureHtml = (html: string, id: string) => {
	const at = html.indexOf(`<figure class="fig" id="${id}"`);
	if (at < 0) return undefined;
	return html.slice(at, html.indexOf("</figure>", at) + "</figure>".length);
};
const svgsIn = (html: string) => [...html.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/g)].map((m) => m[0]);
const figureIds = (html: string) => [...html.matchAll(/<figure class="fig" id="([^"]+)"/g)].map((m) => m[1]);

// The smallest word of each svg in every figure, in px, in the frame a 320px viewport gives it.
export function fontFloor(html: string, viewport = NARROW_VIEWPORT): { svg: string; px: number; shownAt: number }[] {
	const frame = frameAt(viewport);
	const out: { svg: string; px: number; shownAt: number }[] = [];
	for (const id of figureIds(html)) {
		const fig = figureHtml(html, id)!;
		const legible = Number(/data-legible-px="(\d+)"/.exec(fig)?.[1]);
		for (const svg of svgsIn(fig)) {
			const vb = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) [\d.]+"/.exec(svg);
			const sizes = [...svg.matchAll(/font-size="([\d.]+)"/g)].map((m) => Number(m[1]));
			if (!vb || !sizes.length) continue;
			const vbW = Number(vb[1]);
			const ladder = /\bteach-ladder\b/.test(svg);
			const id = /id="([^"]+)"/.exec(svg)?.[1] ?? "?";
			// The ladder shows below the figure's legible width, the wide drawing at and above it. A wide drawing already
			// legible in the 320px frame means the ladder never shows at a supported width: nothing to measure.
			if (ladder && legible <= frame) {
				out.push({ svg: id, px: Infinity, shownAt: 0 });
				continue;
			}
			const shownAt = ladder ? Math.min(frame, legible - 1) : Math.max(frame, legible);
			out.push({ svg: id, px: (Math.min(...sizes) * shownAt) / vbW, shownAt });
		}
	}
	return out;
}

export type FigurePlan = { teach: readonly { id: string; graph: string }[]; circuits: readonly { id: string; spec: CircuitSpec; scheme?: FigureScheme }[] };

// One logical edge can fan out into several SVG paths. Compare its endpoints and
// kind, including the narrow ladder, without fixing the number of drawn lanes.
export function circuitWireProblems(fig: string, g: JsDataflowGraph): string[] {
	const [wide = "", narrow = ""] = svgsIn(fig);
	const errors: string[] = [];
	const expected = new Map(g.edges.map(e => [e.id, `${e.from}>${e.to}:${e.kind}`]));
	const seen = new Set<string>();
	for (const [, id, from, to, kind] of wide.matchAll(/<g data-wire="([^"]+)" data-from="([^"]*)" data-to="([^"]*)" data-kind="([^"]+)"/g)) {
		if (/^(entry_|ret_)/.test(id)) continue;
		const key = id.split("~")[0];
		if (expected.get(key) !== `${from}>${to}:${kind}`) errors.push(`unexpected wire ${id} (${from}>${to}:${kind})`);
		seen.add(key);
	}
	for (const id of expected.keys()) if (!seen.has(id)) errors.push("missing wire " + id);
	const ladder = [...narrow.matchAll(/<g data-edge="([^"]+)" data-role="([^"]+)"/g)].map(([, pair, kind]) => pair.replace("&gt;", ">") + ":" + kind);
	if (ladder.sort().join() !== [...expected.values()].sort().join()) errors.push("narrow wiring differs from the parsed circuit");
	return errors;
}

// The guide is one offline document. Check the rendered references that a
// fragment-only link check misses, including SVG labels and diagram ink.
export function visualProblems(html: string, css: string): string[] {
	const errors: string[] = [];
	const ids = new Set(attrAll(html, "id"));
	for (const [, refs] of html.matchAll(/ aria-(?:labelledby|describedby|controls)="([^"]+)"/g))
		for (const ref of refs.split(/\s+/)) if (!ids.has(ref)) errors.push("missing accessible target #" + ref);
	for (const [img] of html.matchAll(/<img\b[^>]*>/g)) {
		const data = / src="data:image\/svg\+xml;base64,([A-Za-z0-9+/]+=*)"/.exec(img)?.[1];
		if (!data || !/<svg\b[^>]*>[\s\S]*<\/svg>/.test(Buffer.from(data, "base64").toString())) errors.push("missing or invalid embedded SVG");
	}
	const roles = new Set([...html.matchAll(/var\((--d-[\w-]+)\)/g)].map(m => m[1]));
	for (const role of roles)
		if (!css.includes(role + ":")) errors.push("undefined diagram role " + role);
	return errors;
}

// What --check proves about the figures, from the built HTML: every planned figure there once, every node of its canonical
// graph or parsed script drawn and listed, every typed evidence pin shown, every line's glyph true to the edge (— for a
// plain home, ↔ both ways, → a flow), each script's claimed tools, primitives and effects drawn, no figure that
// isn't planned, the font floor kept, and docs/codemode-map.svg true to its scripts and to the headline it enlarges.
export function verifyFigures(html: string, styleCss: string, plan: FigurePlan, mapSvg: string, headline: string): string[] {
	const errors = visualProblems(html, styleCss);
	if (!/@media \(max-width: 760px\) \{\s*\.wrap \{\s*width: 91%;/.test(styleCss)) errors.push("style.css no longer makes .wrap 91% wide under 760px: update frameAt in scripts/docs/pilot.ts");
	if (!/\bfigure \{[^}]*border: var\(--hairline\) solid var\(--frame\)/.test(styleCss)) errors.push("style.css: figure border must use the scheme hairline measured by frameAt");
	// The diagram pane measures its own width for the 11px rule, the code wraps
	if (!/\.fig-pane-diagram \{[^}]*container-type: inline-size;/.test(styleCss)) errors.push("style.css: .fig-pane-diagram is no longer a size container (the 11px rule would measure the whole figure)");
	if (!/\.fig-pane-code pre \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;/.test(styleCss)) errors.push("style.css: the code pane no longer wraps (it would scroll sideways at 320px)");
	for (const m of ["diagram", "code"]) if (!styleCss.includes(`.fig[data-mode="${m}"]`)) errors.push(`style.css: no ${m}-only rule`);
	// Visual identity: the profile's compiled variables (theme.ts), whole.
	if (!styleCss.includes(docsThemeCss())) errors.push("docs CSS: scripts/docs/theme.ts's compiled variables are missing");
	if (!html.includes('<html lang="en" class="dark">')) errors.push('docs/index.html: dark should be the default on <html>');
	const planned = [...plan.teach.map((t) => t.id), ...plan.circuits.map((c) => c.id)];
	const found = figureIds(html);
	for (const id of found) if (!planned.includes(id)) errors.push(`figure ${id}: not in the plan (TEACH_FIGURES or the circuits build-docs.ts places)`);
	for (const id of planned) if (found.filter((f) => f === id).length !== 1) errors.push(`figure ${id}: expected once in docs/index.html, found ${found.filter((f) => f === id).length}`);
	for (const t of plan.teach) {
		const fig = figureHtml(html, t.id);
		if (!fig) continue;
		const g = teachGraph(t.graph);
		const drawn = new Set(attrAll(fig, "data-node"));
		for (const n of g.nodes) if (!drawn.has(n.id)) errors.push(`figure ${t.id}: node ${n.id} of ${g.id} not drawn or listed`);
		for (const id of drawn) if (!g.nodes.some((n) => n.id === id)) errors.push(`figure ${t.id}: draws ${id}, which the ${g.id} graph doesn't have`);
		const edges = new Set(attrAll(fig, "data-edge"));
		for (const e of g.edges) if (!edges.has(`${e.from}>${e.to}`)) errors.push(`figure ${t.id}: edge ${e.from}>${e.to} not drawn`);
		const pins = new Set(attrAll(fig, "data-pin"));
		for (const e of g.edges) {
			if (!e.ev?.length && !e.plain) errors.push(`figure ${t.id}: edge ${e.from}>${e.to} of ${g.id} has no typed evidence`);
			for (const x of e.ev ?? []) if (!pins.has(x.pin)) errors.push(`figure ${t.id}: evidence pin ${x.pin} not listed`);
		}
		// The text alternative's glyphs: one li per edge, its glyph and its words agree with the edge.
		const details = fig.slice(fig.indexOf("<details"));
		for (const m of details.matchAll(/<li data-edge="([^"]+)" data-glyph="([^"]+)"><span>([^<]*)<\/span>/g)) {
			const edge = m[1].replace(/&gt;/g, ">");
			const e = g.edges.find((x) => `${x.from}>${x.to}` === edge);
			if (!e) continue;
			const want = edgeGlyph(e);
			if (m[2] !== want) errors.push(`figure ${t.id}: edge ${edge} is marked ${m[2]}, but it is ${e.plain ? "plain (a home: —)" : e.both ? "two-way (↔)" : "a flow (→)"}`);
			if (!m[3].includes(` ${want} `)) errors.push(`figure ${t.id}: edge ${edge}'s words don't carry ${want}`);
			for (const other of ["—", "↔", "→"]) if (other !== want && m[3].includes(` ${other} `)) errors.push(`figure ${t.id}: edge ${edge}'s words carry ${other}, but it is ${want}`);
		}
		if (svgsIn(fig).length !== 2) errors.push(`figure ${t.id}: expected a wide drawing and a ladder`);
	}
	for (const c of plan.circuits) {
		const fig = figureHtml(html, c.id);
		if (!fig) continue;
		// Raw source → normalized graph → rendered node ids: parse the script again and find every node in the figure.
		const g = buildJsDataflow(c.spec.script, c.spec.calls);
		if (!g.parsed) errors.push(`figure ${c.id}: its script no longer parses`);
		errors.push(...circuitWireProblems(fig, g).map(e => `figure ${c.id}: ${e}`));
		const [wide] = svgsIn(fig);
		const inWide = new Set(attrAll(wide ?? "", "data-node"));
		const listed = new Set(attrAll(fig.slice(fig.indexOf("<details")), "data-node"));
		for (const n of g.nodes) {
			if (!inWide.has(n.id)) errors.push(`figure ${c.id}: node ${n.id} (${n.opLabel}) not drawn`);
			if (!listed.has(n.id)) errors.push(`figure ${c.id}: node ${n.id} not in the text alternative`);
		}
		for (const id of inWide) if (!g.nodes.some((n) => n.id === id)) errors.push(`figure ${c.id}: draws ${id}, which the parsed script doesn't have`);
		const tools = new Set(g.nodes.filter((n) => n.kind === "tool").map((n) => n.toolName));
		for (const t of c.spec.expect.tools) if (!tools.has(t)) errors.push(`figure ${c.id}: the script draws no ${t} call`);
		const kinds = new Set(attrAll(wide ?? "", "data-multiplicity"));
		for (const k of c.spec.expect.multiplicity ?? []) if (!kinds.has(k)) errors.push(`figure ${c.id}: no ${k} primitive drawn`);
		const effects = new Set(attrAll(wide ?? "", "data-effect"));
		for (const k of c.spec.expect.effects ?? []) if (!effects.has(k)) errors.push(`figure ${c.id}: no ${k} effect drawn`);
		if (svgsIn(fig).length !== 2) errors.push(`figure ${c.id}: expected a wide drawing and a ladder`);
		// The script itself, inline beside its diagram (a link to GitHub isn't showing the code), behind Both | Diagram | Code
		if (!fig.includes(' data-mode="both"')) errors.push(`figure ${c.id}: no data-mode="both" default`);
		for (const v of FIGURE_VIEWS) if (!new RegExp(`<button type="button" data-view="${v}" aria-pressed="${v === "both"}">`).test(fig)) errors.push(`figure ${c.id}: no ${v} toggle`);
		const pane = /<div class="fig-pane-code" data-pane="code"><pre><code>([\s\S]*?)<\/code><\/pre><\/div>/.exec(fig)?.[1];
		if (pane?.replace(/<\/?span\b[^>]*>/g, "") !== esc(c.spec.script)) errors.push(`figure ${c.id}: its script isn't shown inline in the code pane`);
		if (!/<div class="fig-pane-diagram" data-pane="diagram"><div class="fig-wide">/.test(fig)) errors.push(`figure ${c.id}: no diagram pane`);
		// Both: side by side only where the diagram beside the code still has its legible width
		const legibleAt = Number(/data-legible-px="(\d+)"/.exec(fig)?.[1]);
		if (!fig.includes(bothRule(c.id, legibleAt))) errors.push(`figure ${c.id}: Both doesn't keep its diagram legible beside the code`);
		const wantSecondary = (c.scheme ?? c.spec.scheme) === "secondary";
		const hasSecondary = fig.includes(' data-scheme="secondary"');
		if (wantSecondary !== hasSecondary) errors.push(`figure ${c.id}: expected ${wantSecondary ? 'data-scheme="secondary"' : "primary scheme"}`);
		const cap = Number(/max-width: (\d+)px/.exec(wide ?? "")?.[1]);
		const legible = Number(/data-legible-px="(\d+)"/.exec(fig)?.[1]);
		if (!(cap >= legible)) errors.push(`figure ${c.id}: its wide drawing is capped at ${cap}px, under its legible ${legible}px`);
	}
	// One guide, one visual language: every circuit on the page draws in the same scheme as the Code Mode picture above
	// them. The secondary scheme stays compiled (theme.ts) for a figure that opts in with data-scheme.
	const schemes = new Set(plan.circuits.map((c) => c.scheme ?? c.spec.scheme ?? "primary"));
	if (schemes.size > 1) errors.push(`figures: circuits mix schemes (${[...schemes].join(", ")}); a guide's figures share one`);
	const sql = plan.circuits.find((c) => c.spec === CIRCUITS.sql);
	if (sql && !figureHtml(html, sql.id)?.includes("data-plan=")) errors.push(`figure ${sql.id}: the SQL call's relational plan isn't listed`);
	const replay = plan.circuits.find((c) => c.spec === CIRCUITS.replay);
	if (replay && !figureHtml(html, replay.id)?.includes('data-status="cancelled"')) errors.push(`figure ${replay.id}: the interrupted write isn't drawn`);
	const pilot = figureHtml(html, "pilot-codemode");
	if (pilot && !buildJsDataflow(CODEMODE_FIXTURE, CODEMODE_CALLS).nodes.some((n) => n.opClass === "gather")) errors.push("pilot-codemode: no join (gather) in the fixture");
	const floors = fontFloor(html);
	for (const f of floors) if (f.px < FONT_FLOOR_PX - 1e-9) errors.push(`${f.svg}: smallest word ${f.px.toFixed(2)}px in a ${f.shownAt}px frame at ${NARROW_VIEWPORT}px (floor ${FONT_FLOOR_PX}px)`);
	if (floors.length !== 2 * planned.length) errors.push(`figures: expected ${2 * planned.length} svgs with sized words, found ${floors.length}`);
	errors.push(...codemodeMapProblems(mapSvg, headline));
	return errors;
}
