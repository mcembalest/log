// Static, illustrative circuits for the public Code Mode guide. These are not
// execution traces: the live circuit and telemetry live in AstDataflowDiagram.tsx
// and server/codemode-calls.ts. Keep the labels aligned with those implementations.
type Tone = "read" | "model" | "pure" | "write" | "neutral";
type Node = { x: number; y: number; w: number; h: number; title: string; detail?: string; tone: Tone };
type Point = [number, number];
type Wire = { from: Point; to: Point; tone?: Tone; via?: Point[]; dashed?: boolean };
type Boundary = { x: number; y: number; w: number; h: number; label: string };
type Circuit = { title: string; height: number; nodes: Node[]; wires: Wire[]; boundaries?: Boundary[] };

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const node = (x: number, y: number, w: number, title: string, detail?: string, tone: Tone = "neutral"): Node =>
	({ x, y, w, h: detail ? 52 : 36, title, detail, tone });
const edge = (from: Node, to: Node, tone: Tone = from.tone, dx = 0, tx = 0, dashed = false): Wire =>
	({ from: [from.x + dx, from.y + from.h], to: [to.x + tx, to.y], tone, dashed });
const route = (from: Point, to: Point, tone: Tone, via: Point[], dashed = false): Wire =>
	({ from, to, tone, via, dashed });

function render(c: Circuit) {
	const { title, height, nodes, wires, boundaries = [] } = c;
	const enclosure = boundaries.map(({ x, y, w, h, label }) =>
		`<rect class="wire-boundary" x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/><text class="wire-boundary-label" x="${x + 12}" y="${y + 20}">${escape(label)}</text>`).join("");
	const connectors = wires.map(({ from, to, tone = "neutral", via, dashed }) => {
		const mid = (from[1] + to[1]) / 2;
		const points = via ?? [[from[0], mid], [to[0], mid]];
		// Draw a small directional arrow before the receiving port (including upward return wires).
		const finalPoint = [...points].reverse().find(p => p[0] !== to[0] || p[1] !== to[1]) ?? from;
		const len = Math.hypot(to[0] - finalPoint[0], to[1] - finalPoint[1]);
		let arrow = "";
		if (len >= 12) {
			const ux = (to[0] - finalPoint[0]) / len, uy = (to[1] - finalPoint[1]) / len;
			const [x, y] = [to[0] - ux * 7, to[1] - uy * 7];
			arrow = `<path class="wire-arrow" d="M${x} ${y} L${x - ux * 6 - uy * 3.5} ${y - uy * 6 + ux * 3.5} L${x - ux * 6 + uy * 3.5} ${y - uy * 6 - ux * 3.5} Z"/>`;
		}
		return `<g class="wire-${tone}"><path class="wire-line${dashed ? " wire-dashed" : ""}" d="M${from.join(" ")} ${[...points, to].map(p => "L" + p.join(" ")).join(" ")}"/>${arrow}<circle class="wire-port" cx="${from[0]}" cy="${from[1]}" r="3"/><circle class="wire-input" cx="${to[0]}" cy="${to[1]}" r="3"/></g>`;
	}).join("");
	const blocks = nodes.map(({ x, y, w, h, title, detail, tone }) =>
		`<g class="wire-${tone}"><rect class="wire-box" x="${x - w / 2}" y="${y}" width="${w}" height="${h}" rx="7"/><text class="wire-node" x="${x}" y="${y + (detail ? 20 : 23)}">${escape(title)}</text>${detail ? `<text class="wire-detail" x="${x}" y="${y + 38}">${escape(detail)}</text>` : ""}</g>`).join("");
	return `<svg class="wire-circuit" viewBox="0 0 680 ${height}" role="img" aria-label="${escape(title)}"><title>${escape(title)}</title>${enclosure}${blocks}${connectors}</svg>`;
}

export const codemodeCircuits: Record<string, Circuit> = {
	boundary: (() => {
		const parent = node(340, 18, 240, "Thread model", "writes JavaScript");
		const script = node(340, 108, 188, "codemode", "QuickJS sandbox", "pure");
		const a = node(147, 191, 174, "tools.read", "file content", "read");
		const b = node(340, 191, 174, "tools.sql", "rows", "read");
		const c = node(533, 191, 174, "tools.bash", "command output", "write");
		const filter = node(340, 278, 240, "filter / map / reduce", "full results stay in code", "pure");
		const result = node(340, 384, 260, "return { summary }", "capped output to thread model", "neutral");
		return { title: "A thread sends JavaScript into a sandbox; nested tool results join inside code, and only the compact return crosses back into the thread context.", height: 454, nodes: [parent, script, a, b, c, filter, result], boundaries: [{ x: 26, y: 86, w: 628, h: 260, label: "OUTSIDE THREAD CONTEXT" }], wires: [edge(parent, script), edge(script, a, "read", -44), edge(script, b, "read"), edge(script, c, "write", 44), edge(a, filter, "read", 0, -72), edge(b, filter, "read"), edge(c, filter, "write", 0, 72), edge(filter, result, "pure")] };
	})(),
	parallel: (() => {
		const input = node(340, 18, 172, "paths[]", "input collection");
		const scatter = node(340, 98, 222, "Δ scatter", "paths.map(…)", "pure");
		const a = node(140, 184, 166, "tools.read", "path A", "read");
		const b = node(340, 184, 166, "tools.read", "path B", "read");
		const c = node(540, 184, 166, "tools.read", "path C", "read");
		const gather = node(340, 270, 222, "⊕ gather", "await Promise.all", "pure");
		const reduce = node(340, 352, 222, "Σ reduce", "count matching records", "pure");
		const out = node(340, 430, 170, "return count");
		return { title: "Parallel fan-out over paths: three read calls, a Promise.all gather, and a reduction to one count.", height: 484, nodes: [input, scatter, a, b, c, gather, reduce, out], wires: [edge(input, scatter), edge(scatter, a, "pure", -48), edge(scatter, b), edge(scatter, c, "pure", 48), edge(a, gather, "read", 0, -56), edge(b, gather), edge(c, gather, "read", 0, 56), edge(gather, reduce), edge(reduce, out)] };
	})(),
	sql: (() => {
		const a = node(190, 46, 220, "R  issues", "scan", "read");
		const b = node(490, 46, 220, "R  commits", "scan", "read");
		const filter = node(190, 120, 220, "σ  filter", "open issues only", "pure");
		const join = node(340, 202, 220, "⋈  join", "commits.issue = issues.id", "pure");
		const group = node(340, 278, 220, "γ  group", "count recent commits", "pure");
		const project = node(340, 354, 220, "π  project", "id, title, touches", "pure");
		const top = node(340, 430, 220, "τ  sort / limit", "top 12", "pure");
		const out = node(340, 516, 180, "rows[]", undefined, "read");
		return { title: "An illustrative SQL operator tree with two scans, a filter, join, aggregation, projection, sort/limit, and a row result.", height: 572, nodes: [a, b, filter, join, group, project, top, out], boundaries: [{ x: 35, y: 14, w: 610, h: 484, label: "tools.sql · RELATIONAL PLAN" }], wires: [edge(a, filter), edge(filter, join, "pure", 0, -52), edge(b, join, "read", 0, 52), edge(join, group), edge(group, project), edge(project, top), edge(top, out)] };
	})(),
	sys1: (() => {
		const data = node(180, 18, 224, "state / images", "shared input", "neutral");
		const qs = node(500, 18, 224, "questions", "named typed primitives", "neutral");
		const model = node(340, 110, 270, "models.classify", "one shared prefill · System One", "model");
		const a = node(140, 206, 184, "bool", "P(yes)", "model");
		const b = node(340, 206, 184, "choice", "label + probabilities", "model");
		const c = node(540, 206, 184, "score", "ordinal distribution", "model");
		const js = node(340, 300, 260, "rank / filter / branch", "JavaScript owns control flow", "pure");
		const out = node(340, 382, 224, "return selected answers");
		return { title: "System One: shared state plus independent typed questions, one prefill, calibrated answers, and JavaScript control flow.", height: 436, nodes: [data, qs, model, a, b, c, js, out], wires: [edge(data, model, "neutral", 0, -60), edge(qs, model, "neutral", 0, 60), edge(model, a, "model", -72), edge(model, b), edge(model, c, "model", 72), edge(a, js, "model", 0, -72), edge(b, js), edge(c, js, "model", 0, 72), edge(js, out)] };
	})(),
	dual: (() => {
		const state = node(340, 18, 228, "state.text", '"important signal"');
		const s1 = node(340, 96, 250, "models.classify", 'question: keep?', "model");
		const choice = node(340, 176, 248, "s1.answers.keep.choice", '"yes" (test fixture)', "pure");
		const prompt = node(445, 260, 252, '"Synthesize: " + choice', "fresh prompt", "pure");
		const complete = node(445, 340, 252, "models.complete", "System Two → llm_query", "model");
		const ret = node(340, 434, 330, "return { s1, s2, model }", "choice + completion text + model");
		return { title: "The llm-query test: classify the signal, build a fresh completion prompt from its choice, return the choice, completion and model.", height: 505, nodes: [state, s1, choice, prompt, complete, ret], wires: [edge(state, s1), edge(s1, choice), edge(choice, prompt, "pure", 60), edge(prompt, complete), edge(complete, ret, "model", 0, 92), route([choice.x - 60, choice.y + choice.h], [ret.x - 92, ret.y], "pure", [[280, 240], [155, 240], [155, 410], [248, 410]])] };
	})(),
	branch: (() => {
		const input = node(340, 18, 224, "items[]", "evidence to score");
		const model = node(340, 96, 240, "models.classify", "choice + probabilities", "model");
		const gate = node(340, 176, 240, "◇ confidence gate", "threshold chosen in code", "pure");
		const keep = node(170, 270, 252, "accept choice", "confident", "pure");
		const llm = node(510, 270, 252, "models.complete", "uncertain → fresh context", "model");
		const merge = node(340, 362, 242, "⊕ collect judgments", "preserve chosen result", "pure");
		const out = node(340, 444, 184, "return summary");
		return { title: "Example branch gate: JavaScript accepts confident picks and optionally escalates uncertain picks to a fresh-context completion.", height: 500, nodes: [input, model, gate, keep, llm, merge, out], wires: [edge(input, model), edge(model, gate), edge(gate, keep, "pure", -64), edge(gate, llm, "model", 64), edge(keep, merge, "pure", 0, -60), edge(llm, merge, "model", 0, 60), edge(merge, out)] };
	})(),
	recursive: (() => {
		const root = node(175, 98, 244, "Root codemode", "parent script", "pure");
		const child = node(175, 180, 244, "tools.llm_query", "recursive: true", "model");
		const sandbox = node(175, 268, 244, "Child codemode", "tools + models + further calls", "pure");
		const grandchild = node(175, 356, 244, "models.complete", "grandchild judgment", "model");
		const childRet = node(505, 356, 232, "Child return", "compact result", "pure");
		const rootRet = node(505, 180, 232, "Root return", "child result + local data", "pure");
		const out = node(505, 4, 232, "Thread model", "receives final output");
		return { title: "Recursive System Two: the root creates a recursive child with its own codemode sandbox, which invokes a grandchild; results travel back up under a shared root budget.", height: 438, nodes: [root, child, sandbox, grandchild, childRet, rootRet, out], boundaries: [{ x: 22, y: 70, w: 636, h: 356, label: "SHARED ROOT SCRIPT BUDGET" }], wires: [edge(root, child), edge(child, sandbox), edge(sandbox, grandchild), route([297, 382], [389, 382], "model", [[343, 382]]), route([505, 356], [505, 232], "pure", [[505, 294]]), route([505, 180], [505, 56], "pure", [[505, 118]])] };
	})(),
	replay: (() => {
		const script = node(340, 18, 236, "Restart script", "durable execution journal", "neutral");
		const a = node(140, 116, 186, "Completed call", "saved result", "neutral");
		const b = node(340, 116, 186, "Interrupted read", "replay-safe", "read");
		const c = node(540, 116, 186, "Interrupted write", "unsafe to replay", "write");
		const aa = node(140, 212, 186, "Replay result", "no new effect", "pure");
		const bb = node(340, 212, 186, "May rerun read", "read again", "read");
		const cc = node(540, 212, 186, "Report interrupted", "do not repeat write", "write");
		const out = node(340, 308, 278, "Script / model resumes", "with results or interruption");
		return { title: "Crash replay: completed outputs are replayed from the journal, interrupted reads may run again, and interrupted writes are reported rather than repeated.", height: 380, nodes: [script, a, b, c, aa, bb, cc, out], wires: [edge(script, a, "neutral", -70), edge(script, b, "read"), edge(script, c, "write", 70), edge(a, aa), edge(b, bb), edge(c, cc), edge(aa, out, "pure", 0, -72), edge(bb, out), edge(cc, out, "write", 0, 72)] };
	})(),
};

export const wiringFigure = (key: string, caption: string) => {
	const circuit = codemodeCircuits[key];
	if (!circuit) throw new Error("Unknown Code Mode circuit: " + key);
	return `<figure class="wiring-figure"><div class="wire-scroll" tabindex="0" role="region" aria-label="Scrollable circuit diagram">${render(circuit)}</div><figcaption>${escape(caption)}</figcaption></figure>`;
};
