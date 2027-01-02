// Log's daily flow, as code: messages between its organs, model cost, jobs; the diagram; and the
// triggers that wake the Usage thread (the Usage thread) only when something trips. No model calls. Reads log.sqlite and
// $LOG_HOME/jobs read-only; writes only through state.ts (log_state store "flow", key = the day) and the PNG.
// Usage: bun usage/flow.ts [--days N, default 30] [--json] [--svg [file]] [--png [file]]
//                            [--triggers [--dry]]   print the tripped notes (--dry: write nothing)
//                            [--daily]              the 06:00 run: store the 30 days, redraw the PNG, print {notes} as JSON
// log.ts runs --daily once a day (which also runs usage/reactions.ts) and posts each note to the Usage thread (by: "Usage (flow)"), as backup.ts is run.
import { entryFloor, nextDayStart } from "./entry-window.ts";
import { react } from "./reactions.ts";
import { checkMomentsReviewDaily, shocksFromDays } from "./moments-review.ts";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAIN, ORGAN_NAMES, ORGAN_THREADS as ORGAN_SET, dayStartMs, localDay } from "../server/organs.ts";
import { logHome } from "../server/places.ts";
import { set } from "../server/state.ts";

const here = dirname(fileURLToPath(import.meta.url));
const DAY = 86_400_000; // days are the instance's local days (organs.ts TZ)
const ORG = ORGAN_NAMES; // organs.ts: this instance's organ threads, by id
const node = (cid: number) => ORG[cid] ?? "work threads";
const ymd = (t: number) => localDay(t);
const hr = (t: number) => new Date(t).getHours();
const dayStart = (t: number) => dayStartMs(localDay(t));
const fromBy = (by: string | null) => {
	if (!by) return "other";
	if (by.startsWith("log (main")) return "main";
	const m = by.match(/^(?:artifact|room) (\d+)/);
	if (m) return node(+m[1]);
	if (/Rexcel jobs/.test(by)) return "jobs";
	return "clocks"; // Something's wrong, cost alert, shared page feedback: machine-sent
};
const TURN_END = ["stop", "end_turn", "endTurn"];
const median = (xs: readonly number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

// What started a turn: the user (max), another thread or a person's mail (talk), or a machine (jobs, clocks, events).
export type TriggerClass = "max" | "talk" | "machine";
export type Trigger = { cls: TriggerClass; src: string; wake?: boolean };
// read()'s lists (see there).
export type FlowMsg = { t: number; c: number; kind: "user" | "third" | "event"; src: string };
export type FlowTurn = Trigger & { t: number; c: number; cost: number; folded: boolean; worked: boolean };
export type FlowCall = { t: number; c: number; cost: number };
export type FlowJob = { t: number; from: string; cost: number; outcome: string; landed: boolean; brief: string | undefined; id: string | undefined };
export type FlowData = { msgs: FlowMsg[]; turns: FlowTurn[]; calls: FlowCall[]; jobs: FlowJob[] };
// What triggers() reads: read()'s lists, or plain fixtures (a turn's class as any string; wake only on daily-round wakes).
export type TriggerTurn = { t: number; c: number; cost: number; folded: boolean; worked?: boolean; cls: string; src: string; wake?: boolean };
export type TriggerData = { msgs: readonly FlowMsg[]; turns: readonly TriggerTurn[]; calls: readonly FlowCall[]; jobs: readonly FlowJob[] };
// A job record ($LOG_HOME/jobs/<id>.json) as read() reads it, typed at the JSON.parse below.
type JobRecord = {
	id?: string; name?: string; brief?: string; set?: number | string; from?: number | string; outcome?: unknown; cost?: number;
	usage?: { cost?: number }; events?: { kind?: string }[];
};

const triggerOf = (k: string, meta: string | null, mailFrom?: string | null): Trigger =>
	k === "log.user" ? { cls: "max", src: "User" }
	: k === "log.event" ? { cls: "machine", src: "clocks", wake: /^\[event · daily round\]/.test(meta ?? "") }
	: meta === "mail" ? ((s) => ({ cls: "talk", src: s === "clocks" ? "other" : s }))(fromBy(mailFrom ?? null))
	: ((s) => ({ cls: ["jobs", "clocks", "other"].includes(s) ? "machine" : "talk", src: s }))(fromBy(meta));

type FlowRow = { id: number; c: number; k: string; t: number | null; meta: string | null; mailFrom: string | null; byTask: number | null; cost: number | null; stop: string | null; content: string | null; didWork: number | null };

// Everything in [from, to), as plain lists the summaries below cut by window.
export const read = (home: string, from: number, to: number): FlowData => {
	const db = new DatabaseSync(`${home}/log.sqlite`, { readOnly: true, timeout: 5000 });
	const msgs: FlowMsg[] = []; // { t, c, kind: user|third|event, src }
	const turns: FlowTurn[] = []; // { t, c, cost, folded, worked, cls, src }  a turn's cost, kept to where it ended; cls max|talk|machine by its trigger
	const last: Record<number, Trigger | null> = {}, cur: Record<number, Trigger> = {}; // per conversation: the latest trigger entry, and the trigger of the turn under way
	const calls: FlowCall[] = []; // { t, c, cost }          each model call
	const acc: Record<number, number> = {};
	const workedAcc: Record<number, boolean> = {};
	db.exec("BEGIN");
	const startId = entryFloor(db, from - 3 * DAY);
	const prior = db.prepare(
		`SELECT json_extract(record, '$.kind') k,
		        CASE json_extract(record, '$.kind') WHEN 'log.third' THEN json_extract(record, '$.data.by') WHEN 'log.event' THEN json_extract(record, '$.data.text') END meta,
		        CASE json_extract(record, '$.kind') WHEN 'log.third' THEN json_extract(record, '$.data.letters[0].by') END mailFrom
		 FROM entries
		 WHERE conversation_id = ? AND id < ?
		   AND json_extract(record, '$.kind') IN ('log.user', 'log.third', 'log.event')
		   AND NOT (json_extract(record, '$.kind') = 'log.third' AND json_extract(record, '$.data.by') = 'mail' AND json_extract(record, '$.byTaskId') IS NOT NULL)
		 ORDER BY id DESC LIMIT 1`,
	);
	const stmt = db.prepare(
		`SELECT id, conversation_id c, json_extract(record, '$.kind') k,
		        CASE json_extract(record, '$.kind') WHEN 'pi.assistant' THEN json_extract(record, '$.model[0].timestamp') ELSE json_extract(record, '$.data.at') END t,
		        CASE json_extract(record, '$.kind') WHEN 'log.third' THEN json_extract(record, '$.data.by') WHEN 'log.event' THEN json_extract(record, '$.data.text') END meta,
		        CASE json_extract(record, '$.kind') WHEN 'log.third' THEN json_extract(record, '$.data.letters[0].by') END mailFrom,
		        json_extract(record, '$.byTaskId') byTask,
		        CASE json_extract(record, '$.kind') WHEN 'pi.assistant' THEN json_extract(record, '$.model[0].usage.cost.total') END cost,
		        CASE json_extract(record, '$.kind') WHEN 'pi.assistant' THEN json_extract(record, '$.model[0].stopReason') END stop,
		        CASE WHEN json_extract(record, '$.kind') = 'pi.assistant' AND json_extract(record, '$.model[0].stopReason') IN ('stop', 'end_turn', 'endTurn')
		             THEN json_extract(record, '$.model[0].content') END content,
		        CASE WHEN json_extract(record, '$.kind') = 'pi.assistant' THEN
		          EXISTS (SELECT 1 FROM json_each(json_extract(record, '$.model[0].content')) v
		            WHERE json_extract(v.value, '$.type') = 'toolCall' AND (
		              json_extract(v.value, '$.name') IN ('edit', 'write', 'tell')
		              OR (json_extract(v.value, '$.name') = 'artifact' AND json_extract(v.value, '$.arguments.action') IN ('create', 'update', 'delete', 'tell', 'flag', 'room', 'move'))
		              OR (json_extract(v.value, '$.name') = 'todo' AND (json_extract(v.value, '$.arguments.set') IS NOT NULL OR json_extract(v.value, '$.arguments.drop') IS NOT NULL OR json_extract(v.value, '$.arguments.items') IS NOT NULL))
		              OR (json_extract(v.value, '$.name') = 'bash' AND (
		                json_extract(v.value, '$.arguments.command') LIKE '%git commit%'
		                OR json_extract(v.value, '$.arguments.command') LIKE '%gh pr %'
		                OR json_extract(v.value, '$.arguments.command') LIKE '%rexcel run%'
		              ))
		              OR (json_extract(v.value, '$.name') = 'codemode' AND (
		                json_extract(v.value, '$.arguments.code') LIKE '%tools.edit(%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%tools.write(%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%tools.tell(%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%git commit%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%gh pr %'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%rexcel run%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%"tell"%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%"update"%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%"create"%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%tools.memory(%write%'
		                OR json_extract(v.value, '$.arguments.code') LIKE '%tools.todo(%set%'
		              ))
		            ))
		        ELSE 0 END didWork
		 FROM entries
		 WHERE id >= ? AND json_extract(record, '$.kind') IN ('log.user', 'log.third', 'log.event', 'pi.assistant')
		 ORDER BY id`,
	);
	for (const row of stmt.iterate(startId) as Iterable<FlowRow>) {
		const { id, c, k, t, meta, mailFrom, byTask } = row;
		if (k === "log.user" || k === "log.third" || k === "log.event") {
			const isMidTurnMail = k === "log.third" && meta === "mail" && byTask != null;
			if (!isMidTurnMail) last[c] = triggerOf(k, meta, mailFrom);
			if (!(t != null && t >= from && t < to)) continue;
			if (k === "log.user") msgs.push({ t, c, kind: "user", src: "User" });
			else if (k === "log.third") msgs.push({ t, c, kind: "third", src: fromBy(meta === "mail" ? mailFrom : meta) });
			else msgs.push({ t, c, kind: "event", src: /^\[(job|event) · \d\d:\d\d(:\d\d)? · cel|cel\(/.test(meta ?? "") ? "jobs" : "clocks" });
		} else if (k === "pi.assistant") {
			if (!(t != null && t >= from && t < to)) continue;
			const cost = row.cost ?? 0;
			if (cur[c] === undefined) {
				if (!(c in last)) {
					const p = prior.get(c, id) as { k: string; meta: string | null; mailFrom: string | null } | undefined;
					last[c] = p ? triggerOf(p.k, p.meta, p.mailFrom) : null;
				}
				cur[c] = last[c] ?? { cls: "machine", src: "clocks" };
			}
			calls.push({ t, c, cost });
			acc[c] = (acc[c] ?? 0) + cost;
			if (row.didWork) workedAcc[c] = true;
			if (row.stop && TURN_END.includes(row.stop)) {
				const blocks: Array<{ type?: string; text?: string }> = row.content ? JSON.parse(row.content) : [];
				const txt = blocks.filter((x) => x.type === "text").map((x) => x.text ?? "").join("").trim();
				turns.push({ t, c, cost: acc[c], folded: txt === "·" || txt === "", worked: Boolean(workedAcc[c]), ...cur[c] });
				acc[c] = 0;
				workedAcc[c] = false;
				delete cur[c];
			}
		}
	}
	db.close();
	const jobs: FlowJob[] = [];
	for (const f of readdirSync(`${home}/jobs`)) {
		if (!f.endsWith(".json")) continue;
		let j: JobRecord;
		try { j = JSON.parse(readFileSync(`${home}/jobs/${f}`, "utf8")); } catch { continue; }
		const t = Number(j.set); // as +j.set
		if (!(t >= from && t < to)) continue;
		jobs.push({ t, from: j.from ? node(+j.from) : "unknown", cost: j.usage?.cost ?? j.cost ?? 0, outcome: String(j.outcome ?? "?").split(/[ :]/)[0], landed: (j.events ?? []).some((e) => e.kind === "landed"), brief: j.name ?? j.brief ?? j.id, id: j.id });
	}
	return { msgs, turns, calls, jobs };
};

// The reading over [from, to): the edges, perNode, daily counts and the hours the diagram draws.
// A node's counts (perNode) and a day's (daily), over the window.
type NodeStats = { inn: number; visible: number; quiet: number; cost: number; user: number; third: number; events: number };
type DayStats = {
	user: number; third: number; events: number; visible: number; quiet: number; jobs: number; cost: number; foldedCost: number;
	byTrigger: Record<TriggerClass, { cost: number; turns: number }>; talkFolded: number; talkShown: number;
};
export const summarize = (data: FlowData, from: number, to: number, days: number) => {
	const edges = new Map<string, number>();
	const add = (a: string, b: string) => { if (a !== b) edges.set(`${a}>${b}`, (edges.get(`${a}>${b}`) ?? 0) + 1); };
	const hourUser = new Array(24).fill(0), hourAll = new Array(24).fill(0);
	const perNode: Record<string, NodeStats> = {}, daily: Record<string, DayStats> = {};
	const P = (n: string) => (perNode[n] ??= { inn: 0, visible: 0, quiet: 0, cost: 0, user: 0, third: 0, events: 0 });
	const D = (t: number) => (daily[ymd(t)] ??= { user: 0, third: 0, events: 0, visible: 0, quiet: 0, jobs: 0, cost: 0, foldedCost: 0, byTrigger: { max: { cost: 0, turns: 0 }, talk: { cost: 0, turns: 0 }, machine: { cost: 0, turns: 0 } }, talkFolded: 0, talkShown: 0 });
	const inn = (t: number) => t >= from && t < to;
	for (const m of data.msgs.filter((m) => inn(m.t))) {
		const n = node(m.c);
		add(m.src, n);
		const key = ({ user: "user", third: "third", event: "events" } as const)[m.kind];
		P(n)[key]++;
		D(m.t)[key]++;
		if (m.kind === "user") hourUser[hr(m.t)]++;
		hourAll[hr(m.t)]++;
	}
	for (const x of data.calls.filter((x) => inn(x.t))) { P(node(x.c)).cost += x.cost; D(x.t).cost += x.cost; }
	const quietCost: Record<string, number> = {}, visibleCost: Record<string, number> = {};
	for (const x of data.turns.filter((x) => inn(x.t))) {
		const n = node(x.c);
		const dd = D(x.t), bt = dd.byTrigger[x.cls];
		bt.cost += x.cost; bt.turns++;
		if (x.folded) dd.foldedCost += x.cost;
		if (x.cls === "talk") dd[x.folded ? "talkFolded" : "talkShown"]++;
		if (x.folded) { P(n).quiet++; D(x.t).quiet++; quietCost[n] = (quietCost[n] ?? 0) + x.cost; }
		else { P(n).visible++; D(x.t).visible++; if (x.c === 1) add(n, "User"); visibleCost[n] = (visibleCost[n] ?? 0) + x.cost; }
	}
	let jobCost = 0, jobs = 0;
	const outcomes: Record<string, number> = {};
	for (const j of data.jobs.filter((j) => inn(j.t))) {
		add(j.from, "jobs"); jobs++; D(j.t).jobs++; jobCost += j.cost;
		outcomes[j.outcome] = (outcomes[j.outcome] ?? 0) + 1;
	}
	return { days, edges: Object.fromEntries([...edges].sort((a, b) => b[1] - a[1])), perNode, daily, hourUser, hourAll, jobs, jobCost, quietCost, visibleCost, outcomes };
};

// ---- Triggers ----
const ORGAN_THREADS = [MAIN, ...ORGAN_SET];
const usd = (n: number) => `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`;
const nameOf = (c: number) => ORG[c] ?? `thread ${c}`;
const top = <K,>(map: Map<K, number>) => [...map].sort((a, b) => b[1] - a[1])[0];
const sumBy = <T, K>(xs: readonly T[], key: (x: T) => K, val: (x: T) => number) => { const m = new Map<K, number>(); for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + val(x)); return m; };

export const triggers = (data: TriggerData, now: number, png: string) => {
	const today = dayStart(now), yday = today - DAY, w0 = today - 7 * DAY;
	const win = <T extends { t: number }>(xs: readonly T[], a: number, b: number) => xs.filter((x) => x.t >= a && x.t < b);
	const notes: string[] = [];
	const tail = ` The diagram is ${png}.`;
	// 1. Yesterday's cost against the median of the 14 days before it.
	{
		const th = (a: number, b: number) => win(data.calls, a, b).reduce((s, x) => s + x.cost, 0);
		const jb = (a: number, b: number) => win(data.jobs, a, b).reduce((s, x) => s + x.cost, 0);
		const per = (a: number, b: number) => th(a, b) + jb(a, b);
		const prior = Array.from({ length: 14 }, (_, i) => per(yday - (i + 1) * DAY, yday - i * DAY));
		const med = median(prior), y = per(yday, today);
		if (med > 0 && y >= 2 * med) {
			const [tc, tv] = top(sumBy(win(data.calls, yday, today), (x) => x.c, (x) => x.cost));
			const jobs = win(data.jobs, yday, today).sort((a, b) => b.cost - a.cost)[0];
			notes.push(`Flow trigger: yesterday (${ymd(yday)}) cost ${usd(y)} (${usd(th(yday, today))} threads, ${usd(jb(yday, today))} jobs), ${(y / med).toFixed(1)}× the 14-day median of ${usd(med)}. Top thread: ${nameOf(tc)} at ${usd(tv)}. Top job: ${jobs ? `${jobs.brief} at ${usd(jobs.cost)}` : "none set"}.` + tail);
		}
	}
	// 2. Retired: folded turn cost over 35% of thread spend (it overlapped trigger 6 and fired daily on old data).
	// Its number stays in the record: daily.foldedCost against daily.byTrigger.
	// 3. Organ threads under 1 message a day (user, third and event messages), last 7 days.
	{
		const ms = win(data.msgs, w0, today);
		const low = ORGAN_THREADS.map((c): [number, number] => [c, ms.filter((m) => m.c === c).length / 7]).filter(([, r]) => r < 1);
		if (low.length) notes.push(`Flow trigger: organ threads under 1 message a day over the last 7 days: ${low.map(([c, r]) => `${nameOf(c)} ${r.toFixed(1)}/day`).join(", ")}.` + tail);
	}
	// 4. Jobs FAILED, stopped, removed or lease-expired without landing, over 25% of jobs (replaced ones left out of both counts).
	{
		const js = win(data.jobs, w0, today).filter((j) => j.outcome !== "replaced");
		const bad = js.filter((j) => ["FAILED", "stopped", "removed", "lease"].includes(j.outcome) && !j.landed); // a job removed after its work landed did not fail
		if (js.length && bad.length / js.length > 0.25) {
			const [b, n] = top(sumBy(bad, (j) => j.brief, () => 1));
			notes.push(`Flow trigger: ${bad.length} of ${js.length} jobs set in the last 7 days ended FAILED, stopped, removed or lease-expired without landing (${Math.round((100 * bad.length) / js.length)}%, trigger 25%; replaced jobs not counted). Top brief by repeats: ${b}, ${n}.` + tail);
		}
	}
	// 5. Folded turns per user message, this week against the week before.
	{
		const rate = (a: number, b: number) => {
			const u = win(data.msgs, a, b).filter((m) => m.kind === "user").length;
			return u ? win(data.turns, a, b).filter((x) => x.folded).length / u : undefined;
		};
		const now7 = rate(w0, today), prev7 = rate(w0 - 7 * DAY, w0);
		if (now7 !== undefined && prev7 && now7 / prev7 > 1.5) notes.push(`Flow trigger: folded turns per user message rose from ${prev7.toFixed(1)} to ${now7.toFixed(1)} week over week (+${Math.round((100 * (now7 / prev7 - 1)))}%, trigger 50%).` + tail);
	}
	// 6. Talk-triggered cost over $60 a day, or over 1.5× the 7 days before, last 7 days (share of spend is the baseline, not a trigger).
	{
		const ts = win(data.turns, w0, today), all = ts.reduce((s, x) => s + x.cost, 0);
		const tk = ts.filter((x) => x.cls === "talk"), tc = tk.reduce((s, x) => s + x.cost, 0);
		const pc = win(data.turns, w0 - 7 * DAY, w0).filter((x) => x.cls === "talk").reduce((s, x) => s + x.cost, 0);
		if (all > 0 && tk.length && (tc / 7 > 60 || (pc > 0 && tc > 1.5 * pc))) {
			const [pair, pv] = top(sumBy(tk, (x) => `${x.src}→${nameOf(x.c)}`, (x) => x.cost));
			const fo = tk.filter((x) => x.folded).length;
			const emptyFo = tk.filter((x) => x.folded && !x.worked).length;
			notes.push(`Flow trigger: talk-triggered turns cost ${usd(tc)} of ${usd(all)} thread spend over the last 7 days (${Math.round((100 * tc) / all)}%, ${usd(tc / 7)} a day; trigger over $60 a day, or over 1.5× the ${usd(pc)} (${usd(pc / 7)} a day) of the 7 days before). ${tk.length} turns, ${fo} folded (${emptyFo} empty). Top pair: ${pair}, ${usd(pv)}.` + tail);
		}
	}
	// 7. Daily-round wakes (watched, not capped): a thread whose wakes over the last 7 days cost over $2 and all ended
	// folded ("·") without edits, commits, tells, or artifact/todo writes, i.e. it keeps paying to find nothing to do.
	{
		const ws = win(data.turns, w0, today).filter((x) => x.wake);
		const per: Record<number, { n: number; cost: number; active: number }> = {};
		for (const x of ws) { const p = (per[x.c] ??= { n: 0, cost: 0, active: 0 }); p.n++; p.cost += x.cost; if (!x.folded || x.worked) p.active++; }
		const idle = Object.entries(per).filter(([, p]) => p.n >= 3 && p.active === 0 && p.cost > 2).sort((a, b) => b[1].cost - a[1].cost);
		if (idle.length) notes.push(`Flow trigger: daily wakes that cost money and found nothing over the last 7 days (every one ended "·" with no work): ${idle.map(([c, p]) => `${nameOf(+c)} ${usd(p.cost)} in ${p.n}`).join(", ")}. All wakes: ${usd(ws.reduce((a, x) => a + x.cost, 0))} in ${ws.length} turns.` + tail);
	}
	return notes;
};

// ---- The diagram ----
// What drawSvg draws: summarize()'s reading and its last day.
export type FlowReading = ReturnType<typeof summarize> & { to: string };
export type FlowSvg = { W: number; H: number; svg: string };
// elkjs (loaded at run time from web/node_modules): the input drawSvg builds and the laid-out graph it reads back.
type ElkPoint = { x: number; y: number };
type ElkInput = {
	id: string;
	layoutOptions: Record<string, string>;
	children: { id: string; width: number; height: number; L: string[]; layoutOptions: Record<string, string> }[];
	edges: { id: string; sources: string[]; targets: string[]; labels: { text: string; width: number; height: number }[] }[];
};
type ElkOutput = {
	width: number;
	height: number;
	children: { id: string; x: number; y: number; width: number; height: number; L: string[] }[];
	edges: { sections?: { startPoint: ElkPoint; endPoint: ElkPoint; bendPoints?: ElkPoint[] }[]; labels?: { text: string; x: number; y: number; width: number }[] }[];
};
type Elk = new () => { layout: (graph: ElkInput) => Promise<ElkOutput> };
type EdgeKind = "out" | "back" | "across";
export const drawSvg = async (F: FlowReading): Promise<FlowSvg> => {
	const require = createRequire(import.meta.url);
	// web/node_modules of this checkout (a fresh worktree has none: the main checkout's then).
	const elk = [join(here, "../web/node_modules"), `${process.env.HOME}/Code/log/web/node_modules`].map((d) => `${d}/elkjs/lib/elk.bundled.js`).find(existsSync);
	if (elk === undefined) throw new TypeError("elkjs not found: install web/node_modules (elkjs/lib/elk.bundled.js)");
	const ELK: Elk = require(elk);
	const MIN = 2; // per day
	const E = Object.entries(F.edges).map(([k, n]) => { const [a, b] = k.split(">"); return { a, b, d: n / F.days }; });
	const keep = E.filter((e) => e.d >= MIN && e.a !== "unknown");
	const NAMES = ["User", "main", "Todos", "Workers", "work threads", "UI", "Log", "Usage", "Log room", "Artifacts", "Library", "Memory", "jobs", "clocks"];
	const cost = (n: string) => (F.perNode[n] ? `$${Math.round(F.perNode[n].cost / F.days)}/day` : n === "jobs" ? `$${Math.round(F.jobCost / F.days)}/day` : "");
	const inflow = (n: string) => E.filter((e) => e.b === n).reduce((s, e) => s + e.d, 0);
	const fs = 20, cw = 11;
	const PART: Record<string, number> = { User: 0, main: 1, "work threads": 1, Todos: 2, clocks: 2, Workers: 3, jobs: 4, UI: 4, Log: 4, Usage: 5, "Log room": 5, Artifacts: 6, Library: 6, Memory: 6 };
	const shows = (n: string) => (n !== "main" && F.perNode[n] ? Math.round(F.perNode[n].visible / F.days) : 0);
	const label = (n: string) => [n, [cost(n), shows(n) >= 2 ? `shows ${shows(n)}` : ""].filter(Boolean).join(" · ")].filter(Boolean);
	const graph: ElkInput = {
		id: "root",
		layoutOptions: { "elk.algorithm": "layered", "elk.direction": "DOWN", "elk.layered.spacing.nodeNodeBetweenLayers": "60", "elk.spacing.nodeNode": "14", "elk.spacing.edgeEdge": "6", "elk.spacing.edgeNode": "8", "elk.edgeRouting": "SPLINES", "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX", "elk.spacing.edgeLabel": "2", "elk.edgeLabels.inline": "true", "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES", "elk.partitioning.activate": "true", "elk.separateConnectedComponents": "false" },
		children: NAMES.map((n) => { const L = label(n); return { id: n, width: Math.max(L[0].length * cw, (L[1] ?? "").length * cw * 0.75) + 6, height: L.length * (fs + 2) + 4, L, layoutOptions: { "elk.partitioning.partition": String(PART[n]) } }; }),
		edges: keep.map((e, i) => ({ id: `e${i}`, sources: [e.a], targets: [e.b], labels: [{ text: String(Math.round(e.d)), width: String(Math.round(e.d)).length * 9.5 + 2, height: 15 }] })),
	};
	const g = await new ELK().layout(graph);
	const kind = (e: { a: string; b: string }): EdgeKind => ((e.a === "User" || e.a === "main" || e.b === "jobs") && e.b !== "User" ? "out" : e.b === "User" || e.b === "main" ? "back" : "across");
	const COL: Record<EdgeKind, string> = { out: "#111", back: "#b4462f", across: "#999" };
	let svg = "";
	g.edges.forEach((ge, i) => {
		const e = keep[i];
		const w = Math.max(0.6, Math.sqrt(e.d) * 0.9);
		for (const s of ge.sections ?? []) {
			const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
			let d = `M${pts[0].x},${pts[0].y}`;
			if (pts.length === 2) d += ` L${pts[1].x},${pts[1].y}`;
			else for (let k = 1; k < pts.length - 1; k += 2) { const p = pts[k], q = pts[k + 1] ?? pts[k]; d += ` Q${p.x},${p.y} ${q.x},${q.y}`; }
			if (pts.length > 2 && pts.length % 2 === 0) d += ` L${pts[pts.length - 1].x},${pts[pts.length - 1].y}`;
			svg += `<path d="${d}" fill="none" stroke="${COL[kind(e)]}" stroke-width="${w.toFixed(2)}" stroke-opacity="0.75" marker-end="url(#a-${kind(e)})"/>`;
		}
		for (const l of ge.labels ?? []) svg += `<text x="${l.x + l.width / 2}" y="${l.y + 13}" font-size="15" text-anchor="middle" fill="${COL[kind(e)]}" paint-order="stroke" stroke="#fff" stroke-width="3">${l.text}</text>`;
	});
	for (const n of g.children) {
		n.L.forEach((s, k) => (svg += `<text x="${n.x + n.width / 2}" y="${n.y + fs + k * (fs + 2)}" font-size="${k ? 15 : fs}" font-weight="${k ? 400 : 600}" fill="${k ? "#666" : "#111"}" text-anchor="middle">${s}</text>`));
		if (inflow(n.id) < MIN && n.id !== "User" && n.id !== "clocks") svg += `<text x="${n.x + n.width / 2}" y="${n.y + n.height + 10}" font-size="15" fill="#b4462f" text-anchor="middle">${inflow(n.id).toFixed(1)} in/day</text>`;
	}
	const marker = (k: EdgeKind) => `<marker id="a-${k}" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="4" markerHeight="4" orient="auto"><path d="M0,0 L6,3 L0,6 z" fill="${COL[k]}"/></marker>`;
	const CAP = [`Log's daily flow, last ${F.days} days to ${F.to}: messages per day`, "black: out from the user or main, or a job set", "red: back to main or the user · grey: organ to organ", "shows N: replies a day the user can read there", "$: model cost a day · under 2/day not drawn"];
	const W = Math.ceil(g.width + 20), Hh = Math.ceil(g.height + 20 + CAP.length * 20 + 10);
	CAP.forEach((c, k) => (svg += `<text x="0" y="${g.height + 26 + k * 20}" font-size="${k ? 15 : 16}" font-weight="${k ? 400 : 600}" fill="${k ? "#555" : "#111"}">${c}</text>`));
	return { W, H: Hh, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 ${W} ${Hh}" width="${W}" height="${Hh}" font-family="-apple-system, Helvetica, sans-serif"><defs>${(["out", "back", "across"] as const).map(marker).join("")}</defs><rect x="-10" y="-10" width="${W}" height="${Hh}" fill="#fff"/>${svg}</svg>` };
};

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const drawPng = (s: FlowSvg, file: string) => {
	const dir = mkdtempSync(join(tmpdir(), "flow-"));
	if (!dir.startsWith(tmpdir())) throw new Error("no temp dir");
	try {
		writeFileSync(join(dir, "flow.svg"), s.svg);
		execFileSync(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${join(dir, "profile")}`, "--force-device-scale-factor=2", `--window-size=${s.W},${s.H}`, `--screenshot=${file}`, `file://${join(dir, "flow.svg")}`], { stdio: "ignore", timeout: 60_000 });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	if (!existsSync(file)) throw new Error("chrome wrote no PNG");
};

// ---- Command line ----
if (import.meta.url === `file://${process.argv[1]}`) {
	const args = process.argv.slice(2);
	const has = (k: string) => args.includes(k);
	const opt = (k: string) => { const i = args.indexOf(k); const v = args[i + 1]; return i >= 0 && v && !v.startsWith("--") ? v : undefined; };
	const home = logHome();
	const now = Date.now();
	const days = Number(opt("--days") ?? 30);
	const daily = has("--daily");
	const to = nextDayStart(dayStart(now));
	const firstDay = (n: number) => dayStart(to - (n - 0.5) * DAY);
	const span = Math.max(days, daily ? 30 : 0, has("--triggers") || daily ? 21 : 0);
	const data = read(home, firstDay(span), to);
	const F = { ...summarize(data, firstDay(days), to, days), to: ymd(to - 1) };
	const pngDefault = `${home}/media/log-flow-30d.png`;
	const doDraw = has("--svg") || has("--png") || daily;
	let s: FlowSvg;
	if (doDraw) {
		const F30 = days === 30 ? F : { ...summarize(data, firstDay(30), to, 30), to: ymd(to - 1) };
		s = await drawSvg(daily ? F30 : F);
		if (has("--svg") && !daily) writeFileSync(opt("--svg") ?? `${here}/flow.svg`, s.svg);
		if (has("--png") && !daily) { const f = opt("--png") ?? `${here}/flow.png`; drawPng(s, f); console.log(`png ${f} ${s.W * 2}x${s.H * 2}`); }
		if (daily) { mkdirSync(`${home}/media`, { recursive: true }); drawPng(s, pngDefault); }
	}
	if (daily) {
		const d30 = days === 30 ? F : { ...summarize(data, firstDay(30), to, 30), to: ymd(to - 1) };
		set("flow", ymd(now), d30, home);
		// Reactions (usage/reactions.ts): owners get their mail directly; this thread hears only how many fired.
		const notes = triggers(data, now, pngDefault);
		try {
			const { fired, afters } = react({ now, home });
			if (fired.length || afters.length) notes.push(`Reactions: ${fired.length} fired (${[...new Set(fired.map((f) => f.rule))].join(", ") || "none"}), ${afters.length} re-measured. View: reactions.`);
		} catch (e) { notes.push(`Reactions failed: ${(e as Error).message}`); }
		try {
			const dailyRows = Object.entries(d30.daily).map(([date, v]) => ({ date, total: v.cost ?? 0 }));
			const { note } = checkMomentsReviewDaily({ days: dailyRows, shocks: shocksFromDays(dailyRows), home, now });
			if (note) notes.push(note);
		} catch (e) { notes.push(`Moments review check failed: ${(e as Error).message}`); }
		console.log(JSON.stringify({ notes, png: pngDefault }));
	} else if (has("--triggers")) {
		const notes = triggers(data, now, pngDefault);
		console.log(notes.length ? notes.join("\n") : "nothing tripped");
		const t0 = dayStart(now) - 7 * DAY, sp: Record<TriggerClass, [number, number]> = { max: [0, 0], talk: [0, 0], machine: [0, 0] };
		for (const x of data.turns.filter((x) => x.t >= t0 && x.t < dayStart(now))) { sp[x.cls][0] += x.cost; sp[x.cls][1]++; }
		const tot = sp.max[0] + sp.talk[0] + sp.machine[0];
		console.log(`7-day split of ${usd(tot)} thread spend: ${Object.entries(sp).map(([k, [c, n]]) => `${k} ${usd(c)} (${Math.round((100 * c) / tot)}%, ${n} turns)`).join(", ")}`);
	} else if (has("--json")) console.log(JSON.stringify(F));
	// elkjs keeps Bun's event loop alive after drawSvg(); exit once stdout drains so --daily/--svg/--png don't hit timeout.
	if (doDraw) process.stdout.write("", () => process.exit(0));
}
