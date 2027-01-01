// README.md's second picture (docs/codemode-map.svg): one room of the headline diagram, enlarged, with an artifact being made in it.
//   - Top left, the headline itself (headlineInset: the compiled thread-map.svg, line for line), and the part enlarged.
//   - The room: its own thread, a room inside it with an artifact thread of its own, and one artifact open as Log opens it,
//     its thread beside its versions. Main chat is outside it on the left, as in the headline.
//   - The artifact's thread: three blocks, each a few lines of script beside its circuit. No story: the work is Log's own,
//     on entries, files and parts of a document, and turns are the headline's blank bubbles.
//   - The versions: one artifact drawn from one set of points (POINTS), in a richer form each time. artifact create makes v1
//     and the thread with it (files/tool.ts createIn), so the thread's three scripts write v2, v3 and v4 (updateIn;
//     base is the version a change was made from). Each dashed arrow runs from the circuit node that wrote a version to it.
//   - The other lines are containment: Main chat to the room it opened, and the room to the artifact and the room inside it.
//   - Every circuit is its block's whole script (the lines shown are an excerpt of it, "…" where some is left out), parsed by
//     js-dataflow.ts and laid out by dataflow-layout.ts, with circuit-geometry.ts's lanes, slots, heads and operators. Only
//     the scale differs: rows sit closer than in the app, and a recursive call's box and a classifier's heads are stretched
//     (Stretch) to hold what is inside them.
//   - Every color and font is the headline's (theme.ts headlineTokens), so this reads as the same picture, closer.
// Synthetic scripts and calls: no real paths, people or data. Deterministic: no clock, no randomness. Pure.
import {
	boundaryShape,
	laneLabels,
	multiplicityGeometry,
	SQL_DIMS,
	SYS1_DIMS,
	TRAP_INSET,
	trapezoidPath,
} from "../../web/src/lib/circuit-geometry.ts";
import { layoutCircuit, nodeDepthVariant, renderedMultiplicity, type CircuitLayout } from "../../web/src/lib/dataflow-layout.ts";
import { buildJsDataflow, type DataflowNode, type JsDataflowGraph } from "../../web/src/lib/js-dataflow.ts";
import type { CodemodeCall } from "../../web/src/lib/js-dataflow-types.ts";
import { placeSqlPlan, placeSys1Heads, role } from "./placement.ts";
import type { OverviewLayout } from "./inputs.ts";
import { highlightJs } from "./highlight.ts";
import { DIAGRAM_ROLES, headlineTokens, PROFILE, roleVar, type PublicationProfile } from "./theme.ts";

// The profile being drawn: drawCodemodeMap sets it, and draws in one synchronous pass. Inline (themed), each role is the
// page's --d-* variable instead (theme.ts diagramRolesCss), so the picture follows light, dark and the scheme around it.
let T = headlineTokens();
let THEMED = false;
const ROLE_VARS = Object.fromEntries(DIAGRAM_ROLES.map((r) => [`color.${r}`, roleVar(r)]));
// A Code Mode block's surfaces, as the docs frame every figure (style.css .fig): the bar and the diagram on the paper, the
// code on the second surface, the scheme's hairline between and around them, and a quiet well for the view control.
const BLOCK: Record<string, string> = { figure: "paper", code: "surface", frame: "logLine", control: "workLayer" };
const c = (role: string) => {
	const name = BLOCK[role] ?? role;
	const v = T[`color.${name}`];
	if (!v) throw new Error(`codemode-map.ts: theme.ts has no headline color ${name}`);
	return v;
};
const n1 = (v: number) => String(Math.round(v * 10) / 10);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---- The thread ----

const call = (id: number, name: string, args: object, extra: Partial<CodemodeCall> = {}): CodemodeCall => ({
	id, name, args: JSON.stringify(args), status: "ok", durationMs: 8, outputBytes: 256, start: id * 10, end: id * 10 + 8, ...extra,
});
const wave = (from: number, n: number, name: string, args: (i: number) => object, extra: (i: number) => Partial<CodemodeCall>) =>
	Array.from({ length: n }, (_, i) => call(from + i, name, args(i), { start: from * 10, end: from * 10 + 8, ...extra(i) }));

export type ThreadScript = {
	script: string;
	calls: CodemodeCall[];
	/** The scripts a recursive call's children run, one circuit each, drawn inside its box. */
	children?: ThreadScript[];
};
/** version: the version of the artifact the script writes. */
export type ThreadStep = ThreadScript & { id: string; shown: string; version: number; expect: { tools: string[]; multiplicity: string[] } };

const HEADS = ["clear", "backed", "current"];
// The parts of the artifact, and the points of its chart: one each.
const PARTS = 36;
// The parts the classifier is unsure of, and the question it is unsure about.
const UNSURE = new Map([[4, 0], [9, 1], [13, 2], [20, 1], [27, 0], [32, 1]]);
const saidYes = (i: number, q: number) => UNSURE.get(i) !== q && (i * 7 + q * 5) % 11 < 9 - 2 * q;
const questions = Object.fromEntries(HEADS.map((h) => [h, { type: "bool" as const }]));
const readAll = (dir: string, n: number) => wave(10, n, "read", (i) => ({ path: `${dir}/${i}` }), () => ({ effect: "read" }));

// What the scripts assume: the log database's entries; v1 of the artifact has an empty
// list where its data goes; load() is what an earlier script stored, file paths, and the
// document's parts, each its text with a classifier and three yes-or-no questions (HEADS); 42 is the artifact's id. Every
// call is one Log has, with arguments it takes: tools.sql, read, artifact and llm_query, and models.classify. How deep a
// recursive call goes is up to its children, so it has no argument for it.
const SQL = "select record from entries where id > 100";

export const THREAD: { steps: ThreadStep[] } = {
	steps: [
		{
			id: "gather",
			version: 2,
			script: `const [past, files] = await Promise.all([
  tools.sql({ db: "log", query: "${SQL}" }),
  Promise.all(load("paths").map((path) => tools.read({ path })))]);
const edits = [{ oldText: "[]", newText: JSON.stringify([...past.rows, ...files]) }];
return await tools.artifact({ action: "update", id: "42", edits, base: 1 });`,
			shown: `const [past, files] = … Promise.all([
  tools.sql({ db: "log", … }),
  … tools.read({ path }) …]);
… tools.artifact({ action: "update", … });`,
			calls: [
				call(1, "sql", { db: "log", query: SQL }, { effect: "read", start: 100, end: 108 }),
				...readAll("docs", 24),
				call(95, "artifact", { action: "update", id: "42" }, { effect: "write" }),
			],
			expect: { tools: ["sql", "read", "artifact"], multiplicity: ["parallel-1d"] },
		},
		{
			id: "check",
			version: 3,
			script: `const seen = await Promise.all(load("parts").map(async ({ m, state, questions }) => {
  const { answers } = await models.classify(m, { state, questions });
  return { state, answers };
}));
const unsure = seen.filter((s) => Object.values(s.answers).some((a) => Math.abs(a.probability - 0.5) < 0.2));
const edits = await Promise.all(unsure.map(async (s) => {
  const { text } = await tools.llm_query({ prompt: "Rewrite: " + s.state });
  return { oldText: s.state, newText: text };
}));
return await tools.artifact({ action: "update", id: "42", edits, base: 2 });`,
			shown: `const seen = … load("parts").map(…
  models.classify(m, { state, … }) …
const unsure = seen.filter((s) => …);
… tools.llm_query({ prompt: … }) …
… tools.artifact({ action: "update", … });`,
			calls: [
				...wave(10, PARTS, "models.classify", (i) => ({ item: i }), (i) => ({
					effect: "model",
					sys1: {
						model: "sys1", hasImages: false, imageCount: 0, stateBytes: 64, questions,
						answers: Object.fromEntries(HEADS.map((h, q) => [h, { type: "bool" as const, probability: UNSURE.get(i) === q ? 0.5 : saidYes(i, q) ? 0.97 : 0.03 }])),
					},
				})),
				...wave(100, UNSURE.size, "llm_query", (i) => ({ prompt: `${i}` }), () => ({ effect: "model" })),
				call(130, "artifact", { action: "update", id: "42" }, { effect: "write" }),
			],
			expect: { tools: ["models.classify", "llm_query", "artifact"], multiplicity: ["tensor-2d", "sparse"] },
		},
		{
			id: "finish",
			version: 4,
			script: `const v3 = await tools.artifact({ action: "read", id: "42" });
const next = await tools.llm_query({
  prompt: "Finish this: " + v3, recursive: true });
return await tools.artifact({ action: "update", id: "42", source: next.text, base: 3 });`,
			shown: `const v3 = await tools.artifact({ … });
const next = await tools.llm_query({
  … recursive: true });
… tools.artifact({ action: "update", … });`,
			calls: [
				call(1, "artifact", { action: "read", id: "42" }, { effect: "read" }),
				call(2, "llm_query", { recursive: true }, { effect: "model" }),
				call(3, "artifact", { action: "update", id: "42" }, { effect: "write" }),
			],
			children: [
				{
					script: `const parts = await Promise.all(paths.map((path) => tools.read({ path })));
return parts;`,
					calls: readAll("parts", 16),
				},
				{
					script: `const { text } = await tools.llm_query({ prompt: part, recursive: true });
return text;`,
					calls: [call(1, "llm_query", { recursive: true }, { effect: "model" })],
					children: [
						{
							script: `const { text } = await tools.llm_query({ prompt: part });
return text;`,
							calls: [call(1, "llm_query", {}, { effect: "model" })],
						},
						{
							script: `const file = await tools.read({ path: "a.md" });
return file;`,
							calls: [call(1, "read", { path: "a.md" }, { effect: "read" })],
						},
					],
				},
			],
			expect: { tools: ["llm_query", "artifact"], multiplicity: ["recursive"] },
		},
	],
};
export const parseStep = (s: ThreadScript): JsDataflowGraph => {
	const g = buildJsDataflow(s.script, s.calls);
	// The parser takes any call after a filter for one of the few the filter let through. A version is written once, after they join
	for (const n of g.nodes) if (n.toolName === "artifact") n.multiplicity = undefined;
	return g;
};

// ---- Circuits ----

// Every size the picture is drawn at. W wide; the Room thread, Main chat and the rail share it.
export const LAYOUT = {
	W: 1328,
	EDGE: 16,
	/** The left column: the headline, small, and Main chat under it. */
	SIDE_W: 176,
	ROOM_X: 206,
	/** Inside the room: its own thread and the room within it, then the artifact, open. */
	COL_W: 136,
	OPEN_X: 370,
	/** Inside the open artifact: its thread's blocks, then the versions. */
	PANE_W: 216,
	GUTTER: 32,
	/** The code's share of a block. */
	CODE: 0.468,
	/** A circuit's rows: the nodes' scale, and how much closer than that they sit. The last one's way out needs more for its curve. */
	ROW: 0.34,
	ROW_GAP: 0.38,
	/** Between two blocks: the reply. */
	TURN: 47,
};

type Style = { sy: number; font: number; stroke: number; frameGap: number };
// Depth 0 is a block's own circuit, 1 and 2 the scripts its recursive call's children run.
const STYLES: Style[] = [
	{ sy: LAYOUT.ROW, font: 9.8, stroke: 1, frameGap: 7 },
	{ sy: LAYOUT.ROW * 0.94, font: 8.8, stroke: 0.85, frameGap: 6 },
	{ sy: LAYOUT.ROW * 0.9, font: 8.4, stroke: 0.75, frameGap: 5 },
];
const MAX_SX = 1.05;
const HEAD_ROOM = 27.5;
const SQL_FONT = 8.6;

/** port: the x its script starts at and returns from. spots: where each tool's last node is. */
type Picture = { w: number; h: number; port: number; spots: Map<string, { x: number; y: number; w: number; h: number }>; draw: (x: number, y: number) => string };
/** An interval of the layout's y axis drawn at its own height, instead of the circuit's scale. */
type Stretch = { from: number; to: number; px: number };


const mono = 'class="cx-mono"';
const word = (s: string, x: number, y: number, size: number, fill: string, extra = "") => `<text x="${n1(x)}" y="${n1(y)}" font-size="${size}" fill="${fill}" ${extra}>${esc(s)}</text>`;
const fitMono = (s: string, w: number, size: number) => {
	const max = Math.floor((w - 6) / (size * 0.61));
	return s.length <= max ? s : max < 4 ? "" : `${s.slice(0, max - 1)}…`;
};
/** A word that must be drawn whole. */
const whole = (s: string, fits: boolean) => {
	if (!fits) throw new Error(`codemode-map.ts: no room for the label ${s}; make LAYOUT's rows or its circuits larger`);
	return s;
};
const label = (n: DataflowNode) => (n.kind === "tool" ? (n.toolName ?? n.opLabel) : n.opLabel).replace(/\s*·\s*/g, ", ");

/** A script's circuit, laid out by the app and mapped into a box w wide. ids: the prefix of its nodes' data-node. */
function circuitPicture(spec: ThreadScript, w: number, depth: number, ids: string, compact: boolean): Picture {
	const g = parseStep(spec);
	if (!g.parsed) throw new Error(`codemode-map.ts: ${ids} doesn't parse`);
	const L = layoutCircuit(g, depth ? 420 : 520);
	const base = STYLES[Math.min(depth, STYLES.length - 1)];
	const st = compact ? { ...base, sy: base.sy * 0.72 } : base;
	const front = (p: CircuitLayout["placedNodes"][number]) => ({ x: p.x, y: p.y + p.padT, w: p.w - p.padR, h: p.h - p.padT - p.padB });

	const recursive = L.placedNodes.find((p) => p.node.multiplicity?.kind === "recursive");
	const kids = recursive ? (spec.children ?? []) : [];
	const stretches: Stretch[] = [];
	let inner: Picture[] = [];
	const innerPad = 10;
	const title = compact ? 6 : st.font + 9;
	if (recursive && kids.length) {
		// A child that recurses again needs more room
		const parts = kids.map((k) => (k.children ? 1.2 : 1));
		const share = parts.map((k) => k / parts.reduce<number>((a, b) => a + b, 0));
		const room = w - 2 * innerPad - (kids.length - 1) * innerPad;
		inner = kids.map((k, i) => circuitPicture(k, room * share[i], depth + 1, `${ids}.${i + 1}`, compact));
		const f = front(recursive);
		stretches.push({ from: f.y, to: f.y + f.h, px: title + 2 * st.frameGap + Math.max(...inner.map((p) => p.h)) + 4 });
	}
	for (const p of L.placedNodes)
		if (p.node.call?.sys1Fanout) {
			const f = front(p);
			const { heads } = placeSys1Heads(p.node.call.sys1Fanout.heads.length, f.x, f.y, f.w, f.h);
			stretches.push({ from: heads[0].y, to: heads[0].y + heads[0].h, px: compact ? 17 : HEAD_ROOM });
			// The route row under the heads is empty here
			stretches.push({ from: heads[0].y + heads[0].h + SYS1_DIMS.FAN_H, to: f.y + f.h - 8, px: 3 });
		}
	// A query's operators hold a line of text each
	for (const p of L.placedNodes) if (p.node.call?.sqlPlan ?? p.node.sqlPlan) stretches.push({ from: p.y, to: p.y + p.h, px: p.h * st.sy * 1.18 });
	stretches.sort((a, b) => a.from - b.from);

	const xs: number[] = [];
	for (const p of L.placedNodes) if (p !== recursive || !kids.length) xs.push(p.x, p.x + p.w);
	for (const lp of L.placedLoops) xs.push(lp.x, lp.x + lp.w + 6);
	for (const wr of L.wires) for (const m of wr.d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)) xs.push(Number(m[1]));
	const x0 = Math.min(...xs);
	const x1 = Math.max(...xs);
	const sx = Math.min(MAX_SX, (w - 4) / (x1 - x0));
	const top = 20; // TERM_Y: where the entry wires start
	const covers = L.placedNodes.map((p) => [p.y, p.y + p.h] as const);
	const cuts = [...new Set([top, L.retY, ...covers.flat(), ...stretches.flatMap((s) => [s.from, s.to])])].filter((y) => y >= top).sort((a, b) => a - b);
	// A script that is one recursive call is all box: its wires run down the middle, and need no room to turn
	const solo = kids.length > 0 && L.placedNodes.length === 1;
	const last = Math.max(...covers.map(([, b]) => b));
	const spans = cuts.slice(1).map((to, i) => {
		const from = cuts[i];
		const mid = (from + to) / 2;
		const s = stretches.find((k) => mid > k.from && mid < k.to);
		return { from, to, k: s ? s.px / (s.to - s.from) : covers.some(([a, b]) => mid > a && mid < b) ? st.sy : st.sy * (solo ? 0.15 : from >= last ? Math.max(0.6, LAYOUT.ROW_GAP) : LAYOUT.ROW_GAP) };
	});
	const mapY = (y: number) => (y < top ? (y - top) * st.sy : spans.reduce((sum, s) => sum + Math.max(0, Math.min(y, s.to) - s.from) * s.k, 0));
	const h = mapY(L.retY);
	const port = solo ? w / 2 : w / 2 + (L.cx - (x0 + x1) / 2) * sx;

	const draw = (ox: number, oy: number): string => {
		const X = (x: number) => ox + w / 2 + (solo ? 0 : x - (x0 + x1) / 2) * sx;
		const Y = (y: number) => oy + mapY(y);
		const mapPath = (d: string) =>
			d.replace(/([MLCV])([^MLCVZ]*)/g, (_, cmd: string, rest: string) => {
				const v = rest.trim().split(/[\s,]+/).map(Number);
				return cmd + (cmd === "V" ? n1(Y(v[0])) : v.map((a, i) => n1(i % 2 ? Y(a) : X(a))).join(" "));
			});
		const box = (x: number, y: number, bw: number, bh: number, attrs: string) =>
			`<rect x="${n1(X(x))}" y="${n1(Y(y))}" width="${n1(bw * sx)}" height="${n1(Y(y + bh) - Y(y))}" ${attrs}/>`;
		const out: string[] = [`<g data-circuit="${ids}">`];
		const byId = new Map(g.nodes.map((n) => [n.id, n]));
		for (const lp of L.placedLoops) out.push(box(lp.x, lp.y, lp.w, lp.h, `rx="5" class="cx-f-none cx-s-muted" stroke-width="${st.stroke * 0.8}" stroke-dasharray="3 2.5"`));

		// Effects are the order calls ran in, not data
		const reached = new Set(L.wires.filter((w) => w.kind !== "effect").map((w) => w.to));
		const hung = new Map<string, string>();
		const drop = (wr: CircuitLayout["wires"][number]) => {
			const ys = [...wr.d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => Number(m[2]));
			return Math.max(...ys) - Math.min(...ys);
		};
		// After several at once, from the nearest of them
		for (const wr of [...L.wires].sort((a, b) => drop(a) - drop(b))) if (wr.kind === "effect" && !reached.has(wr.to) && !hung.has(wr.to)) hung.set(wr.to, wr.id);
		for (const wr of L.wires) {
			// ... but a call nothing else reaches hangs from the one before it
			if (wr.kind === "effect") {
				if (hung.get(wr.to) !== wr.id) continue;
				out.push(`<path d="${mapPath(wr.d)}" class="cx-wire" data-wire="${ids}:${esc(wr.id)}" data-role="gate" fill="none" stroke-width="${st.stroke * 0.9}" stroke-dasharray="2.5 2.5"/>`);
				continue;
			}
			const from = byId.get(wr.from);
			const r = wr.kind === "return" ? "return" : from && /^sys/.test(role(from)) ? "model" : "structure";
			const ghost = wr.strand === "ghost";
			out.push(
				`<path d="${mapPath(wr.d)}" class="cx-wire" data-wire="${ids}:${esc(wr.id)}" data-role="${ghost ? "gate" : r}" fill="none" stroke-width="${n1(st.stroke * (wr.kind === "return" ? 1.5 : 1))}"${ghost ? ' stroke-dasharray="2 2" stroke-opacity="0.4"' : ""}/>`,
			);
		}
		// The stem from a node to where its wires part
		for (const p of L.placedNodes)
			if (p.spiderY !== undefined) {
				const cx = X(p.x + (p.w - p.padR) / 2);
				const model = /^sys/.test(role(p.node)) ? "model" : "structure";
				out.push(`<path d="M${n1(cx)} ${n1(Y(p.y + p.h))}V${n1(Y(p.spiderY))}" class="cx-wire" data-role="${model}" stroke-width="${st.stroke}"/><circle cx="${n1(cx)}" cy="${n1(Y(p.spiderY))}" r="1.6" data-role="${model}" class="cx-f-role"/>`);
			}
		for (const p of L.placedNodes) out.push(node(p));
		out.push("</g>");
		return out.join("");

		function node(p: CircuitLayout["placedNodes"][number]): string {
			const n = p.node;
			// Versions are ink here, as their wires are; the app paints any call that acts on the world alike
			const r = n.toolName === "artifact" ? "structure" : role(n);
			const f = front(p);
			const inLoop = L.placedLoops.some((lp) => lp.loopNode.id === n.id);
			const spec2 = renderedMultiplicity(n, inLoop);
			const geom = multiplicityGeometry(spec2, f.w, f.h, nodeDepthVariant(n), laneLabels(n.batchCalls));
			const shape = boundaryShape(n.opClass);
			const o: string[] = [`<g data-node="${ids}:${esc(n.id)}" data-kind="${n.kind}" data-role="${r}"${spec2 ? ` data-multiplicity="${spec2.kind}"` : ""}>`];
			const left = X(f.x);
			const right = X(f.x + f.w);
			const upper = Y(f.y);
			const lower = Y(f.y + f.h);
			const mid = (left + right) / 2;
			const rx = `rx="${depth ? 3 : 4}"`;

			if (n === recursive?.node && kids.length) {
				// The call's box, opened: each child's circuit, from the one prompt to the one answer
				const bx = ox + 1;
				const bw = w - 2;
				o.push(`<rect x="${n1(bx)}" y="${n1(upper)}" width="${n1(bw)}" height="${n1(lower - upper)}" rx="${8 - depth * 2}" class="cx-f-surface"/><rect x="${n1(bx)}" y="${n1(upper)}" width="${n1(bw)}" height="${n1(lower - upper)}" rx="${8 - depth * 2}" class="cx-f-role-soft cx-s-role" stroke-width="${st.stroke * 1.2}" data-frame="${depth + 1}"/>`);
				if (!compact) o.push(word(label(n), bx + 9, upper + st.font + 4, st.font, c("return"), 'font-weight="600"'));
				let kx = ox + innerPad;
				const kTop = upper + title + st.frameGap;
				const kBot = lower - st.frameGap - 4;
				const tall = Math.max(...inner.map((k) => k.h));
				inner.forEach((k) => {
					const kc = kx + k.port;
					const ky = kTop + (tall - k.h) / 2;
					o.push(`<path d="M${n1(mid)} ${n1(upper)}V${n1(upper + title - 4)}C${n1(mid)} ${n1(kTop)} ${n1(kc)} ${n1(kTop - st.frameGap)} ${n1(kc)} ${n1(ky)}" class="cx-wire" data-role="model" fill="none" stroke-width="${st.stroke}"/>`);
					o.push(`<path d="M${n1(kc)} ${n1(ky + k.h)}V${n1(kBot - 2)}C${n1(kc)} ${n1(lower - 2)} ${n1(mid)} ${n1(kBot)} ${n1(mid)} ${n1(lower)}" class="cx-wire" data-role="return" fill="none" stroke-width="${st.stroke * 1.3}"/>`);
					o.push(k.draw(kx, ky));
					kx += k.w + innerPad;
				});
				o.push("</g>");
				return o.join("");
			}

			if (geom) {
				for (const pl of [...geom.plates].reverse()) o.push(box(f.x + pl.dx, f.y - pl.dy, pl.w, pl.h, `${rx} class="cx-plate" stroke-width="${st.stroke * 0.8}"`));
				const sparse = spec2?.kind === "sparse";
				for (const l of geom.lanes ?? []) {
					const ghost = sparse && !l.lit;
					o.push(box(f.x + l.x, f.y + l.y, l.w, l.h, `rx="2" class="cx-lane${l.ellipsis ? " cx-lane-ellipsis" : ghost ? " cx-lane-ghost" : sparse ? " cx-lane-lit" : ""}" stroke-width="${st.stroke * 0.8}"`));
					const lx = X(f.x + l.x);
					const ly = (Y(f.y + l.y) + Y(f.y + l.y + l.h)) / 2;
					const lw = l.w * sx;
					// The lanes left out are ticks, so the width still reads as many
					if (l.ellipsis) for (let i = 0; i < 8; i++) o.push(`<path d="M${n1(lx + (lw * (i + 1)) / 9)} ${n1(ly - 2.5)}v5" class="cx-s-muted" stroke-width="0.9"/>`);
					else if (!sparse) {
						const name = !compact && n.batchCalls && n.batchCalls.length <= 4 && depth === 0 ? fitMono(l.label, lw, 8.5) : "";
						o.push(name ? word(name, lx + lw / 2, ly + 3, 8.5, c("muted"), `text-anchor="middle" ${mono}`) : `<path d="M${n1(lx + 4)} ${n1(ly)}H${n1(lx + lw * 0.68)}" class="cx-s-muted" stroke-width="1" stroke-opacity="0.6"/>`);
					}
				}
			}
			if (shape) {
				const d = trapezoidPath(shape, f.x, f.y, f.w, f.h, TRAP_INSET);
				const at = (cls: string, sw = "") => `<path d="${mapPath(d.replace(/ ([\d.-]+) L/g, " $1L"))}Z" class="${cls}"${sw}/>`;
				o.push(at("cx-f-surface"), at("cx-trap cx-s-role", ` stroke-width="${st.stroke}"`));
			} else {
				o.push(box(f.x, f.y, f.w, f.h, `${rx} class="cx-f-surface"`), box(f.x, f.y, f.w, f.h, `${rx} class="cx-f-role-soft cx-s-role" stroke-width="${st.stroke * (n.kind === "tool" ? 1.15 : 0.9)}"${n.kind === "loop" ? ' stroke-dasharray="3 2"' : ""}`));
			}
			if (geom?.gate) {
				const gr = 3.4;
				o.push(`<path d="M${n1(mid)} ${n1(upper - gr * 2)}l${gr} ${gr}l${-gr} ${gr}l${-gr} ${-gr}Z" class="cx-gate" stroke-width="0.8"/>`);
			}

			const plan = n.call?.sqlPlan ?? n.sqlPlan;
			const fan = n.call?.sys1Fanout;
			if (plan && f.h > SQL_DIMS.SQL_HEADER_H + SQL_DIMS.OP_H) {
				const { ops, wires } = placeSqlPlan(plan, f.x, f.y, f.w);
				if (!compact) o.push(word(label(n), left + 7, upper + st.font + 0.4, st.font, c("ink"), 'font-weight="600"'));
				for (const e of wires) o.push(`<path d="${mapPath(`M${e.x1} ${e.y1}C${e.x1} ${e.y1 + 10} ${e.x2} ${e.y2 - 10} ${e.x2} ${e.y2}`)}" class="cx-wire" data-role="structure" fill="none" stroke-width="${st.stroke}"/>`);
				for (const op of ops) {
					o.push(box(op.x, op.y, op.w, op.h, `rx="3" class="cx-f-surface cx-s-role" stroke-width="${st.stroke * 0.8}"`));
					if (compact) continue;
					const full = depth ? op.node.sym : `${op.node.sym} ${op.node.label.replace(/\s*·\s*/g, ", ")}`;
					const text = whole(full, full.length * SQL_FONT * 0.61 + 6 <= op.w * sx);
					o.push(word(text, X(op.x + op.w / 2), (Y(op.y) + Y(op.y + op.h)) / 2 + st.font * 0.27, SQL_FONT, c("ink"), `text-anchor="middle" ${mono}`));
				}
			} else if (fan) {
				const at = placeSys1Heads(fan.heads.length, f.x, f.y, f.w, f.h);
				if (!compact) o.push(word(label(n), left + 8, upper + st.font + 1.4, st.font, c("return"), 'font-weight="600"'));
				fan.heads.forEach((hd, q) => {
					const b = at.heads[q];
					const hx = b.x + b.w / 2;
					o.push(`<path d="${mapPath(`M${at.cx} ${at.busTopY + 8}C${at.cx} ${b.y - 6} ${hx} ${b.y - 8} ${hx} ${b.y}`)}" class="cx-wire" data-role="model" fill="none" stroke-width="${st.stroke}"/>`);
					o.push(`<path d="${mapPath(`M${hx} ${b.y + b.h}C${hx} ${b.y + b.h + 12} ${at.cx} ${b.y + b.h + 6} ${at.cx} ${f.y + f.h}`)}" class="cx-wire" data-role="model" fill="none" stroke-width="${st.stroke}"/>`);
					o.push(box(b.x, b.y, b.w, b.h, `rx="4" class="cx-f-surface cx-s-role" stroke-width="${st.stroke * 0.8}"`));
					if (!compact) o.push(word(hd.id, X(hx), Y(b.y) + 11, 9, c("ink"), 'text-anchor="middle"'));
					// One dot for each record's answer: yes, no, or not sure
					const items = fan.items ?? [];
					const cols = PARTS / 2;
					const pitch = Math.min(8.4, (b.w * sx - 16) / cols);
					const left0 = X(hx) - ((cols - 1) * pitch) / 2;
					const paint: Record<"yes" | "no" | "unsure", string[]> = { yes: [], no: [], unsure: [] };
					items.forEach((it, i) => {
						const pr = it.sys1.answers?.[hd.id]?.probability ?? 0;
						paint[pr > 0.25 && pr < 0.75 ? "unsure" : pr >= 0.5 ? "yes" : "no"].push(`M${n1(left0 + (i % cols) * pitch)} ${n1(Y(b.y) + (compact ? 5.6 : 17.4) + Math.floor(i / cols) * 5.8)}h0`);
					});
					for (const [k, cls, sw] of [["no", "cx-s-border", 3.2], ["yes", "cx-s-accent", 3.5], ["unsure", "cx-s-alert", 4.6]] as const)
						if (paint[k].length) o.push(`<path d="${paint[k].join("")}" class="${cls}" data-answers="${k}" stroke-width="${sw}" stroke-linecap="round"${k === "no" ? ' stroke-opacity="0.45"' : ""}/>`);
				});
			} else if (!compact) {
				const text = whole(label(n), label(n).length * st.font * 0.56 + 6 <= right - left - (shape ? 8 : 0) && lower - upper >= st.font + 0.6);
				o.push(word(text, mid, (upper + lower) / 2 + st.font * 0.34, st.font, /^sys/.test(r) ? c("return") : c("ink"), `text-anchor="middle"${n.kind === "tool" ? ' font-weight="600"' : ""}`));
			}
			o.push("</g>");
			return o.join("");
		}
	};
	const spots: Picture["spots"] = new Map();
	for (const p of L.placedNodes) {
		const f = front(p);
		if (p.node.toolName) spots.set(p.node.toolName, { x: w / 2 + (f.x - (x0 + x1) / 2) * sx, y: mapY(f.y), w: f.w * sx, h: mapY(f.y + f.h) - mapY(f.y) });
	}
	return { w, h, port, spots, draw };
}

// ---- Code ----

const CODE_FONT = 11;
const CODE_LH = 19;
// At SF Mono's 0.645em, what the code pane holds
const MAX_LINE = 42;
const TOKEN = /(`[^`]*`|"[^"]*"|'[^']*')|\b(const|let|await|return|for|true|false)\b|\b((?:tools|models)\.\w+)/g;
/** The script, colored: strings, keywords, and the calls that leave the thread. A template string may span lines. */
function codeSvg(script: string, x: number, y: number): string {
	// Inline, the same highlight.js classes and colors as every figure's code pane (highlight.ts)
	// (whose marks never cross a line), painted through currentColor
	if (THEMED)
		return highlightJs(script)
			.split("\n")
			.map((l, i) => `<text x="${n1(x)}" y="${n1(y + i * CODE_LH)}" font-size="${CODE_FONT}" fill="${c("ink")}" xml:space="preserve" ${mono}>${l.replace(/<span class="([^"]+)">/g, '<tspan class="$1" fill="currentColor">').replace(/<\/span>/g, "</tspan>")}</text>`)
			.join("");
	const spans: { text: string; attrs: string }[] = [];
	let at = 0;
	for (const m of script.matchAll(TOKEN)) {
		if (m.index > at) spans.push({ text: script.slice(at, m.index), attrs: "" });
		spans.push({ text: m[0], attrs: m[1] ? ` fill="${c("ownerText")}"` : m[2] ? ` fill="${c("muted")}"` : ` fill="${c("return")}" font-weight="600"` });
		at = m.index + m[0].length;
	}
	spans.push({ text: script.slice(at), attrs: "" });
	const lines: string[] = [""];
	for (const s of spans)
		s.text.split("\n").forEach((part, i) => {
			if (i) lines.push("");
			if (part) lines[lines.length - 1] += s.attrs ? `<tspan${s.attrs}>${esc(part)}</tspan>` : esc(part);
		});
	return lines.map((l, i) => `<text x="${n1(x)}" y="${n1(y + i * CODE_LH)}" font-size="${CODE_FONT}" fill="${c("ink")}" xml:space="preserve" ${mono}>${l}</text>`).join("");
}

// ---- What people and threads say: blank lines, and the version it is about ----

type Icon = { w: number; draw: (x: number, y: number) => string };
/** Each icon is drawn around its left end and its middle. */
const ICONS = {
	// The version a script left
	version: (n: number): Icon => ({ w: 26, draw: (x, y) => `<rect x="${x + 0.5}" y="${y - 7}" width="25" height="14" rx="4" fill="${c("surface")}" stroke="${c("outline")}"/>${word(`v${n}`, x + 13, y + 3.4, 9.4, c("ink"), 'text-anchor="middle" font-weight="650"')}` }),
	/** Words, left as lines. */
	lines: (w: number, n = 2, color = "textLine"): Icon => ({ w, draw: (x, y) => Array.from({ length: n }, (_, i) => `<path d="M${x} ${n1(y + (i - (n - 1) / 2) * 6.4)}h${n1(i ? w * 0.62 : w)}" stroke="${c(color)}" stroke-width="1.8" stroke-linecap="round"/>`).join("") }),
};

// ---- The headline diagram, small ----

/** The inset and its enlargement follow the two visible frames in headline coordinates. */
export function headlineFocus(headline: string) {
	const view = /^<svg [^>]*\bviewBox="0 0 (\d+) (\d+)"/.exec(headline);
	if (!view) throw new Error("Missing headline viewBox");
	const width = Number(view[1]), height = Number(view[2]);
	// Project both focus frames through the same translation and scale as the SVG.
	const core = /<g id="log-core" transform="translate\(([-\d.]+) ([-\d.]+)\) scale\(([\d.]+)\)">/.exec(headline);
	if (!core) throw new Error("Missing or unsupported Log frame transform");
	const [dx, dy, scale] = core.slice(1).map(Number);
	if (![dx, dy, scale].every(Number.isFinite) || scale <= 0) throw new Error("Invalid Log frame transform");
	const anchors = [...headline.matchAll(/<rect [^>]*data-focus="([^"]+)"[^>]*>/g)];
	const frames = ["main", "folder"].map(name => {
		const matches = anchors.filter(m => m[1] === name);
		if (matches.length !== 1) throw new Error(`Expected one headline frame for ${name}`);
		const attrs = Object.fromEntries([...matches[0][0].matchAll(/ (x|y|width|height)="([\d.]+)"/g)].map(m => [m[1], Number(m[2])]));
		const { x, y, width: w, height: h } = attrs;
		if (!(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height)) throw new Error(`Invalid headline frame for ${name}`);
		return { x: dx + x * scale, y: dy + y * scale, right: dx + (x + w) * scale, bottom: dy + (y + h) * scale };
	});
	const pad = 8 * scale;
	const x = Math.min(...frames.map(f => f.x)) - pad;
	const y = Math.min(...frames.map(f => f.y)) - pad;
	const w = Math.max(...frames.map(f => f.right)) + pad - x;
	const h = Math.max(...frames.map(f => f.bottom)) + pad - y;
	if (x < 0 || y < 0 || x + w > width || y + h > height) throw new Error("Headline focus outside viewBox");
	return { width, height, x, y, w, h };
}

/** All of the compiled thread-map.svg but its outer tag, title and description, with its ids made this file's own. */
export function headlineInset(headline: string): string {
	const from = headline.indexOf("<defs>");
	const to = headline.lastIndexOf("</svg>");
	if (from < 0 || to < 0) throw new Error("codemode-map.ts: thread-map.svg has no <defs> or no end");
	return headline.slice(from, to).trim().replace(/(\bid="|href="#|url\(#)/g, "$1cm-");
}

// ---- The artifact, version by version ----

/** The artifact's data, one point a part: what the second version brought in, the third checked, and the fourth fitted. */
const fitted = (t: number) => 0.12 + 0.76 * (1 - Math.exp(-3.1 * t));
const POINTS = Array.from({ length: PARTS }, (_, i) => {
	const t = (i + 0.5) / PARTS;
	// Off the curve by a fixed, uneven amount; the unsure ones by more
	return { t, fit: fitted(t), y: fitted(t) + (((i * i * 7 + i * 11) % 23) / 22 - 0.5) * (UNSURE.has(i) ? 0.62 : 0.17) };
});
const FORMS = ["outline", "data", "checked", "final"];

/** One version, w by h: an outline; then its data, in a table; then a chart of it, checked, with controls; then all of it, whole. */
function versionCard(n: number, x: number, y: number, w: number, h: number, compact: boolean): string {
	const live = n === FORMS.length;
	const o: string[] = [`<g data-version="${n}"><rect x="${x}" y="${n1(y)}" width="${w}" height="${n1(h)}" rx="7" fill="${c("surface")}" stroke="${live ? c("return") : c("edge")}" stroke-width="${live ? 1.7 : 1.1}"/>`];
	const l = x + 14;
	const r = x + w - 12;
	const end = y + h - 12;
	const rule = (x1: number, yy: number, len: number, color = "textLine", sw = 1.8) => o.push(`<path d="M${n1(x1)} ${n1(yy)}h${n1(len)}" stroke="${c(color)}" stroke-width="${sw}" stroke-linecap="round"/>`);
	/** What this version added, down its margin. */
	const added = (y1: number, y2: number) => o.push(`<path d="M${x + 6} ${n1(y1)}V${n1(y2)}" stroke="${c("return")}" stroke-width="2" stroke-linecap="round" data-added="${n}"/>`);
	o.push(word(`v${n}`, l, y + 17, 12, live ? c("return") : c("ink"), 'font-weight="700"'));
	if (!compact) o.push(word(FORMS[n - 1], r, y + 16.4, 9.6, c("muted"), 'text-anchor="end"'));
	rule(l + 24, y + 13, [40, 48, 58, 66][n - 1], n === 1 ? "textLine" : "ink", 2.6);

	/** Rows of the data, th tall in all. rows added since the last version are tinted. */
	const table = (top: number, rows: number, rowH: number) => {
		const col = [0, 0.3, 0.66].map((k) => l + k * (r - l));
		if (n === 2) o.push(`<rect x="${l}" y="${n1(top)}" width="${n1(r - l)}" height="${rows * rowH}" fill="${c("return")}" fill-opacity="0.08"/>`);
		o.push(`<path d="${Array.from({ length: rows + 1 }, (_, i) => `M${l} ${n1(top + i * rowH)}H${r}`).join("")}M${n1(col[1] - 6)} ${n1(top)}v${rows * rowH}M${n1(col[2] - 6)} ${n1(top)}v${rows * rowH}" stroke="${c("roomTime")}" stroke-width="0.8"/>`);
		for (let i = 0; i < rows; i++) {
			const mid = top + (i + 0.5) * rowH;
			rule(l + 4, mid, [26, 19, 23, 28, 17, 24, 21][i]);
			o.push(`<rect x="${n1(col[1])}" y="${n1(mid - 2)}" width="${[44, 33, 19, 38, 26, 12, 30][i]}" height="4" rx="1" fill="${c("return")}"${n === 2 ? ' fill-opacity="0.5"' : ""}/>`);
			if (n === 2) rule(col[2], mid, [30, 22, 34, 18, 28, 36, 20][i]);
			// Checked, all but one; then each with its own run
			else if (n === 3) o.push(i === 1 ? `<circle cx="${n1(col[2] + 5)}" cy="${n1(mid)}" r="2.7" fill="none" stroke="${c("request")}" stroke-width="1.3"/>` : `<path d="M${n1(col[2] + 1.5)} ${n1(mid)}l2.6 2.8l5 -5.6" fill="none" stroke="${c("return")}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`);
			else o.push(`<path d="M${POINTS.slice(i * 12, i * 12 + 12).map((p, k) => `${n1(col[2] + 1 + k * 4.2)} ${n1(mid + 3 - ((p.y * 37) % 1) * 6)}`).join("L")}" fill="none" stroke="${c("ink")}" stroke-width="0.9" stroke-linejoin="round"/>`);
		}
	};
	const chart = (top: number, bottom: number) => {
		const px = (t: number) => l + 5 + t * (r - l - 8);
		const py = (v: number) => bottom - 3 - v * (bottom - top - 6);
		for (let i = 1; i < 4; i++) o.push(`<path d="M${l} ${n1(bottom - (i * (bottom - top)) / 4)}H${r}" stroke="${c("windowLine")}" stroke-width="0.7"/>`);
		if (live) {
			const ts = Array.from({ length: 25 }, (_, i) => i / 24);
			const curve = (off: number, at = ts) => at.map((t) => `${n1(px(t))} ${n1(py(fitted(t) + off))}`).join("L");
			o.push(`<path d="M${curve(0.095)}L${curve(-0.095, [...ts].reverse())}Z" fill="${c("return")}" fill-opacity="0.13"/><path d="M${curve(0)}" fill="none" stroke="${c("return")}" stroke-width="1.7" stroke-linejoin="round"/>`);
			for (let i = 0; i <= 6; i++) o.push(`<path d="M${n1(px(i / 6))} ${n1(bottom)}v3" stroke="${c("ink")}" stroke-width="0.9"/>`);
		}
		o.push(`<path d="M${l} ${n1(top)}V${n1(bottom)}H${r}" fill="none" stroke="${c("ink")}" stroke-width="1"/>`);
		// The unsure ones ringed, then settled
		POINTS.forEach((p, i) => {
			const ringed = UNSURE.has(i) && !live;
			const v = UNSURE.has(i) && live ? p.fit + (p.y - p.fit) * 0.2 : Math.min(1, p.y);
			o.push(`<circle cx="${n1(px(p.t))}" cy="${n1(py(v))}" ${ringed ? `r="2.7" fill="${c("surface")}" stroke="${c("request")}" stroke-width="1.3"` : `r="1.7" fill="${c("return")}"`}/>`);
		});
	};

	const top = y + 30;
	if (n === 1) {
		// Headings, points under them, and a place left for what isn't there yet
		[[0, 52], [12, 74], [12, 60], [0, 44], [12, 68]].forEach(([dx, len], i) => {
			const yy = top + 5 + i * ((end - top - 8) / 4);
			o.push(`<circle cx="${l + dx + 2}" cy="${n1(yy)}" r="${dx ? 1.4 : 2}" fill="${c(dx ? "textLine" : "muted")}"/>`);
			rule(l + dx + 9, yy, len, dx ? "textLine" : "muted");
		});
		o.push(`<rect x="${r - 66}" y="${n1(top + 1)}" width="66" height="${n1(end - top - 2)}" rx="3" fill="none" stroke="${c("textLine")}" stroke-dasharray="3 2.5"/>`);
	} else if (n === 2) {
		rule(l, top + 3, 118);
		rule(l, top + 11, 86);
		const rows = 7;
		const rowH = Math.floor((end - top - 22) / rows);
		table(end - rows * rowH, rows, rowH);
		added(end - rows * rowH + 1, end - 1);
	} else if (n === 3) {
		// Controls: which question the points are shown for
		HEADS.forEach((_, i) => {
			o.push(`<rect x="${l + i * 40}" y="${n1(top - 2)}" width="35" height="12" rx="6" fill="${c(i ? "surface" : "return")}" stroke="${c(i ? "roomTime" : "return")}"/>`);
			rule(l + i * 40 + 9, top + 4, 17, i ? "textLine" : "surface", 1.6);
		});
		const rowH = 13;
		const t0 = end - 3 * rowH;
		chart(top + 18, t0 - 10);
		table(t0, 3, rowH);
		added(top, t0 - 10);
		added(t0 + 1, end - 1);
	} else {
		const rowH = 11;
		const t0 = end - 13 - 3 * rowH;
		const m0 = t0 - 12 - 44;
		chart(top, m0 - 12);
		// How the parts join, and every part by every question
		const half = (r - l - 12) / 2;
		const box = (bx: number, by: number, on = false) => o.push(`<rect x="${n1(bx)}" y="${n1(by)}" width="20" height="12" rx="2.5" fill="${c(on ? "return" : "surface")}" stroke="${c(on ? "return" : "ink")}"/>`);
		o.push(`<path d="M${l + 20} ${n1(m0 + 8)}C${l + 30} ${n1(m0 + 8)} ${l + 26} ${n1(m0 + 22)} ${l + 34} ${n1(m0 + 22)}M${l + 20} ${n1(m0 + 36)}C${l + 30} ${n1(m0 + 36)} ${l + 26} ${n1(m0 + 22)} ${l + 34} ${n1(m0 + 22)}M${l + 54} ${n1(m0 + 22)}H${n1(l + half - 20)}" fill="none" stroke="${c("ink")}"/>`);
		box(l, m0 + 2), box(l, m0 + 30), box(l + 34, m0 + 16), box(l + half - 20, m0 + 16, true);
		const cw = half / 12;
		for (let q = 0; q < HEADS.length; q++)
			for (let k = 0; k < PARTS / 3; k++) {
				const yes = [0, 1, 2].filter((j) => saidYes(k * 3 + j, q)).length;
				o.push(`<rect x="${n1(r - half + k * cw)}" y="${n1(m0 + 1 + q * 14.5)}" width="${n1(cw - 1)}" height="13" rx="1" fill="${c("return")}" fill-opacity="${[0.1, 0.3, 0.58, 0.9][yes]}"/>`);
			}
		table(t0, 3, rowH);
		rule(l, end - 2, 112);
		rule(l + 120, end - 2, 24, "return");
		added(top, m0 - 12);
		added(m0 + 1, m0 + 43);
		added(t0 + 1, end - 1);
	}
	o.push("</g>");
	return o.join("");
}

/** The same four file versions, without the surrounding architecture or circuits. */
export function fileVersionsSvg(): string {
	const palette = T;
	T = ROLE_VARS;
	try {
		return FORMS.map((_, i) =>
			`<svg viewBox="0 0 208 200" aria-hidden="true">${versionCard(i + 1, 2, 2, 204, 196, true)}</svg>`
		).join("");
	} finally {
		T = palette;
	}
}

// ---- The picture ----

const { EDGE, TURN } = LAYOUT;
const TAB_H = 24;
const PAD = 12;
const HEAD_H = 20;
const BUBBLE_H = 24;

const bubblePath = (x: number, y: number, w: number, h: number, own: boolean, r = 9) =>
	// The headline's bubble: the corner nearest the thread's line is the sharp one
	own
		? `M${n1(x + 3)} ${n1(y)}H${n1(x + w - r)}q${r} 0 ${r} ${r}V${n1(y + h - r)}q0 ${r} ${-r} ${r}H${n1(x + r)}q${-r} 0 ${-r} ${-r}V${n1(y + 3)}q0 -3 3 -3Z`
		: `M${n1(x + r)} ${n1(y)}H${n1(x + w - 3)}q3 0 3 3V${n1(y + h - r)}q0 ${r} ${-r} ${r}H${n1(x + r)}q${-r} 0 ${-r} ${-r}V${n1(y + r)}q0 ${-r} ${r} ${-r}Z`;

/** A message told in icons. x is the end nearest the thread's line. */
function pictures(id: string, icons: Icon[], x: number, y: number, own: boolean, h = BUBBLE_H): string {
	const gap = 8;
	const w = icons.reduce((sum, i) => sum + i.w + gap, -gap) + 22;
	const bx = own ? x : x - w;
	let at = bx + 11;
	const drawn = icons.map((i) => {
		const one = i.draw(at, y + h / 2);
		at += i.w + gap;
		return one;
	});
	return `<g data-says="${id}"><path d="${bubblePath(bx, y, w, h, own)}" fill="${own ? c("ownerBubble") : c("replyBubble")}" stroke="${own ? c("ownerBubbleLine") : c("replyBubbleLine")}"/>${drawn.join("")}</g>`;
}
/** A blank turn, as the headline draws them, beside a thread's line at x. */
const turn = (x: number, y: number, own: boolean, w: number, h: number, gap = 6, fill = "surface") =>
	`<path d="${bubblePath(own ? x + gap : x - gap - w, y, w, h, own, 6)}" fill="${own ? c("ownerBubble") : c(fill)}" stroke="${own ? c("ownerBubbleLine") : c("replyBubbleLine")}"/>` +
	(own ? ICONS.lines(w - (w < 40 ? 13 : 20), 1, "ownerText") : ICONS.lines(w - (w < 40 ? 13 : 20), h > 16 ? 2 : 1)).draw((own ? x + gap : x - gap - w) + (w < 40 ? 6.5 : 9), y + h / 2);

const arrowRight = (x: number, y: number, fill: string) => `<path d="M${n1(x)} ${n1(y)}l-9 -4.4v8.8Z" fill="${fill}"/>`;
const arrowLeft = (x: number, y: number, fill: string) => `<path d="M${n1(x)} ${n1(y)}l9 -4.4v8.8Z" fill="${fill}"/>`;
const dot = (x: number, y: number, fill: string) => `<circle cx="${n1(x)}" cy="${n1(y)}" r="3.4" fill="${fill}"/>`;
const folder = (x: number, y: number, s = 1) => `<path d="M${x} ${y}h${5 * s}l${2 * s} ${2.4 * s}h${8.5 * s}q1.5 0 1.5 1.5v${7 * s}q0 1.5 -1.5 1.5h${-15.5 * s}q-1.5 0 -1.5 -1.5v${-9.4 * s}q0 -1.5 1.5 -1.5Z" fill="${c("surface")}" stroke="${c("ink")}" stroke-width="1.2"/>`;
/** The headline's marks for a room's own thread and an artifact's, centered on x. */
const roomMark = (x: number, y: number, s = 12) => `<rect x="${n1(x - s / 2)}" y="${n1(y)}" width="${s}" height="${s}" rx="1.4" fill="${c("surface")}" stroke="${c("ink")}" stroke-width="1.75"/>`;
const docMark = (x: number, y: number) => `<path d="M${n1(x - 6)} ${n1(y)}h8l4.2 4.2v10.8h-12.2z" fill="${c("ink")}"/><path d="M${n1(x + 2)} ${n1(y)}v4.2h4.2" fill="${c("edge")}"/>`;
const tab = (x: number, y: number, w: number, h: number, r: number, fill: string, stroke: string) => `<path d="M${x + r} ${n1(y)}H${x + w - r}q${r} 0 ${r} ${r}V${n1(y + h)}H${x}V${n1(y + r)}q0 ${-r} ${r} ${-r}Z" fill="${c(fill)}" stroke="${c(stroke)}"/>`;

// "full" keeps the published composition. The overview drops script panes and labels.
// The detail reuses the original code and circuit blocks at full reading width.
export type MapView = "full" | "overview" | "detail";

/** style: circuit-styles.css under the headline's colors, inlined for standalone images. */
/** themed: drawn for the page, inline, in its --d-* role variables, with no style of its own (detail only). */
export function drawCodemodeMap(headline: string, style: string, layout: OverviewLayout, profile: PublicationProfile = PROFILE, view: MapView = "full", themed = false): string {
	if (themed && view !== "detail") throw new Error("codemode-map.ts: only the detail is drawn inline");
	THEMED = themed;
	T = themed ? ROLE_VARS : headlineTokens(profile);
	try {
		return draw(headline, style, layout, view);
	} finally {
		THEMED = false;
		T = headlineTokens();
	}
}

function draw(headline: string, style: string, layout: OverviewLayout, view: MapView): string {
	const compact = view === "overview";
	const W = compact ? 982 : LAYOUT.W;
	const ROOM = { x: LAYOUT.ROOM_X, y: EDGE, w: W - EDGE - LAYOUT.ROOM_X };
	const COL = { x: ROOM.x + 12, w: LAYOUT.COL_W };
	const OPEN = { x: LAYOUT.OPEN_X, y: ROOM.y + TAB_H + 12, w: ROOM.x + ROOM.w - 12 - LAYOUT.OPEN_X };
	const PANE = { x: OPEN.x + OPEN.w - PAD - LAYOUT.PANE_W, w: LAYOUT.PANE_W };
	const SPLIT = PANE.x - PAD; // Where the thread ends and its versions begin.
	// 1. The artifact's thread, top to bottom
	const inX = OPEN.x + PAD;
	const inW = SPLIT - LAYOUT.GUTTER + PAD - inX;
	const right = inX + inW;
	const diagX = compact ? inX : inX + Math.round(inW * LAYOUT.CODE);
	const diagW = right - diagX;
	const cx = compact ? inX + Math.round(diagW / 2) : diagX;
	const picPad = 12;
	const items: string[] = [];
	const blocks: { y: number; h: number; spot: { x: number; y: number; w: number; h: number } }[] = [];
	let y = OPEN.y + TAB_H + 9;
	const threadTop = y;
	items.push(pictures("ask", [ICONS.lines(96, 1, "ownerText")], cx + 8, y, true));
	y += BUBBLE_H + 15;
	THREAD.steps.forEach((step, i) => {
		const pic = circuitPicture(step, diagW - 2 * picPad, 0, step.id, compact);
		const lines = step.shown.split("\n");
		// Leave room for the chart, checks and comparison matrix beside the smaller circuits.
		const body = compact ? Math.max(pic.h + 16, [136, 140, 161][i]) : Math.max(lines.length * CODE_LH + 14, pic.h + 16);
		if (compact) {
			// In the system overview, a circuit is one occasional block in a conversation.
			const scale = layout.scalePercent / 100;
			const w = (diagW - 2 * picPad) * scale;
			const h = body;
			const x = cx + 14;
			const top = y + 48;
			const mid = x + pic.port * scale;
			const bottom = top + pic.h * scale;
			const replyY = y + h + 17;
			const replyX = cx - 18;
			const ax = cx - 79, ay = y + 57;
			const o = [`<g data-step="${step.id}" data-block="diagram">`,
				`<g data-dialogue="user">${turn(cx, y + 2, true, 88, 17)}</g>`,
				`<g data-dialogue="agent">${turn(cx, y + 23, false, 100, 18)}</g>`,
				// A small separate ordinary file action, not another circuit.
				`<g data-action="file"><rect x="${ax}" y="${ay}" width="70" height="23" rx="5" fill="${c("surface")}" stroke="${c("windowLine")}"/><path d="M${ax + 8} ${ay + 6}h7l3 3v8h-10Z" fill="none" stroke="${c("muted")}" stroke-width="1.1"/>${ICONS.lines(34, 1).draw(ax + 26, ay + 12)}</g>`,
				`<path d="M${cx} ${n1(y + 43)}H${n1(mid)}V${n1(top)}" stroke="${c("edge")}" stroke-width="1" fill="none"/>`,
				`<rect x="${x - 5}" y="${top - 5}" width="${n1(w + 10)}" height="${n1(pic.h * scale + 10)}" rx="6" fill="${c("surface")}" stroke="${c("windowLine")}"/>`,
				`<g data-pane="diagram"><g data-compact-circuit="${scale}" transform="translate(${x} ${top}) scale(${scale})">${pic.draw(0, 0)}</g></g>`,
				`<path d="M${n1(mid)} ${n1(bottom)}V${n1(replyY - 7)}q0 7 -7 7H${replyX + 1}" stroke="${c("return")}" stroke-width="1.3" fill="none"/>`, arrowLeft(replyX - 7, replyY, c("return")),
				`<g data-dialogue="user">${turn(cx, y + h - 21, true, 75, 15)}</g>`,
				pictures(step.id, [ICONS.version(step.version), ICONS.lines(58)], replyX - 8, replyY - BUBBLE_H / 2, false), "</g>"];
			items.push(o.join(""));
			const spot = pic.spots.get("artifact");
			if (!spot) throw new Error(`codemode-map.ts: ${step.id} has no file update`);
			blocks.push({ y, h, spot: { x: x + spot.x * scale, y: top + spot.y * scale, w: spot.w * scale, h: spot.h * scale } });
			y += h + (i < THREAD.steps.length - 1 ? layout.turnGap : 17 + BUBBLE_H / 2 + 10);
			return;
		}
		const bar = compact ? 0 : HEAD_H;
		const h = bar + body;
		const picY = y + bar + (body - pic.h) / 2;
		// The lines sit level with the circuit beside them
		const codeY = y + HEAD_H + (body - lines.length * CODE_LH) / 2 + 13.4;
		const o = [`<g data-step="${step.id}" data-block="${compact ? "diagram" : "both"}">`];
		o.push(dot(cx, y - 8, c("request")), `<path d="M${cx} ${n1(y - 8)}V${n1(y)}" stroke="${c("request")}" stroke-width="1.6"/>`);
		o.push(`<rect x="${inX}" y="${n1(y)}" width="${inW}" height="${n1(h)}" rx="9" fill="${c(compact ? "surface" : "figure")}"/>`);
		if (compact) {
			o.push(`<rect x="${inX}" y="${n1(y)}" width="${inW}" height="${n1(h)}" rx="9" fill="none" stroke="${c("windowLine")}"/>`);
		} else {
			// The block as the docs frame every Code Mode figure (style.css .fig): a bar with the script's label and the
			// Both | Diagram | Code control in the page's order, Both pressed; the code on the second surface, the diagram on
			// the figure's paper, one hairline between and around them.
			o.push(`<path d="M${inX} ${n1(y + HEAD_H)}H${diagX}V${n1(y + h)}H${inX + 9}q-9 0 -9 -9Z" fill="${c("code")}"/>`);
			o.push(word("JavaScript", inX + 12, y + 14, 10.2, c("ink"), `font-weight="500" ${mono}`));
			const tabs = inX + inW - 150;
			o.push(`<rect x="${tabs}" y="${n1(y + 2.5)}" width="144" height="15" rx="4" fill="${c("control")}" stroke="${c("frame")}" stroke-width="0.8"/><rect x="${tabs + 2}" y="${n1(y + 4)}" width="38" height="12" rx="3" fill="${c("code")}"/>`);
			for (const [t, at] of [["Both", 21], ["Diagram", 67], ["Code", 117]] as const) o.push(word(t, tabs + at, y + 13.4, 9.4, t === "Both" ? c("ink") : c("muted"), `text-anchor="middle" ${mono}${t === "Both" ? ' font-weight="500"' : ""}`));
			o.push(`<path d="M${inX} ${n1(y + HEAD_H)}h${inW}M${diagX} ${n1(y + HEAD_H)}V${n1(y + h)}" stroke="${c("frame")}"/><rect x="${inX}" y="${n1(y)}" width="${inW}" height="${n1(h)}" rx="9" fill="none" stroke="${c("frame")}"/>`);
			o.push(`<g data-pane="code">${codeSvg(step.shown, inX + 12, codeY)}</g>`);
		}
		// From the pane's own top edge into the circuit, and out of it to the reply
		const mid = diagX + picPad + pic.port;
		const entry = compact ? `M${cx} ${n1(y)}L${n1(mid)} ${n1(picY + 0.5)}` : `M${n1(mid)} ${n1(y + bar)}V${n1(picY + 0.5)}`;
		o.push(`<path d="${entry}" class="cx-s-ink" stroke-width="1"/>`);
		o.push(`<g data-pane="diagram">${pic.draw(diagX + picPad, picY)}</g>`);
		const replyY = y + h + 17;
		const replyX = compact ? cx - 18 : cx;
		o.push(`<path d="M${n1(mid)} ${n1(picY + pic.h - 0.5)}V${n1(replyY - 7)}q0 7 -7 7H${replyX + 1}" stroke="${c("return")}" stroke-width="1.7" fill="none"/>`, arrowLeft(replyX - 7, replyY, c("return")));
		o.push(pictures(step.id, [ICONS.version(step.version), ICONS.lines(58)], replyX - 8, replyY - BUBBLE_H / 2, false), "</g>");
		items.push(o.join(""));
		const spot = pic.spots.get("artifact");
		if (!spot) throw new Error(`codemode-map.ts: ${step.id} has no artifact call`);
		blocks.push({ y, h, spot: { ...spot, x: diagX + picPad + spot.x, y: picY + spot.y } });
		y += h + (i < THREAD.steps.length - 1 ? TURN : 17 + BUBBLE_H / 2 + 10);
	});
	const openBottom = Math.round(y);
	const roomBottom = openBottom + 12;
	const H = roomBottom + EDGE;
	if (view === "detail") {
		// The exact same blocks at reading size, without the surrounding room or file columns.
		const width = inW + 2 * PAD;
		const height = openBottom - threadTop + PAD;
		// Standalone, on a card of the figure's paper; inline, the page's figure frame is the card
		return [
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${inX - PAD} ${threadTop - PAD} ${width} ${height}" width="${width}" height="${height}" class="log-circuit" data-view="detail"${THEMED ? ` style="max-width: ${Math.round(width * 1.2)}px"` : ""} role="img" aria-labelledby="cm-title cm-desc">`,
			'<title id="cm-title">Code Mode in a file thread</title>',
			`<desc id="cm-desc">${esc(STEPS)}</desc>${THEMED ? "" : `<style>${style}</style>`}`,
			...(THEMED ? [] : [`<rect x="${inX - PAD}" y="${threadTop - PAD}" width="${width}" height="${height}" rx="12" fill="${c("figure")}" stroke="${c("frame")}"/>`]),
			`<path d="M${cx} ${threadTop}V${openBottom - 10}" stroke="${c("artifactTime")}" stroke-width="2"/>`,
			...items, "</svg>", "",
		].join("\n");
	}

	const out: string[] = [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="log-circuit"${view === "full" ? "" : ` data-view="${view}"`} role="img" aria-labelledby="cm-title cm-desc">`,
		`<title id="cm-title">A closer look at one folder and a file being developed in it</title>`,
		`<desc id="cm-desc">${esc(CONTEXT + (compact ? "Three circuits show the work behind the updates. " : "Its thread has three short scripts, each beside its circuit. ") + STEPS)}</desc>`,
		`<style>${style}</style>`,
		`<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="16" fill="${c("log")}" stroke="${c("logLine")}" stroke-width="1.35"/>`,
	];

	// 2. The headline, and the part of it that is enlarged
	const focus = headlineFocus(headline);
	const k = (LAYOUT.SIDE_W - 8) / focus.width;
	const INSET = { x: EDGE, y: EDGE, w: LAYOUT.SIDE_W, h: focus.height * k + 8 };
	const MAIN = { x: EDGE, y: EDGE + INSET.h + 16, w: LAYOUT.SIDE_W };
	const lens = { x: INSET.x + 4 + focus.x * k, y: INSET.y + 4 + focus.y * k, w: focus.w * k, h: focus.h * k };
	out.push(`<rect x="${INSET.x}" y="${INSET.y}" width="${INSET.w}" height="${INSET.h}" rx="8" fill="${c("surface")}" stroke="${c("logLine")}"/>`);
	out.push(`<svg x="${INSET.x + 4}" y="${INSET.y + 4}" width="${INSET.w - 8}" height="${INSET.h - 8}" viewBox="0 0 ${focus.width} ${focus.height}" aria-hidden="true" data-inset="thread-map.svg">\n${headlineInset(headline)}\n</svg>`);

	// 3. Main chat, outside the room
	const turns = (x: number, y1: number, y2: number, step: number, own: number[], reply: number[], h: [number, number], fill = "surface") => {
		const o: string[] = [];
		for (let ty = y1, i = 0; ty + h[1] < y2; ty += step, i++) {
			const mine = i % 2 === 0;
			o.push(turn(x, ty, mine, mine ? own[(i >> 1) % own.length] : reply[(i >> 1) % reply.length], h[mine ? 0 : 1], 6, fill));
		}
		return o.join("");
	};
	const line = COL.x + COL.w / 2;
	const mainLine = MAIN.x + MAIN.w / 2;
	const rootY = OPEN.y + 7;
	const told = rootY + 62;
	out.push(`<g data-place="main"><rect x="${MAIN.x}" y="${MAIN.y}" width="${MAIN.w}" height="${n1(roomBottom - MAIN.y)}" rx="12" fill="${c("surface")}" stroke="${c("mainLine")}" stroke-width="1.2"/>`);
	out.push(`<path d="M${MAIN.x + 14} ${MAIN.y + 11}h16v11h-9.5l-4 4v-4h-2.5Z" fill="none" stroke="${c("ink")}" stroke-width="1.6" stroke-linejoin="round"/>`, word("Main chat", MAIN.x + 38, MAIN.y + 22, 13, c("ink"), 'font-weight="650"'));
	out.push(`<path d="M${mainLine} ${MAIN.y + 38}V${n1(roomBottom - 14)}" stroke="${c("mainTime")}" stroke-width="2" stroke-linecap="round"/>`);
	out.push(turns(mainLine, MAIN.y + 44, roomBottom - 18, 38, [62, 56, 68], [66, 60, 70], [15, 20], "replyBubble"), "</g>");

	// 4. The room, and what is in it
	out.push(`<g data-place="room"><rect x="${ROOM.x}" y="${ROOM.y}" width="${ROOM.w}" height="${n1(roomBottom - ROOM.y)}" rx="14" fill="${c("room")}" stroke="${c("outline")}" stroke-width="1.4"/>`);
	out.push(tab(ROOM.x, ROOM.y, ROOM.w, TAB_H, 14, "roomTab", "roomLine"), `<rect x="${ROOM.x}" y="${ROOM.y}" width="${ROOM.w}" height="${n1(roomBottom - ROOM.y)}" rx="14" fill="none" stroke="${c("outline")}" stroke-width="1.4"/>`);
	if (!compact) out.push(folder(ROOM.x + 15, ROOM.y + 6.5), word("Folder", ROOM.x + 41, ROOM.y + 17, 12.5, c("ink"), 'font-weight="650"'));
	// Its own thread
	const sub = { x: COL.x, y: told + 40, w: COL.w, h: 236 };
	out.push(`<path d="M${line} ${rootY + 12}V${n1(roomBottom - 12)}" stroke="${c("roomTime")}" stroke-width="2" stroke-linecap="round"/>`);
	if (!compact) out.push(roomMark(line, rootY), word("Folder thread", COL.x, rootY + 34, 10.4, c("ink"), 'font-weight="600"'));
	out.push(turn(line, rootY + 26, true, 52, 15), turn(line, told - 9, false, 54, 18));
	out.push(turns(line, sub.y + sub.h + 12, roomBottom - 14, 36, [52, 46, 54], [54, 48], [15, 20]));

	// The room inside it: its thread, and an artifact's
	const subLine = sub.x + 38;
	const sibLine = sub.x + 98;
	const subTop = sub.y + 30;
	out.push(`<g data-place="subroom"><rect x="${sub.x}" y="${n1(sub.y)}" width="${sub.w}" height="${sub.h}" rx="10" fill="${c("subroom")}" stroke="${c("subroomLine")}" stroke-width="1.1"/>`, tab(sub.x, sub.y, sub.w, 20, 10, "subroomTab", "subroomLine"));
	if (!compact) out.push(folder(sub.x + 10, sub.y + 5, 0.8), ICONS.lines(26, 1).draw(sub.x + 31, sub.y + 10.5));
	out.push(`<path d="M${subLine} ${n1(subTop + 10)}C${subLine} ${n1(subTop + 20)} ${sibLine} ${n1(subTop + 6)} ${sibLine} ${n1(subTop + 22)}" fill="none" stroke="${c("edge")}" stroke-width="1.3"/>`);
	out.push(`<path d="M${subLine} ${n1(subTop + 10)}V${n1(sub.y + sub.h - 10)}M${sibLine} ${n1(subTop + 36)}V${n1(sub.y + sub.h - 10)}" stroke="${c("subroomTime")}" stroke-width="1.6" stroke-linecap="round"/>`);
	if (compact) {
		out.push(`<path d="M${subLine} ${subTop}v10M${sibLine - 8} ${subTop + 23}h16v12h-16ZM${sibLine - 8} ${subTop + 29}h16M${sibLine} ${subTop + 23}v12" fill="none" stroke="${c("muted")}" stroke-width="1.5"/>`);
	} else out.push(roomMark(subLine, subTop, 10), docMark(sibLine, subTop + 22));
	out.push(turns(subLine, subTop + 34, sub.y + sub.h - 10, 27, [22], [24], [11, 14]));
	out.push(turns(sibLine, subTop + 46, sub.y + sub.h - 8, 27, [28], [24], [11, 14]));
	out.push("</g></g>");

	// 5. The artifact, open: its thread, and beside it its versions
	out.push(`<g data-place="artifact"><rect x="${OPEN.x}" y="${OPEN.y}" width="${OPEN.w}" height="${openBottom - OPEN.y}" rx="12" fill="${c("surface")}" stroke="${c("outline")}" stroke-width="1.4"/>`);
	out.push(`<path d="M${SPLIT} ${OPEN.y + TAB_H}V${openBottom}H${OPEN.x + OPEN.w - 12}q12 0 12 -12V${OPEN.y + TAB_H}Z" fill="${c("room")}"/>`);
	out.push(tab(OPEN.x, OPEN.y, OPEN.w, TAB_H, 12, "windowBar", "windowLine"), `<path d="M${SPLIT} ${OPEN.y}V${openBottom}" stroke="${c("windowLine")}"/><rect x="${OPEN.x}" y="${OPEN.y}" width="${OPEN.w}" height="${openBottom - OPEN.y}" rx="12" fill="none" stroke="${c("outline")}" stroke-width="1.4"/>`);
	if (!compact) out.push(docMark(OPEN.x + 20, OPEN.y + 5), word("File thread", OPEN.x + 34, OPEN.y + 16.6, 12, c("ink"), 'font-weight="650"'), word("File", PANE.x, OPEN.y + 16.6, 12, c("ink"), 'font-weight="650"'));
	// The version switcher, at the newest
	const vs = FORMS.map((_, i) => i + 1);
	const sw = PANE.x + PANE.w - vs.length * 28;
	out.push(`<rect x="${sw}" y="${OPEN.y + 4}" width="${vs.length * 28}" height="16" rx="5" fill="${c("workLayer")}" stroke="${c("windowLine")}" stroke-width="0.8"/><rect x="${sw + (vs.length - 1) * 28}" y="${OPEN.y + 5}" width="27" height="14" rx="4" fill="${c("surface")}" stroke="${c("return")}"/>`);
	for (const n of vs) out.push(word(`v${n}`, sw + n * 28 - 14, OPEN.y + 15.4, 9.6, n === vs.length ? c("return") : c("muted"), `text-anchor="middle"${n === vs.length ? ' font-weight="650"' : ""}`));
	out.push(`<path d="M${cx} ${n1(threadTop)}V${n1(openBottom - 10)}" stroke="${c("artifactTime")}" stroke-width="2" stroke-linecap="round"/>`);
	out.push(...items);
	const between = 20;
	// v1 at the top, then each beside the script that wrote it
	const first = { y: OPEN.y + TAB_H + 10, h: compact ? 74 : 104 };
	const tops = [first.y, ...blocks.map((b, i) => (i ? b.y - 4 : first.y + first.h + between))];
	const cards = tops.map((top, i) => ({ y: top, h: (i < tops.length - 1 ? tops[i + 1] - between : openBottom - 12) - top }));
	const pmid = PANE.x + PANE.w / 2;
	cards.forEach((card, i) => {
		out.push(versionCard(i + 1, PANE.x, card.y, PANE.w, card.h, compact));
		if (i) out.push(`<path d="M${pmid} ${n1(card.y - between + 2)}V${n1(card.y - 3)}" stroke="${c("outline")}" stroke-width="1.4" stroke-dasharray="3 2.5"/><path d="M${pmid - 4.5} ${n1(card.y - 8)}l4.5 5.5l4.5 -5.5" fill="none" stroke="${c("outline")}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`);
	});
	// Each script's update, to the version it made
	THREAD.steps.forEach((step, i) => {
		const { spot } = blocks[i];
		const card = cards[step.version - 1];
		const from = spot.x + spot.w;
		const vy = spot.y + spot.h / 2;
		if (vy < card.y + 8 || vy > card.y + card.h - 8) throw new Error(`codemode-map.ts: v${step.version} isn't beside ${step.id}'s update`);
		out.push(`<path data-version-wire="${step.id}:${step.version}" d="M${n1(from)} ${n1(vy)}H${PANE.x - 8}" fill="none" stroke="${c("outline")}" stroke-width="1.8" stroke-dasharray="4 3"/>`, dot(from, vy, c("outline")), arrowRight(PANE.x, vy, c("outline")));
	});
	out.push("</g>");

	// 6. Which thread opened which
	const gutter = (MAIN.x + MAIN.w + ROOM.x) / 2;
	const wires: string[] = [`<g data-wires="between">`];
	wires.push(`<path d="M${MAIN.x + 112} ${MAIN.y + 17}H${gutter - 8}q8 0 8 -8V${rootY + 14}q0 -8 8 -8H${line - 7}M${line + 7} ${rootY + 6}H${OPEN.x}" fill="none" stroke="${c("edge")}" stroke-width="1.5"/>`);
	wires.push(`<path d="M${line} ${n1(told + 14)}V${n1(sub.y)}" stroke="${c("roomTime")}" stroke-width="2"/>`);
	wires.push("</g>");
	if (compact) {
		// Close the gap occupied by the room glyph in the full drawing.
		wires.push(`<path d="M${line - 7} ${rootY + 6}h14M${line} ${rootY + 6}v6" stroke="${c("edge")}" stroke-width="1.5"/>`);
		const input = subTop + 68;
		const receive = blocks[0].y + 68;
		const target = cx - 79;
		wires.push(dot(sibLine, input, c("ink")), `<path data-input="sibling" d="M${sibLine} ${input}H${sibLine + 33}C${inX - 17} ${input} ${target - 20} ${receive} ${target - 7} ${receive}" stroke="${c("ink")}" stroke-width="1.7" fill="none"/>`, arrowRight(target, receive, c("ink")));
	}
	out.push(...wires);

	// The enlargement, over everything it opens onto
	const zoom = (x1: number, y1: number, x2: number, y2: number) => `M${n1(x1)} ${n1(y1)}L${n1(x2)} ${n1(y2)}`;
	out.push(`<path d="${zoom(lens.x + lens.w, lens.y, ROOM.x, ROOM.y + 12)}${zoom(lens.x, lens.y + lens.h, MAIN.x + 6, MAIN.y)}${zoom(lens.x + lens.w, lens.y + lens.h, MAIN.x + MAIN.w - 6, MAIN.y)}" stroke="${c("request")}" stroke-width="1" stroke-opacity="0.6" stroke-dasharray="4 3.5"/>`);
	out.push(`<rect data-zoom="main folder" x="${n1(lens.x)}" y="${n1(lens.y)}" width="${n1(lens.w)}" height="${n1(lens.h)}" rx="4" fill="${c("request")}" fill-opacity="0.05" stroke="${c("request")}" stroke-width="1.8"/>`);
	out.push("</svg>");
	return out.join("\n") + "\n";
}

const CONTEXT =
	"The headline diagram, small, with a box around one folder and Main chat beside it; the rest is that box enlarged. " +
	"The folder holds its own thread, a smaller folder with a file thread of its own, and one open file, its thread on the left and its versions on the right. " +
	"The file is drawn four times, in a richer form each time: v1, an outline with a place left for its data; v2, the data in a table; v3, a chart of it with controls, every point checked and the unsure ones ringed; v4, a fitted curve, a schematic, a grid and a full table. ";
const STEPS =
	"The first reads entries from the log and files in parallel, and writes v2. " +
	"The second classifies every part on three questions, sends only the unsure few to a second model, and writes v3. " +
	"The third reads v3, makes a recursive call whose children run circuits of their own, and writes v4.";

/** What docs:check proves about the picture, from the file: the inset is the headline, each block is its script, and each version has its step. */
export function codemodeMapProblems(svg: string, headline: string): string[] {
	const errors: string[] = [];
	const compact = svg.includes('data-view="overview"');
	const detail = svg.includes('data-view="detail"');
	const bad = (why: string) => errors.push(`docs/codemode-map.svg: ${why}`);
	if (!svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')) bad("not a standalone svg with xmlns");
	if (!/ width="\d+" height="\d+"/.test(svg)) bad("no intrinsic size");
	if (/\s·\s/.test(svg)) bad("a middot chain");
	if (/NaN|undefined|Infinity/.test(svg)) bad("a coordinate that isn't a number");
	if (compact) {
		const panes = svg.split('<g data-pane="diagram">').slice(1);
		if (panes.length !== THREAD.steps.length || svg.includes('data-pane="code"') || panes.some(p => p.split('<g data-says=', 1)[0].includes("<text")))
			bad("the compact circuits must be shapes only");
	}
	if (!detail && !svg.includes(headlineInset(headline))) bad("the inset isn't thread-map.svg");
	if (/data:image\/(?:png|jpe?g)/.test(svg)) bad("a screenshot where a drawing should be");
	const ids = [...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
	if (new Set(ids).size !== ids.length) bad("two elements share an id");
	const drawn = new Set([...svg.matchAll(/ data-node="([^"]+)"/g)].map((m) => m[1]));
	const visit = (s: ThreadScript, ids: string) => {
		const g = parseStep(s);
		if (!g.parsed) bad(`${ids}: its script doesn't parse`);
		for (const n of g.nodes) if (!drawn.has(`${ids}:${n.id}`)) bad(`${ids}: node ${n.id} (${n.opLabel}) not drawn`);
		if (g.nodes.some((n) => n.multiplicity?.kind === "recursive") !== !!s.children?.length) bad(`${ids}: a recursive call and the circuits inside it don't match`);
		for (const [, tool] of s.script.matchAll(/\b((?:tools|models)\.\w+)\(/g)) if (!CALLS.has(tool)) bad(`${ids}: ${tool} isn't a call these scripts may make`);
		s.children?.forEach((k, i) => visit(k, `${ids}.${i + 1}`));
		return g;
	};
	let before = 0;
	for (const s of THREAD.steps) {
		const g = visit(s, s.id);
		const lines = s.shown.split("\n");
		if (lines.length < 2 || lines.length > 5) bad(`${s.id}: shows ${lines.length} lines, not two to five`);
		// The lines shown are the script's own, in its order
		const whole = s.script.replace(/\s+/g, " ");
		let from = 0;
		for (const piece of s.shown.replace(/\s+/g, " ").split("…").map((x) => x.trim()).filter(Boolean)) {
			const found = whole.indexOf(piece, from);
			if (found < 0) bad(`${s.id}: shows ${JSON.stringify(piece)}, which its script doesn't have there`);
			from = Math.max(from, found + piece.length);
		}
		for (const l of lines) if (l.length > MAX_LINE) bad(`${s.id}: a line too long for the code pane: ${l}`);
		for (const t of s.expect.tools) if (!g.nodes.some((n) => n.toolName === t)) bad(`${s.id}: draws no ${t} call`);
		for (const k of s.expect.multiplicity) if (!g.nodes.some((n) => n.multiplicity?.kind === k)) bad(`${s.id}: no ${k} primitive`);
		if (!svg.includes(`data-step="${s.id}" data-block="${compact ? "diagram" : "both"}"`) || !svg.includes(`data-says="${s.id}"`)) bad(`${s.id}: no block or reply`);
		// The version it names: drawn, tied to it, and the one its script writes, from the one before it
		const n = s.version;
		if (!detail && (!svg.includes(`data-version="${n}"`) || !svg.includes(`data-version-wire="${s.id}:${n}"`))) bad(`${s.id}: v${n} isn't drawn, or isn't tied to it`);
		if (detail && !svg.includes(`>v${n}</text>`)) bad(`${s.id}: missing v${n} reply`);
		if (!s.script.includes('tools.artifact({ action: "update"') || !s.script.includes(`base: ${n - 1} }`)) bad(`${s.id}: its script doesn't write v${n}`);
		const at = svg.indexOf(`data-step="${s.id}"`);
		if (at < before) bad(`${s.id}: out of order`);
		before = at;
	}
	return errors;
}
/** Calls Log's scripts have (harness/sql.ts, llm-query.ts, files/tool.ts, and pi-durable's read and classify). */
const CALLS = new Set(["tools.sql", "tools.read", "tools.artifact", "tools.llm_query", "models.classify"]);
