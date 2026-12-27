// Docs Phase A pilot: two figures drawn by the app's own code instead of a hand-written docs copy, beside the figures
// they may replace (thread-map.svg, scripts/docs/circuit.ts and codemode-wiring.ts stay until parity, Phase B).
//   - Whole: How Log works' "log" graph (web/src/components/teach/graphs.ts, laid out in layout.json), through the
//     same scene.ts geometry the app's Diagram.tsx draws, with its typed edge evidence.
//   - Code Mode: one synthetic script and synthetic calls (CODEMODE_FIXTURE), parsed by the real web/src/lib/js-dataflow.ts,
//     laid out by dataflow-layout.ts, its multiplicity marks from circuit-geometry.ts (#73's grammar), in
//     circuit-styles.css's classes (ink, --accent for model calls, --alert for writes and gates).
// Each is inline SVG plus a <details> text alternative (names, lines, evidence pins), and a ladder for narrow frames,
// so no word is under 11px at 320px and nothing scrolls sideways. Deterministic: no clock, no randomness, no home
// folder, no database; build-docs.ts --check verifies it (verifyPilots).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GRAPH, type Graph } from "../../web/src/components/teach/graphs.ts";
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
import { multiplicityGeometry } from "../../web/src/lib/circuit-geometry.ts";
import { multiplicityTag } from "../../web/src/lib/js-dataflow-runtime.ts";
import type { CodemodeCall } from "../../web/src/lib/js-dataflow-types.ts";

const ROOT = join(import.meta.dirname, "../..");
const n2 = (v: number) => String(Math.round(v * 100) / 100);

// ---- Shared: a figure with a wide drawing, a narrow ladder, and its text alternative ----

// The docs frame at a 320px viewport: .wrap is 91% wide under 760px (style.css), main has no side padding, and the
// figure's border is 1px each side. verifyPilots fails if style.css stops saying so.
export const NARROW_VIEWPORT = 320;
export const frameAt = (viewport: number) => Math.floor(viewport * 0.91) - 2;

const figure = (id: string, wide: string, narrow: string, legiblePx: number, details: string, caption?: string) =>
	`<figure class="pilot" id="${id}" data-pilot="${id}" data-legible-px="${legiblePx}">` +
	// The wide drawing only where its smallest word is at least 11px; the ladder everywhere else.
	`<style>@container (min-width: ${legiblePx}px) { #${id} .pilot-wide { display: block; } #${id} .pilot-narrow { display: none; } }</style>` +
	`<div class="pilot-wide">${wide}</div><div class="pilot-narrow">${narrow}</div>` +
	details +
	(caption ? `<figcaption>${esc(caption)}</figcaption>` : "") +
	`</figure>`;

const repoLink = (repo: string, pin: string) => {
	const [file, sym] = pin.split(/[#:]/);
	return `<a href="${esc(`${repo}/blob/main/${file}`)}"><code>${esc(file)}</code> <code>${esc(sym ?? "")}</code></a>`;
};

// ---- Pilot 1: the whole ----

const LAYOUTS = JSON.parse(readFileSync(join(ROOT, "web/src/components/teach/layout.json"), "utf8")) as Record<string, Layout>;
export const WHOLE_ID = "log";

export function wholeGraph(): Graph {
	const g = GRAPH.get(WHOLE_ID);
	if (!g) throw new Error(`teach graph ${WHOLE_ID} is missing`);
	return g;
}

export function wholeFigure(repo: string): string {
	const g = wholeGraph();
	const scene = buildDiagramScene(g, LAYOUTS[g.id]);
	const wide = renderDiagramSvg(scene, { idPrefix: "pilot-whole-svg" });
	const narrow = renderDiagramSvg(scene, { idPrefix: "pilot-whole-ladder", narrow: true });
	const name = new Map(g.nodes.map((n) => [n.id, n.name]));
	const nodes = g.nodes
		.map((n) => `<li data-node="${esc(n.id)}"><span>${esc(n.name)}</span>${n.part ? ` <code>${esc(n.part)}</code>` : n.topic ? ` <code>${esc(n.topic)}</code>` : ""}</li>`)
		.join("");
	const edges = g.edges
		.map((e) => {
			const pins = (e.ev ?? [])
				.map((x) => `<li data-pin="${esc(x.pin)}">${repoLink(repo, x.pin)} <span>${esc(x.rel)}, ${esc(x.level)}</span>${x.witness ? ` <span>witness</span> ${repoLink(repo, x.witness)}` : ""}</li>`)
				.join("");
			const label = e.label ? `: ${esc(e.label.replace(/\n/g, " "))}` : e.plain ? ": home, not a flow" : "";
			return `<li data-edge="${esc(`${e.from}>${e.to}`)}"><span>${esc(name.get(e.from) ?? e.from)} ${e.both ? "↔" : "→"} ${esc(name.get(e.to) ?? e.to)}${label}</span>${pins ? `<ul class="pilot-pins">${pins}</ul>` : ""}</li>`;
		})
		.join("");
	const details = `<details class="pilot-details"><summary>Names and evidence (${g.nodes.length} names, ${g.edges.length} lines)</summary><h3>Names</h3><ul class="pilot-list">${nodes}</ul><h3>Lines and their evidence</h3><ul class="pilot-list">${edges}</ul></details>`;
	return figure("pilot-whole", wide, narrow, legibleWidth(scene.w, scene.minFont), details);
}

// ---- Pilot 2: one Code Mode script, through the real parser ----

// Synthetic and public: no real paths, people or data. It exercises fork/join (Promise.all over reads), a parallel
// Sys1 classify that is a tensor (items × questions), a sequential refinement loop, a write, and a sparse escalation
// of the uncertain cases only (a confidence threshold, Chow's rule), each a primitive of #73's grammar.
export const CODEMODE_FIXTURE = `const paths = ["notes/a.md", "notes/b.md", "notes/c.md"];
const docs = await Promise.all(paths.map((p) => tools.read({ path: p })));
const items = docs.flatMap((d) => d.split("\\n\\n"));
const qs = { urgent: { type: "bool" }, topic: { type: "choice", labels: ["bug", "idea", "chore"] } };
const scored = await Promise.all(items.map((it) => models.classify(m, { state: it, questions: qs })));
let draft = scored.map((s) => s.topic).join("\\n");
for (let round = 0; round < 3; round++) {
  draft = await tools.llm_query({ prompt: "refine: " + draft });
}
await tools.write({ path: "triage.md", content: draft });
const hard = scored.filter((s) => s.conf < 0.6);
const escalated = await Promise.all(hard.map((h) => tools.llm_query({ prompt: h.state })));
return { draft, escalated };`;

const QUESTIONS = { urgent: { type: "bool" as const }, topic: { type: "choice" as const, labels: ["bug", "idea", "chore"] } };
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
// The calls a run of the fixture would record, with fixed ids and times (no clock).
export const CODEMODE_CALLS: CodemodeCall[] = [
	...[1, 2, 3].map((i) => call(i, "read", { path: `notes/${"abc"[i - 1]}.md` }, { effect: "read", start: 0, end: 10 })),
	...[4, 5, 6, 7, 8, 9].map((i) =>
		call(i, "models.classify", { item: i - 3 }, { effect: "model", sys1: { model: "sys1", hasImages: false, imageCount: 0, stateBytes: 64, questions: QUESTIONS } }),
	),
	...[20, 21, 22].map((i) => call(i, "llm_query", { prompt: `refine ${i - 19}` }, { effect: "model" })),
	call(30, "write", { path: "triage.md" }, { effect: "write" }),
	...[40, 41].map((i) => call(i, "llm_query", { prompt: `item ${i - 39}` }, { effect: "model", start: 400, end: 430 })),
];

export function codemodeGraph(): { g: JsDataflowGraph; L: CircuitLayout } {
	const g = buildJsDataflow(CODEMODE_FIXTURE, CODEMODE_CALLS);
	return { g, L: layoutCircuit(g, 900, undefined, false) };
}

const FONT = 13;
const role = (n: DataflowNode): string => {
	if (n.kind === "tool") {
		const eff = n.call?.effect;
		if (n.call?.sys1Fanout || /classify/i.test(n.toolName ?? "")) return "sys1";
		if (/llm_query|complete/i.test(n.toolName ?? "")) return "sys2";
		return eff === "write" ? "write" : eff === "model" ? "model" : "structure";
	}
	if (n.kind === "gate" || n.opClass === "chow") return "gate";
	if (n.kind === "loop") return "loop";
	return "structure";
};
const effectOf = (n: DataflowNode) => (n.kind === "tool" ? (n.call?.effect ?? (role(n) === "write" ? "write" : "read")) : "pure");
const title = (n: DataflowNode) => (n.kind === "tool" ? (n.toolName ?? n.opLabel) : n.opLabel);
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
	const { x, y, w, h } = p;
	const r = role(n);
	const spec = renderedMultiplicity(n, loopHasEnclosure);
	const geom = multiplicityGeometry(spec, w, h, nodeDepthVariant(n));
	const out: string[] = [];
	out.push(
		`<g data-node="${esc(n.id)}" data-kind="${n.kind}" data-role="${r}" data-effect="${effectOf(n)}" data-line="${n.line}"${spec ? ` data-multiplicity="${spec.kind}"` : ""}>`,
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
		if (geom.bracket) {
			const b = geom.bracket;
			const mid = y + (b.y0 + b.y1) / 2;
			out.push(`<path d="M${n2(x + b.x - 3)},${n2(y + b.y0)} H${n2(x + b.x)} V${n2(y + b.y1)} H${n2(x + b.x - 3)}" class="cx-mark" stroke-width="1.1"/>`);
			out.push(`<circle cx="${n2(x + b.x)}" cy="${n2(mid)}" r="3" class="cx-mark cx-f-surface" stroke-width="1"/>`);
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
		if (geom.gate) {
			const { cx, cy, r: gr } = geom.gate;
			out.push(`<path d="M${n2(x + cx)},${n2(y + cy - gr - 1)} L${n2(x + cx + gr + 1)},${n2(y + cy)} L${n2(x + cx)},${n2(y + cy + gr + 1)} L${n2(x + cx - gr - 1)},${n2(y + cy)} Z" class="cx-mark-fill"/>`);
		}
		for (const f of geom.frames ?? []) out.push(`<rect x="${n2(x + f.x)}" y="${n2(y + f.y)}" width="${n2(f.w)}" height="${n2(f.h)}" rx="2" class="cx-mark" stroke-width="0.9"/>`);
	}
	out.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" rx="8" class="cx-f-surface"/>`);
	out.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" rx="8" class="cx-f-role-soft cx-s-role" stroke-width="${n.kind === "tool" ? 1.4 : 1}"${n.kind === "loop" ? ' stroke-dasharray="4 3"' : ""}/>`);
	const lines = [title(n)];
	const tag = multiplicityTag(spec);
	if (n.call?.sys1Fanout) lines.push(`Sys1 ${tag}`.trim(), ...n.call.sys1Fanout.heads.map((hd) => hd.id));
	else if (tag) lines.push(tag);
	const room = Math.max(1, Math.floor((h - 8) / 16));
	lines.slice(0, room).forEach((t, i) => {
		const ty = y + (room === 1 ? h / 2 + FONT * 0.35 : 18 + i * 16);
		out.push(`<text x="${n2(x + w / 2)}" y="${n2(ty)}" font-size="${FONT}" text-anchor="middle" class="${i ? "cx-f-muted cx-mono" : "cx-f-ink"}"${i ? "" : ' font-weight="600"'}>${esc(fit(t, w))}</text>`);
	});
	out.push(`</g>`);
	return out.join("");
}

export function renderCircuitSvg(g: JsDataflowGraph, L: CircuitLayout, idPrefix: string): { svg: string; vbW: number; minFont: number } {
	const id = safeId(idPrefix);
	const xs: number[] = [];
	const ys: number[] = [];
	for (const p of L.placedNodes) xs.push(p.x, p.x + p.w + p.padR + 16), ys.push(p.y - p.padT - 4, p.y + p.h);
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
	out.push(
		`<svg xmlns="http://www.w3.org/2000/svg" id="${id}" class="log-circuit pilot-circuit" viewBox="${x0} ${y0} ${vbW} ${vbH}" role="img" aria-labelledby="${id}-title" data-vbw="${vbW}" data-min-font="${FONT}" data-legible-px="${legibleWidth(vbW, FONT)}">`,
		`<title id="${id}-title">${esc(`Code Mode circuit of a synthetic script: ${g.nodes.length} nodes and ${L.wires.length} wires, parsed by js-dataflow.ts and laid out by dataflow-layout.ts`)}</title>`,
	);
	for (const lp of L.placedLoops)
		out.push(
			`<g data-loop="${esc(lp.loopNode.id)}" data-role="loop" data-multiplicity="sequential"><rect x="${n2(lp.x)}" y="${n2(lp.y)}" width="${n2(lp.w)}" height="${n2(lp.h)}" rx="10" class="cx-f-none cx-s-role" stroke-width="1" stroke-dasharray="5 4"/></g>`,
		);
	for (const wr of L.wires) {
		const from = byId.get(wr.from);
		const r = wr.kind === "return" ? "return" : wr.kind === "effect" || wr.kind === "control" ? "gate" : from && (role(from) === "sys1" || role(from) === "sys2") ? "model" : "structure";
		out.push(
			`<g data-wire="${esc(wr.id)}" data-from="${esc(wr.from)}" data-to="${esc(wr.to)}" data-kind="${wr.kind}"><path d="${esc(wr.d)}" class="cx-wire" data-role="${r}" fill="none" stroke-width="${n2(wr.strokeW)}"${wr.kind === "effect" || wr.dashed ? ' stroke-dasharray="3 3"' : ""}${wr.kind === "effect" ? ' stroke-opacity="0.5"' : ""}/>` +
				(wr.label && wr.lx !== undefined && wr.ly !== undefined
					? `<text x="${n2(wr.lx)}" y="${n2(wr.ly)}" font-size="${FONT}" class="cx-f-muted cx-mono pilot-halo">${esc(wr.label)}</text>`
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
export function circuitLadder(g: JsDataflowGraph, L: CircuitLayout): Ladder {
	const order = [...L.placedNodes].sort((a, b) => a.y - b.y || a.x - b.x).map((p) => p.node);
	const tone = (n: DataflowNode): LadderItem["tone"] => (role(n) === "write" || role(n) === "gate" ? "alert" : role(n) === "sys1" || role(n) === "sys2" ? "accent" : "fg");
	return {
		id: "codemode-pilot",
		label: `Code Mode circuit of a synthetic script, as a list: ${g.nodes.length} nodes, top to bottom, each wire a lane on the left`,
		items: order.map((n): LadderItem => {
			const tag = multiplicityTag(renderedMultiplicity(n, L.placedLoops.some((lp) => lp.loopNode.id === n.id)));
			return { id: n.id, name: title(n), sub: [[n.varName, tag].filter(Boolean).join(" ")].filter(Boolean), tone: tone(n), mono: true, role: role(n) };
		}),
		links: g.edges.map((e) => ({ from: e.from, to: e.to, label: e.label && e.kind === "data" ? e.label : undefined, dotted: e.kind !== "data", role: e.kind })),
	};
}

export function codemodeFigure(repo: string): string {
	const { g, L } = codemodeGraph();
	const { svg, vbW, minFont } = renderCircuitSvg(g, L, "pilot-codemode-svg");
	const narrow = renderLadderSvg(circuitLadder(g, L), { idPrefix: "pilot-codemode-ladder" });
	const srcLines = CODEMODE_FIXTURE.split("\n");
	const nodes = g.nodes
		.map((n) => {
			const spec = renderedMultiplicity(n, L.placedLoops.some((lp) => lp.loopNode.id === n.id));
			const bits = [n.kind, effectOf(n), spec ? `${spec.kind} ${multiplicityTag(spec)}` : ""].filter(Boolean).join(", ");
			return `<li data-node="${esc(n.id)}"><code>${esc(n.id)}</code> <span>${esc(title(n))}</span> <span>${esc(bits)}</span> <span>line ${n.line}: <code>${esc(srcLines[n.line - 1]?.trim() ?? "")}</code></span></li>`;
		})
		.join("");
	const wires = g.edges
		.map((e) => `<li data-wire="${esc(e.id)}"><code>${esc(e.from)}</code> → <code>${esc(e.to)}</code> <span>${esc(e.kind)}${e.label ? `: ${esc(e.label)}` : ""}</span></li>`)
		.join("");
	const details =
		`<details class="pilot-details"><summary>Nodes, wires and source (${g.nodes.length} nodes, ${g.edges.length} wires)</summary>` +
		`<h3>Nodes</h3><ol class="pilot-list">${nodes}</ol><h3>Wires</h3><ul class="pilot-list">${wires}</ul>` +
		`<h3>Source</h3><pre><code>${esc(CODEMODE_FIXTURE)}</code></pre>` +
		`<p class="pilot-pins">${repoLink(repo, "web/src/lib/js-dataflow.ts#buildJsDataflow")} ${repoLink(repo, "web/src/lib/dataflow-layout.ts#layoutCircuit")} ${repoLink(repo, "web/src/lib/circuit-geometry.ts#multiplicityGeometry")}</p></details>`;
	return figure(
		"pilot-codemode",
		svg,
		narrow,
		legibleWidth(vbW, minFont),
		details,
		"A synthetic script and its synthetic calls, drawn by Log’s own parser and layout: three reads in parallel, a classifier over every item and question, three refinement rounds, one write, and a second model only for the uncertain items.",
	);
}

// ---- Verification (build-docs.ts --check) ----

const attrAll = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map((m) => m[1].replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
const figureHtml = (html: string, id: string) => {
	const at = html.indexOf(`<figure class="pilot" id="${id}"`);
	if (at < 0) return undefined;
	return html.slice(at, html.indexOf("</figure>", at) + "</figure>".length);
};
const svgsIn = (html: string) => [...html.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/g)].map((m) => m[0]);

// The smallest word of each svg in a pilot figure, in px, in the frame a 320px viewport gives it.
export function fontFloor(html: string, viewport = NARROW_VIEWPORT): { svg: string; px: number; shownAt: number }[] {
	const frame = frameAt(viewport);
	const out: { svg: string; px: number; shownAt: number }[] = [];
	for (const id of ["pilot-whole", "pilot-codemode"]) {
		const fig = figureHtml(html, id);
		if (!fig) continue;
		const legible = Number(/data-legible-px="(\d+)"/.exec(fig)?.[1]);
		for (const svg of svgsIn(fig)) {
			const vb = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) [\d.]+"/.exec(svg);
			const sizes = [...svg.matchAll(/font-size="([\d.]+)"/g)].map((m) => Number(m[1]));
			if (!vb || !sizes.length) continue;
			const vbW = Number(vb[1]);
			const ladder = /\bteach-ladder\b/.test(svg);
			// The ladder shows below the figure's legible width, the wide drawing at and above it.
			const shownAt = ladder ? Math.min(frame, legible - 1) : Math.max(frame, legible);
			out.push({ svg: /id="([^"]+)"/.exec(svg)?.[1] ?? "?", px: (Math.min(...sizes) * shownAt) / vbW, shownAt });
		}
	}
	return out;
}

// What --check proves about the pilots, from the built HTML: both figures there, every node of the canonical graph and of
// the parsed fixture drawn and listed, every typed evidence pin shown, #73's primitives present, the font floor kept.
export function verifyPilots(html: string, styleCss: string): string[] {
	const errors: string[] = [];
	if (!/@media \(max-width: 760px\) \{\s*\.wrap \{\s*width: 91%;/.test(styleCss)) errors.push("style.css no longer makes .wrap 91% wide under 760px: update frameAt in scripts/docs/pilot.ts");
	if (!/figure \{[^}]*border: 1px solid/.test(styleCss)) errors.push("style.css figure border is no longer 1px: update frameAt in scripts/docs/pilot.ts");
	const whole = figureHtml(html, "pilot-whole");
	if (!whole) errors.push("pilot Whole figure missing from docs/index.html");
	else {
		const g = wholeGraph();
		const drawn = new Set(attrAll(whole, "data-node"));
		for (const n of g.nodes) if (!drawn.has(n.id)) errors.push(`pilot Whole: node ${n.id} not drawn or listed`);
		for (const id of drawn) if (!g.nodes.some((n) => n.id === id)) errors.push(`pilot Whole: draws ${id}, which the ${g.id} graph doesn't have`);
		const edges = new Set(attrAll(whole, "data-edge"));
		for (const e of g.edges) if (!edges.has(`${e.from}>${e.to}`)) errors.push(`pilot Whole: edge ${e.from}>${e.to} not drawn`);
		const pins = new Set(attrAll(whole, "data-pin"));
		for (const e of g.edges) for (const x of e.ev ?? []) if (!pins.has(x.pin)) errors.push(`pilot Whole: evidence pin ${x.pin} not listed`);
		if (!g.edges.some((e) => e.ev?.length)) errors.push(`pilot Whole: the ${g.id} graph carries no typed evidence`);
		if (svgsIn(whole).length !== 2) errors.push("pilot Whole: expected a wide drawing and a ladder");
	}
	const cm = figureHtml(html, "pilot-codemode");
	if (!cm) errors.push("pilot Code Mode figure missing from docs/index.html");
	else {
		// Raw source → normalized graph → rendered node ids: parse the fixture again and find every node in the figure.
		const g = buildJsDataflow(CODEMODE_FIXTURE, CODEMODE_CALLS);
		if (!g.parsed) errors.push("pilot Code Mode: the fixture no longer parses");
		const [wide] = svgsIn(cm);
		const inWide = new Set(attrAll(wide ?? "", "data-node"));
		const listed = new Set(attrAll(cm.slice(cm.indexOf("<details")), "data-node"));
		for (const n of g.nodes) {
			if (!inWide.has(n.id)) errors.push(`pilot Code Mode: node ${n.id} (${n.opLabel}) not drawn`);
			if (!listed.has(n.id)) errors.push(`pilot Code Mode: node ${n.id} not in the text alternative`);
		}
		for (const id of inWide) if (!g.nodes.some((n) => n.id === id)) errors.push(`pilot Code Mode: draws ${id}, which the parsed fixture doesn't have`);
		const kinds = new Set(attrAll(wide ?? "", "data-multiplicity"));
		for (const k of ["parallel-1d", "tensor-2d", "sequential", "sparse"]) if (!kinds.has(k)) errors.push(`pilot Code Mode: no ${k} primitive drawn`);
		const effects = new Set(attrAll(wide ?? "", "data-effect"));
		for (const k of ["read", "write", "model"]) if (!effects.has(k)) errors.push(`pilot Code Mode: no ${k} effect drawn`);
		if (!g.nodes.some((n) => n.opClass === "gather")) errors.push("pilot Code Mode: no join (gather) in the fixture");
		if (svgsIn(cm).length !== 2) errors.push("pilot Code Mode: expected a wide drawing and a ladder");
	}
	for (const f of fontFloor(html)) if (f.px < FONT_FLOOR_PX - 1e-9) errors.push(`pilot ${f.svg}: smallest word ${f.px.toFixed(2)}px in a ${f.shownAt}px frame at ${NARROW_VIEWPORT}px (floor ${FONT_FLOOR_PX}px)`);
	if (fontFloor(html).length !== 4) errors.push("pilot figures: expected 4 svgs with sized words");
	return errors;
}
