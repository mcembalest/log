// README.md's second picture (docs/codemode-map.svg): the headline diagram's Main chat, enlarged, with what reaches into it.
//   - Top left, the headline itself (headlineInset: the compiled thread-map.svg, line for line), and the part enlarged.
//   - Main chat: a question, four blocks with the script on the left and its circuit on the right, what each returned, a
//     reply after each in pictures, and the answer. The rail on the right follows it down.
//   - A Room thread beside it and the work multiplex below, as in the headline. Every wire between them leaves from the
//     line of script that sends it, or lands on the turn it becomes:
//       mail in     another thread's tell. Main is busy, so it queues as a follow-up turn (artifacts/tool.ts executeTell).
//       mail out    tools.tell. The Room thread is idle, so it waits in the mailbox until its next wake (harness/mail.ts).
//       job, steer  `rexcel run`, then `rexcel reply` to the same worker (workers/runner.ts replyRun: run_steer, SIGUSR1).
//       done        the job's end, a follow-up turn in the thread that started it (log.ts tellJob). It isn't mail.
//   - Every circuit is its block's own script, parsed by js-dataflow.ts and laid out by dataflow-layout.ts, with
//     circuit-geometry.ts's lanes, slots, heads and operators. Only the scale differs: rows sit closer than in the app,
//     and a recursive call's box and a classifier's heads are stretched (Stretch) to hold what is inside them.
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
export type ThreadStep = ThreadScript & { id: string; expect: { tools: string[]; multiplicity: string[] } };

const HEADS = ["cracked", "leaking", "late"];
const RECORDS = 60;
// The records the classifier is unsure of, and the question it is unsure about.
const UNSURE = new Map([[4, 0], [9, 1], [13, 0], [18, 2], [22, 1], [27, 0], [31, 0], [36, 2], [41, 1], [44, 1], [50, 0], [57, 2]]);
const saidYes = (i: number, q: number) => UNSURE.get(i) !== q && (i * 7 + q * 5) % 11 < 7 - 3 * q;
const questions = Object.fromEntries(HEADS.map((h) => [h, { type: "bool" as const }]));
const readAll = (dir: string, n: number) => wave(10, n, "read", (i) => ({ path: `${dir}/${i}` }), () => ({ effect: "read" }));

// What the scripts assume: shop.db (refunds, orders, stock, lids), a notes folder under git, returns.txt with a note a line; load("lids") is
// what an earlier script stored, a classifier and its three yes-or-no questions (HEADS); the worker's id is the one
// `rexcel run` printed. Every call is one Log has, with arguments it takes: tools.sql, bash, read, tell and llm_query,
// and models.classify. How deep a recursive call goes is up to its children, so it has no argument for it.
const SQL = `select product, count(*)
    from refunds
    join orders using (order_id)
    where month = 11 group by product`;
const RUN = "run-20261204-091500-4c1e2b";

export const THREAD: { steps: ThreadStep[] } = {
	steps: [
		{
			id: "query",
			script: `const { rows } = await tools.sql({ db: "shop.db",
  query: \`${SQL}\` });
return { rows };`,
			calls: [call(1, "sql", { db: "shop.db", query: SQL }, { effect: "read" })],
			expect: { tools: ["sql"], multiplicity: [] },
		},
		{
			id: "gather",
			script: `const found = await tools.bash({
  command: "rg -l 'large jar' notes" });
const paths = found.output.trim().split("\\n");
const [files, logs] = await Promise.all([
  Promise.all(paths.map((path) =>
    tools.read({ path }))),
  Promise.all(paths.map((path) =>
    tools.bash({ command: "git log " + path }))),
]);
const job = await tools.bash({ command:
  "rexcel run '> drop-test the new lid'" });
const edits = files.map((f, i) => [f, logs[i]]);
return { edits, job: job.output };`,
			calls: [
				call(1, "bash", { command: "rg" }, { effect: "read" }),
				...readAll("notes", 24),
				...wave(50, 24, "bash", (i) => ({ command: `git log notes/${i}` }), () => ({ effect: "read" })),
				call(90, "bash", { command: "rexcel run '> drop-test the new lid'" }, { effect: "write" }),
			],
			expect: { tools: ["bash", "read"], multiplicity: ["parallel-1d"] },
		},
		{
			id: "classify",
			script: `const file = await tools.read({
  path: "returns.txt" });
const { m, questions } = load("lids");
const seen = await Promise.all(
  file.split("\\n").map(async (note) => {
    const { answers } = await models.classify(m,
      { state: { note }, questions });
    return { note, answers };
  }));
const unsure = seen.filter((s) =>
  Object.values(s.answers).some((a) =>
    Math.abs(a.probability - 0.5) < 0.2));
const second = await Promise.all(unsure.map((s) =>
  tools.llm_query({ prompt: "Why? " + s.note })));
await tools.bash({ command: "rexcel reply " +
  "${RUN} 'and the hinge'" });
return { second, yes: Object.keys(questions).map(
  (q) => seen.filter((s) =>
    s.answers[q].probability > 0.5).length) };`,
			calls: [
				call(1, "read", { path: "returns.txt" }, { effect: "read" }),
				...wave(10, RECORDS, "models.classify", (i) => ({ item: i }), (i) => ({
					effect: "model",
					sys1: {
						model: "sys1", hasImages: false, imageCount: 0, stateBytes: 64, questions,
						answers: Object.fromEntries(HEADS.map((h, q) => [h, { type: "bool" as const, probability: UNSURE.get(i) === q ? 0.5 : saidYes(i, q) ? 0.97 : 0.03 }])),
					},
				})),
				...wave(100, UNSURE.size, "llm_query", (i) => ({ prompt: `Why? ${i}` }), () => ({ effect: "model" })),
				call(120, "bash", { command: `rexcel reply ${RUN}` }, { effect: "write" }),
			],
			expect: { tools: ["read", "models.classify", "llm_query", "bash"], multiplicity: ["tensor-2d", "sparse"] },
		},
		{
			id: "recurse",
			script: `const test = await tools.read({
  path: "jobs/${RUN}.json" });
const { parsed } = await tools.llm_query({
  prompt: "Whose lids crack? " + test,
  recursive: true, json: true });
await tools.tell({ to: "suppliers",
  text: "Hold batch " + parsed.batch });
return parsed;`,
			calls: [
				call(1, "read", { path: `jobs/${RUN}.json` }, { effect: "read" }),
				call(2, "llm_query", { recursive: true }, { effect: "model" }),
				call(3, "tell", { to: "suppliers" }, { effect: "write" }),
			],
			children: [
				{
					script: `const mail = await Promise.all(paths.map((path) => tools.read({ path })));
const { text } = await tools.llm_query({ prompt: mail.join(), recursive: true });
return text;`,
					calls: [...readAll("mail", 16), call(90, "llm_query", { recursive: true }, { effect: "model" })],
					children: [
						{
							script: `const batch = await tools.read({ path: "batch.md" });
const lots = batch.split("\\n");
const { text } = await tools.llm_query({ prompt: lots.join() });
return text;`,
							calls: [call(1, "read", { path: "batch.md" }, { effect: "read" }), call(2, "llm_query", {}, { effect: "model" })],
						},
						{
							script: `const [spec, test] = await Promise.all([tools.read({ path: "spec.md" }), tools.read({ path: "test.md" })]);
const gap = spec.split("\\n").filter((s) => !test.includes(s));
return gap;`,
							calls: [call(1, "read", { path: "spec.md" }, { effect: "read" }), call(2, "read", { path: "test.md" }, { effect: "read" })],
						},
					],
				},
				{
					script: `const { rows } = await tools.sql({ db: "shop.db", query: "select lot from stock join lids using (lot) where cracked" });
let note = rows.map((s) => s.lot).join();
for (let i = 0; i < 3; i++) {
  note = (await tools.llm_query({ prompt: note })).text;
}
return note;`,
					calls: [
						call(1, "sql", { query: "select lot from stock join lids using (lot) where cracked" }, { effect: "read" }),
						...[2, 3, 4].map((i) => call(i, "llm_query", { prompt: `note ${i}` }, { effect: "model" })),
					],
				},
			],
			expect: { tools: ["read", "llm_query", "tell"], multiplicity: ["recursive"] },
		},
	],
};
/** The line of a script that starts with, or first contains, some text. */
const lineOf = (id: string, text: string) => {
	const i = THREAD.steps.find((s) => s.id === id)?.script.split("\n").findIndex((l) => l.includes(text)) ?? -1;
	if (i < 0) throw new Error(`codemode-map.ts: no line of ${id} has ${text}`);
	return i;
};

export const parseStep = (s: ThreadScript): JsDataflowGraph => buildJsDataflow(s.script, s.calls);

// ---- Circuits ----

type Style = { sy: number; font: number; stroke: number; frameGap: number };
// Depth 0 is a block's own circuit, 1 and 2 the scripts its recursive call's children run.
const STYLES: Style[] = [
	{ sy: 0.38, font: 10.4, stroke: 1, frameGap: 9 },
	{ sy: 0.35, font: 9, stroke: 0.85, frameGap: 7 },
	{ sy: 0.33, font: 8.2, stroke: 0.75, frameGap: 5 },
];
/** How much closer the rows sit than the nodes' own scale. The way out of the last one needs more for its curve. */
const ROW_GAP = 0.5;
const MAX_SX = 0.86;
const HEAD_ROOM = 36;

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
	const covers = L.placedNodes.map((p) => [p.y, p.y + p.h] as const);
	const cuts = [...new Set([top, L.retY, ...covers.flat(), ...stretches.flatMap((s) => [s.from, s.to])])].filter((y) => y >= top).sort((a, b) => a - b);
	const last = Math.max(...covers.map(([, b]) => b));
	const spans = cuts.slice(1).map((to, i) => {
		const from = cuts[i];
		const mid = (from + to) / 2;
		const s = stretches.find((k) => mid > k.from && mid < k.to);
		return { from, to, k: s ? s.px / (s.to - s.from) : covers.some(([a, b]) => mid > a && mid < b) ? st.sy : st.sy * (from >= last ? 0.7 : ROW_GAP) };
	});
	const mapY = (y: number) => (y < top ? (y - top) * st.sy : spans.reduce((sum, s) => sum + Math.max(0, Math.min(y, s.to) - s.from) * s.k, 0));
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
		const reached = new Set(L.wires.filter((w) => w.kind !== "effect").map((w) => w.to));
		const hung = new Set<string>();
		for (const wr of L.wires) {
			// ... but a call nothing else reaches hangs from the one before it
			if (wr.kind === "effect") {
				if (reached.has(wr.to) || hung.has(wr.to)) continue;
				hung.add(wr.to);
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
			// Mail between threads is ink here, as its wire is; the app paints any call that acts on the world alike
			const r = n.toolName === "tell" ? "structure" : role(n);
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

const CODE_FONT = 10.6;
const CODE_LH = 14;
// At SF Mono's 0.645em, what the code pane holds
const MAX_LINE = 50;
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

const CHIP_H = 32;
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
			HEADS.map((t, i) => word(t, x + 12, y + 10.4 + i * 9, 8.6, i ? c("muted") : c("ink"), i ? "" : 'font-weight="600"') + bar(x + 58, y + 4.8 + i * 9, Array.from({ length: RECORDS }, (_, r) => saidYes(r, i)).filter(Boolean).length * 2.9, i ? c("roomLine") : c("return"))).join(""),
	},
	// The path to the source
	recurse: {
		w: 172,
		draw: (x, y) =>
			[["supplier", 12, 52], ["batch", 78, 40], ["lid", 132, 28]].map(([t, dx, w], i) => {
				const bx = x + (dx as number);
				return (
					`<rect x="${bx}" y="${y + 8}" width="${w}" height="16" rx="4" fill="${i === 1 ? c("return") : c("room")}" stroke="${i === 1 ? c("return") : c("roomLine")}"/>` +
					word(t as string, bx + (w as number) / 2, y + 19.5, 9.6, i === 1 ? c("surface") : c("ink"), `text-anchor="middle"${i === 1 ? ' font-weight="600"' : ""}`) +
					(i < 2 ? `<path d="M${bx + (w as number) + 2} ${y + 16}h10" stroke="${c("return")}" stroke-width="1.3"/>` : "")
				);
			}).join(""),
	},
};

// ---- What people and threads say, in pictures ----

type Icon = { w: number; draw: (x: number, y: number) => string };
/** Each icon is drawn around its left end and its middle. */
const ICONS = {
	jar: (lid: "old" | "new", cracked = false): Icon => ({
		w: 18,
		draw: (x, y) =>
			`<rect x="${x + 2.5}" y="${y - 11.5}" width="13" height="4.6" rx="1.4" fill="${lid === "old" ? c("edge") : c("mcp")}"/>` +
			`<path d="M${x + 4} ${y - 6.4}h10q3.4 1.8 3.4 5.4v8.4q0 3 -3 3h-10.8q-3 0 -3 -3v-8.4q0 -3.6 3.4 -5.4Z" fill="${c("log")}" stroke="${c("logLabel")}" stroke-width="1.1"/>` +
			(cracked
				? `<path d="M${x + 8} ${y - 6}l3.4 4.6l-5 2.8l5.2 3.4l-2.6 5" fill="none" stroke="${c("request")}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>`
				: `<path d="M${x + 4.5} ${y + 0.4}h9M${x + 4.5} ${y + 4}h9" stroke="${c("logLine")}" stroke-width="1.2"/>`),
	}),
	// Refunds by month
	bars: (heights: number[], from: number, fill: string): Icon => ({
		w: heights.length * 6 - 1.5,
		draw: (x, y) => heights.map((h, i) => `<rect x="${n1(x + i * 6)}" y="${n1(y + 10 - h)}" width="4.5" height="${h}" rx="1" fill="${i < from ? c("textLine") : fill}"/>`).join(""),
	}),
	crate: {
		w: 22,
		draw: (x, y) =>
			`<rect x="${x + 0.5}" y="${y - 9}" width="21" height="19" rx="1.6" fill="${c("log")}" stroke="${c("logLabel")}" stroke-width="1.1"/>` +
			`<path d="M${x + 0.5} ${y - 3}h21M${x + 0.5} ${y + 4}h21M${x + 5} ${y - 9}v19M${x + 17} ${y - 9}v19" stroke="${c("logTop")}" stroke-width="1"/>`,
	} as Icon,
	mail: { w: 18, draw: (x, y) => `<rect x="${x + 0.5}" y="${y - 6}" width="17" height="12" rx="1.8" fill="${c("surface")}" stroke="${c("ink")}" stroke-width="1.2"/><path d="M${x + 1.4} ${y - 5}l7.6 6l7.6 -6" fill="none" stroke="${c("ink")}" stroke-width="1.2" stroke-linejoin="round"/>` } as Icon,
	// The headline's worker, small
	worker: { w: 30, draw: (x, y) => `<rect x="${x + 0.5}" y="${y - 5.5}" width="29" height="11" rx="3" fill="${c("surface")}" stroke="${c("ink")}" stroke-width="1" stroke-dasharray="3 2"/><path d="M${x + 5} ${y}h14" stroke="${c("edge")}"/><circle cx="${x + 24.5}" cy="${y}" r="2.2" fill="${c("return")}"/>` } as Icon,
	arrow: { w: 18, draw: (x, y) => `<path d="M${x} ${y}h14" stroke="${c("muted")}" stroke-width="1.3"/><path d="M${x + 18} ${y}l-6 -3.2v6.4Z" fill="${c("muted")}"/>` } as Icon,
	ask: { w: 9, draw: (x, y) => word("?", x, y + 6.5, 18, c("ink"), 'font-weight="600"') } as Icon,
	/** What it also says, left as lines. */
	lines: (w: number, n = 2, color = "textLine"): Icon => ({ w, draw: (x, y) => Array.from({ length: n }, (_, i) => `<path d="M${x} ${n1(y + (i - (n - 1) / 2) * 7)}h${n1(i ? w * 0.62 : w)}" stroke="${c(color)}" stroke-width="1.8" stroke-linecap="round"/>`).join("") }),
};
const UP = [5, 6, 8, 14, 17, 20];
const SAY: Record<"ask" | "query" | "gather" | "classify" | "recurse" | "answer", Icon[]> = {
	ask: [ICONS.bars(UP, 3, c("ink")), ICONS.ask, ICONS.lines(46, 1, "ownerText")],
	query: [ICONS.jar("old"), ICONS.bars(UP, 3, c("ink")), ICONS.lines(50)],
	gather: [ICONS.jar("old"), ICONS.arrow, ICONS.jar("new"), ICONS.lines(50)],
	classify: [ICONS.jar("new"), ICONS.jar("new", true), ICONS.jar("new"), ICONS.jar("new", true), ICONS.lines(50)],
	recurse: [ICONS.crate, ICONS.arrow, ICONS.jar("new", true), ICONS.lines(50)],
	answer: [ICONS.crate, ICONS.arrow, ICONS.jar("new", true), ICONS.arrow, ICONS.jar("old"), ICONS.bars([20, 17, 12, 8, 6, 5], 3, c("return")), ICONS.lines(84)],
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
		// Boxes in boxes, as deep and as wide as its children went
		const levels = (s: ThreadScript): number => (s.children ? 1 + Math.max(...s.children.map(levels)) : 0);
		const depth = levels(step);
		const branching = step.children?.length ?? 1;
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
	}
	o.push("</g>");
	return o.join("");
}
// ---- The headline diagram, small ----

/** What is enlarged, on the headline: a Room thread, Main chat, and the workers below. */
export const LENS = { x: 178, y: 190, w: 456, h: 658 };

/** All of the compiled thread-map.svg but its outer tag, title and description, with its ids made this file's own. */
export function headlineInset(headline: string): string {
	const from = headline.indexOf("<defs>");
	const to = headline.lastIndexOf("</svg>");
	if (from < 0 || to < 0) throw new Error("codemode-map.ts: thread-map.svg has no <defs> or no end");
	return headline.slice(from, to).trim().replace(/(\bid="|href="#|url\(#)/g, "$1cm-");
}

// ---- The picture ----

const W = 1440;
const EDGE = 20;
const INSET = { x: EDGE, y: EDGE, w: 234, h: 166 };
const ROOM = { x: EDGE, w: 178, y: EDGE + INSET.h + 24 };
const MAIN = { x: 276, y: EDGE, w: 902 };
const PAD = 14;
const CODE_W = 366;
const HEAD_H = 24;
const RAIL_X = MAIN.x + MAIN.w + 28;
// Between the Room thread and Main chat, one lane a wire: the earlier it leaves, the further out, so none cross
const LANE = { job: 220, steer: 231, done: 242 };
const BUBBLE_H = 34;

const bubblePath = (x: number, y: number, w: number, h: number, own: boolean, r = 10) =>
	// The headline's bubble: the corner nearest the thread's line is the sharp one
	own
		? `M${n1(x + 3)} ${n1(y)}H${n1(x + w - r)}q${r} 0 ${r} ${r}V${n1(y + h - r)}q0 ${r} ${-r} ${r}H${n1(x + r)}q${-r} 0 ${-r} ${-r}V${n1(y + 3)}q0 -3 3 -3Z`
		: `M${n1(x + r)} ${n1(y)}H${n1(x + w - 3)}q3 0 3 3V${n1(y + h - r)}q0 ${r} ${-r} ${r}H${n1(x + r)}q${-r} 0 ${-r} ${-r}V${n1(y + r)}q0 ${-r} ${r} ${-r}Z`;

/** A message told in icons. x is the end nearest the thread's line. */
function pictures(id: string, icons: Icon[], x: number, y: number, own: boolean, h = BUBBLE_H): { svg: string; x: number; w: number } {
	const gap = 9;
	const w = icons.reduce((sum, i) => sum + i.w + gap, -gap) + 28;
	const bx = own ? x : x - w;
	let at = bx + 14;
	const drawn = icons.map((i) => {
		const one = i.draw(at, y + h / 2);
		at += i.w + gap;
		return one;
	});
	return { x: bx, w, svg: `<g data-says="${id}"><path d="${bubblePath(bx, y, w, h, own)}" fill="${own ? c("ownerBubble") : c("replyBubble")}" stroke="${own ? c("ownerBubbleLine") : c("replyBubbleLine")}"/>${drawn.join("")}</g>` };
}

const arrowRight = (x: number, y: number, fill: string) => `<path d="M${n1(x)} ${n1(y)}l-9 -4.4v8.8Z" fill="${fill}"/>`;
const arrowLeft = (x: number, y: number, fill: string) => `<path d="M${n1(x)} ${n1(y)}l9 -4.4v8.8Z" fill="${fill}"/>`;
const dot = (x: number, y: number, fill: string) => `<circle cx="${n1(x)}" cy="${n1(y)}" r="3.4" fill="${fill}"/>`;

/** style: circuit-styles.css under the headline's colors, inlined (a picture in a README has no site CSS). */
export function drawCodemodeMap(headline: string, style: string): string {
	const cx = MAIN.x + MAIN.w / 2;
	const right = MAIN.x + MAIN.w;

	// 1. Main chat, top to bottom
	const inX = MAIN.x + PAD;
	const inW = MAIN.w - 2 * PAD;
	const diagX = inX + CODE_W;
	const diagW = inW - CODE_W;
	const picPad = 12;
	const items: string[] = [];
	const marks: { y: number; h: number }[] = [];
	const lineY = new Map<string, number>();
	let y = MAIN.y + 12;
	const ask = pictures("ask", SAY.ask, cx + 8, y, true);
	items.push(ask.svg);
	y += BUBBLE_H + 19;
	/** A turn that came from outside the thread, at the edge its wire comes in by, a little after the reply on its right. */
	const arrival = (id: string, icon: Icon): number => {
		const w = icon.w + 78;
		const mid = y - 25;
		items.push(`<g data-turn="${id}"><rect x="${inX}" y="${n1(mid - 12)}" width="${w}" height="24" rx="8" fill="${c("replyBubble")}" stroke="${c("replyBubbleLine")}"/>${icon.draw(inX + 11, mid)}${ICONS.lines(44, 1).draw(inX + 22 + icon.w, mid)}</g>`);
		return mid;
	};
	let mailIn = 0;
	let done = 0;
	THREAD.steps.forEach((step) => {
		if (step.id === "gather") mailIn = arrival("mail", ICONS.mail);
		if (step.id === "recurse") done = arrival("job", ICONS.worker);
		const pic = circuitPicture(step, diagW - 2 * picPad, 0, step.id);
		const lines = step.script.split("\n");
		const body = Math.max(lines.length * CODE_LH + 14, pic.h + 8);
		const h = HEAD_H + body;
		const picY = y + HEAD_H + (body - pic.h) / 2;
		const codeY = y + HEAD_H + 18;
		lines.forEach((_, i) => lineY.set(`${step.id}:${i}`, codeY + i * CODE_LH - 3.6));
		const o = [`<g data-step="${step.id}" data-block="both">`];
		o.push(dot(cx, y - 10, c("request")), `<path d="M${cx} ${n1(y - 10)}V${n1(y)}" stroke="${c("request")}" stroke-width="1.6"/>`);
		o.push(`<rect x="${inX}" y="${n1(y)}" width="${inW}" height="${n1(h)}" rx="9" fill="${c("surface")}"/>`);
		o.push(`<path d="M${inX} ${n1(y + HEAD_H)}H${diagX}V${n1(y + h)}H${inX + 9}q-9 0 -9 -9Z" fill="${c("windowPane")}"/>`);
		// The block's bar, as in the chat
		o.push(`<path d="M${inX} ${n1(y + HEAD_H)}V${n1(y + 9)}q0 -9 9 -9H${inX + inW - 9}q9 0 9 9V${n1(y + HEAD_H)}Z" fill="${c("windowBar")}"/>`);
		o.push(word("{ }", inX + 12, y + 16, 11, c("return"), `font-weight="700" ${mono}`), word("JavaScript", inX + 38, y + 16, 10.4, c("windowLabel")));
		const tabs = inX + inW - 152;
		o.push(`<rect x="${tabs}" y="${n1(y + 4)}" width="144" height="16" rx="5" fill="${c("workLayer")}" stroke="${c("windowLine")}" stroke-width="0.8"/><rect x="${tabs + 44}" y="${n1(y + 5)}" width="42" height="14" rx="4" fill="${c("surface")}" stroke="${c("windowLine")}" stroke-width="0.8"/>`);
		for (const [t, at] of [["Code", 22], ["Both", 65], ["Diagram", 115]] as const) o.push(word(t, tabs + at, y + 15.5, 9.4, t === "Both" ? c("ink") : c("muted"), `text-anchor="middle"${t === "Both" ? ' font-weight="600"' : ""}`));
		o.push(`<path d="M${inX} ${n1(y + HEAD_H)}h${inW}M${diagX} ${n1(y + HEAD_H)}V${n1(y + h)}" stroke="${c("windowLine")}"/><rect x="${inX}" y="${n1(y)}" width="${inW}" height="${n1(h)}" rx="9" fill="none" stroke="${c("edge")}" stroke-width="1.1"/>`);
		o.push(`<g data-pane="code">${codeSvg(step.script, inX + 14, codeY)}</g>`);
		// From the pane's own top edge into the circuit, and out of it to what it returned
		const mid = diagX + picPad + pic.port;
		const chip = CHIPS[step.id];
		const chipY = Math.round(y + h + 9);
		o.push(`<path d="M${n1(mid)} ${n1(y + HEAD_H)}V${n1(picY + 0.5)}" class="cx-s-ink" stroke-width="1"/>`);
		o.push(`<g data-pane="diagram">${pic.draw(diagX + picPad, picY)}</g>`);
		o.push(`<path d="M${n1(mid)} ${n1(picY + pic.h - 0.5)}V${chipY}" stroke="${c("return")}" stroke-width="1.7" fill="none"/>`);
		const chipX = Math.round(mid - chip.w / 2);
		o.push(`<g data-returned="${step.id}"><rect x="${chipX}" y="${chipY}" width="${chip.w}" height="${CHIP_H}" rx="8" fill="${c("surface")}" stroke="${c("return")}" stroke-width="1.3"/>${chip.draw(chipX, chipY)}</g>`);
		const wireY = chipY + CHIP_H / 2;
		o.push(`<path d="M${chipX} ${wireY}H${cx + 1}" stroke="${c("return")}" stroke-width="1.7"/>`, arrowLeft(cx - 7, wireY, c("return")));
		o.push(pictures(step.id, SAY[step.id as keyof typeof SAY], cx - 8, wireY - BUBBLE_H / 2, false).svg, "</g>");
		items.push(o.join(""));
		marks.push({ y, h });
		y = chipY + CHIP_H + 23;
	});
	const answerY = y + 7;
	items.push(pictures("answer", SAY.answer, cx - 8, answerY - 20, false, 40).svg);
	const mainBottom = answerY + 31;
	const layer = { x: MAIN.x, y: mainBottom + 12, w: MAIN.w, h: 68 };
	const H = layer.y + layer.h + EDGE - 2;
	const at = (id: string, text: string) => lineY.get(`${id}:${lineOf(id, text)}`) ?? 0;

	const out: string[] = [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="log-circuit" role="img" aria-labelledby="cm-title cm-desc">`,
		`<title id="cm-title">A closer look at Main chat, and what reaches into it</title>`,
		`<desc id="cm-desc">${esc(DESCRIPTION)}</desc>`,
		`<style>${style}</style>`,
		`<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="16" fill="${c("log")}" stroke="${c("logLine")}" stroke-width="1.35"/>`,
	];

	// 2. The headline, and the part of it that is enlarged
	// As the browser fits it: centered, at the smaller of the two scales
	const k = Math.min((INSET.w - 8) / 1300, (INSET.h - 8) / 920);
	const lens = { x: INSET.x + (INSET.w - 1300 * k) / 2 + LENS.x * k, y: INSET.y + (INSET.h - 920 * k) / 2 + LENS.y * k, w: LENS.w * k, h: LENS.h * k };
	out.push(`<rect x="${INSET.x}" y="${INSET.y}" width="${INSET.w}" height="${INSET.h}" rx="8" fill="${c("surface")}" stroke="${c("logLine")}"/>`);
	out.push(`<svg x="${INSET.x + 4}" y="${INSET.y + 4}" width="${INSET.w - 8}" height="${INSET.h - 8}" viewBox="0 0 1300 920" aria-hidden="true" data-inset="thread-map.svg">\n${headlineInset(headline)}\n</svg>`);
	const zoom = (x1: number, y1: number, x2: number, y2: number) => `M${n1(x1)} ${n1(y1)}L${n1(x2)} ${n1(y2)}`;
	out.push(`<path d="${zoom(lens.x + lens.w, lens.y, MAIN.x, MAIN.y + 10)}${zoom(lens.x, lens.y + lens.h, ROOM.x + 6, ROOM.y)}${zoom(lens.x + lens.w, lens.y + lens.h, ROOM.x + ROOM.w - 6, ROOM.y)}" stroke="${c("request")}" stroke-width="1" stroke-opacity="0.6" stroke-dasharray="4 3.5"/>`);
	out.push(`<rect x="${n1(lens.x)}" y="${n1(lens.y)}" width="${n1(lens.w)}" height="${n1(lens.h)}" rx="4" fill="${c("request")}" fill-opacity="0.05" stroke="${c("request")}" stroke-width="1.8"/>`);

	// 3. The three places: a Room thread, Main chat, the workers
	const line = ROOM.x + ROOM.w / 2;
	const mailOut = at("recurse", "tools.tell");
	const tray = { x: ROOM.x + 20, y: mailOut + 34, w: ROOM.w - 40, h: 52 };
	const from = mailIn - 14;
	const room: string[] = [`<g data-place="room">`];
	room.push(`<rect x="${ROOM.x}" y="${ROOM.y}" width="${ROOM.w}" height="${n1(mainBottom - ROOM.y)}" rx="12" fill="${c("room")}" stroke="${c("roomLine")}" stroke-width="1.1"/>`);
	room.push(`<path d="M${ROOM.x + 12} ${ROOM.y}H${ROOM.x + ROOM.w - 12}q12 0 12 12V${ROOM.y + 30}H${ROOM.x}V${ROOM.y + 12}q0 -12 12 -12Z" fill="${c("roomTab")}" stroke="${c("roomLine")}"/>`);
	room.push(`<path d="M${ROOM.x + 13} ${ROOM.y + 9.5}h5l2 2.4h8.5q1.5 0 1.5 1.5v7q0 1.5 -1.5 1.5h-15.5q-1.5 0 -1.5 -1.5v-9.4q0 -1.5 1.5 -1.5Z" fill="${c("surface")}" stroke="${c("ink")}" stroke-width="1.2"/>`, word("Room thread", ROOM.x + 38, ROOM.y + 20, 12, c("ink"), 'font-weight="600"'));
	const rest = tray.y - 70;
	const wake = tray.y + tray.h + 26;
	room.push(`<path d="M${line} ${ROOM.y + 42}V${n1(rest)}M${line} ${n1(wake)}V${n1(mainBottom - 14)}" stroke="${c("roomTime")}" stroke-width="2" stroke-linecap="round"/><path d="M${line} ${n1(rest)}V${n1(wake)}" stroke="${c("roomTime")}" stroke-width="2" stroke-dasharray="2 5"/>`);
	const turn = (ty: number, own: boolean, w: number) => {
		const bx = own ? line + 7 : line - 7 - w;
		const bh = own ? 15 : 20;
		room.push(`<path d="${bubblePath(bx, ty, w, bh, own, 6)}" fill="${own ? c("ownerBubble") : c("surface")}" stroke="${own ? c("ownerBubbleLine") : c("replyBubbleLine")}"/>`, (own ? ICONS.lines(w - 22, 1, "ownerText") : ICONS.lines(w - 20, 2)).draw(bx + 9, ty + bh / 2));
	};
	for (let ty = ROOM.y + 54, i = 0; ty < rest - 24; ty += 37, i++) {
		const own = i % 2 === 0;
		// The turn the mail leaves from has that side of the line to itself
		if (!own || Math.abs(ty + 8 - from) > 26) turn(ty, own, own ? [62, 54, 66][i % 3] : [66, 58, 70][i % 3]);
	}
	room.push(`<g data-mailbox="room"><rect x="${tray.x}" y="${n1(tray.y)}" width="${tray.w}" height="${tray.h}" rx="7" fill="${c("surface")}" stroke="${c("roomTime")}" stroke-width="1.2"/>`);
	room.push([0, 1, 2].map((i) => ICONS.mail.draw(tray.x + tray.w / 2 - 34 + i * 25, tray.y + 18)).join(""), word("mail waits if idle", line, tray.y + 42, 10, c("muted"), 'text-anchor="middle"'), "</g>");
	// It wakes, reads, and goes on
	for (let ty = wake + 12, i = 0; ty < mainBottom - 34; ty += 37, i++) {
		const own = i % 2 === 1;
		if (i) turn(ty, own, own ? 58 : 66);
		else room.push(`<path d="${bubblePath(line - 73, ty, 66, 22, false, 6)}" fill="${c("surface")}" stroke="${c("replyBubbleLine")}"/>`, ICONS.mail.draw(line - 65, ty + 11), ICONS.lines(26, 1).draw(line - 40, ty + 11));
	}
	room.push("</g>");
	out.push(...room);

	out.push(`<rect x="${MAIN.x}" y="${MAIN.y}" width="${MAIN.w}" height="${n1(mainBottom - MAIN.y)}" rx="14" fill="${c("surface")}" stroke="${c("outline")}" stroke-width="1.4"/>`);
	out.push(`<path d="M${inX + 4} ${MAIN.y + 13}h17v12h-10l-4.5 4.5v-4.5h-2.5Z" fill="none" stroke="${c("ink")}" stroke-width="1.6" stroke-linejoin="round"/>`, word("Main chat", inX + 30, MAIN.y + 25, 15, c("ink"), 'font-weight="650"'));
	out.push(`<path d="M${cx} ${MAIN.y + 12}V${n1(mainBottom - 10)}" stroke="${c("mainTime")}" stroke-width="2" stroke-linecap="round"/>`);
	out.push(...items);

	const slotY = layer.y + 34;
	const slot = { x: 336, w: 236, h: 24 };
	const cy = slotY + slot.h / 2;
	out.push(`<g data-place="workers"><rect x="${layer.x}" y="${n1(layer.y)}" width="${layer.w}" height="${layer.h}" rx="12" fill="${c("workLayer")}" stroke="${c("workLayerLine")}" stroke-width="1.15"/>`);
	const worker = (x: number, w: number, live: boolean) =>
		out.push(`<g data-worker="${live ? "active" : "other"}"${live ? "" : ' opacity="0.55"'}><rect x="${x}" y="${n1(slotY)}" width="${w}" height="${slot.h}" rx="6" fill="${c("surface")}" stroke="${c("ink")}" stroke-width="${live ? 1.4 : 1.05}" stroke-dasharray="4 3"/><path d="M${x + 12} ${n1(cy)}H${x + w - 24}" stroke="${c("edge")}" stroke-width="1.2" stroke-linecap="round"/><circle cx="${x + w - 12}" cy="${n1(cy)}" r="3" fill="${live ? c("return") : c("surface")}" stroke="${c("return")}" stroke-width="1.2"/></g>`);
	worker(slot.x, slot.w, true);
	for (const x of [640, 818, 996]) worker(x, 150, false);
	out.push("</g>");
	out.push(`<use href="#cm-mark-rex" x="0" y="0" transform="translate(${ROOM.x + 26} ${n1(layer.y + 24)}) scale(0.92)"/>`, word("Work multiplex", ROOM.x + 56, layer.y + 39, 11.5, c("ink"), 'font-weight="600"'));

	// 4. The wires between them, each at its moment
	const wires: string[] = [`<g data-wires="between">`];
	const strand = (id: string, d: string, color: string, extra = "") => wires.push(`<path d="${d}" fill="none" stroke="${c("log")}" stroke-width="5"/><path data-message="${id}" d="${d}" fill="none" stroke="${color}" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"${extra}/>`);
	const name = (s: string, ly: number, color: string) => wires.push(word(s, 246, ly - 5, 10, color, 'font-weight="600"'));
	const q = 7;
	const down = (lane: number, y1: number, y2: number, x2: number) => `M${inX} ${n1(y1)}H${lane + q}Q${lane} ${n1(y1)} ${lane} ${n1(y1 + q)}V${n1(y2 - q)}Q${lane} ${n1(y2)} ${lane + q} ${n1(y2)}H${x2}`;
	const jobY = at("gather", "rexcel run");
	const steerY = at("classify", "rexcel reply");
	const steerX = slot.x + 96;
	const doneX = slot.x + slot.w + 18;
	strand("job", down(LANE.job, jobY, cy, slot.x - 3), c("request"));
	strand("steer", `${down(LANE.steer, steerY, layer.y + 23, steerX - q)}Q${steerX} ${n1(layer.y + 23)} ${steerX} ${n1(layer.y + 23 + q)}V${n1(slotY - 3)}`, c("request"), ' stroke-dasharray="5 4"');
	strand("done", `M${slot.x + slot.w} ${n1(cy)}H${doneX - q}Q${doneX} ${n1(cy)} ${doneX} ${n1(cy - q)}V${n1(layer.y + 11 + q)}Q${doneX} ${n1(layer.y + 11)} ${doneX - q} ${n1(layer.y + 11)}H${LANE.done + q}Q${LANE.done} ${n1(layer.y + 11)} ${LANE.done} ${n1(layer.y + 11 - q)}V${n1(done + q)}Q${LANE.done} ${n1(done)} ${LANE.done + q} ${n1(done)}H${inX - 4}`, c("return"));
	wires.push(dot(inX, jobY, c("request")), dot(inX, steerY, c("request")), arrowRight(slot.x, cy, c("request")), `<path d="M${steerX} ${n1(slotY)}l-4.4 -8.6h8.8Z" fill="${c("request")}"/>`, arrowRight(inX, done, c("return")));
	name("job", jobY, c("request"));
	name("steer", steerY, c("request"));
	name("done", done, c("return"));
	strand("mail-in", `M${line} ${n1(from)}C${line + 96} ${n1(from)} ${inX - 74} ${n1(mailIn)} ${inX - 6} ${n1(mailIn)}`, c("ink"));
	strand("mail-out", `M${inX} ${n1(mailOut)}C${inX - 60} ${n1(mailOut)} ${tray.x + tray.w + 52} ${n1(tray.y + 18)} ${tray.x + tray.w + 6} ${n1(tray.y + 18)}`, c("ink"));
	wires.push(dot(line, from, c("ink")), arrowRight(inX, mailIn, c("ink")), dot(inX, mailOut, c("ink")), arrowLeft(tray.x + tray.w, tray.y + 18, c("ink")));
	name("mail", mailIn + 22, c("ink"));
	name("mail", mailOut, c("ink"));
	wires.push("</g>");
	out.push(...wires);

	// 5. The rail: one more strand in hand after each step, all of them in the answer
	const rail: string[] = [`<g data-rail="evolution">`];
	const gap = 4;
	const railX = (i: number) => RAIL_X + (i - marks.length + 1) * gap;
	marks.forEach((m, i) => {
		const my = Math.round(m.y + m.h / 2);
		const x = railX(i);
		const ey = answerY + (marks.length - 1 - i - (marks.length - 1) / 2) * -gap;
		rail.push(`<path d="M${right} ${my}H${x}" stroke="${c("bracket")}" stroke-width="1" stroke-dasharray="2 3"/>`);
		rail.push(`<path d="M${x} ${my}V${n1(ey - 12)}Q${x} ${n1(ey)} ${x - 12} ${n1(ey)}H${right - 40}C${right - 80} ${n1(ey)} ${right - 90} ${n1(answerY)} ${right - 130} ${n1(answerY)}" fill="none" class="cx-s-accent" stroke-width="1.5"/>`);
	});
	rail.push(`<path d="M${right - 130} ${n1(answerY)}H${cx + 1}" class="cx-s-accent" stroke-width="2.2"/>`, arrowLeft(cx - 7, answerY, c("return")));
	marks.forEach((m, i) => {
		const my = Math.round(m.y + m.h / 2);
		rail.push(signature(THREAD.steps[i], railX(i), my, W - EDGE - railX(i)), `<circle cx="${railX(i)}" cy="${my}" r="4.6" class="cx-f-surface cx-s-accent" stroke-width="1.8"/>`);
	});
	rail.push("</g>");
	out.push(...rail, "</svg>");
	return out.join("\n") + "\n";
}

const DESCRIPTION =
	"The headline diagram, small, with a box around one Room thread, Main chat and the workers below; the rest is that box enlarged. " +
	"In Main chat someone asks, in a picture, why refunds are rising. The assistant answers in four steps, each a script beside its circuit, each returning one small result: " +
	"a database query finds the large jar; many files and their histories read in parallel show its lid was changed; every return note classified on three questions, with only the unsure few sent to a second model, shows the new lids crack; " +
	"and a recursive call, whose children run circuits of their own, traces them to one supplier's crate. The answer: hold that crate, go back to the good lid, and refunds settle. " +
	"Mail from the Room thread arrives as a turn between steps. The second script starts a worker, the third steers the same worker, and its result comes back as a turn before the fourth, which sends mail to the Room thread, where it waits in a mailbox while that thread is idle. " +
	"On the right, a rail follows the thread down, gathering a strand and a more intricate shape at each step, and all of them reach the answer.";

/** What docs:check proves about the picture, from the file: the inset is the headline, each block is its script, and each wire has its call. */
export function codemodeMapProblems(svg: string, headline: string): string[] {
	const errors: string[] = [];
	const bad = (why: string) => errors.push(`docs/codemode-map.svg: ${why}`);
	if (!svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')) bad("not a standalone svg with xmlns");
	if (!/ width="\d+" height="\d+"/.test(svg)) bad("no intrinsic size");
	if (/\s·\s/.test(svg)) bad("a middot chain");
	if (/NaN|undefined|Infinity/.test(svg)) bad("a coordinate that isn't a number");
	if (!svg.includes(headlineInset(headline))) bad("the inset isn't thread-map.svg");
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
		for (const l of s.script.split("\n")) if (l.length > MAX_LINE) bad(`${s.id}: a line too long for the code pane: ${l}`);
		for (const t of s.expect.tools) if (!g.nodes.some((n) => n.toolName === t)) bad(`${s.id}: draws no ${t} call`);
		for (const k of s.expect.multiplicity) if (!g.nodes.some((n) => n.multiplicity?.kind === k)) bad(`${s.id}: no ${k} primitive`);
		if (!svg.includes(`data-step="${s.id}" data-block="both"`) || !svg.includes(`data-signature="${s.id}"`) || !svg.includes(`data-returned="${s.id}"`) || !svg.includes(`data-says="${s.id}"`)) bad(`${s.id}: no block, returned result, reply or rail signature`);
		const at = svg.indexOf(`data-step="${s.id}"`);
		if (at < before) bad(`${s.id}: out of order`);
		before = at;
	}
	for (const m of ["mail-in", "job", "steer", "done", "mail-out"]) if (svg.split(`data-message="${m}"`).length !== 2) bad(`not one ${m} wire`);
	return errors;
}
/** Calls Log's scripts have (harness/sql.ts, llm-query.ts, artifacts/tool.ts, and pi-durable's bash, read and classify). */
const CALLS = new Set(["tools.sql", "tools.bash", "tools.read", "tools.tell", "tools.llm_query", "models.classify"]);
