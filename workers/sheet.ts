// The sheet, seen and driven from log's view: the rexcel session's cels drawn from Rex's layout, each cel's terminal
// streamed live, and (when the user takes control of one) typing into it.
//
// GET  /api/sheet                  windows (leaf rects from Rex's split tree), every cel's label, size, program status
//                                  (with kind, and since: when its state last changed), foreground program and cwd, last
//                                  meaningful line of text; its job from the job records (events.ts): title (its brief's
//                                  first line), todo, the addresses it reads (-b in the macros file), outcome, time, cost,
//                                  and the cel's earlier runs; its one state (stateOf: needs, working, waiting, idle); a
//                                  blocked cel's question and numbered choices read off its screen, a done cel's DONE:
//                                  line, and the events watchdog's "stuck"; detached blocks listed apart.
// GET  /api/sheet/needs            {needs, blocked, working}: counts for the active window by the same stateOf, without
//                                  reading screens (the menu bar's "● 1").
// GET  /api/cel/:block/read        {html}: the cel's screen and scrollback as Rex's own HTML with wrapped lines joined
//                                  (format html + unwrap), so a phone can re-wrap it at its own width without resizing it.
// GET  /api/cel/stream?block=ID,ID  SSE, one stream for any number of cels, each message tagged with its block: {type:"frame", cols, rows, vt} whenever the cel's screen+scrollback changes
//                                  (com.superlogical.terminal.format as escape sequences, polled while someone watches),
//                                  {type:"status", ...} on program status changes, {type:"gone"} if the block closes.
// POST /api/cel/:block/size        {cols, rows}: asks Rex to resize the terminal (applies at once for a detached block).
// POST /api/cel/:block/write       {text, enter?}: atomic paste+Enter via terminal.input when enter=true, else raw terminal.write.
// POST /api/cel/:block/key         {key}: one terminal key (esc, tab, shift_tab, up, down, left, right, ctrl_c, enter,
//                                  backspace, y, n) as a block.event key press.
//
// Rex's data.connect stream would be the native way to follow a cel, but its WebSocket HELLO framing isn't documented
// and its ticket needs a connection attached to the session, so this polls format instead (about 20 ms a call).
// The view never resizes or re-themes a cel: the Rex app owns sizes, and the view renders at the reported size.
// Writes are accepted only for blocks placed in the session's windows, never the detached log block, and the macro bar
// only when asked for by name ({allowMacro: true}). Each write is logged to $REXCEL_HOME/control.log (key names and text lengths, never the text).
import { execFile, spawn } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { query as bbQuery, summary as bbSummary } from "../server/blackboard.ts";
import { listRuns } from "../server/runs.ts";
import { turnOf } from "./hooks.ts";
import { ADDR, refsOf } from "./jobs.ts";
import { THEMES, type CelThemeState } from "./rex-theme.ts";

const SESSION = process.env.REXCEL_SESSION || "rexcel";
const POLL_MS = 500;
// A cel whose screen is moving (a frame changed in the last MOVING_MS) is read every FAST_MS instead, as fast as one
// `rex api call` per frame allows (~40 ms each; w.busy skips a tick that would overlap): a tui canvas at ~15 fps. Rex's
// own stream (data.connect, WebSocket /api/data, rex.data.terminal.v1) would do better, but its wire format isn't
// documented and `rex block stream` says "not implemented" (1.0.1).
const FAST_MS = 66;
const MOVING_MS = 2_000;
const SIZE_MS = 2_000; // between size/status checks
const SHEET_CACHE_MS = 800;
const MAX_VT = 900_000;

const rex = (args, timeout = 5000) =>
	new Promise((resolve) =>
		execFile("rex", args, { timeout, maxBuffer: 8 << 20 }, (err, out) => resolve(err ? undefined : out)),
	);
const call = async (method, params = {}, timeout = 5000) => {
	const out = await rex(["api", "call", "-s", SESSION, method, JSON.stringify(params)], timeout);
	try {
		return out && JSON.parse(out);
	} catch {
		return undefined;
	}
};
const SNAPSHOT_LUA = new URL("./sheet-snapshot.lua", import.meta.url).pathname;
const snapshot = async (mode: "full" | "needs") => {
	const out = await rex(["do", "-s", SESSION, SNAPSHOT_LUA, "--args", JSON.stringify({ mode })], 8000);
	if (!out) return undefined;
	try {
		const line = out.trim().split("\n").findLast((l) => l.startsWith("{"));
		return line ? JSON.parse(line) : undefined;
	} catch {
		return undefined;
	}
};
const term = (method, block, args = {}) => call(`com.superlogical.terminal.${method}`, { block_id: block, args });

const BLOCK_ID = /^block:[0-9a-f-]{36}$/;
const JOB_ID = /^(?:\d{8}-\d{6}-[01]*\.[01]*|run-\d{8}-\d{6}-[0-9a-f]{4,12})$/;
const RUN_ID = /^run-\d{8}-\d{6}-[0-9a-f]{4,12}$/;
const REXCEL = new URL("../rexcel", import.meta.url).pathname;

// Short repo or folder name for a job or cel (e.g. "aplang", "Artifacts/Log", "leibnix-nix").
const shortRepo = (job: any, fgCwd?: string): string | undefined => {
	if (job?.data?.rel) return `Artifacts/${String(job.data.rel).replace(/^\/+/, "")}`;
	if (job?.repo) return basename(String(job.repo));
	const raw = String(job?.cwd ?? fgCwd ?? "");
	const wt = raw.match(/\/worktrees\/([^/]+?)-\d{8}-\d{6}-/);
	if (wt) return wt[1];
	const home = raw.replace(/^\/Users\/[^/]+/, "~");
	if (!home || home === "~") return undefined;
	return home.replace(/^~\/(?:Code|Workers)\//, "");
};

// Human-readable title when no brief file exists: the job's name if meaningful, else the formula's opening phrase.
const formulaTitle = (job: any, formula?: string): string | undefined => {
	if (job?.brief) {
		const bt = taskTitle(job.brief);
		if (bt) return bt;
	}
	const named = job?.name && !/^cel-[01.]*$/.test(String(job.name)) ? String(job.name) : undefined;
	const f = String(formula ?? job?.formula ?? "").trim();
	if (!f) return named;
	if (!f.startsWith(">")) {
		const cmd = f.replace(/^cd\s+\S+\s*&&\s*/, "").replace(/\/Users\/[^/\s]+\/\.bun\/bin\//g, "").replace(/\/Users\/[^/\s]+/g, "~").trim();
		return named ? `${named} · ${cmd}`.slice(0, 100) : cmd.slice(0, 100);
	}
	const body = f
		.replace(/^>\s*/, "")
		.replace(/^\/clear\s*\|\s*/i, "")
		.replace(/\s*\(set by [^)]*\)/gi, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!body) return named;
	if (/^Read\s+\/vetdb\/brief\.md/i.test(body) && named) return named;
	if (named) return named;
	const cut = body.match(/^(.{12,96}?)(?:\.\s|$)/)?.[1] ?? body.slice(0, 96);
	return cut.length < body.length ? `${cut.replace(/[,;:\s]+$/, "")}…` : cut;
};

// A window's cels, the leaves of its split tree, with their rects.
const celsOf = (w) => {
	const cels = [];
	for (const layer of w.layers ?? []) {
		const walk = (n) => {
			if (!n) return;
			if (n.block_id) return void cels.push({ block: n.block_id, rect: n.rect, layer: layer.kind });
			walk(n.split?.before);
			walk(n.split?.after);
		};
		walk(layer.layout);
	}
	return cels;
};

// A brief's first line as a title: "# Brief: the Workers window, a fresh pass" -> "the Workers window, a fresh pass";
// "# Task from log: the maestro Sheet (~/Work/rexcel, ...)" -> "the maestro Sheet".
export const taskTitle = (path) => {
	try {
		const first = readFileSync(path, "utf8").split("\n", 1)[0];
		return first.replace(/^#+\s*/, "").replace(/^(?:Task from log|Brief):\s*/i, "").replace(/\s*\([^)]*[~/][^)]*\)\s*$/, "").trim().slice(0, 120) || undefined;
	} catch {
		return undefined;
	}
};

// A menu at the bottom of a blocked cel, as Claude Code draws it ("❯ 1. Yes" / "  2. Yes, and ..." / "  3. No"): the
// choices 1..n in order (description lines between them allowed), which one is highlighted, and the question above.
const OPTION = /^([❯›>]\s*)?(\d)[.)]\s+(.+)$/;
const BORDER = /^[\s│┃]+|[\s│┃]+$/g;
const RULE_LINE = /^[\s─━═\-─]+$/;
const tailLines = (text: unknown, max = 5): string[] => {
	const raw = String(text ?? "")
		.split("\n")
		.map((l) => l.replace(BORDER, "").trimEnd())
		.filter((l) => l.trim() && !RULE_LINE.test(l) && !/^❯\s*$/.test(l.trim()) && !/^\s*⏵⏵/.test(l));
	return raw.slice(-max).map((l) => l.slice(0, 140));
};
const choicesOf = (text) => {
	const lines = String(text ?? "").split("\n").slice(-50).map((l) => l.replace(BORDER, ""));
	let best;
	let cur;
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(OPTION);
		const n = m && Number(m[2]);
		if (n === 1) cur = { start: i, last: i, options: [] };
		if (cur && m && n === cur.options.length + 1) {
			cur.options.push({ n, label: m[3].trim().slice(0, 120), ...(m[1] && { selected: true }) });
			cur.last = i;
			if (cur.options.length >= 2) best = cur;
		} else if (cur && i - cur.last > 4) cur = undefined;
	}
	if (!best) return undefined;
	let question;
	for (let j = best.start - 1; j >= 0 && j > best.start - 6; j--) {
		const l = lines[j].trim();
		if (l && !/^[\u2500-\u257f\s]+$/.test(l)) {
			question = l.slice(0, 200);
			break;
		}
	}
	return { question, options: best.options };
};
// The last DONE: line, with the lines Claude Code hard-wrapped it onto (same indent) joined back.
const lastDone = (text) => {
	const lines = String(text ?? "").split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		const m = lines[i].match(/^([\s⏺●│>]*)(DONE:.*)$/);
		if (!m) continue;
		const indent = " ".repeat(m[1].length);
		let s = m[2].trim();
		for (let j = i + 1; j < lines.length && j < i + 8 && indent && lines[j].startsWith(indent) && lines[j].trim() && !/^\s/.test(lines[j].slice(indent.length)); j++)
			s += ` ${lines[j].trim()}`;
		return s.slice(0, 400);
	}
	return undefined;
};

// Busy though Rex says idle: an agent (a root status record whose app isn't a formula, as engine.lua's idle_with_bg)
// at its prompt with background tasks (its job's last Stop hook, hooks.ts turnOf, as events.ts and the engine's bg_busy
// read them), or with a turn's spinner under its input box ("esc to interrupt" in the status line, engine.lua's
// shows_working). Rex's block status reads idle for both. Returns { background: "2 background tasks" } or
// { spinning: true }, or undefined when the cel is truly idle. Only asked of a cel Rex calls neither working nor blocked.
const busyOf = (shown, job) => {
	const n = turnOf(job?.hooks)?.background;
	if (n > 0) return { background: `${n} background task${n === 1 ? "" : "s"}` };
	const lines = String(shown ?? "").split("\n").map((l) => l.trimEnd());
	let box = -1;
	for (let i = lines.length - 1; i > 0; i--) if (lines[i].startsWith("❯") && /^─/.test(lines[i - 1])) { box = i; break; }
	let below = box + 1;
	while (box >= 0 && below < lines.length && !/^─/.test(lines[below])) below++;
	if (box >= 0 && lines.slice(below + 1).some((l) => l.includes("esc to interrupt"))) return { spinning: true };
	return undefined;
};
const agentIdle = (st) => !!st && st.app !== "formula" && st.state !== "working" && st.state !== "blocked";

// todos: the todo list (each { id, parent }), for summing a todo's parts into its cost; without it, a todo's own jobs only.
export const startSheet = ({ home, stuck = () => undefined, jobs = () => [], todos = () => [], threadTitle = (_id: number): string | undefined => undefined, log = console.log }: any) => {
	// ---- Jobs: each cel's job and earlier runs, from the job records (events.ts keeps them, oldest first) ----
	// A cel's records are those run on its block, and a queued one (no block yet) set at its address. Its job is the
	// latest, unless that one was removed or replaced (then the cel has none); the rest are its earlier runs.
	const jobsOf = (block, label) => {
		const mine = jobs().filter((j) => j.block === block || (!j.block && label && j.addr === label));
		const last = mine.at(-1);
		const job = last && last.closedBy !== "removed" && last.closedBy !== "replaced" ? last : undefined;
		return { job, earlier: mine.filter((j) => j !== job).reverse() };
	};
	// A failed job someone follows up: a later job for the same todo (or the same brief, builder or checker) exists.
	const key = (j) => j.todo ?? String(j.name).replace(/-check$/, "");
	const followed = (job) => jobs().some((x) => x !== job && (x.set ?? 0) > (job.set ?? 0) && key(x) === key(job));
	// A cel's one state. Needs the user: blocked on a question, or failed (its program errored, or its job FAILED or is a
	// #CYCLE) with nobody following it up. A finished run never needs them, and a stuck one is log's to handle.
	// busy: busyOf's answer (background tasks, or a spinner) for an agent Rex calls idle: that's working.
	const stateOf = (st, job, busy) => {
		const s = st?.state;
		const failed = s === "error" || ["FAILED", "#CYCLE"].includes(job?.outcome);
		if (s === "blocked" || (failed && !(job && followed(job)))) return "needs";
		if (s === "working" || busy) return "working";
		return ["waiting", "queued"].includes(job?.outcome) ? "waiting" : "idle";
	};
	const run = (j) => {
		const u = j.usage;
		const tok =
			typeof u?.tokens === "number"
				? u.tokens
				: u
					? (Number(u.in ?? u.input ?? 0) + Number(u.out ?? u.output ?? 0) + Number(u.cacheRead ?? 0) + Number(u.cacheWrite ?? 0)) || undefined
					: undefined;
		const wall = typeof j.wall === "number" ? j.wall : j.end && j.start ? j.end - j.start : undefined;
		return {
			...(j.id && { id: j.id }),
			name: j.name,
			outcome: j.outcome,
			start: j.start ?? j.runs?.at(-1)?.start,
			...(j.end && { end: j.end }),
			...(wall !== undefined && { wall }),
			...(u?.cost !== undefined && { cost: u.cost }),
			...(tok !== undefined && tok > 0 && { tokens: tok }),
			...(j.result && { result: j.result }),
		};
	};
	// A stale record: one that still says "running" while nothing runs it, because its cel is truly idle (its current
	// job: stateOf says idle, so not at a prompt with background shells or monitors, and no spinner) or a later job has
	// taken the cel (an earlier run). Its run ended without events.ts closing the record. It shows
	// as ended and greyed (stale), never as "running" under "Idle". Its end, never recorded, is taken as when the cel's
	// status last changed (since), if that is after its start. The one rule; the window only draws it.
	const STALE = "ended (record not closed)";
	const settled = (r, state, since) => {
		if (r.outcome !== "running" || state !== "idle") return r;
		const end = r.end ?? (since && (!r.start || since > r.start) ? since : undefined);
		return { ...r, outcome: STALE, stale: true, ...(end && { end }) };
	};

	// ---- Formulas: address -> the cel's job, from the macros file ("command", or "> message" to its agent) ----
	const macrosPath = `${home}/macros`;
	let formulaCache = { key: -1, map: new Map() };
	const mtime = (path) => {
		try {
			return statSync(path).mtimeMs;
		} catch {
			return 0;
		}
	};
	const formulas = () => {
		const key = mtime(macrosPath);
		if (key === formulaCache.key) return formulaCache.map;
		const map = new Map();
		try {
			for (const line of readFileSync(macrosPath, "utf8").split("\n")) {
				const m = line.match(/^\s*([01]*\.[01]*)\s*=\s*(.*?)\s*$/);
				if (m && m[2]) map.set(m[1], m[2]);
			}
		} catch {}
		formulaCache = { key, map };
		return map;
	};

	const rootStatus = (r) => {
		const root = Array.isArray(r?.records) ? r.records.find((x) => !x.id) : undefined;
		return root ? { state: root.state, ...(root.kind && { kind: root.kind }), app: root.app, msg: root.msg ?? root.title, at: root.updated_at } : undefined;
	};
	// When each cel's state last changed, as seen here (first sight: the record's own time).
	const since = new Map(); // block -> { state, at }
	const sinceOf = (block, st) => {
		const state = st?.state ?? "";
		const was = since.get(block);
		if (was?.state === state) return was.at;
		const at = was ? Date.now() : Date.parse(st?.at ?? "") || Date.now();
		since.set(block, { state, at });
		return at;
	};

	// The last line worth reading in a cel: not blank, not a rule or a bare prompt, not an agent's footer of hints.
	const CHROME = /^[\s\u2500-\u257f\u2580-\u259f>❯›$%#·•*-]*$|shift\+tab to cycle|esc to interrupt|\? for shortcuts|^Resume this session with:$|^claude --resume |^⎿\s+Tip:|^Last login: /;
	// Claude Code's prompt box: a "❯ ..." line (often its grey suggested prompt) between two ─── rules. Not output.
	const RULE = /^[─-╿]{8,}$/;
	// Claude Code's "✻ Cogitated for 6m 53s · done 7:58 AM" after a turn: the line above it is the answer.
	const TURN_DONE = /^\S\s+\S+ for (?:\d+[hms]\s*)+/;
	const lastLine = (text) => {
		const lines = String(text ?? "").split("\n");
		const near = (i, step) => {
			for (let j = i + step; j >= 0 && j < lines.length; j += step) if (lines[j].trim()) return lines[j].trim();
			return "";
		};
		for (let i = lines.length - 1; i >= 0 && i > lines.length - 80; i--) {
			const l = lines[i].trim();
			if (!l || CHROME.test(l) || /[%$#❯>]$/.test(l) || TURN_DONE.test(l)) continue;
			if (/^[❯>]/.test(l) && RULE.test(near(i, -1)) && RULE.test(near(i, 1))) continue;
			// An agent's prose is hard-wrapped at an indent ("  DONE: ... /  Scan.app."): read its paragraph from the start.
			let s = l;
			const indent = lines[i].match(/^ {2,}(?=\S)/)?.[0];
			for (let j = i - 1; indent && j >= 0 && j > i - 6 && !/^[-*•\d]/.test(s); j--) {
				const up = lines[j];
				if (!up.startsWith(indent) || /^\s/.test(up.slice(indent.length)) || !up.trim()) break;
				s = `${up.trim()} ${s}`;
			}
			// A command at a shell prompt reads as "$ command" (prompt.zsh's "cel(x) user@host dir % ").
			return s
				.replace(/^(?:cel\([01.]*\) )?\S+@\S+ .*? [%$#] /, "$ ")
				.replace(/^[\u2500-\u257f│┃╭╰]+\s*|\s*[\u2500-\u257f│┃╮╯]+$/g, "").slice(0, 200);
		}
		return undefined;
	};

	// ---- Needs you: single in-server Lua snapshot (1 RPC instead of 20+ spawns), cheap enough for the menu bar ----
	let needsCache = { at: 0, value: undefined };
	const needs = async () => {
		if (needsCache.value && Date.now() - needsCache.at < 2000) return needsCache.value;
		const snap = await snapshot("needs");
		const view = snap?.view;
		const wins = Array.isArray(view?.windows) ? view.windows : [];
		const w = wins.find((x) => x.window_id === view.active_window_id) ?? wins[0];
		if (!w) return needsCache.value;
		const value = { needs: 0, blocked: 0, working: 0 };
		for (const { block } of celsOf(w)) {
			const b = snap.blocks?.[block];
			const rawSt = rootStatus(b?.status);
			const fg = rawSt?.state === "working" && rawSt?.app === "formula" ? b?.proc?.foreground : undefined;
			const st = fg && String(fg.argv0 ?? "").startsWith("-") ? { ...rawSt, state: "idle" } : rawSt;
			const { job } = jobsOf(block);
			const busy = agentIdle(st) ? busyOf(b?.text, job) : undefined;
			const state = stateOf(st, job, busy);
			if (state === "needs") value.needs++;
			else if (state === "working") value.working++;
			if (st?.state === "blocked") value.blocked++;
		}
		needsCache = { at: Date.now(), value };
		return value;
	};

	// ---- The sheet: single in-server Lua RPC (1 spawn instead of 40+), with live ports, block flavor & Rex fleet ----
	let sheetCache = { at: 0, value: undefined, pending: undefined };
	const readSheet = async () => {
		const snap = await snapshot("full");
		const view = snap?.view;
		if (!view) return undefined;
		const list = snap?.list;
		const blocks = new Map(); // id -> { label, placement, window, creator, flavor, hostId }
		for (const b of Array.isArray(list?.blocks) ? list.blocks : []) {
			blocks.set(b.block_id, { label: b.label ?? "", placement: b.placement, window: b.window_id, creator: b.creator_name, flavor: b.flavor, hostId: b.host_id });
		}
		const layerByBlock = new Map<string, string>();
		const windows = (Array.isArray(view.windows) ? view.windows : []).map((w) => {
			for (const b of Array.isArray(w.blocks) ? w.blocks : []) if (!blocks.has(b.block_id)) blocks.set(b.block_id, { label: b.label ?? "", placement: "placed", window: w.window_id });
			const cels = celsOf(w);
			for (const c of cels) layerByBlock.set(c.block, c.layer);
			return { id: w.window_id, label: w.label ?? "", active: w.window_id === view.active_window_id, cels };
		});
		const fx = formulas();
		const todoMap = new Map(todos().map((t: any) => [t.id, t]));
		const info = {};
		const tunnels: any[] = [];
		const viewers: any[] = [];
		for (const [id, b] of blocks) {
			if (b.creator === "com.superlogical.tunnel") {
				const ti = snap.tunnels?.[id];
				if (ti) tunnels.push({ id, label: b.label, placement: b.placement, ...ti });
				continue;
			}
			if (b.creator === "com.superlogical.viewer") {
				viewers.push({ id, label: b.label || "file", flavor: b.flavor, placement: b.placement, ...(layerByBlock.get(id) && { layer: layerByBlock.get(id) }) });
				continue;
			}
			if (b.creator && b.creator !== "com.superlogical.terminal") continue;
			const data = snap.blocks?.[id] ?? {};
			const size = data.size;
			const status = data.status;
			const content: string | undefined = data.text;
			const fg = data.proc?.foreground;
			const le = data.proc?.last_exit;
			const lastExit =
				le && typeof le.exit_code === "number"
					? { exitCode: le.exit_code, ...(typeof le.error === "string" && le.error ? { error: le.error } : {}) }
					: undefined;
			const ports: number[] = Array.isArray(data.ports) ? [...new Set<number>(data.ports.map((p: any) => Number(p?.port)).filter((n: number) => Number.isInteger(n) && n > 0))].sort((a, z) => a - z) : [];
			const resume = data.resume && typeof data.resume === "object" ? data.resume : undefined;
			const layer = layerByBlock.get(id);
			const rawSt = rootStatus(status);
			// A shell formula whose foreground is back at an interactive login shell (-zsh) is idle, not working.
			const bareLogin = !!fg && String(fg.argv0 ?? "").startsWith("-");
			const st = rawSt?.state === "working" && rawSt?.app === "formula" && bareLogin ? { ...rawSt, state: "idle" } : rawSt;
			const line = lastLine(content);
			const tail = tailLines(content, 5);
			const { job, earlier } = jobsOf(id, b.label);
			const goalTodo: any = job?.todo ? todoMap.get(job.todo) : undefined;
			const busy = agentIdle(st) ? busyOf(content, job) : undefined;
			const formula = fx.get(b.label);
			const title = formulaTitle(job, formula);
			const repo = shortRepo(job, fg?.cwd);
			const fromId = job?.from ? String(job.from) : undefined;
			const fromTitle = fromId ? threadTitle(Number(fromId)) : undefined;
			const choices = st?.state === "blocked" ? choicesOf(content) : undefined;
			const done = st?.state === "done" ? lastDone(content) : undefined;
			const stk = job ? stuck(id) : undefined;
			const state = stateOf(st, job, busy);
			const at = sinceOf(id, st);
			info[id] = {
				label: b.label,
				placement: b.placement,
				...(layer && { layer }),
				...(b.hostId && { hostId: b.hostId }),
				...(b.flavor && { flavor: b.flavor }),
				...(ports.length && { ports }),
				...(resume && { resume }),
				...(lastExit && { lastExit }),
				cols: size?.columns,
				rows: size?.rows,
				status: st,
				since: at,
				...(fg && { program: String(fg.argv0 ?? fg.name ?? "").replace(/^-/, "").split("/").pop(), cwd: fg.cwd }),
				...(repo && { repo }),
				...(line && { line }),
				...(tail.length && { tail }),
				...(goalTodo && { goal: { id: goalTodo.id, text: String(goalTodo.text ?? "").slice(0, 120), priority: !!goalTodo.priority } }),
				state,
				...(busy?.background && { background: busy.background }),
				...(job && {
					worker: job.name,
					job: {
						...settled(run(job), state, at),
						...(title && { title }),
						...(job.set && { set: job.set }),
						...(job.todo && { todo: job.todo }),
						...(job.checks && { check: true }),
						...(job.waitingOn && { waitingOn: job.waitingOn }),
						...(job.model && { model: job.model }),
						...(job.modelWanted && { modelWanted: job.modelWanted }),
						...(job.contained && { contained: true }),
						...(job.landed?.commit && { landed: String(job.landed.commit).slice(0, 7) }),
						...(job.outcome === "DONE" && !job.landed && (job.contained || job.worktree) && job.kind !== "shell" && { canLand: true }),
						...(fromId && { from: { id: fromId, ...(fromTitle && { title: fromTitle }) } }),
					},
				}),
				...(formula && { formula, reads: refsOf(formula), ...(!job && title && { title }) }),
				...(earlier.length && { runs: earlier.slice(0, 8).map((r) => settled(run(r), "idle")) }),
				...(choices && { choices }),
				...(done && { done }),
				...(stk && { stuck: stk }),
			};
		}
		const hosts = Array.isArray(snap.hosts) ? snap.hosts.map((h: any) => ({ id: h.id, label: h.label, endpoint: h.endpoints?.[0] ?? "" })) : [];
		let structuredRuns: any[] = [];
		let bus: any = undefined;
		try {
			structuredRuns = listRuns(home, { kind: "run", limit: 12 }).map((r: any) => ({
				...r,
				record: undefined,
				name: r.record?.name ?? r.id,
				repo: shortRepo(r.record),
				progress: r.record?.progress,
				from: r.thread ? { id: String(r.thread), title: threadTitle(Number(r.thread)) } : undefined,
				canLand: r.status === "DONE" && !r.record?.landed && !!(r.record?.contained || r.record?.worktree) && r.record?.kind !== "shell",
				landed: r.record?.landed?.commit ? String(r.record.landed.commit).slice(0, 7) : undefined,
				model: r.record?.model,
			}));
			bus = bbSummary(home);
		} catch {}
		return { revision: view.revision, windows, blocks: info, hosts, ...(tunnels.length && { tunnels }), ...(viewers.length && { viewers }), todos: todoCosts(), structuredRuns, bus, at: Date.now() };
	};
	// Each todo's cost, for By todo's ! at $100+ (UI.md §Rules 7 v16: containers sum what they hold): usage.cost over every
	// job record (current and earlier runs) whose todo is that todo or a part below it, parents followed up the todo list,
	// each job counted once. Todos with no costed job are left out. The window uses /api/cost/items instead once it exists.
	const todoCosts = () => {
		const parent = new Map(todos().map((t) => [t.id, t.parent]));
		const out = {};
		for (const j of jobs()) {
			if (!j.todo || !(j.usage?.cost > 0)) continue;
			for (let t = j.todo, seen = new Set(); t && !seen.has(t); t = parent.get(t)) {
				seen.add(t);
				out[t] = (out[t] ?? 0) + j.usage.cost;
			}
		}
		return out;
	};
	const sheet = async () => {
		if (sheetCache.value && Date.now() - sheetCache.at < SHEET_CACHE_MS) return sheetCache.value;
		sheetCache.pending ??= readSheet().finally(() => (sheetCache.pending = undefined));
		const value = await sheetCache.pending;
		if (value) sheetCache = { at: Date.now(), value };
		return value ?? sheetCache.value;
	};

	// Blocks that may be typed into: placed in a window of the session, or detached by rexcel with its job open; never the log; macro only by name.
	const writable = async (block, allowMacro) => {
		if (!BLOCK_ID.test(block)) return { error: "bad block id" };
		sheetCache.at = 0; // a fresh look before any write
		const s = await sheet();
		const b = s?.blocks[block];
		const placed = b && s.windows.some((w) => w.cels.some((c) => c.block === block));
		if (!placed) return jobs().some((j) => j.block === block && !j.closed) ? { label: "detached" } : { error: "not a cel of the rexcel sheet" }; // rexcel detach keeps its job open
		if (b.label === "log") return { error: "not the log block" };
		if (b.label === "macro" && !allowMacro) return { error: "the macro bar needs allowMacro" };
		return { label: b.label };
	};
	const record = (block, label, what) => {
		const line = `${new Date().toISOString()}\t${block}\t${label}\t${JSON.stringify(String(what).slice(0, 80))}\n`;
		try {
			appendFileSync(`${home}/control.log`, line);
		} catch (e) {
			log("sheet: control.log", e);
		}
	};

	// ---- Keys, as block.event key presses (the terminal encodes them for its current modes) ----
	const k = (key, { mods = "", text = "", cp = 0 } = {}) => ({
		key,
		mods,
		consumed_mods: "",
		text,
		unshifted_codepoint: cp,
		composing: false,
		action: "press",
	});
	const KEYS = {
		esc: k("escape"),
		tab: k("tab", { cp: 9 }),
		shift_tab: k("tab", { mods: "shift", cp: 9 }),
		up: k("arrow_up"),
		down: k("arrow_down"),
		left: k("arrow_left"),
		right: k("arrow_right"),
		enter: k("enter", { cp: 13 }),
		backspace: k("backspace", { cp: 8 }),
		ctrl_c: k("key_c", { mods: "ctrl", cp: 99 }),
		y: k("key_y", { text: "y", cp: 121 }),
		n: k("key_n", { text: "n", cp: 110 }),
	};
	const press = (block, name) => call("block.event", { block_id: block, event: { type: "key", payload: KEYS[name] } });

	// ---- Streams: one poller per watched block, shared by its viewers ----
	const watchers = new Map(); // block -> { clients: Set(res), timer, vt, size, status, n, busy }
	const sendTo = (res, msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`);
	const broadcast = (w, msg) => {
		for (const res of w.clients) sendTo(res, { block: w.block, ...msg });
	};
	const poll = async (block, w) => {
		if (w.busy) return;
		w.busy = true;
		try {
			if (Date.now() - (w.sizedAt ?? 0) >= SIZE_MS || !w.size) {
				w.sizedAt = Date.now();
				const [size, status] = await Promise.all([term("size", block), call("com.superlogical.terminal.program_status", { block_id: block })]);
				if (!size) {
					// Gone (closed) or Rex unreachable: say so after a few misses.
					if (++w.misses === 3) broadcast(w, { type: "gone" });
					return;
				}
				w.misses = 0;
				const next = { cols: size.columns, rows: size.rows };
				if (next.cols !== w.size?.cols || next.rows !== w.size?.rows) {
					w.size = next;
					w.vt = undefined; // repaint at the new size
				}
				const st = rootStatus(status);
				if (JSON.stringify(st) !== JSON.stringify(w.status)) broadcast(w, { type: "status", status: (w.status = st) });
			}
			const r = await term("format", block, { format: "vt", extra_cursor: true, extra_modes: true, max_bytes: MAX_VT });
			if (!r || typeof r.content !== "string") return;
			if (r.content !== w.vt) {
				w.vt = r.content;
				w.movedAt = Date.now();
				broadcast(w, { type: "frame", ...w.size, vt: r.content, truncated: !!r.id });
			}
		} finally {
			w.busy = false;
		}
	};
	const subscribe = (block, res) => {
		let w = watchers.get(block);
		if (!w) {
			w = { block, clients: new Set(), n: 0, misses: 0 };
			watchers.set(block, w);
			stream(block, w);
		}
		w.clients.add(res);
		// Instant paint for a later viewer; the first one gets it from the first poll.
		if (w.vt !== undefined) {
			if (w.status) sendTo(res, { block, type: "status", status: w.status });
			sendTo(res, { block, type: "frame", ...w.size, vt: w.vt });
		} else poll(block, w).catch(() => {});
		return () => {
			w.clients.delete(res);
			if (!w.clients.size) {
				clearInterval(w.timer);
				w.proc?.kill();
				watchers.delete(block);
			}
		};
	};
	// The cel's frames from workers/frames.lua, one `rex do` for as long as anyone watches (~30 fps, read in-process);
	// if it can't run or dies, polling as before (fast while it moves, else every POLL_MS).
	const pollEvery = (block, w) => {
		if (w.timer) return;
		w.timer = setInterval(() => {
			if (Date.now() - (w.movedAt ?? 0) > MOVING_MS && Date.now() - (w.polledAt ?? 0) < POLL_MS) return;
			w.polledAt = Date.now();
			poll(block, w).catch((e) => log("sheet: poll", e));
		}, FAST_MS);
	};
	const stream = (block, w) => {
		let p;
		try {
			p = spawn("rex", ["do", "-s", SESSION, new URL("./frames.lua", import.meta.url).pathname, "--args", JSON.stringify({ block })], { stdio: ["ignore", "pipe", "ignore"] });
		} catch {
			return pollEvery(block, w);
		}
		w.proc = p;
		let buf = "";
		p.stdout.setEncoding("utf8");
		p.stdout.on("data", (d) => {
			buf += d;
			let i;
			while ((i = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, i);
				buf = buf.slice(i + 1);
				if (!line.startsWith("{")) continue;
				let m;
				try {
					m = JSON.parse(line);
				} catch {
					continue;
				}
				if (m.type === "frame") {
					w.size = { cols: m.cols, rows: m.rows };
					w.vt = m.vt;
					w.movedAt = Date.now();
					broadcast(w, { type: "frame", ...w.size, vt: m.vt, truncated: !!m.truncated });
				} else if (m.type === "status") {
					const st = m.status && Object.keys(m.status).length ? m.status : undefined;
					if (JSON.stringify(st) !== JSON.stringify(w.status)) broadcast(w, { type: "status", status: (w.status = st) });
				} else if (m.type === "gone") broadcast(w, { type: "gone" });
			}
		});
		p.on("exit", () => {
			if (w.proc === p) w.proc = undefined;
			if (watchers.get(block) === w && w.clients.size) pollEvery(block, w);
		});
	};

	const readBody = (req) =>
		new Promise((resolve) => {
			let s = "";
			req.on("data", (d) => (s += d));
			req.on("end", () => {
				try {
					resolve(JSON.parse(s || "{}"));
				} catch {
					resolve({});
				}
			});
		});

	const runRexcel = (args: string[], timeout = 45_000) =>
		new Promise<{ ok: boolean; out: string }>((resolve) => {
			const env = { ...process.env, REXCEL_HOME: home, LOG_HOME: home, REX_SESSION: SESSION, PATH: `${process.env.HOME ?? ""}/.bun/bin:/opt/homebrew/bin:${process.env.PATH ?? ""}` };
			execFile(REXCEL, args, { env, timeout, maxBuffer: 4 << 20 }, (err, out, errOut) => {
				const text = `${out ?? ""}${errOut ? `\n${errOut}` : ""}`.trim();
				const clean = text.split("\n").filter((l) => !/ExperimentalWarning|trace-warnings/.test(l)).join("\n").trim();
				resolve({ ok: !err, out: clean || (err ? err.message : "") });
			});
		});

	// Answers true when it handled the request.
	const handle = async (req, res, url, { json }) => {
		if (url.pathname === "/api/blackboard") {
			const limit = Number(url.searchParams.get("limit") ?? 60);
			const topic = url.searchParams.get("topic") ?? undefined;
			const status = (url.searchParams.get("status") ?? undefined) as any;
			const rows = bbQuery({ limit, topic, status }, home).map((r) => ({
				...r,
				fromTitle: r.fromThread ? threadTitle(r.fromThread) : undefined,
				toTitle: r.toThread ? threadTitle(r.toThread) : undefined,
			}));
			json(req, res, { rows, summary: bbSummary(home), at: Date.now() });
			return true;
		}
		if (url.pathname === "/api/runs") {
			const limit = Number(url.searchParams.get("limit") ?? 50);
			const kind = url.searchParams.get("kind") ?? undefined;
			const status = url.searchParams.get("status") ?? undefined;
			json(req, res, { runs: listRuns(home, { limit, kind, status }), at: Date.now() });
			return true;
		}
		const runLog = url.pathname.match(/^\/api\/runs\/([^/]+)\/log$/);
		if (runLog && RUN_ID.test(runLog[1])) {
			try {
				const text = readFileSync(join(home, "runs", `${runLog[1]}.log`), "utf8");
				json(req, res, { id: runLog[1], log: text.slice(-64_000) });
			} catch {
				res.writeHead(404).end();
			}
			return true;
		}
		if (url.pathname === "/api/sheet") {
			const s = await sheet();
			if (!s) return res.writeHead(503).end(), true;
			json(req, res, s);
			return true;
		}
		if (url.pathname === "/api/sheet/needs") {
			const n = await needs();
			if (!n) return res.writeHead(503).end(), true;
			json(req, res, n);
			return true;
		}
		if (url.pathname === "/api/sheet/set" && req.method === "POST") {
			const b: any = await readBody(req);
			const formula = typeof b.formula === "string" ? b.formula.trim() : "";
			if (!formula) return json(req, res, { error: "formula is empty" }), true;
			const addr = typeof b.addr === "string" && b.addr.trim() ? b.addr.trim() : "";
			if (addr && !ADDR.test(addr)) return json(req, res, { error: "invalid cel address" }), true;
			let targetArgs: string[];
			if (addr) {
				targetArgs = [addr];
			} else {
				const s = await sheet();
				const w = s?.windows?.find((x: any) => x.active) ?? s?.windows?.[0];
				const anchor = w?.cels?.map((c: any) => s?.blocks?.[c.block]?.label).find((l: any) => typeof l === "string" && ADDR.test(l));
				targetArgs = anchor ? ["--beside", anchor] : [".0"];
			}
			const args = ["set", ...targetArgs, formula, "--from", "1"];
			if (typeof b.cwd === "string" && b.cwd.trim()) args.push("--cwd", b.cwd.trim());
			if (typeof b.model === "string" && /^(haiku|sonnet|opus)$/.test(b.model)) args.push("--model", b.model);
			if (b.uncontained) args.push("--uncontained");
			if (b.replace) args.push("--replace");
			if (b.detach) args.push("--detach");
			record(addr || "new", addr || "new", `set(${formula.length})`);
			const r = await runRexcel(args, 60_000);
			sheetCache.at = 0;
			if (!r.ok) return json(req, res, { error: r.out || "rexcel set failed" }), true;
			return json(req, res, { ok: true, out: r.out }), true;
		}
		if (url.pathname === "/api/sheet/rm" && req.method === "POST") {
			const b = await readBody(req);
			const addr = typeof b.addr === "string" ? b.addr.trim() : "";
			if (!ADDR.test(addr)) return json(req, res, { error: "invalid cel address" }), true;
			record(addr, addr, "rm");
			const r = await runRexcel(["rm", addr], 30_000);
			sheetCache.at = 0;
			if (!r.ok) return json(req, res, { error: r.out || "rexcel rm failed" }), true;
			return json(req, res, { ok: true }), true;
		}
		if (url.pathname === "/api/sheet/land" && req.method === "POST") {
			const b = await readBody(req);
			const id = typeof b.job === "string" ? b.job.trim() : "";
			if (!JOB_ID.test(id)) return json(req, res, { error: "invalid job id" }), true;
			record(id, id, "land");
			const r = await runRexcel(["land", id], 120_000);
			sheetCache.at = 0;
			if (!r.ok) return json(req, res, { error: r.out || "rexcel land failed" }), true;
			return json(req, res, { ok: true, out: r.out }), true;
		}
		if (url.pathname === "/api/sheet/detach" && req.method === "POST") {
			const b: any = await readBody(req);
			const block = typeof b.block === "string" ? b.block.trim() : "";
			if (!BLOCK_ID.test(block)) return json(req, res, { error: "invalid block id" }), true;
			record(block, block, "detach");
			const r = await call("session.detach_block", { block_id: block });
			sheetCache.at = 0;
			if (!r) return json(req, res, { error: "Rex refused to detach block" }), true;
			return json(req, res, { ok: true }), true;
		}
		if (url.pathname === "/api/sheet/float" && req.method === "POST") {
			const b: any = await readBody(req);
			const block = typeof b.block === "string" ? b.block.trim() : "";
			if (!BLOCK_ID.test(block)) return json(req, res, { error: "invalid block id" }), true;
			const bounds = Array.isArray(b.bounds) && b.bounds.length === 4 ? b.bounds.map(Number) : [0.15, 0.1, 0.7, 0.75];
			record(block, block, "float");
			const r = await call("session.float_block", { block_id: block, bounds });
			sheetCache.at = 0;
			if (!r) return json(req, res, { error: "Rex refused to float block" }), true;
			return json(req, res, { ok: true }), true;
		}
		if (url.pathname === "/api/sheet/attach" && req.method === "POST") {
			const b: any = await readBody(req);
			const block = typeof b.block === "string" ? b.block.trim() : "";
			if (!BLOCK_ID.test(block)) return json(req, res, { error: "invalid block id" }), true;
			const s: any = await sheet();
			const w = s?.windows?.find((x: any) => x.active) ?? s?.windows?.[0];
			const beside = typeof b.beside === "string" && BLOCK_ID.test(b.beside) ? b.beside : undefined;
			const anchor =
				beside ??
				w?.cels?.find((c: any) => c.block !== block && c.layer === "tiled" && s?.blocks?.[c.block]?.label !== "macro")?.block ??
				w?.cels?.find((c: any) => c.block !== block)?.block;
			if (!anchor) return json(req, res, { error: "no anchor cel to attach beside" }), true;
			record(block, block, "attach");
			const r = await call("session.move_block", { block_id: block, anchor_block_id: anchor, direction: "horizontal", side: "after" });
			sheetCache.at = 0;
			if (!r) return json(req, res, { error: "Rex refused to attach block" }), true;
			return json(req, res, { ok: true }), true;
		}
		if (url.pathname === "/api/sheet/theme" && req.method === "POST") {
			const b: any = await readBody(req);
			const block = typeof b.block === "string" ? b.block.trim() : "";
			const st = String(b.state ?? "idle") as CelThemeState;
			if (!BLOCK_ID.test(block) || !(st in THEMES)) return json(req, res, { error: "invalid block or theme state" }), true;
			const r = await term("set_theme", block, THEMES[st]);
			if (!r) return json(req, res, { error: "Rex refused set_theme" }), true;
			return json(req, res, { ok: true }), true;
		}
		if (url.pathname === "/api/sheet/open" && req.method === "POST") {
			const b: any = await readBody(req);
			const rawPaths: string[] = Array.isArray(b.paths)
				? b.paths.map((p: any) => String(p ?? "").trim()).filter(Boolean)
				: typeof b.path === "string" && b.path.trim()
					? [b.path.trim()]
					: [];
			if (!rawPaths.length) return json(req, res, { error: "path is empty" }), true;
			if (rawPaths.length > 4096) return json(req, res, { error: "too many items (max 4096)" }), true;
			const items: { kind: "file" | "directory"; path: string; name: string; size?: number }[] = [];
			for (const raw of rawPaths) {
				const expanded = raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
				try {
					const abs = realpathSync(expanded);
					const st = statSync(abs);
					items.push({
						kind: st.isDirectory() ? "directory" : "file",
						path: abs,
						name: basename(abs),
						...(st.isFile() ? { size: st.size } : {}),
					});
				} catch {
					return json(req, res, { error: `not found: ${raw}` }), true;
				}
			}
			const idx = Number.isInteger(b.index) && b.index >= 0 && b.index < items.length ? b.index : 0;
			let opener: string | undefined;
			if (typeof b.opener === "string" && b.opener.trim()) {
				const ref = b.opener.trim();
				if (BLOCK_ID.test(ref)) opener = ref;
				else if (ADDR.test(ref)) {
					const s: any = await sheet();
					opener = Object.entries(s?.blocks ?? {}).find(([, info]: [string, any]) => info?.label === ref)?.[0];
				}
				if (!opener) return json(req, res, { error: `opener not found: ${ref}` }), true;
			}
			const direction = b.direction === "horizontal" || b.direction === "vertical" ? b.direction : undefined;
			const withFlavor = typeof b.with === "string" && b.with.trim() ? b.with.trim() : undefined;
			const params: Record<string, any> = {
				items,
				...(idx > 0 && { index: idx }),
				...(opener && { opener }),
				...(direction && { direction }),
				...(withFlavor && { with: withFlavor }),
			};
			record("open", "open", `open(${items.length})`);
			const r = await call("session.open_items", params, 15_000);
			if (!r?.block_id) return json(req, res, { error: "Rex could not open items" }), true;
			const firstName = items[idx]?.name ?? "file";
			const label = typeof b.label === "string" && b.label.trim() ? b.label.trim() : items.length > 1 ? `${firstName} (+${items.length - 1})` : firstName;
			await call("session.set_block_label", { block_id: r.block_id, label });
			const shouldFloat = b.float === true || (b.float !== false && !b.tiled && !opener);
			let floated = false;
			if (shouldFloat) {
				const bounds = Array.isArray(b.bounds) && b.bounds.length === 4 ? b.bounds.map(Number) : [0.12, 0.08, 0.76, 0.84];
				floated = !!(await call("session.float_block", { block_id: r.block_id, bounds }));
			}
			await call("session.focus_block", { block_id: r.block_id });
			sheetCache.at = 0;
			return json(req, res, { ok: true, block_id: r.block_id, flavor: r.flavor, mime: r.mime, label, floated }), true;
		}
		if (url.pathname === "/api/sheet/close" && req.method === "POST") {
			const b: any = await readBody(req);
			const block = typeof b.block === "string" ? b.block.trim() : "";
			if (!BLOCK_ID.test(block)) return json(req, res, { error: "invalid block id" }), true;
			const s: any = await sheet();
			if (!s?.viewers?.some((v: any) => v.id === block)) return json(req, res, { error: "block is not an open viewer" }), true;
			record(block, block, "close");
			const r = await call("block.close", { block_id: block });
			sheetCache.at = 0;
			if (!r) return json(req, res, { error: "Rex refused to close block" }), true;
			return json(req, res, { ok: true }), true;
		}
		if (url.pathname === "/api/cel/stream") {
			const blocks = [...new Set((url.searchParams.get("block") ?? "").split(","))].slice(0, 24);
			if (!blocks.length || !blocks.every((b) => BLOCK_ID.test(b))) return res.writeHead(400).end(), true;
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no" });
			res.write(": hi\n\n");
			const offs = blocks.map((b) => subscribe(b, res));
			const beat = setInterval(() => res.write(": beat\n\n"), 15_000);
			req.on("close", () => {
				clearInterval(beat);
				for (const off of offs) off();
			});
			return true;
		}
		const read = url.pathname.match(/^\/api\/cel\/(block:[0-9a-f-]{36})\/read$/);
		if (read) {
			const r = await term("format", read[1], { format: "html", unwrap: true, trim: true, max_bytes: MAX_VT });
			if (!r || typeof r.content !== "string") return res.writeHead(404).end(), true;
			json(req, res, { html: r.content, truncated: !!r.id });
			return true;
		}
		// POST /api/cel/:block/size {cols, rows}: that terminal size for a canvas sized to its panel (resize.lua claims the
		// block, then resizes). Meant for a detached block (rexcel detach); a cel tiled in the Mac's sheet is sized back by
		// the app. Answers {applied, cols, rows}: the size after.
		const sz = url.pathname.match(/^\/api\/cel\/(block:[0-9a-f-]{36})\/size$/);
		if (sz && req.method === "POST") {
			const block = sz[1];
			const b = await readBody(req);
			const cols = Math.trunc(Number(b.cols)), rows = Math.trunc(Number(b.rows));
			if (!(cols >= 10 && cols <= 500 && rows >= 4 && rows <= 300)) return json(req, res, { error: "cols 10-500, rows 4-300" }), true;
			const ok = await writable(block, false);
			if (ok.error) return json(req, res, { error: ok.error }), true;
			const out = await rex(["do", "-s", SESSION, new URL("./resize.lua", import.meta.url).pathname, "--args", JSON.stringify({ block, cols, rows })]);
			let now = {};
			try {
				now = JSON.parse(String(out ?? "").split("\n").filter((l) => l.startsWith("{")).at(-1) ?? "{}");
			} catch {}
			return json(req, res, { applied: now.cols === cols && now.rows === rows, cols: now.cols, rows: now.rows }), true;
		}
		const m = url.pathname.match(/^\/api\/cel\/(block:[0-9a-f-]{36})\/(write|key)$/);
		if (m && req.method === "POST") {
			const [, block, action] = m;
			const b = await readBody(req);
			const ok = await writable(block, b.allowMacro === true);
			if (ok.error) return json(req, res, { error: ok.error }), true;
			if (action === "write") {
				const text = typeof b.text === "string" ? b.text : "";
				if (!text && !b.enter) return res.writeHead(204).end(), true;
				record(block, ok.label, `text(${[...text].length})${b.enter ? "⏎" : ""}`); // length only: a token typed here must not land on disk
				if (b.enter) {
					// Atomic paste + Enter in one terminal.input call (works with or without bracketed paste).
					const parts = text ? [{ paste: text }, { key: "enter" }] : [{ key: "enter" }];
					if (!(await term("input", block, { parts }))) return json(req, res, { error: "write failed" }), true;
				} else if (text && !(await term("write", block, { data: text }))) {
					return json(req, res, { error: "write failed" }), true;
				}
			} else {
				if (!KEYS[b.key]) return json(req, res, { error: `unknown key ${b.key}` }), true;
				record(block, ok.label, `<${b.key}>`);
				if (!(await press(block, b.key))) return json(req, res, { error: "key failed" }), true;
			}
			for (const w of [watchers.get(block)]) if (w) setTimeout(() => poll(block, w).catch(() => {}), 80);
			json(req, res, { ok: true });
			return true;
		}
		return false;
	};

	return { handle, sheet, keys: Object.keys(KEYS) };
};
