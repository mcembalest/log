// One cost per item, for the cost pills (web/src/components/CostPill.tsx; web/UI.md §Rules 7): every job, todo, artifact
// and room, in dollars at API list price, the same price as /api/cost/daily (costhistory.ts). Read-only, apart from
// log_state "cost-alerts" (state.ts).
//
// What each item holds (its parts; a container's parts are the union of what it holds, so nothing is counted twice):
// - job: its record's usage.cost ($REXCEL_HOME/jobs/<id>.json; a running job, what it has used so far, else 0). When one
//   Claude Code session served several jobs whose windows overlap (each record counts the session's calls between its
//   start and its end, 5 s either side, as workers/jobs.ts's joinUsage does), a call is kept only by the job whose run
//   it falls in (costhistory.ts's jobRuns: the run that started last at or before it) and taken off the others'.
// - todo: the jobs whose record has that todo, plus its parts (todos whose parent is it, all the way down).
// A job with no brief and no todo (a resume or continue formula, which names no brief) takes the brief and the todo of
// the job before it in the same cel (same addr; the latest one by start, else set), but only when it continues that
// job's Claude Code session (their usage.sessions share an id), so a fresh job (/clear: a new session) stays
// unattributed. The earlier job's own may be inherited in turn, so a continue of a continue reaches the brief. Only the
// attribution moves: the cost is the job's own, counted once. explain=1 marks it (inherited: "<job id>").
// - artifact: its thread's log calls (conversation id = artifact id; /api/cost/daily's lifetime threads, so compaction
//   calls and pings too), plus the jobs whose brief names it: "the Usage thread", the bare id (ids of 100 and up), or its
//   file's path (absolute or ~/…) when it is file-backed. A job whose brief names several artifacts is given in full to
//   each, and they are listed in `shared` (a pill shows what that work cost the thing; splitting would make every
//   artifact's pill depend on how many others one brief happened to mention, and the room above them still counts the
//   job once).
// - room: its own thread (and the jobs that name it, as for an artifact), plus everything homed in it, recursively;
//   references don't count. The main chat is the outermost room, and its thread counts once; it is artifacts["1"] too.
//   One-off runs count on a room too (TEMP_ROOMS: temp:reorder and temp:probe, a benchmark's runs, on
//   its room), as a `temp:<word>` part: the Claude Code calls costhistory.ts's sourceOf keys temp:<word>.
// Artifacts and rooms go on, so they carry two figures (UI.md §Rules 7): lifetime, and week, the rolling 7 days before
// `at` (a log call by its time, a job by its start). Their thread part is web/src/lib/threadCost.ts's daily figure, so an
// artifact minus its jobs equals what that file showed from /api/cost/daily.
//
// GET /api/cost/items → { at, jobs: {id: usd}, todos: {id: usd}, artifacts: {id: {week, lifetime, shared?}},
// rooms: {id: {week, lifetime}}, removed: { jobId: usd } }. Items with no cost are left out, except jobs (a running job
// with no usage yet is 0).
// GET /api/cost/items?explain=1&id=<id>[&kind=job|todo|artifact|room] → the parts that make up that item's total.
// Rebuilt only when a job record, log.sqlite or telemetry.sqlite changed (looked at no more than every 30 s, and once a
// minute in the background for the alert), never on /api/events.
//
// Alert at $100 (costMark's "!"): when an item first reaches $100 (jobs and todos lifetime, artifacts and rooms their
// week), the Todos thread is told once, in the third person (`tell`, the artifact tool's path): "<kind> <id>
// <title> crossed $100 (now $X): <its top 3 parts>." Items told are kept in log_state "cost-alerts", so a restart
// doesn't tell again. An artifact or room whose week falls back below $100 leaves the store, so it is told again only
// when it crosses again. The main chat never alerts (it has no pill; its cost is all of Log, Usage's to watch). On first start (no store), items already
// over $100 go into it untold (how: "backlog"). With no `tell` given, an alert waits in it (how: "pending")
// and goes out on the first check that has one.
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { conf } from "../server/config.ts";
import { getDoc, setDoc } from "../server/state.ts";
import { homedir } from "node:os";
import { logHome } from "../server/places.ts";
import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { claudeCodeCalls, type ClaudeCodeCall, price, readSession, ROOT as CLAUDE_ROOT, type SessionFile, sessionsSince } from "./claudecode.ts";
import { MAIN, ORGANS, ORGAN_THREADS } from "../server/organs.ts";
import { type Acks, ackReturnsAt, dailyCost, isFiniteNumber, type JobRecord, type JobRuns, type JobRunStart, jobRuns, jobSessions, readAll, REARM_BELOW, sourceOf } from "./costhistory.ts";
import type { TodoItem } from "../todos/todos.ts";

// ---- Types ----
// An artifact or room in the artifact index (files/files.ts's ArtifactIndex), the fields read here.
export type IndexEntry = { id: number; path?: string; home?: number | null; title?: string };
// A todo, as read from every list: its id as a string.
export type ListTodo = { id: string; text: string; parent?: string };
export type LogIndex = { items: IndexEntry[]; rooms: IndexEntry[]; root: number; todos: ListTodo[] };
// One Claude Code call a job's window counted: when, in which session, and its price.
type JobCall = { at: number; session: string; usd: number };
// A job's calls taken off it because another job's run owns them: their dollars, count, and who kept them.
export type Removed = { usd: number; calls: number; to: Record<string, number> };
export type JobCosts = { cost: Record<string, number>; removed: Record<string, Removed> };
export type TempCost = { lifetime: number; week: number };
// One part behind an item's total (explain): a job, a temp run, a thread, or a job's own record and what was removed.
export type ItemPart = {
	part: string;
	kind?: "job" | "temp" | "thread";
	id?: string | number;
	name?: string;
	title?: string;
	cel?: string | null;
	brief?: string;
	todo?: string;
	inherited?: string;
	start?: number;
	room?: number;
	usd: number;
	week?: number;
	shared?: true;
	names?: number[];
	sessions?: string[];
	outcome?: string;
	calls?: number;
	keptBy?: Record<string, number>;
};
// One item's parts (explain): a job's record (and what was removed), or the parts a todo, artifact or room holds.
export type Explained = {
	kind: string;
	id: string | number;
	title: string | undefined;
	usd: number;
	week?: number;
	since?: number;
	brief?: string;
	todo?: string;
	inherited?: string;
	parts: ItemPart[];
};
// An item's alert: its key ("kind:id"), figure and its three biggest parts.
export type OverItem = { key: string; kind: string; id: string; title: string | undefined; usd: number; week: boolean; top: ItemPart[] };
type AlertHow = "backlog" | "pending" | "told";
type AlertState = { items: Record<string, { at: number; usd: number; how: AlertHow }> };
type Json = (req: IncomingMessage, res: ServerResponse, value: unknown) => void;
type Tell = (id: number, text: string) => Promise<unknown>;
const messageOf = (e: unknown) => (e as { message?: unknown } | null | undefined)?.message ?? e;
// A parsed job file: any JSON object with a truthy id (the fields usage reads are as workers/jobs.ts writes them).
const isJobRecord = (j: unknown): j is JobRecord => Boolean(j && typeof j === "object" && (j as { id?: unknown }).id);

export const alertUsd = () => conf("limits.alertUsd");
// The organ threads (organs.ts: ids are instance data in <log home>/organs.json) get the todo tool and write the user's one
// shared list, so an owner closes its own todos rather than relaying "please mark it done" to Todos. Every other room
// and artifact thread has neither.
export const TODOS_THREAD = ORGANS.todos ?? MAIN;
export const WORKERS_THREAD = ORGANS.workers ?? MAIN;
export { ORGAN_THREADS };
const SLACK = 5_000; // workers/jobs.ts's joinUsage window slack
const round = (n: number) => Math.round(n * 1e4) / 1e4;
const KINDS: readonly string[] = ["job", "todo", "artifact", "room"];
const WEEKLY = new Set(["artifact", "room"]); // marked by their last 7 days
// One-off runs (costhistory.ts's temp:<word> sources) that count on a room's pill, temp word -> room id: ReOrdering's
// benchmark runs (~/Code/reordering/runs/run.py, reorder-…) and its probes (probe-…) go to the ReOrdering room.
export const TEMP_ROOMS: Record<string, number> = { reorder: 60868, probe: 60868 };

const readJson = (file: string, fallback: unknown): unknown => {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return fallback;
	}
};

// ---- Sources ----

export const readJobs = (jobsDir: string): JobRecord[] => {
	let files: string[] = [];
	try {
		files = readdirSync(jobsDir).filter((f) => f.endsWith(".json"));
	} catch {
		return [];
	}
	return files.map((f) => readJson(`${jobsDir}/${f}`, undefined)).filter(isJobRecord)
		// A runner job's start moves with each reply, so it is counted from its first attempt.
		.map((j) => (j.usage?.sessions || !jobSessions(j).length ? j : { ...j, start: j.runs?.[0]?.start ?? j.start, usage: { ...j.usage, sessions: jobSessions(j) } }));
};

// Replays a pi-durable delta (["s", path, value] set, ["a", path, text] append, ["t", path, n] truncate,
// ["p", path, start, deleteCount, items] splice, ["d", path] delete) onto a value.
// A delta is JSON: each op's path and arguments are as pi-durable wrote them. Arrays are indexed like objects (a key
// is String() of it either way); a splice index is the number the path names.
type JsonNode = Record<string, unknown>;
type DeltaOp = [op: string, path: (string | number)[], ...args: unknown[]];
const applyDelta = (doc: JsonNode, ops: DeltaOp[]) => {
	for (const [op, path, ...args] of ops) {
		let o = doc;
		for (const k of path.slice(0, -1)) o = (o[k] ??= {}) as JsonNode;
		const k = String(path.at(-1));
		if (op === "s") o[k] = args[0];
		else if (op === "a") o[k] = String(o[k] ?? "") + args[0];
		else if (op === "t") o[k] = String(o[k] ?? "").slice(0, args[0] as number);
		else if (op === "p") ((o[k] ??= []) as unknown[]).splice(args[0] as number, args[1] as number, ...((args[2] ?? []) as unknown[]));
		else if (op === "d") Array.isArray(o) ? o.splice(Number(path.at(-1)), 1) : delete o[k];
	}
	return doc;
};

// The artifact index (files/files.ts's ArtifactIndex: items, rooms, root) and every todo list (todos.ts), from log.sqlite.
type ArtifactDoc = { items?: IndexEntry[]; rooms?: IndexEntry[]; root?: number };
type TodosDoc = { items?: ({ id?: unknown; text: string; parent?: string } | null)[] };
export const readLog = (dbPath: string): LogIndex => {
	const out: LogIndex = { items: [], rooms: [], root: 1, todos: [] };
	let db: DatabaseSync;
	try {
		db = new DatabaseSync(dbPath, { readOnly: true });
	} catch {
		return out;
	}
	try {
		const ix = db.prepare(`SELECT id FROM documents WHERE kind IN ('"rexcel.artifacts"','rexcel.artifacts') AND retired_at IS NULL ORDER BY id DESC LIMIT 1`).get() as { id: number } | undefined;
		if (ix) {
			const base = db.prepare(`SELECT seq, content FROM document_revisions WHERE document_id = ? AND kind = 'base' ORDER BY seq DESC LIMIT 1`).get(ix.id) as { seq: number; content: string } | undefined;
			if (base) {
				const doc = JSON.parse(base.content) as JsonNode & ArtifactDoc;
				for (const r of db.prepare(`SELECT content FROM document_revisions WHERE document_id = ? AND kind = 'delta' AND seq > ? ORDER BY seq`).all(ix.id, base.seq) as { content: string }[])
					applyDelta(doc, JSON.parse(r.content) as DeltaOp[]);
				out.items = doc.items ?? [];
				out.rooms = doc.rooms ?? [];
				out.root = doc.root ?? out.rooms.find((r) => r.home == null)?.id ?? 1;
			}
		}
		// Every list, the main chat's (conversation 1) first, so its items win an id two lists share.
		const lists = db
			.prepare(
				`SELECT d.owner_id AS owner, r.content AS c FROM documents d JOIN document_revisions r ON r.document_id = d.id
				 WHERE d.kind IN ('"log.todos"','log.todos') AND d.retired_at IS NULL
				   AND r.seq = (SELECT max(seq) FROM document_revisions WHERE document_id = d.id) ORDER BY (d.owner_id = 1) DESC, d.owner_id`,
			)
			.all() as { owner: number; c: string }[];
		const seen = new Set<string>();
		for (const l of lists)
			for (const t of (JSON.parse(l.c) as TodosDoc).items ?? [])
				if (t?.id != null && !seen.has(String(t.id))) seen.add(String(t.id)), out.todos.push({ id: String(t.id), text: t.text, parent: t.parent });
	} catch {
	} finally {
		db.close();
	}
	return out;
};

// ---- Jobs, with shared sessions counted once ----

// Each job's calls (message.id -> $) in the sessions its record lists, inside its window, as joinUsage counted them.
const jobCalls = (jobs: JobRecord[], claudeRoot: string, sessionFiles: SessionFile[] | undefined) => {
	const out = new Map<string, Map<string, JobCall>>();
	const starts = jobs.map((j) => (j.usage?.sessions?.length ? j.start : undefined)).filter((s): s is number => Boolean(s));
	if (!starts.length) return out;
	const files = new Map<string, SessionFile>();
	for (const f of sessionFiles ?? sessionsSince(claudeRoot, Math.min(...starts) - SLACK)) files.set(basename(f.path, ".jsonl"), f);
	for (const j of jobs) {
		if (!j.usage?.sessions?.length || !j.start) continue;
		const lo = j.start - SLACK;
		const hi = (j.end ?? j.usage.at ?? Date.now()) + SLACK;
		const calls = new Map<string, JobCall>();
		for (const sess of j.usage.sessions) {
			const f = files.get(sess);
			if (!f) continue;
			for (const path of [f.path, ...f.sub]) {
				const s = readSession(path);
				for (const [id, c] of s?.calls ?? []) {
					if (c.at < lo || c.at > hi || calls.has(id)) continue;
					const x = c.u;
					const usd = price(c.model, {
						input: x.input_tokens ?? 0,
						output: x.output_tokens ?? 0,
						cacheRead: x.cache_read_input_tokens ?? 0,
						cacheWrite: x.cache_creation_input_tokens ?? 0,
						cacheWrite1h: x.cache_creation?.ephemeral_1h_input_tokens ?? 0,
					});
					calls.set(id, { at: c.at, session: sess, usd: usd ?? 0 });
				}
			}
		}
		out.set(j.id, calls);
	}
	return out;
};

// The job a call belongs to among the jobs that counted it: the one whose run it falls in (jobRuns: the run in its session
// that started last at or before it, matched by name and start), else the latest run start at or before it, else the
// earliest job.
const ownerOf = (call: JobCall, claimants: JobRecord[], runs: JobRuns): JobRecord => {
	const runStarts = (j: JobRecord) => (j.runs ?? []).map((r) => r?.start).filter(isFiniteNumber).concat(isFiniteNumber(j.start) ? [j.start] : []);
	let run: JobRunStart | undefined;
	for (const r of runs.get(call.session) ?? []) if (r.start <= call.at) run = r;
	if (run) {
		const { name, start } = run;
		const m = claimants.filter((j) => String(j.name ?? "").replace(/^BRIEF-/, "") === name && runStarts(j).includes(start));
		if (m.length === 1) return m[0];
	}
	let best: JobRecord | undefined;
	let bestStart = -Infinity;
	for (const j of claimants)
		for (const s of runStarts(j))
			if (s <= call.at && (s > bestStart || (s === bestStart && (j.set ?? 0) > (best?.set ?? 0)))) (best = j), (bestStart = s);
	return best ?? [...claimants].sort((a, b) => (a.start ?? 0) - (b.start ?? 0))[0];
};

// { cost: {jobId: usd}, removed: {jobId: {usd, calls, to: {jobId: usd}}} }
export type JobCostsOptions = { jobsDir?: string; claudeRoot?: string; sessionFiles?: SessionFile[]; runs?: JobRuns };
export const jobCosts = (jobs: JobRecord[], { jobsDir, claudeRoot = CLAUDE_ROOT, sessionFiles, runs }: JobCostsOptions = {}): JobCosts => {
	const byCall = new Map<string, { c: JobCall; jobs: string[] }>();
	const calls = jobCalls(jobs, claudeRoot, sessionFiles);
	for (const [jid, cs] of calls)
		for (const [id, c] of cs) {
			let b = byCall.get(id);
			if (!b) byCall.set(id, (b = { c, jobs: [] }));
			b.jobs.push(jid);
		}
	runs ??= jobsDir ? jobRuns(jobsDir) : new Map();
	const byId = new Map(jobs.map((j) => [j.id, j]));
	const removed: Record<string, Removed> = {};
	for (const { c, jobs: js } of byCall.values()) {
		if (js.length < 2) continue;
		// Every claimant is one of jobs (calls are keyed by their ids).
		const owner = ownerOf(c, js.flatMap((id) => byId.get(id) ?? []), runs);
		for (const jid of js) {
			if (jid === owner.id) continue;
			const r = (removed[jid] ??= { usd: 0, calls: 0, to: {} });
			r.usd += c.usd;
			r.calls++;
			r.to[owner.id] = (r.to[owner.id] ?? 0) + c.usd;
		}
	}
	const cost: Record<string, number> = {};
	for (const j of jobs) {
		// A job stopped or killed mid-run leaves no cost in its record: its calls are the cost.
		const mine = calls.get(j.id);
		const own = j.usage?.cost ?? (mine?.size ? [...mine.values()].reduce((t, c) => t + c.usd, 0) : undefined);
		if (own === undefined && j.outcome !== "running") continue;
		cost[j.id] = round(Math.max(0, (own ?? 0) - (removed[j.id]?.usd ?? 0)));
	}
	for (const r of Object.values(removed)) {
		r.usd = round(r.usd);
		for (const k of Object.keys(r.to)) r.to[k] = round(r.to[k]);
	}
	return { cost, removed };
};

// { word: { lifetime, week } }: the Claude Code calls whose source is temp:<word> (costhistory.ts sourceOf; a call a
// job record or brief claims is that job's, not a temp run's), for the words TEMP_ROOMS gives a room.
export const tempCosts = ({ claudeRoot = CLAUDE_ROOT, jobsDir, runs, now = Date.now(), calls }: { claudeRoot?: string; jobsDir?: string; runs?: JobRuns; now?: number; calls?: ClaudeCodeCall[] } = {}) => {
	runs ??= jobsDir ? jobRuns(jobsDir) : new Map();
	const out: Record<string, TempCost> = {};
	for (const c of calls ?? claudeCodeCalls({ root: claudeRoot })) {
		if (c.cost === undefined) continue;
		const src = sourceOf(c, runs, c.cwd);
		if (!src.startsWith("temp:")) continue;
		const word = src.slice(5);
		if (!(word in TEMP_ROOMS)) continue;
		const t = (out[word] ??= { lifetime: 0, week: 0 });
		t.lifetime += c.cost;
		if (c.at >= now - WEEK && c.at < now) t.week += c.cost;
	}
	for (const t of Object.values(out)) (t.lifetime = round(t.lifetime)), (t.week = round(t.week));
	return out;
};

// ---- Items ----

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The artifacts and rooms a brief names (ids), from its text.
export const namedIn = (text: string, things: readonly IndexEntry[], home = homedir()) => {
	const out: number[] = [];
	for (const t of things) {
		const id = String(t.id);
		const forms = [`(?:artifact|room|thread)\\s+#?${id}(?!\\d)`];
		if (Number(id) >= 100) forms.push(`(?<![\\d.\\w])${id}(?![\\d]|\\.\\d)`);
		if (t.path) {
			forms.push(escape(t.path));
			if (home && t.path.startsWith(`${home}/`)) forms.push(escape(`~${t.path.slice(home.length)}`));
		}
		if (new RegExp(forms.join("|"), "i").test(text)) out.push(t.id);
	}
	return out;
};

// Each job with its attribution: a job with no brief and no todo that continues the session of the job before it in
// its cel gets that job's brief and todo, and inherited: <that job's id> (the job that had them). Others unchanged.
export const inherit = (jobs: JobRecord[]): JobRecord[] => {
	const order = (j: JobRecord) => j.start ?? j.set ?? 0;
	const byCel = new Map<string, JobRecord[]>();
	for (const j of jobs)
		if (j.addr != null) {
			let list = byCel.get(j.addr);
			if (!list) byCel.set(j.addr, (list = []));
			list.push(j);
		}
	const prevOf = new Map<string, JobRecord>();
	for (const list of byCel.values()) {
		list.sort((a, b) => order(a) - order(b) || (a.set ?? 0) - (b.set ?? 0));
		for (let i = 1; i < list.length; i++) prevOf.set(list[i].id, list[i - 1]);
	}
	const done = new Map<string, JobRecord>();
	const resolve = (j: JobRecord, stack = new Set<string>()): JobRecord => {
		const hit = done.get(j.id);
		if (hit) return hit;
		let out = j;
		if (!j.brief && !j.todo && !stack.has(j.id)) {
			stack.add(j.id);
			const p = prevOf.get(j.id);
			const mine = new Set(j.usage?.sessions ?? []);
			if (p && (p.usage?.sessions ?? []).some((s) => mine.has(s))) {
				const r = resolve(p, stack);
				if (r.brief || r.todo) out = { ...j, brief: r.brief, todo: r.todo, inherited: r.inherited ?? r.id };
			}
		}
		done.set(j.id, out);
		return out;
	};
	return jobs.map((j) => resolve(j));
};

export const WEEK = 7 * 864e5;
// Everything the route serves, from plain data (the test feeds fixtures): jobs (records), jobCost (jobCosts' result),
// threads ({ thread: usd }, /api/cost/daily's lifetime), weekThreads (the same over [now - 7 days, now)), log (readLog's),
// briefText(path) -> text.
// briefRefs: each brief's named things (createBriefReader's), else briefText reads the brief; one of them is needed.
export type BuildInput = {
	jobs: JobRecord[];
	jobCost: JobCosts;
	threads: Record<string, number>;
	weekThreads?: Record<string, number>;
	temps?: Record<string, TempCost>;
	log: LogIndex;
	briefText?: (path: string) => string;
	briefRefs?: Map<string, number[]>;
	now?: number;
};
const noBriefText = (path: string): string => {
	throw new TypeError(`buildItems: no briefRefs or briefText to read ${path}`);
};
export const buildItems = ({ jobs: records, jobCost, threads, weekThreads = {}, temps = {}, log, briefText = noBriefText, briefRefs = undefined, now = Date.now() }: BuildInput) => {
	const { cost: jc, removed } = jobCost;
	const jobs = inherit(records);
	const jobById = new Map(jobs.map((j) => [j.id, j]));
	const since = now - WEEK;
	const partUsd = (p: string) => (p.startsWith("job:") ? (jc[p.slice(4)] ?? 0) : p.startsWith("temp:") ? (temps[p.slice(5)]?.lifetime ?? 0) : (threads[p.slice(7)] ?? 0));
	const partWeek = (p: string) =>
		p.startsWith("job:") ? ((jobById.get(p.slice(4))?.start ?? 0) >= since ? (jc[p.slice(4)] ?? 0) : 0) : p.startsWith("temp:") ? (temps[p.slice(5)]?.week ?? 0) : (weekThreads[p.slice(7)] ?? 0);
	const sum = (parts: Iterable<string>) => round([...parts].reduce((n, p) => n + partUsd(p), 0));
	const sumWeek = (parts: Iterable<string>) => round([...parts].reduce((n, p) => n + partWeek(p), 0));

	// Artifacts and rooms: own parts (thread + naming jobs), then rooms' unions.
	const things = [...log.items.map((i) => ({ ...i, kind: "artifact" as const })), ...log.rooms.map((r) => ({ ...r, kind: "room" as const }))];
	const named = new Map<string, number[]>(); // job id -> [thing ids]
	for (const j of jobs) {
		if (!j.brief || jc[j.id] === undefined) continue;
		const ids = briefRefs ? briefRefs.get(j.brief) ?? [] : namedIn(briefText(j.brief) || "", things.filter((t) => t.id !== log.root));
		if (ids.length) named.set(j.id, ids);
	}
	const own = new Map(things.map((t) => [t.id, new Set([`thread:${t.id}`])]));
	// Every thing has its own parts (own is built from things).
	const ownOf = (id: number) => {
		const parts = own.get(id);
		if (!parts) throw new Error(`cost-items: ${id} is not in the index`);
		return parts;
	};
	for (const [jid, ids] of named) for (const id of ids) own.get(id)?.add(`job:${jid}`);
	for (const word of Object.keys(temps)) if (word in TEMP_ROOMS) own.get(TEMP_ROOMS[word])?.add(`temp:${word}`);
	const sharedJobs = new Set([...named].filter(([, ids]) => ids.filter((id) => log.items.some((i) => i.id === id)).length > 1).map(([jid]) => jid));
	const roomParts = new Map<number, Set<string>>();
	const partsOfRoom = (id: number, stack = new Set<number>()): Set<string> => {
		const hit = roomParts.get(id);
		if (hit) return hit;
		if (stack.has(id)) return new Set();
		stack.add(id);
		const parts = new Set(own.get(id));
		for (const t of things) if (t.home === id && t.id !== id) for (const p of t.kind === "room" ? partsOfRoom(t.id, stack) : ownOf(t.id)) parts.add(p);
		roomParts.set(id, parts);
		return parts;
	};
	for (const r of log.rooms) partsOfRoom(r.id);

	// Todos: their jobs, plus their parts' all the way down.
	const todoOwn = new Map<string, Set<string>>();
	for (const j of jobs)
		if (j.todo && jc[j.id] !== undefined) {
			let parts = todoOwn.get(j.todo);
			if (!parts) todoOwn.set(j.todo, (parts = new Set()));
			parts.add(`job:${j.id}`);
		}
	const children = new Map<string, string[]>();
	for (const t of log.todos)
		if (t.parent) {
			let list = children.get(t.parent);
			if (!list) children.set(t.parent, (list = []));
			list.push(t.id);
		}
	const todoParts = new Map<string, Set<string>>();
	const partsOfTodo = (id: string, stack = new Set<string>()): Set<string> => {
		const hit = todoParts.get(id);
		if (hit) return hit;
		if (stack.has(id)) return new Set();
		stack.add(id);
		const parts = new Set(todoOwn.get(id));
		for (const c of children.get(id) ?? []) for (const p of partsOfTodo(c, stack)) parts.add(p);
		todoParts.set(id, parts);
		return parts;
	};
	for (const id of new Set([...todoOwn.keys(), ...log.todos.map((t) => t.id)])) partsOfTodo(id);

	const nonzero = (m: Map<string, Set<string>>) => Object.fromEntries([...m].map(([id, ps]) => [id, sum(ps)] as const).filter(([, v]) => v > 0));
	const isShared = (ps: Iterable<string>) => [...ps].some((p) => sharedJobs.has(p.slice(4)));
	// { id: {week, lifetime} }; the main chat is an artifact as well as the outermost room (its own thread and jobs).
	const both = (m: Map<number, Set<string>>): Record<string, { week: number; lifetime: number; shared?: true }> =>
		Object.fromEntries(
			[...m]
				.map(([id, ps]) => [id, { week: sumWeek(ps), lifetime: sum(ps), ...(isShared(ps) && { shared: true as const }) }] as const)
				.filter(([, v]) => v.lifetime > 0 || v.week > 0),
		);
	const rootParts = own.get(log.root);
	const artifactParts = new Map<number, Set<string>>([...log.items.map((i) => [i.id, ownOf(i.id)] as const), ...(rootParts ? [[log.root, rootParts] as const] : [])]);
	const out = {
		at: now,
		jobs: { ...jc },
		todos: nonzero(todoParts),
		artifacts: both(artifactParts),
		rooms: both(new Map([...roomParts].map(([id, ps]) => [id, ps] as const))),
		removed: Object.fromEntries(Object.entries(removed).map(([k, v]) => [k, v.usd])),
	};
	// A room's object never says shared: the room counts the job once.
	for (const v of Object.values(out.rooms)) delete v.shared;

	// The parts behind one item, biggest first.
	const titleOf = (kind: string, id: string | number) =>
		kind === "job" ? jobById.get(String(id))?.name : kind === "todo" ? log.todos.find((t) => t.id === id)?.text : things.find((t) => t.id === id && t.kind === kind)?.title;
	const describe = (p: string): ItemPart & { week: number } => {
		if (p.startsWith("job:")) {
			const j = jobById.get(p.slice(4));
			return { part: p, kind: "job", id: j?.id, name: j?.name, cel: j?.addr, brief: j?.brief, todo: j?.todo, ...(j?.inherited && { inherited: j.inherited }), start: j?.start, usd: round(partUsd(p)), week: round(partWeek(p)), ...(j !== undefined && sharedJobs.has(j.id) && { shared: true as const, names: named.get(j.id) }) };
		}
		if (p.startsWith("temp:")) return { part: p, kind: "temp", name: p.slice(5), room: TEMP_ROOMS[p.slice(5)], usd: round(partUsd(p)), week: round(partWeek(p)) };
		const id = p.slice(7);
		return { part: p, kind: "thread", id: Number(id), title: titleOf("artifact", Number(id)) ?? titleOf("room", Number(id)) ?? (Number(id) === log.root ? "main" : undefined), usd: round(partUsd(p)), week: round(partWeek(p)) };
	};
	// id: a number for an artifact or room, a string for a todo (explain's).
	const partsOf = (kind: string, id: string | number) => {
		if (kind === "todo") return todoParts.get(String(id));
		if (kind === "artifact") return artifactParts.get(Number(id));
		if (kind === "room") return roomParts.get(Number(id));
	};
	const explain = (rawId: string | number, kind?: string): Explained | undefined => {
		for (const k of kind ? [kind] : KINDS) {
			const id = k === "artifact" || k === "room" ? Number(rawId) : String(rawId);
			if (k === "job") {
				const jid = String(rawId);
				const j = jobById.get(jid);
				if (!j || jc[jid] === undefined) continue;
				const r = removed[jid];
				return {
					kind: k,
					id: jid,
					title: j.name,
					usd: jc[jid],
					...(j.inherited && { brief: j.brief, todo: j.todo, inherited: j.inherited }),
					parts: [
						{ part: "record", usd: round(j.usage?.cost ?? 0), sessions: j.usage?.sessions ?? [], outcome: j.outcome },
						...(r ? [{ part: "removed", usd: -r.usd, calls: r.calls, keptBy: r.to }] : []),
					],
				};
			}
			const ps = partsOf(k, id);
			if (!ps) continue;
			const title = titleOf(k, id) ?? (id === log.root ? "main chat" : undefined);
			if (k === "todo") return { kind: k, id, title, usd: sum(ps), parts: [...ps].map(describe).sort((a, b) => b.usd - a.usd) };
			// Artifacts and rooms: both figures, parts biggest-this-week first.
			return { kind: k, id, title, usd: sum(ps), week: sumWeek(ps), since, parts: [...ps].map(describe).sort((a, b) => b.week - a.week || b.usd - a.usd) };
		}
		return undefined;
	};
	// The figure an alert watches: lifetime for jobs and todos, the week for artifacts and rooms. { "kind:id": usd }
	// Not the main chat: it gets no pill, since its cost is all of Log, the Usage view's job (UI.md §Rules 7).
	const levels = () => {
		const l: Record<string, number> = {};
		for (const [kind, m] of [["job", out.jobs], ["todo", out.todos]] as const) for (const [id, usd] of Object.entries(m)) l[`${kind}:${id}`] = usd;
		for (const [kind, m] of [["artifact", out.artifacts], ["room", out.rooms]] as const)
			for (const [id, v] of Object.entries(m)) if (Number(id) !== log.root) l[`${kind}:${id}`] = v.week;
		return l;
	};
	// Every item at or over `limit`: { key, kind, id, title, usd, week?, top: [3 biggest parts] }.
	const over = (limit = alertUsd()) => {
		const list: OverItem[] = [];
		for (const [key, usd] of Object.entries(levels())) {
			if (usd < limit) continue;
			const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
			const e = explain(id, kind);
			const week = WEEKLY.has(kind);
			list.push({ key, kind, id, title: e?.title, usd, week, top: (e?.parts ?? []).filter((p) => ((week ? p.week : p.usd) ?? 0) > 0).slice(0, 3) });
		}
		return list;
	};
	return { value: out, explain, over, levels };
};

// ---- The $100 alert ----

const usdText = (n: number) => `$${n.toFixed(2)}`;
const short = (s: unknown, n = 60) => {
	const t = String(s ?? "").replace(/\s+/g, " ").trim();
	return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
// The figure is there for an alert's top parts (over keeps those over 0).
const partText = (p: ItemPart, week: boolean) => {
	const v = usdText((week ? p.week : p.usd) ?? 0);
	return p.part === "record" ? `its run ${v}` : p.kind === "temp" ? `${p.name} runs ${v}` : p.kind === "job" ? `job ${p.name ?? p.id} ${v}` : `thread ${p.id}${p.title ? ` "${short(p.title, 40)}"` : ""} ${v}`;
};
export const alertText = (o: OverItem) =>
	`${o.kind} ${o.id} ${short(o.title) || "(untitled)"} crossed $${alertUsd()} (now ${usdText(o.usd)}${o.week ? " in 7 days" : ""}): ${o.top.map((p) => partText(p, o.week)).join(", ") || "no parts"}.`;

// Tells the Todos thread about items newly at $100; returns { told, backlog, pending, rearmed } (keys). levels ({key:
// usd}, buildItems' levels()): an artifact or room in the store whose week is now below REARM_BELOW ($80, not $100: the week
// slides) leaves it (rearmed), so its next crossing is told. One missing from levels (index unread, item gone) stays put.
// acks ({key: {usd}}, log_state "cost-acks"): an item acknowledged is not told while its level is below ackReturnsAt(ack.usd).
export type CheckAlertsInput = {
	over: OverItem[];
	levels?: Record<string, number>;
	home?: string;
	tell?: Tell;
	to?: number;
	now?: number;
	limit?: number;
	acks?: () => Acks | undefined;
};
export const checkAlerts = async ({ over, levels = {}, home, tell, to = TODOS_THREAD, now = Date.now(), limit = alertUsd(), acks = () => ({}) }: CheckAlertsInput) => {
	const first = getDoc("cost-alerts", undefined, home) === undefined;
	// log_state "cost-alerts", as this function writes it.
	const state: Partial<AlertState> = getDoc("cost-alerts", { items: {} }, home);
	const items = (state.items ??= {});
	const res: Record<"told" | "backlog" | "pending" | "rearmed", string[]> = { told: [], backlog: [], pending: [], rearmed: [] };
	let changed = false;
	for (const key of Object.keys(items))
		if (WEEKLY.has(key.slice(0, key.indexOf(":"))) && key in levels && levels[key] < Math.min(limit, REARM_BELOW)) {
			delete items[key];
			res.rearmed.push(key);
			changed = true;
		}
	let acked: Acks = {};
	try {
		acked = acks() ?? {};
	} catch {}
	for (const o of over) {
		const had = items[o.key];
		if (had && had.how !== "pending") continue;
		const a = acked[o.key];
		if (a && Number.isFinite(a.usd) && o.usd < ackReturnsAt(a.usd)) continue;
		if (first) {
			items[o.key] = { at: now, usd: o.usd, how: "backlog" };
			res.backlog.push(o.key);
			changed = true;
			continue;
		}
		let how: AlertHow = "pending";
		if (tell)
			try {
				await tell(to, alertText(o));
				how = "told";
			} catch (e) {
				console.error("cost-items: alert not told:", messageOf(e));
			}
		if (how === "pending" && had) continue;
		items[o.key] = { at: now, usd: o.usd, how };
		res[how === "told" ? "told" : "pending"].push(o.key);
		changed = true;
	}
	if (changed || first) setDoc("cost-alerts", state, home);
	return res;
};

// ---- The route ----

// home: $REXCEL_HOME. threads(): /api/cost/daily's lifetime { thread: usd } (costHistory's get().threads); weekThreads(from):
// the same from `from` on (/api/cost/daily?from=, as threadCost.ts asks for the week). tell(id, text):
// a third-person message into a thread, as `artifact tell` sends it; without it, alerts wait in log_state "cost-alerts".
export function createBriefReader() {
	let previous = "";
	const cache = new Map<string, { stamp: string; ids: number[] }>();
	return (jobs: ReturnType<typeof readJobs>, log: ReturnType<typeof readLog>) => {
		const things = [...log.items, ...log.rooms].filter((t) => t.id !== log.root);
		const key = JSON.stringify(things.map(t => [t.id, t.path]));
		if (key !== previous) cache.clear();
		previous = key;
		const refs = new Map<string, number[]>();
		for (const job of inherit(jobs)) {
			const path = job.brief;
			if (!path || refs.has(path)) continue;
			try {
				const st = statSync(path);
				const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
				const hit = cache.get(path);
				const ids = hit?.stamp === stamp ? hit.ids : namedIn(readFileSync(path, "utf8"), things);
				cache.set(path, { stamp, ids });
				refs.set(path, ids);
			} catch { cache.delete(path); }
		}
		for (const path of cache.keys()) if (!refs.has(path)) cache.delete(path);
		return refs;
	};
}

export const costItems = ({ home, jobSnapshot, threads, weekThreads, claude = CLAUDE_ROOT, tell, acks }: {
	home: string;
	jobSnapshot: () => import("./read-cost.ts").Snapshot;
	threads: () => Record<string, number>;
	weekThreads: (from: number) => Record<string, number>;
	claude?: string;
	tell?: Tell;
	acks: () => Acks;
}) => {
	const jobsDir = `${home}/jobs`;
	let cur: { snapshot: unknown; built: ReturnType<typeof buildItems> } | undefined;
	const get = () => {
		const snapshot = jobSnapshot();
		if (cur && cur.snapshot === snapshot) return cur.built;
		const now = Date.now();
		const built = buildItems({
			jobs: snapshot.jobs, jobCost: snapshot.jobCost, log: snapshot.log,
			briefRefs: snapshot.briefRefs, briefText: undefined,
			threads: threads() ?? {},
			weekThreads: weekThreads(now - WEEK) ?? {},
			temps: tempCosts({ claudeRoot: claude, jobsDir, now }),
			now,
		});
		cur = { snapshot, built };
		alerts(built);
		return built;
	};
	let alerting: Promise<void> | undefined;
	const alerts = (built: ReturnType<typeof buildItems>) => {
		if (alerting) return;
		alerting = checkAlerts({ over: built.over(), levels: built.levels(), home, tell, acks })
			.then((r) => {
				if (r.told.length || r.backlog.length || r.rearmed.length)
					console.log(`cost-items: told ${r.told.join(", ") || "none"}; backlog ${r.backlog.join(", ") || "none"}; rearmed ${r.rearmed.join(", ") || "none"}`);
			})
			.catch((e: unknown) => console.error("cost-items: alerts:", messageOf(e)))
			.finally(() => (alerting = undefined));
	};
	return {
		get: () => get().value,
		explain: (id: string | number, kind?: string) => get().explain(id, kind),
		handle: async (req: IncomingMessage, res: ServerResponse, url: URL, { json }: { json: Json }) => {
			if (url.pathname !== "/api/cost/items" || req.method !== "GET") return false;
			try {
				const q = url.searchParams;
				if (q.get("explain") === "1") {
					const k = q.get("kind");
					const kind = k !== null && KINDS.includes(k) ? k : undefined;
					const id = q.get("id");
					const e = id ? get().explain(id, kind) : undefined;
					if (!e) res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: `no costed item ${q.get("id") ?? "(id missing)"}` }));
					else json(req, res, e);
				} else json(req, res, get().value);
			} catch (e) {
				res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: String(messageOf(e)) }));
			}
			return true;
		},
	};
};

// `bun cost-items.ts [home] [id [kind]]`: the items (or one item's parts), from the real files; no alerts.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
	const home = process.argv[2] ?? logHome();
	const paths = { dbPath: `${home}/log.sqlite`, telemetryPath: `${home}/telemetry.sqlite` };
	const t0 = Date.now();
	const now = Date.now();
	// One read for both, so that week ≤ lifetime for a live thread.
	const data = readAll(paths);
	const threads = dailyCost({ data, claude: [] }).threads;
	const weekThreads = dailyCost({ data, claude: [], from: now - WEEK }).threads;
	const t1 = Date.now();
	const jobsDir = `${home}/jobs`;
	const jobs = readJobs(jobsDir);
	const built = buildItems({
		jobs,
		jobCost: jobCosts(jobs, { jobsDir }),
		threads,
		weekThreads,
		temps: tempCosts({ jobsDir, now }),
		now,
		log: readLog(`${home}/log.sqlite`),
		briefText: (p: string) => {
			try {
				return readFileSync(p, "utf8");
			} catch {
				return "";
			}
		},
	});
	console.error(`threads ${t1 - t0} ms, items ${Date.now() - t1} ms`);
	console.log(JSON.stringify(process.argv[3] ? built.explain(process.argv[3], process.argv[4]) : { ...built.value, over: built.over().map((o) => alertText(o)) }, null, 1));
	process.exit(0);
}

// ---- The cost gate (web/UI.md §Rules 7) ----
// A todo's cost is GET /api/cost/items' todos[id] (cost-items.ts: its jobs and its parts', each once). The first time
// it reaches COST_ALERT the server opens one gate on it, "Still worth it?", once only (costAlertAt), its detail listing
// the biggest jobs. An item that already has a gate keeps it; the cost gate opens on the first check after that gate
// closes. "Cap at $N" makes the Todos thread store cap; reaching the cap gates again (and spends the cap).
export const COST_ALERT = 100;
export const COST_GATE = "Still worth it?";
// The next round figure above usd: half the decade's step (104 -> 150, 180 -> 200, 520 -> 550, 1200 -> 1500).
export const roundAbove = (usd: number) => {
	const step = 10 ** Math.floor(Math.log10(Math.max(usd, 1))) / 2;
	return (Math.floor(usd / step) + 1) * step;
};
const dollars = (n: number) => (n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`);
// The gate's detail, from cost-items' explain (its parts, biggest first): what the money went to.
export const costDetail = (usd: number, parts: readonly ItemPart[] = [], top = 8) => {
	const jobs = parts.filter((p) => p.kind === "job" && p.usd > 0).sort((a, b) => b.usd - a.usd);
	const lines = jobs.slice(0, top).map((p) => `- ${p.cel ? `cel(${p.cel}) · ` : ""}${p.name ?? p.id} · ${dollars(p.usd)}`);
	const rest = jobs.slice(top);
	if (rest.length) lines.push(`- and ${rest.length} more · ${dollars(rest.reduce((n, p) => n + p.usd, 0))}`);
	return [`**${dollars(usd)}** so far, at API list price, across ${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}. Biggest first:`, "", ...lines].join("\n");
};
// The list with cost gates opened: { items, opened: [{ id, text, usd, cap? }] }. costs: { id: usd }; explain(id) ->
// { parts } (cost-items.ts) for the detail.
// A todo the gate reads and writes (todos.ts's TodoItem).
type GateTodo = Pick<TodoItem, "id" | "text" | "status" | "parent" | "gate" | "choices" | "detail" | "gateAt" | "costAlertAt" | "cap" | "costGate">;
export type OpenedGate = { id: string; text: string; usd: number; cap?: number };
export const costGates = <T extends GateTodo>(items: T[], costs: Record<string, number>, now = Date.now(), explain: (id: string) => { parts?: ItemPart[] } | undefined = () => undefined, limit = COST_ALERT) => {
	const opened: OpenedGate[] = [];
	const byId = new Map<string | undefined, T>(items.map((t) => [t.id, t]));
	const open = (t: T) => t.status !== "done";
	// The todos that would open a first-$100 gate this pass (one that already has a gate can't take another now).
	const crossing = new Set(items.filter((t) => open(t) && !t.gate && !t.costAlertAt && (costs[t.id] ?? 0) >= limit).map((t) => t.id));
	// A part's money is inside its parent's: when an open ancestor is crossing now, has a cost gate open, or has been
	// answered (costAlertAt), the decision is that ancestor's, asked once. `by` is the topmost crossing ancestor, if any.
	const covered = (t: T): { any: boolean; by?: string } => {
		let by: string | undefined;
		let any = false;
		const seen = new Set([t.id]);
		for (let a = byId.get(t.parent); a && !seen.has(a.id); a = byId.get(a.parent)) {
			seen.add(a.id);
			if (!open(a)) continue;
			if (crossing.has(a.id)) {
				by = a.id;
				any = true;
			} else if (a.costGate || a.costAlertAt) any = true;
		}
		return { any, by };
	};
	const included = new Map<string, { id: string; text: string; usd: number }[]>();
	let marked = false;
	const next = items.map((t) => {
		if (t.status === "done" || t.gate) return t;
		const usd = costs[t.id] ?? 0;
		const first = !t.costAlertAt && usd >= limit;
		const capped = !!t.cap && usd >= t.cap;
		if (!first && !capped) return t;
		const cov = first ? covered(t) : { any: false };
		if (cov.any && !capped) {
			marked = true;
			if (cov.by) included.set(cov.by, [...(included.get(cov.by) ?? []), { id: t.id, text: t.text, usd }]);
			return { ...t, costAlertAt: now };
		}
		const { cap, ...rest } = t;
		// In the order they were set one by one (a key t already had keeps its place).
		const u = {
			...rest,
			gate: COST_GATE,
			choices: ["Keep going", `Cap at ${dollars(roundAbove(usd))}`, "Stop"],
			detail: costDetail(usd, explain(t.id)?.parts),
			costGate: true as const,
			gateAt: now,
			...(first ? { costAlertAt: now } : {}),
		};
		opened.push({ id: t.id, text: t.text, usd, ...(capped && !first && { cap }) });
		return u;
	});
	for (const [id, inc] of included) {
		const i = next.findIndex((t) => t.id === id);
		if (i < 0 || !next[i].costGate || next[i].gateAt !== now) continue;
		next[i] = { ...next[i], detail: [next[i].detail, "", ...inc.map((c) => `includes ${c.id} (${c.text}), ${dollars(c.usd)}`)].join("\n") };
	}
	return { items: opened.length || marked ? next : items, opened };
};
