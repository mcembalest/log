// README.md's second picture (docs/codemode-map.svg): one moment of the headline diagram's Main chat, enlarged. The
// strip on top is that diagram itself (headlineExcerpt cuts it out of the compiled thread-map.svg, element for
// element). Below it is one ordinary thread: a question, five blocks with the script on the left and its circuit on the
// right, what each script returned, a reply after each, and the answer. The rail on the right follows it down.
//   - Every circuit is its block's own script, parsed by js-dataflow.ts and laid out by dataflow-layout.ts, with
//     circuit-geometry.ts's lanes, slots, heads and operators. Only the scale differs: a recursive call's box and a
//     classifier's heads are stretched (Stretch) to hold the scripts its children run and one dot for each record.
//   - Every color and font is the headline profile's (theme.ts), so this reads as the same picture, closer.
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
import { headlineTokens } from "./theme.ts";

const T = headlineTokens();
const c = (name: string) => {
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
export type ThreadStep = ThreadScript & { id: string; reply: string[]; expect: { tools: string[]; multiplicity: string[] } };

const HEADS = ["cracked", "leaking", "late"];
const RECORDS = 60;
// The records the classifier is unsure of, and the question it is unsure about.
const UNSURE = new Map([[4, 0], [9, 1], [13, 0], [18, 2], [22, 1], [27, 0], [31, 0], [36, 2], [41, 1], [44, 1], [50, 0], [57, 2]]);
const questions = Object.fromEntries(HEADS.map((h) => [h, { type: "bool" as const }]));
const readAll = (dir: string, n: number, names?: string[]) => wave(10, n, "read", (i) => ({ path: `${dir}/${names?.[i] ?? i}` }), () => ({ effect: "read" }));

const SQL = `select product, count(*) from refunds
  join orders using (order_id)
  where month = 'this' group by product`;

export const THREAD: { ask: string[]; steps: ThreadStep[]; answer: string[] } = {
	ask: ["Why are refunds up this month?"],
	steps: [
		{
			id: "query",
			script: `const rows = await tools.sql({ query: \`
  ${SQL}
\` });
return { rows };`,
			calls: [call(1, "sql", { query: SQL }, { effect: "read" })],
			reply: ["Almost all one product, the large jar.", "Let me see what changed."],
			expect: { tools: ["sql"], multiplicity: [] },
		},
		{
			id: "gather",
			script: `const list = await tools.bash({
  command: "rg -l 'large jar' notes" });
const paths = list.split("\\n");
const [files, logs] = await Promise.all([
  Promise.all(paths.map((path) =>
    tools.read({ path }))),
  Promise.all(paths.map((path) =>
    tools.bash({ command: "git log -p " + path }))),
]);
const edits = files.map((f, i) => diff(f, logs[i]));
return { edits };`,
			calls: [
				call(1, "bash", { command: "rg" }, { effect: "read" }),
				...readAll("notes", 24),
				...wave(50, 24, "bash", (i) => ({ command: `git log -p notes/${i}` }), () => ({ effect: "read" })),
			],
			reply: ["The lid was swapped in March.", "I’ll look at the returned jars."],
			expect: { tools: ["bash", "read"], multiplicity: ["parallel-1d"] },
		},
		{
			id: "classify",
			script: `const photos = await tools.read({ path: "returns" });
const questions = { cracked, leaking, late };
const seen = await Promise.all(photos.map((state) =>
  models.classify(fast, { state, questions })));
const unsure = seen.filter((s) => s.conf < 0.6);
const second = await Promise.all(unsure.map((u) =>
  tools.llm_query({ prompt: look, image: u.state })));
return { causes: tally(seen, second) };`,
			calls: [
				call(1, "read", { path: "returns" }, { effect: "read" }),
				...wave(10, RECORDS, "models.classify", (i) => ({ item: i }), (i) => ({
					effect: "model",
					sys1: {
						model: "sys1", hasImages: true, imageCount: 1, stateBytes: 64, questions,
						answers: Object.fromEntries(HEADS.map((h, q) => [h, { type: "bool" as const, probability: UNSURE.get(i) === q ? 0.5 : (i * 7 + q * 5) % 11 < 7 - 3 * q ? 0.97 : 0.03 }])),
					},
				})),
				...wave(100, UNSURE.size, "llm_query", (i) => ({ prompt: `look ${i}` }), () => ({ effect: "model" })),
			],
			reply: ["The new lids crack.", "Now every supplier thread, to the bottom."],
			expect: { tools: ["read", "models.classify", "llm_query"], multiplicity: ["tensor-2d", "sparse"] },
		},
		{
			id: "recurse",
			script: `const rooms = await tools.bash({
  command: "ls suppliers" });
const trail = await tools.llm_query({
  prompt: "Trace the cracked lids: " + rooms,
  recursive: true, depth: 3, branching: 2 });
return { source: JSON.parse(trail) };`,
			calls: [call(1, "bash", { command: "ls suppliers" }, { effect: "read" }), call(2, "llm_query", { recursive: true }, { effect: "model" })],
			children: [
				{
					script: `const mail = await Promise.all(threads.map((path) => tools.read({ path })));
const trail = await tools.llm_query({ prompt: mail.join(), recursive: true, depth: 2, branching: 2 });
return { trail };`,
					calls: [...readAll("mail", 16), call(90, "llm_query", { recursive: true }, { effect: "model" })],
					children: [
						{
							script: `const batch = await tools.read({ path });
const lots = batch.split("\\n");
const claim = await tools.llm_query({ prompt: lots });
return { claim };`,
							calls: [call(1, "read", { path: "batch" }, { effect: "read" }), call(2, "llm_query", {}, { effect: "model" })],
						},
						{
							script: `const [spec, test] = await Promise.all([tools.read({ path: a }), tools.read({ path: b })]);
const gap = spec.filter((s) => !test.includes(s));
return { gap };`,
							calls: [call(1, "read", { path: "a" }, { effect: "read" }), call(2, "read", { path: "b" }, { effect: "read" })],
						},
					],
				},
				{
					script: `const seen = await tools.sql({ query: "select lot from stock join lids using (lot) where cracked" });
let note = seen.map((s) => s.lot);
for (let i = 0; i < 3; i++) {
  note = await tools.llm_query({ prompt: note });
}
return { note };`,
					calls: [
						call(1, "sql", { query: "select lot from stock join lids using (lot) where cracked" }, { effect: "read" }),
						...[2, 3, 4].map((i) => call(i, "llm_query", { prompt: `note ${i}` }, { effect: "model" })),
					],
				},
			],
			reply: ["One supplier’s batch, start to finish.", "Checking it against everything so far."],
			expect: { tools: ["bash", "llm_query"], multiplicity: ["recursive"] },
		},
		{
			id: "check",
			script: `const kept = ["product", "date", "cause", "source"];
const [found, stock] = await Promise.all([
  Promise.all(kept.map((path) =>
    tools.read({ path }))),
  tools.sql({ query:
    "select lot from stock join lids using (lot)" }),
]);
const agree = found.filter((f) =>
  stock.some((s) => s.lot === f.lot));
const doubt = await tools.llm_query({
  prompt: "Refute this: " + agree });
return { agree, doubt };`,
			calls: [
				...wave(1, 4, "read", (i) => ({ path: ["product", "date", "cause", "source"][i] }), () => ({ effect: "read" })),
				call(20, "sql", { query: "select lot from stock join lids using (lot)" }, { effect: "read" }),
				call(21, "llm_query", { prompt: "Refute this" }, { effect: "model" }),
			],
			reply: [],
			expect: { tools: ["read", "sql", "llm_query"], multiplicity: ["parallel-1d"] },
		},
	],
	answer: ["The large jar got a new lid in March, and one", "supplier’s batch of them cracks in transit.", "Hold that batch and refunds should settle."],
};

export const parseStep = (s: ThreadScript): JsDataflowGraph => buildJsDataflow(s.script, s.calls);

// ---- Circuits ----

type Style = { sy: number; font: number; stroke: number; frameGap: number };
// Depth 0 is a block's own circuit, 1 and 2 the scripts its recursive call's children run.
const STYLES: Style[] = [
	{ sy: 0.42, font: 10.2, stroke: 1, frameGap: 12 },
	{ sy: 0.36, font: 8.8, stroke: 0.85, frameGap: 9 },
	{ sy: 0.33, font: 8, stroke: 0.75, frameGap: 7 },
];
const MAX_SX = 0.86;
const HEAD_ROOM = 38;

/** port: the x its script starts at and returns from. */
type Picture = { w: number; h: number; port: number; draw: (x: number, y: number) => string };
/** An interval of the layout's y axis drawn at its own height, instead of the circuit's scale. */
type Stretch = { from: number; to: number; px: number };

const mono = 'class="cx-mono"';
const word = (s: string, x: number, y: number, size: number, fill: string, extra = "") => `<text x="${n1(x)}" y="${n1(y)}" font-size="${size}" fill="${fill}" ${extra}>${esc(s)}</text>`;
const fitMono = (s: string, w: number, size: number) => {
	const max = Math.floor((w - 6) / (size * 0.61));
	return s.length <= max ? s : max < 4 ? "" : `${s.slice(0, max - 1)}…`;
};
const label = (n: DataflowNode) => (n.kind === "tool" ? (n.toolName ?? n.opLabel) : n.opLabel).replace(/\s*·\s*/g, ", ");

/** A script's circuit, laid out by the app and mapped into a box w wide. ids: the prefix of its nodes' data-node. */
function circuitPicture(spec: ThreadScript, w: number, depth: number, ids: string): Picture {
	const g = parseStep(spec);
	if (!g.parsed) throw new Error(`codemode-map.ts: ${ids} doesn't parse`);
	const L = layoutCircuit(g, depth ? 420 : 640);
	const st = STYLES[Math.min(depth, STYLES.length - 1)];
	const front = (p: CircuitLayout["placedNodes"][number]) => ({ x: p.x, y: p.y + p.padT, w: p.w - p.padR, h: p.h - p.padT - p.padB });

	const recursive = L.placedNodes.find((p) => p.node.multiplicity?.kind === "recursive");
	const kids = recursive ? (spec.children ?? []) : [];
	const stretches: Stretch[] = [];
	let inner: Picture[] = [];
	const innerPad = 10;
	const title = st.font + 9;
	if (recursive && kids.length) {
		// The first child recurses again and needs the room
		const share = kids.some((k) => k.children) ? kids.map((k) => (k.children ? 0.62 : 0.38)) : kids.map(() => 1 / kids.length);
		const room = w - 2 * innerPad - (kids.length - 1) * innerPad;
		inner = kids.map((k, i) => circuitPicture(k, room * share[i], depth + 1, `${ids}.${i + 1}`));
		const f = front(recursive);
		stretches.push({ from: f.y, to: f.y + f.h, px: title + 2 * st.frameGap + Math.max(...inner.map((p) => p.h)) + 4 });
	}
	for (const p of L.placedNodes)
		if (p.node.call?.sys1Fanout) {
			const f = front(p);
			const { heads } = placeSys1Heads(p.node.call.sys1Fanout.heads.length, f.x, f.y, f.w, f.h);
			stretches.push({ from: heads[0].y, to: heads[0].y + heads[0].h, px: HEAD_ROOM });
			// The route row under the heads is empty here
			stretches.push({ from: heads[0].y + heads[0].h + SYS1_DIMS.FAN_H, to: f.y + f.h - 8, px: 3 });
		}
	stretches.sort((a, b) => a.from - b.from);

	const xs: number[] = [];
	for (const p of L.placedNodes) if (p !== recursive || !kids.length) xs.push(p.x, p.x + p.w);
	for (const lp of L.placedLoops) xs.push(lp.x, lp.x + lp.w + 6);
	for (const wr of L.wires) for (const m of wr.d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)) xs.push(Number(m[1]));
	const x0 = Math.min(...xs);
	const x1 = Math.max(...xs);
	const sx = Math.min(MAX_SX, (w - 4) / (x1 - x0));
	const top = 20; // TERM_Y: where the entry wires start
	const mapY = (y: number) => {
		let out = (Math.min(y, stretches[0]?.from ?? y) - top) * st.sy;
		stretches.forEach((s, i) => {
			if (y > s.from) out += Math.min(1, (y - s.from) / (s.to - s.from)) * s.px;
			const next = stretches[i + 1]?.from ?? Infinity;
			if (y > s.to) out += (Math.min(y, next) - s.to) * st.sy;
		});
		return out;
	};
	const h = mapY(L.retY);
	const port = w / 2 + (L.cx - (x0 + x1) / 2) * sx;

	const draw = (ox: number, oy: number): string => {
		const X = (x: number) => ox + w / 2 + (x - (x0 + x1) / 2) * sx;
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
		for (const wr of L.wires) {
			if (wr.kind === "effect") continue;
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
			const r = role(n);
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
				o.push(word(label(n), bx + 9, upper + st.font + 4, st.font, c("return"), 'font-weight="600"'));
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
						const name = n.batchCalls && n.batchCalls.length <= 4 && depth === 0 ? fitMono(l.label, lw, 8.5) : "";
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
				o.push(word(label(n), left + 7, upper + st.font + 2, st.font, c("ink"), 'font-weight="600"'));
				for (const e of wires) o.push(`<path d="${mapPath(`M${e.x1} ${e.y1}C${e.x1} ${e.y1 + 10} ${e.x2} ${e.y2 - 10} ${e.x2} ${e.y2}`)}" class="cx-wire" data-role="structure" fill="none" stroke-width="${st.stroke}"/>`);
				for (const op of ops) {
					o.push(box(op.x, op.y, op.w, op.h, `rx="3" class="cx-f-surface cx-s-role" stroke-width="${st.stroke * 0.8}"`));
					const text = fitMono(depth ? op.node.sym : `${op.node.sym} ${op.node.label.replace(/\s*·\s*/g, ", ")}`, op.w * sx, st.font - 1);
					if (text) o.push(word(text, X(op.x + op.w / 2), (Y(op.y) + Y(op.y + op.h)) / 2 + st.font * 0.32, st.font - 1, c("ink"), `text-anchor="middle" ${mono}`));
				}
			} else if (fan) {
				const at = placeSys1Heads(fan.heads.length, f.x, f.y, f.w, f.h);
				o.push(word(label(n), left + 8, upper + st.font + 3, st.font, c("return"), 'font-weight="600"'));
				fan.heads.forEach((hd, q) => {
					const b = at.heads[q];
					const hx = b.x + b.w / 2;
					o.push(`<path d="${mapPath(`M${at.cx} ${at.busTopY + 8}C${at.cx} ${b.y - 6} ${hx} ${b.y - 8} ${hx} ${b.y}`)}" class="cx-wire" data-role="model" fill="none" stroke-width="${st.stroke}"/>`);
					o.push(`<path d="${mapPath(`M${hx} ${b.y + b.h}C${hx} ${b.y + b.h + 12} ${at.cx} ${b.y + b.h + 6} ${at.cx} ${f.y + f.h}`)}" class="cx-wire" data-role="model" fill="none" stroke-width="${st.stroke}"/>`);
					o.push(box(b.x, b.y, b.w, b.h, `rx="4" class="cx-f-surface cx-s-role" stroke-width="${st.stroke * 0.8}"`));
					o.push(word(hd.id, X(hx), Y(b.y) + 11, 9, c("ink"), 'text-anchor="middle"'));
					// One dot for each record's answer: yes, no, or not sure
					const items = fan.items ?? [];
					const cols = 20;
					const pitch = Math.min(6.4, (b.w * sx - 12) / cols);
					const left0 = X(hx) - ((cols - 1) * pitch) / 2;
					const paint: Record<"yes" | "no" | "unsure", string[]> = { yes: [], no: [], unsure: [] };
					items.forEach((it, i) => {
						const pr = it.sys1.answers?.[hd.id]?.probability ?? 0;
						paint[pr > 0.25 && pr < 0.75 ? "unsure" : pr >= 0.5 ? "yes" : "no"].push(`M${n1(left0 + (i % cols) * pitch)} ${n1(Y(b.y) + 18.5 + Math.floor(i / cols) * 6.4)}h0`);
					});
					for (const [k, cls, sw] of [["no", "cx-s-border", 3.4], ["yes", "cx-s-accent", 3.8], ["unsure", "cx-s-alert", 5]] as const)
						if (paint[k].length) o.push(`<path d="${paint[k].join("")}" class="${cls}" data-answers="${k}" stroke-width="${sw}" stroke-linecap="round"${k === "no" ? ' stroke-opacity="0.45"' : ""}/>`);
				});
			} else {
				const text = fitMono(label(n), right - left - (shape ? 8 : 0), st.font);
				if (text && lower - upper >= st.font + 1) o.push(word(text, mid, (upper + lower) / 2 + st.font * 0.34, st.font, /^sys/.test(r) ? c("return") : c("ink"), `text-anchor="middle"${n.kind === "tool" ? ' font-weight="600"' : ""}`));
			}
			o.push("</g>");
			return o.join("");
		}
	};
	return { w, h, port, draw };
}

// ---- Code ----

const CODE_FONT = 10.8;
const CODE_LH = 16;
// At a wide monospace's 0.62em, what the code pane holds
const MAX_LINE = 55;
const TOKEN = /(`[^`]*`|"[^"]*"|'[^']*')|\b(const|let|await|return|for|true|false)\b|\b((?:tools|models)\.\w+)/g;
/** The script, colored: strings, keywords, and the calls that leave the thread. A template string may span lines. */
function codeSvg(script: string, x: number, y: number): string {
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

// ---- What each script returned ----

const CHIP_H = 34;
const bar = (x: number, y: number, w: number, fill: string, h = 5) => `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${h}" rx="${h / 2}" fill="${fill}"/>`;
const CHIPS: Record<string, { w: number; draw: (x: number, y: number) => string }> = {
	// The top row of the table
	query: {
		w: 176,
		draw: (x, y) =>
			word("large jar", x + 12, y + 21, 11, c("ink"), 'font-weight="600"') +
			[78, 24, 15].map((w, i) => bar(x + 82, y + 8 + i * 7, w, i ? c("roomLine") : c("return"), 4.5)).join(""),
	},
	// The history, and the point it turned
	gather: {
		w: 194,
		draw: (x, y) =>
			`<path d="M${x + 13} ${y + 17}H${x + 92}" stroke="${c("mainTime")}" stroke-width="1.4"/>` +
			[14, 30, 43, 62, 74].map((d) => `<circle cx="${x + d}" cy="${y + 17}" r="2.6" fill="${c("surface")}" stroke="${c("edge")}" stroke-width="1.1"/>`).join("") +
			`<circle cx="${x + 93}" cy="${y + 17}" r="4.4" fill="${c("return")}"/>` +
			word("March, new lid", x + 104, y + 21, 10.5, c("ink"), 'font-weight="600"'),
	},
	// The tally
	classify: {
		w: 190,
		draw: (x, y) =>
			[["cracked", 92], ["leaking", 34], ["late", 9]].map(([t, w], i) => word(t as string, x + 12, y + 11 + i * 9.4, 8.6, i ? c("muted") : c("ink"), i ? "" : 'font-weight="600"') + bar(x + 58, y + 5.4 + i * 9.4, w as number, i ? c("roomLine") : c("return"))).join(""),
	},
	// The path to the source
	recurse: {
		w: 200,
		draw: (x, y) =>
			[["supplier", 12, 52], ["batch", 78, 40], ["lid", 132, 28]].map(([t, dx, w], i) => {
				const bx = x + (dx as number);
				return (
					`<rect x="${bx}" y="${y + 9}" width="${w}" height="16" rx="4" fill="${i === 1 ? c("return") : c("room")}" stroke="${i === 1 ? c("return") : c("roomLine")}"/>` +
					word(t as string, bx + (w as number) / 2, y + 20.5, 9.6, i === 1 ? c("surface") : c("ink"), `text-anchor="middle"${i === 1 ? ' font-weight="600"' : ""}`) +
					(i < 2 ? `<path d="M${bx + (w as number) + 2} ${y + 17}h10" stroke="${c("return")}" stroke-width="1.3"/>` : "")
				);
			}).join("") + `<path d="M${x + 170} ${y + 17}l5 5l10 -11" fill="none" stroke="${c("return")}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
	},
	// The four findings, each checked
	check: {
		w: 238,
		draw: (x, y) =>
			["product", "date", "cause", "source"].map((t, i) => {
				const bx = x + 12 + [0, 62, 108, 162][i];
				return `<path d="M${bx} ${y + 17}l3 3.2l5.6 -6.6" fill="none" stroke="${c("return")}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>` + word(t, bx + 12, y + 20.8, 10.4, c("ink"));
			}).join(""),
	},
};

// ---- The rail: each step's shape, and every shape before it still in hand ----

const dots = (pts: [number, number][], cls: string, w: number, extra = "") => `<path d="${pts.map(([x, y]) => `M${n1(x)} ${n1(y)}h0`).join("")}" class="${cls}" stroke-width="${w}" stroke-linecap="round"${extra}/>`;
const line = (d: string, cls = "cx-s-muted", w = 0.8, extra = "") => `<path d="${d}" fill="none" class="${cls}" stroke-width="${w}"${extra}/>`;

/** Each step's signature, drawn from its parsed script: what it reaches on the right, narrowing to the rail at (x, y). */
function signature(step: ThreadStep, x: number, y: number, w: number): string {
	const g = parseStep(step);
	const right = x + w;
	const o: string[] = [`<g data-signature="${step.id}">`];
	const into = (fx: number, fy: number, tx: number, ty: number) => `M${n1(fx)} ${n1(fy)}C${n1(fx - (fx - tx) * 0.5)} ${n1(fy)} ${n1(tx + (fx - tx) * 0.5)} ${n1(ty)} ${n1(tx)} ${n1(ty)}`;
	const sheet = (sx: number, sy: number, s = 1, cls = "cx-s-muted") => `<rect x="${n1(sx - 4 * s)}" y="${n1(sy - 5 * s)}" width="${n1(8 * s)}" height="${n1(10 * s)}" rx="1.2" class="cx-f-surface ${cls}" stroke-width="0.9"/>`;
	const kinds = g.nodes.map((n) => n.multiplicity).filter((m) => m !== undefined);
	const plan = g.nodes.map((n) => n.call?.sqlPlan ?? n.sqlPlan).find(Boolean);
	if (step.id === "query" && plan) {
		// The tables it scans, one narrow way in
		const scans = placeSqlPlan(plan, 0, 0, 320).ops.filter((op) => !op.node.children.length).length;
		for (let i = 0; i < scans; i++) {
			const ty = y + (i - (scans - 1) / 2) * 30;
			o.push(line(into(x + 74, ty, x + 34, y)));
			o.push(`<rect x="${x + 74}" y="${ty - 10}" width="34" height="20" rx="2" class="cx-f-surface cx-s-muted" stroke-width="0.9"/>`, line(`M${x + 74} ${ty - 4}h34M${x + 74} ${ty + 3}h34M${x + 86} ${ty - 10}v20`, "cx-s-muted", 0.6));
		}
		o.push(line(`M${x + 34} ${y}H${x}`, "cx-s-accent", 1.5));
	} else if (step.id === "gather") {
		// Every file and its history at once
		const waves = kinds.filter((m) => m.kind === "parallel-1d");
		waves.forEach((m, k) => {
			const n = m.kind === "parallel-1d" ? m.count : 0;
			for (let i = 0; i < n; i++) {
				const fy = y + (i - (n - 1) / 2) * 5.6;
				const fx = x + 104 + k * 34 + (i % 2) * 11;
				o.push(line(into(fx, fy, x + 40, y), "cx-s-muted", 0.6, ' stroke-opacity="0.55"'), sheet(fx + 4, fy, 0.7));
			}
		});
		o.push(line(`M${x + 40} ${y}H${x}`, "cx-s-accent", 1.5));
	} else if (step.id === "classify") {
		// Records by questions, then only the unsure few
		const m = kinds.find((k) => k.kind === "tensor-2d");
		const s = kinds.find((k) => k.kind === "sparse");
		if (m?.kind === "tensor-2d" && s?.kind === "sparse") {
			const rows = 15;
			const per = Math.ceil(m.rows / rows);
			const px = 6.6;
			const gap = 9;
			const bx = right - m.cols * per * px - (m.cols - 1) * gap;
			const pts: [number, number][] = [];
			const hot: [number, number][] = [];
			for (let q = 0; q < m.cols; q++)
				for (let i = 0; i < m.rows; i++) (UNSURE.get(i) === q ? hot : pts).push([bx + q * (per * px + gap) + (i % per) * px, y + (Math.floor(i / per) - (rows - 1) / 2) * px]);
			const lit = multiplicityGeometry(s, 200, 50)?.lanes?.filter((l) => l.lit).length ?? 0;
			const gate = x + 62;
			for (let i = 0; i < rows; i++) o.push(line(into(bx - 5, y + (i - (rows - 1) / 2) * px, gate, y), "cx-s-muted", 0.6, ' stroke-opacity="0.55"'));
			o.push(dots(pts, "cx-s-accent", 4, ' stroke-opacity="0.5"'), dots(hot, "cx-s-alert", 5.4));
			for (let i = 0; i < lit; i++) {
				const ty = y + (i - (lit - 1) / 2) * 20;
				o.push(line(`${into(gate, y, x + 42, ty)}`, "cx-s-alert", 0.9), line(into(x + 42, ty, x + 18, y), "cx-s-alert", 0.9), `<circle cx="${x + 42}" cy="${n1(ty)}" r="3" class="cx-f-surface cx-s-alert" stroke-width="1.2"/>`);
			}
			o.push(line(`M${gate} ${y}H${x}`, "cx-s-accent", 1.5));
		}
	} else if (step.id === "recurse") {
		// Boxes in boxes, as deep and as wide as the call allows
		const m = kinds.find((k) => k.kind === "recursive");
		const depth = (m?.kind === "recursive" && m.depth) || 1;
		const branching = (m?.kind === "recursive" && m.branching) || 1;
		const nest = (bx: number, by: number, bw: number, bh: number, d: number) => {
			o.push(`<rect x="${n1(bx)}" y="${n1(by)}" width="${n1(bw)}" height="${n1(bh)}" rx="${3 + d}" class="cx-f-accent-soft cx-s-accent" stroke-width="${n1(0.6 + d * 0.2)}"/>`);
			if (d <= 1) return o.push(line(`M${n1(bx + 5)} ${n1(by + bh / 2)}h${n1(bw - 10)}`, "cx-s-accent", 1));
			const pad = 5 + d;
			const kh = (bh - pad * (branching + 1)) / branching;
			for (let i = 0; i < branching; i++) {
				const ky = by + pad + i * (kh + pad);
				o.push(line(into(bx + pad + 9, ky + kh / 2, bx, by + bh / 2), "cx-s-accent", 0.9));
				nest(bx + pad + 9, ky, bw - 2 * pad - 9, kh, d - 1);
			}
		};
		nest(x + 34, y - 62, w - 34, 124, depth + 1);
		o.push(line(`M${x + 34} ${y}H${x}`, "cx-s-accent", 1.5));
	} else {
		// Everything found so far, meeting in one place
		const m = kinds.find((k) => k.kind === "parallel-1d");
		const n = m?.kind === "parallel-1d" ? m.count : 0;
		for (let i = 0; i < n; i++) {
			const fy = y + (i - (n - 1) / 2) * 25;
			o.push(line(into(x + 128, fy, x + 58, y), "cx-s-accent", 1.2), glyph(i, x + 142, fy));
		}
		o.push(`<circle cx="${x + 58}" cy="${y}" r="9" class="cx-f-surface cx-s-accent" stroke-width="1.4"/>`, `<path d="M${x + 53.6} ${y + 0.4}l3.2 3.4l6 -7" fill="none" class="cx-s-accent" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`);
		o.push(line(`M${x + 49} ${y}H${x}`, "cx-s-accent", 1.5));
	}
	o.push("</g>");
	return o.join("");
}
/** The four earlier signatures, tiny: a table, a fan, a lattice, a nest. */
function glyph(i: number, x: number, y: number): string {
	const f = `<rect x="${x - 13}" y="${y - 9}" width="26" height="18" rx="3" class="cx-f-surface cx-s-accent" stroke-width="1"/>`;
	if (i === 0) return f + line(`M${x - 13} ${y - 3}h26M${x - 13} ${y + 3}h26M${x - 4} ${y - 9}v18`, "cx-s-accent", 0.7);
	if (i === 1) return f + line([-6, -3, 0, 3, 6].map((d) => `M${x + 8} ${y + d}C${x} ${y + d} ${x} ${y} ${x - 8} ${y}`).join(""), "cx-s-accent", 0.8);
	if (i === 2) return f + dots(Array.from({ length: 15 }, (_, k) => [x - 8 + (k % 5) * 4, y - 4 + Math.floor(k / 5) * 4] as [number, number]), "cx-s-accent", 2.3);
	return f + `<rect x="${x - 9}" y="${y - 6}" width="18" height="12" rx="2" class="cx-f-none cx-s-accent" stroke-width="0.9"/><rect x="${x - 5}" y="${y - 3}" width="10" height="6" rx="1" class="cx-f-none cx-s-accent" stroke-width="0.9"/>`;
}

// ---- The headline diagram, cut out ----

export const CROP = { x: 20, y: 175, w: 1080, h: 201 };
/** The moment enlarged: a message in Main chat, the request it sends, and the reply. */
export const LENS = { x: 494, y: 288, w: 132, h: 48 };

/** The headline's own elements inside CROP: Log's frame, Main chat and the rooms beside it. */
export function headlineExcerpt(headline: string): { defs: string; body: string[] } {
	const lines = headline.split("\n");
	const at = (start: string) => {
		const i = lines.findIndex((l) => l.trim().startsWith(start));
		if (i < 0) throw new Error(`codemode-map.ts: thread-map.svg has no line starting ${start}`);
		return i;
	};
	const block = (start: string, end: string) => {
		const i = at(start);
		return lines.slice(i, lines.findIndex((l, k) => k > i && l === end) + 1).join("\n");
	};
	const defs = block('<radialGradient id="log-face-hero"', "    </radialGradient>") + block('<g id="mark-log"', "    </g>");
	const body = lines.slice(at('<rect x="24" y="184"'), at('<rect x="42" y="716"')).filter((l) => {
		// Bubbles, documents and dots wholly below the cut
		const y = /^(?:<g>)?<path d="M[\d.]+ ([\d.]+) [Hh]/.exec(l)?.[1] ?? /^<circle cx="[\d.]+" cy="([\d.]+)" r="[\d.]+" [^>]*\/>$/.exec(l)?.[1];
		return y === undefined || Number(y) < CROP.y + CROP.h;
	});
	return { defs, body };
}

// ---- The picture ----

const W = 1240;
const EDGE = 26;
const THREAD_W = 926;
const RAIL_X = EDGE + THREAD_W + 40;
const PAD = 16;
const CODE_W = 382;

function bubble(x: number, y: number, lines: string[], own: boolean, size = 13.5): { svg: string; w: number; h: number } {
	const w = Math.max(...lines.map((l) => l.length)) * size * 0.53 + 30;
	const lh = size * 1.42;
	const h = lines.length * lh + 15;
	const r = 11;
	const bx = own ? x : x - w;
	// The headline's bubble: the corner nearest the thread's line is the sharp one
	const d = own
		? `M${n1(bx + 3)} ${y}H${n1(bx + w - r)}q${r} 0 ${r} ${r}V${n1(y + h - r)}q0 ${r} ${-r} ${r}H${n1(bx + r)}q${-r} 0 ${-r} ${-r}V${y + 3}q0 -3 3 -3Z`
		: `M${n1(bx + r)} ${y}H${n1(bx + w - 3)}q3 0 3 3V${n1(y + h - r)}q0 ${r} ${-r} ${r}H${n1(bx + r)}q${-r} 0 ${-r} ${-r}V${y + r}q0 ${-r} ${r} ${-r}Z`;
	return {
		w, h,
		svg: `<path d="${d}" fill="${own ? c("ownerBubble") : c("replyBubble")}" stroke="${own ? c("ownerBubbleLine") : c("replyBubbleLine")}"/>` + lines.map((l, i) => word(l, bx + 15, y + 8 + lh * (i + 0.74), size, c("ink"))).join(""),
	};
}

/** style: circuit-styles.css under the headline's colors, inlined (a picture in a README has no site CSS). */
export function drawCodemodeMap(headline: string, style: string): string {
	const out: string[] = [];
	const cx = EDGE + THREAD_W / 2;
	const zoom = 0.82;
	const sx = cx - (LENS.x + LENS.w / 2 - CROP.x) * zoom;
	const sy = 22;
	const lens = { x: sx + (LENS.x - CROP.x) * zoom, y: sy + (LENS.y - CROP.y) * zoom, w: LENS.w * zoom, h: LENS.h * zoom };
	const threadY = sy + CROP.h * zoom + 34;

	// 1. The thread, top to bottom
	const inX = EDGE + PAD;
	const inW = THREAD_W - 2 * PAD;
	const diagX = inX + CODE_W;
	const diagW = inW - CODE_W;
	const picPad = 14;
	const items: string[] = [];
	const marks: { y: number; h: number; id: string }[] = [];
	let answer = { x: 0, y: 0 };
	let y = threadY + 22;
	const ask = bubble(cx + 8, y, THREAD.ask, true, 14.5);
	items.push(ask.svg);
	y += ask.h + 20;
	THREAD.steps.forEach((step, k) => {
		const pic = circuitPicture(step, diagW - 2 * picPad, 0, step.id);
		const codeH = step.script.split("\n").length * CODE_LH + 24;
		const h = Math.max(codeH, pic.h + 14);
		const picY = y + (h - pic.h) / 2;
		const o = [`<g data-step="${step.id}" data-block="both">`];
		o.push(`<circle cx="${cx}" cy="${n1(y - 10)}" r="3.4" fill="${c("request")}"/>`, `<path d="M${cx} ${n1(y - 10)}V${n1(y)}" stroke="${c("request")}" stroke-width="1.6"/>`);
		o.push(`<rect x="${inX}" y="${n1(y)}" width="${inW}" height="${n1(h)}" rx="10" fill="${c("surface")}"/>`);
		o.push(`<path d="M${inX + 10} ${n1(y)}H${diagX}V${n1(y + h)}H${inX + 10}q-10 0 -10 -10V${n1(y + 10)}q0 -10 10 -10Z" fill="${c("windowPane")}"/>`);
		o.push(`<path d="M${diagX} ${n1(y)}V${n1(y + h)}" stroke="${c("windowLine")}"/><rect x="${inX}" y="${n1(y)}" width="${inW}" height="${n1(h)}" rx="10" fill="none" stroke="${c("edge")}" stroke-width="1.1"/>`);
		o.push(`<g data-pane="code">${codeSvg(step.script, inX + 14, y + 25)}</g>`);
		// From the pane's own top edge into the circuit, and out of it to what it returned
		const mid = diagX + picPad + pic.port;
		const chip = CHIPS[step.id];
		const chipY = y + h + 16;
		o.push(`<path d="M${n1(mid)} ${n1(y)}V${n1(picY + 0.5)}" class="cx-s-ink" stroke-width="1"/>`);
		o.push(`<g data-pane="diagram">${pic.draw(diagX + picPad, picY)}</g>`);
		o.push(`<path d="M${n1(mid)} ${n1(picY + pic.h - 0.5)}V${n1(chipY)}" stroke="${c("return")}" stroke-width="1.7" fill="none"/>`);
		const chipX = Math.round(mid - chip.w / 2);
		o.push(`<g data-returned="${step.id}"><rect x="${chipX}" y="${n1(chipY)}" width="${chip.w}" height="${CHIP_H}" rx="8" fill="${c("surface")}" stroke="${c("return")}" stroke-width="1.3"/>${chip.draw(chipX, Math.round(chipY))}</g>`);
		const last = k === THREAD.steps.length - 1;
		const reply = bubble(cx - 8, Math.round(chipY + (last ? 6 : -4)), last ? THREAD.answer : step.reply, false, last ? 14.5 : 13.5);
		const wireY = chipY + CHIP_H / 2;
		o.push(`<path d="M${chipX} ${n1(wireY)}H${cx - 1}" stroke="${c("return")}" stroke-width="1.7"/><path d="M${cx - 7} ${n1(wireY)}l8 -4.2v8.4Z" fill="${c("return")}"/>`);
		o.push(reply.svg, "</g>");
		items.push(o.join(""));
		marks.push({ y, h, id: step.id });
		answer = { x: chipX + chip.w, y: wireY };
		y = Math.max(chipY + CHIP_H, chipY + (last ? 6 : -4) + reply.h) + (last ? 20 : 25);
	});
	const threadH = y - threadY;
	const H = Math.ceil(threadY + threadH + 24);

	out.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="log-circuit" role="img" aria-labelledby="cm-title cm-desc">`,
		`<title id="cm-title">A closer look at one moment in Main chat</title>`,
		`<desc id="cm-desc">${esc(DESCRIPTION)}</desc>`,
		`<style>${style}</style>`,
	);
	const { defs, body } = headlineExcerpt(headline);
	const own = (s: string) => s.replace(/(id="|href="#|url\(#)(log-face-hero|mark-log)/g, "$1cm-$2");
	out.push(
		`<defs>${own(defs)}<linearGradient id="cm-cone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c("ownerBubble")}" stop-opacity="0.85"/><stop offset="1" stop-color="${c("ownerBubble")}" stop-opacity="0.25"/></linearGradient></defs>`,
		`<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="16" fill="${c("log")}" stroke="${c("logLine")}" stroke-width="1.35"/>`,
	);
	// 2. The headline, and the moment opened out of it
	const strip = `x="${n1(sx)}" y="${sy}" width="${n1(CROP.w * zoom)}" height="${n1(CROP.h * zoom)}"`;
	out.push(`<svg ${strip} viewBox="${CROP.x} ${CROP.y} ${CROP.w} ${CROP.h}" data-excerpt="thread-map.svg">${own(body.join("\n"))}</svg>`);
	out.push(`<path d="M${n1(sx)} ${n1(sy + CROP.h * zoom)}h${n1(CROP.w * zoom)}" stroke="${c("logLine")}" stroke-dasharray="3 3"/>`);
	out.push(
		`<path d="M${n1(lens.x)} ${n1(lens.y + lens.h - 2)}L${EDGE + 6} ${n1(threadY + 4)}H${EDGE + THREAD_W - 6}L${n1(lens.x + lens.w)} ${n1(lens.y + lens.h - 2)}Z" fill="url(#cm-cone)"/>`,
		`<path d="M${n1(lens.x)} ${n1(lens.y + lens.h - 2)}L${EDGE + 6} ${n1(threadY + 4)}M${n1(lens.x + lens.w)} ${n1(lens.y + lens.h - 2)}L${EDGE + THREAD_W - 6} ${n1(threadY + 4)}" stroke="${c("outline")}" stroke-width="1.1"/>`,
		`<rect x="${n1(lens.x)}" y="${n1(lens.y)}" width="${n1(lens.w)}" height="${n1(lens.h)}" rx="8" fill="none" stroke="${c("outline")}" stroke-width="2"/>`,
	);
	out.push(`<rect x="${EDGE}" y="${n1(threadY)}" width="${THREAD_W}" height="${n1(threadH)}" rx="14" fill="${c("surface")}" stroke="${c("outline")}" stroke-width="1.4"/>`);
	out.push(`<path d="M${cx} ${n1(threadY + 12)}V${n1(threadY + threadH - 12)}" stroke="${c("mainTime")}" stroke-width="2" stroke-linecap="round"/>`);
	out.push(...items);

	// 3. The rail: one more strand in hand after each step
	const rail: string[] = [`<g data-rail="evolution">`];
	const gap = 4;
	marks.forEach((m, k) => {
		const my = m.y + m.h / 2;
		const x = RAIL_X + (k - marks.length + 1) * gap;
		// They meet again at the last result
		const ey = answer.y + (k - (marks.length - 1) / 2) * gap;
		rail.push(`<path d="M${EDGE + THREAD_W} ${n1(my)}H${n1(x)}" stroke="${c("bracket")}" stroke-width="1" stroke-dasharray="2 3"/>`);
		rail.push(`<path d="M${x} ${n1(my)}V${n1(ey - 14)}Q${x} ${n1(ey)} ${x - 14} ${n1(ey)}H${n1(answer.x + 120)}C${n1(answer.x + 70)} ${n1(ey)} ${n1(answer.x + 60)} ${n1(answer.y)} ${n1(answer.x + 10)} ${n1(answer.y)}" fill="none" class="cx-s-accent" stroke-width="1.5"/>`);
	});
	rail.push(`<path d="M${n1(answer.x + 1)} ${n1(answer.y)}l9 -4.6v9.2Z" class="cx-f-accent"/>`);
	marks.forEach((m, k) => {
		const my = Math.round(m.y + m.h / 2);
		const x = RAIL_X + (k - marks.length + 1) * gap;
		rail.push(signature(THREAD.steps[k], x, my, W - EDGE - x), `<circle cx="${x}" cy="${my}" r="4.6" class="cx-f-surface cx-s-accent" stroke-width="1.8"/>`);
	});
	rail.push("</g>");
	out.push(...rail, "</svg>");
	return out.join("\n") + "\n";
}

const DESCRIPTION =
	"A strip of the headline diagram with a lens over Main chat, opened into the thread itself. Someone asks why refunds are up this month. " +
	"The assistant answers in five steps, each a script beside its circuit, each returning one small result to the thread: a database query; " +
	"many files and their histories read in parallel; every photo classified on three questions, with only the unsure few sent to a second model; " +
	"a recursive call whose children run circuits of their own; and a check that joins the four earlier findings. A reply follows each step and the last is the answer. " +
	"On the right, a rail follows the thread down, gathering a strand and a more intricate shape at each step.";

/** What docs:check proves about the picture, from the file: the excerpt is the headline's, each block is its script. */
export function codemodeMapProblems(svg: string, headline: string): string[] {
	const errors: string[] = [];
	const bad = (why: string) => errors.push(`docs/codemode-map.svg: ${why}`);
	if (!svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')) bad("not a standalone svg with xmlns");
	if (!/ width="\d+" height="\d+"/.test(svg)) bad("no intrinsic size");
	if (/\s·\s/.test(svg)) bad("a middot chain");
	if (/NaN|undefined|Infinity/.test(svg)) bad("a coordinate that isn't a number");
	const lines = new Set(headline.split("\n"));
	const { body } = headlineExcerpt(headline);
	if (body.length < 60 || body.some((l) => !lines.has(l))) bad("the excerpt isn't cut from thread-map.svg");
	const drawn = new Set([...svg.matchAll(/ data-node="([^"]+)"/g)].map((m) => m[1]));
	const visit = (s: ThreadScript, ids: string) => {
		const g = parseStep(s);
		if (!g.parsed) bad(`${ids}: its script doesn't parse`);
		for (const n of g.nodes) if (!drawn.has(`${ids}:${n.id}`)) bad(`${ids}: node ${n.id} (${n.opLabel}) not drawn`);
		const m = g.nodes.map((n) => n.multiplicity).find((k) => k?.kind === "recursive");
		if (m?.kind === "recursive" && m.branching !== (s.children?.length ?? 0)) bad(`${ids}: branching ${m.branching}, but ${s.children?.length ?? 0} circuits inside`);
		s.children?.forEach((k, i) => visit(k, `${ids}.${i + 1}`));
		return g;
	};
	let before = 0;
	for (const s of THREAD.steps) {
		const g = visit(s, s.id);
		for (const l of s.script.split("\n")) if (l.length > MAX_LINE) bad(`${s.id}: a line too long for the code pane: ${l}`);
		for (const t of s.expect.tools) if (!g.nodes.some((n) => n.toolName === t)) bad(`${s.id}: draws no ${t} call`);
		for (const k of s.expect.multiplicity) if (!g.nodes.some((n) => n.multiplicity?.kind === k)) bad(`${s.id}: no ${k} primitive`);
		if (!svg.includes(`data-step="${s.id}" data-block="both"`) || !svg.includes(`data-signature="${s.id}"`) || !svg.includes(`data-returned="${s.id}"`)) bad(`${s.id}: no block, returned result or rail signature`);
		const at = svg.indexOf(`data-step="${s.id}"`);
		if (at < before) bad(`${s.id}: out of order`);
		before = at;
	}
	return errors;
}
