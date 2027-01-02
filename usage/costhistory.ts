// log's cost, per minute, hour or day, and why each dollar was spent, for the Cost explorer
// (web/src/components/CostExplorer.tsx) and the contact card's Usage. Read-only.
//
// Source: every pi.assistant entry in log.sqlite carries its model call's usage (tokens and cost), a timestamp and its
// thread (conversation_id), back to log's first message, so the series covers log's whole life. Compaction summaries
// are model calls too but leave no usage in the transcript:
// - Since telemetry began, telemetry.sqlite has every request (pi.ai.request spans); one whose response.id
//   matches no pi.assistant entry is a compaction call, counted at its own time, on the thread whose pi.compaction
//   entry it wrote (ended within a few seconds of it). A call that started within 1 s of such a call and wrote no
//   entry of its own (a parallel compaction whose summary was dropped) goes on that call's thread.
// - Before that, the lifetime snapshots (cost.ts, log_state "usage") count them: the gap between two snapshots and the calls in
//   between is put on that interval's compaction entries (split evenly), or on the later snapshot's bucket when there
//   were none, as "other".
// - The reference is pi-durable's own ledger: each conversation's pi.usage document, written in the same commit as each
//   response, compaction calls included (models and tools buckets). `ledger` reports it against the series: ledger -
//   total (gap), and the threads whose own gap is over $0.01. A gap after telemetry began (a compaction call that
//   finished as log restarted, so its span was never flushed) is placed on that thread's compaction entries that no
//   span matched (placed), as compactionCall cost, never more than the whole gap; what can't be placed stays in gap,
//   and flag says |gap| > $0.01.
//
// Claude Code (claudecode.ts): every Claude Code session on this machine (~/.claude/projects), the user's own and the
// workers', priced with the same published table. A series of its own, `claudeCode`, never part of log's total: per
// bucket { total, calls, cwds }, and overall { total, calls, models, cwds: { folder: { cost, calls } }, unpriced, fast,
// first (the oldest call still on disk) }. A folder is where its session started.
// Each call also has a source (sourceOf), since a cel's agent keeps the folder it was first started in whatever job it
// is given: `sources` beside `cwds` (per bucket { key: cost }, overall { key: { cost, calls } }), keyed
// - job:<name>: a Rexcel job whose record ($REXCEL_HOME/jobs/*.json, jobSessions) names the call's session; when one
//   session served several jobs, the one whose run started last at or before the call;
// - brief:<name>: else, the brief the session's own prompts last named by then (rexcel/briefs/BRIEF-<name>, or ~/Workers/briefs/BRIEF-<name>);
// - temp:<word>: else, a folder under the OS temp folder (T/<word>-…/…, e.g. the ReOrdering benchmark's
//   reorder-haiku-plos-…-1/work/chunks): <word>, the folder name's first word only, so one-off runs add up as one
//   source. The full folder name stays as the run's label: sources[key].labels { folder: { cost, calls } };
// - cwd:<folder>: else, the folder, as in cwds.
//
// Why each call's cache write happened (its cause), per thread, calls in id order:
// - turn: cacheRead >= 50% of the context (input + cacheRead + cacheWrite), or the thread's first call: new content;
// - compaction: otherwise, and a pi.compaction came since the thread's previous call: the rewritten summary prefix;
// - idle: otherwise (nearly always > 1h since the previous call: the 1h prompt cache expired).
// A turn after a gap that the keep-warm pinger (removed) kept warm reads the cache, so it is a turn by the first rule, not idle.
// - warm: a cache-warming ping (the keep-warm pinger, since removed): a pi.ai.request span whose parent is a log.warm span, on that span's
//   log.thread. Its whole cost is the cause (the span has no per-part costs). Pings write no transcript entry and no
//   pi.usage, so they are never taken for compaction calls, and the ledger check leaves them out (ledger.warm says how
//   much). Per bucket `warm` counts them; `calls` stays the transcript's calls.
// Each bucket splits its cost by cause: io (output + input), cacheRead, turn, idle, compaction (the three writes) and
// compactionCall (telemetry's compaction calls and the snapshots' "other"), query (a model a script called: llm_query and
// models.complete in codemode, whose request span sits under a pi.tool phase), and by thread.
//
// Moments: log_state "moments" ($LOG_MOMENTS, a file, in tests), a list of { date (ISO, optionally with a time), title, kind: life|build|tool|shock,
// note?, link? }, curated by log; served as is. Shocks: days whose cost is more than SHOCK x the median of the 14 days
// before (days with any cost), and at least $1, flagged for the view as unlabelled ticks the moments can explain.
//
// GET /api/cost/daily[?by=hour] → lifetime: { by, days, total, models, causes, threads, titles, first, last, moments,
// shocks, reconciled, ledger, claudeCode, warm }.
// GET /api/cost/daily?by=minute|hour|day&from=<ms>&to=<ms>&calls=1 → a window (from defaults to local midnight today,
// to to now; any of from, to, calls=1 or by=minute asks for one): the same, with window: { from, to }, lifetime (the
// lifetime total) and, with calls=1, calls: [{ at, thread, title, model, tokens, cost, cause }], compaction calls
// included. Cached for one shared snapshot
// (checked at most every 30s). A window's ledger, reconciled and lifetime are the lifetime ones.
import { readdirSync, realpathSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { entries, getDoc, setDoc } from "../server/state.ts";
import { homedir, tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { claudeCodeCalls, type ClaudeCodeCall, ROOT as CLAUDE_ROOT } from "./claudecode.ts";
import { createCostReader } from "./read-cost.ts";
import { costItems } from "./cost-items.ts";
import { readPiWorkerJobs } from "./pi-jobs.ts";
import { compactMomentsReview, evaluateMomentsReview, type MomentsReviewMeta, readMomentsMeta, type ShockDay } from "./moments-review.ts";
import { conf } from "../server/config.ts";
import { logHome } from "../server/places.ts";

const SHOCK = 2.5;
const MIN_SHOCK = 1;
const PARTS = ["input", "output", "cacheRead", "cacheWrite"] as const;
export const CAUSES = ["io", "cacheRead", "turn", "idle", "compaction", "compactionCall", "query", "warm", "aborted"] as const;
export type Cause = (typeof CAUSES)[number];
type Part = (typeof PARTS)[number];
// A compaction call's request ends a moment before its pi.compaction entry is written.
const COMPACTION_MATCH_MS = 5_000;
// Parallel compaction calls start together (three within 32 ms); only one writes an entry.
const SIBLING_MS = 1_000;
// What the ledger may differ from the series by, in dollars.
const LEDGER_TOLERANCE = 0.01;

// ---- Types ----
// A call's tokens and dollars by part (any may be missing), dollars with the total pi-ai or telemetry gave.
type PartCounts = Partial<Record<Part, number>>;
type CallCost = PartCounts & { total?: number };
// A transcript entry's usage (model[0].usage), as pi-ai records it.
type EntryUsage = PartCounts & { cost?: CallCost };
// A thread as recorded: a conversation id (entries), or whatever JSON a telemetry attribute holds (conversation.id,
// log.thread). Used as an object key, so String() is the key it always was.
type ThreadRef = unknown;
// A model call from the transcript: its cause is the cache write's (turn, compaction or idle).
export type EntryCall = { at: number; thread: number; rid: string | null; model: string; cost: CallCost; tokens: EntryUsage; cause: "turn" | "compaction" | "idle" };
// A model call from telemetry that wrote no entry: a compaction call, a script's query, an aborted call or a ping.
export type SpanCall = { at: number; thread: ThreadRef; model: string; cost: CallCost & { total: number }; tokens: Record<Part, number>; cause: "compactionCall" | "query" | "aborted" | "warm" };
type Call = EntryCall | SpanCall;
// A pi.compaction entry; matched once a telemetry call (or a $0 one) is found for it.
export type CompactionEntry = { at: number; thread: number; matched?: boolean };
type CompactionCalls = { since: number; list: SpanCall[]; warm: SpanCall[] };
// pi-durable's ledger per thread: the models and tools buckets' lifetime dollars.
type LedgerTotals = { models: number; tools: number };
type Snap = { at: number; models: Record<string, number> };
// What the snapshots and the ledger add beyond the calls seen (fillsOf).
type Fill = { at: number; thread?: ThreadRef; model: string; cost: number; ledger?: true };
type Ledger = { total: number; tools: number; gap: number; placed: number; flag: boolean; threads: Record<string, number>; warm: number; aborted: number };
type Fills = { fills: Fill[]; reconciled: number; ledger: Ledger };
// The files, read once (readAll); fillsCache is fillsOf's, kept on the read.
export type History = {
	calls: EntryCall[];
	compactions: CompactionEntry[];
	titles: Record<string, string>;
	compactionCalls: CompactionCalls;
	snaps: Snap[];
	ledger: Record<string, LedgerTotals>;
	fillsCache?: Fills;
};
type Bucket = {
	date: string;
	start: number;
	total: number;
	cost: Record<Part | "other", number>;
	tokens: Record<Part, number>;
	causes: Record<Cause, number>;
	threads: Record<string, number>;
	models: Record<string, number>;
	calls: number;
	warm: number;
	claudeCode: { total: number; calls: number; tokens: Record<Part, number>; cwds: Record<string, number>; sources: Record<string, number> };
};
// A curated moment (log_state "moments" or $LOG_MOMENTS); at and split are added as it is served.
type Side = { cost: number; calls: number; perCall: number | undefined; perDay: number; days: number };
export type Moment = { date: string; title: string; kind?: string; note?: string; link?: string; at?: number; split?: { before: Side; after: Side }; [key: string]: unknown };
const isMoment = (m: unknown): m is Moment => typeof m === "object" && m !== null && typeof (m as { date?: unknown }).date === "string" && typeof (m as { title?: unknown }).title === "string";
// A Rexcel job record ($REXCEL_HOME/jobs/<id>.json), the fields usage reads. Records are written by workers/jobs.ts.
export type JobRun = { start?: number } | null | undefined;
export type JobRecord = {
	id: string;
	name?: string;
	// The thread that asked for it, the worker's model and account.
	from?: string;
	model?: string;
	account?: string;
	addr?: string | null;
	brief?: string;
	todo?: string;
	outcome?: string;
	start?: number;
	end?: number;
	set?: number;
	runs?: JobRun[];
	usage?: { cost?: number; sessions?: string[]; at?: number };
	progress?: { sessionId?: string };
	inherited?: string;
};
// What jobSessions reads of a record (any parsed JSON object).
type JobSessionsOf = Pick<JobRecord, "usage" | "progress">;
// One run of a job in a Claude Code session: when it started, and the job's name.
export type JobRunStart = { start: number; name: string };
export type JobRuns = Map<string, JobRunStart[]>;
// What sourceOf reads of a Claude Code call.
type SourceCall = Pick<ClaudeCodeCall, "session" | "at" | "brief" | "cwd">;
export const isFiniteNumber = (n: unknown): n is number => Number.isFinite(n);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (at: number) => {
	const d = new Date(at);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
// A bucket's key, in local time: "2030-01-02", "2030-01-02T14" or "2030-01-02T14:05".
// by: "day", "hour", else minute.
const keyOf = (by: string) => (at: number) => {
	const d = new Date(at);
	if (by === "day") return localDate(at);
	if (by === "hour") return `${localDate(at)}T${pad(d.getHours())}`;
	return `${localDate(at)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const parts = (key: string): [number, number, number, number, number] => {
	const [y, m, d] = key.slice(0, 10).split("-").map(Number);
	return [y, m - 1, d, key.length > 10 ? Number(key.slice(11, 13)) : 0, key.length > 13 ? Number(key.slice(14, 16)) : 0];
};
const startOf = (key: string) => new Date(...parts(key)).getTime();
const nextKey = (key: string) => {
	const [y, m, d, h, min] = parts(key);
	if (key.length === 10) return localDate(new Date(y, m, d + 1, 12).getTime());
	if (key.length > 13) return keyOf("minute")(new Date(y, m, d, h, min + 1).getTime());
	return keyOf("hour")(new Date(y, m, d, h + 1).getTime());
};
const shortModel = (m: unknown) => String(m).replace(/^[^/]+\//, "");
const round = (n: number) => Math.round(n * 1e6) / 1e6;
const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

const emptyBucket = (date: string): Bucket => ({
	date,
	start: startOf(date),
	total: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, other: 0 },
	tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	causes: zero(CAUSES),
	threads: {},
	models: {},
	calls: 0,
	warm: 0,
	claudeCode: { total: 0, calls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cwds: {}, sources: {} },
});

// The Claude Code sessions a job ran in: its record's usage.sessions, else (a job workers/runner.ts ran) the one its
// progress names, which replies continue.
export const jobSessions = (j: JobSessionsOf | undefined): string[] => j?.usage?.sessions ?? (j?.progress?.sessionId ? [j.progress.sessionId] : []);

// Rexcel job records by Claude Code session: Map(session -> [{ start, name }] by start), one entry per run start.
export const jobRuns = (jobsDir: string): JobRuns => {
	const out: JobRuns = new Map();
	let files: string[] = [];
	try {
		files = readdirSync(jobsDir).filter((f) => f.endsWith(".json"));
	} catch {
		return out;
	}
	for (const f of files) {
		// Any JSON: a non-object has no sessions, as `?.` read it.
		const v = readJson(`${jobsDir}/${f}`, undefined);
		const j = isObject(v) ? (v as Partial<JobRecord>) : undefined;
		const sessions = jobSessions(j);
		if (!j || !Array.isArray(sessions) || !sessions.length) continue;
		const name = String(j.name ?? f.slice(0, -5)).replace(/^BRIEF-/, "");
		const starts = (j.runs ?? []).map((r) => r?.start).filter(isFiniteNumber);
		if (!starts.length && isFiniteNumber(j.start)) starts.push(j.start);
		for (const sess of sessions)
			for (const start of starts) {
				let runs = out.get(sess);
				if (!runs) out.set(sess, (runs = []));
				runs.push({ start, name });
			}
	}
	for (const runs of out.values()) runs.sort((a, b) => a.start - b.start);
	return out;
};

// A Claude Code call's source key (see the top of the file). cwd: its folder as shown (~/…).
export const sourceOf = (c: SourceCall, runs: JobRuns, cwd: string) => {
	const r = runs.get(c.session);
	if (r) {
		let name: string | undefined;
		for (const x of r) if (x.start <= c.at) name = x.name;
		if (name) return `job:${name}`;
	}
	if (c.brief) return `brief:${c.brief}`;
	return `${tempKey(c.cwd) ?? "cwd:" + cwd}`;
};

// The OS temp folders a one-off run's folder may sit under.
const tempRoots = (() => {
	const r: string[] = [];
	try { r.push(realpathSync(tmpdir())); } catch {}
	return r;
})();
// The first path part under the OS temp folder T (the run's folder name), or undefined when the folder isn't under it.
const tempName = (folder: unknown) => {
	if (typeof folder !== "string") return undefined;
	let rest: string | undefined;
	for (const t of tempRoots) if (folder.startsWith(`${t}/`)) rest = folder.slice(t.length + 1);
	rest ??= folder.match(/^(?:\/private)?\/var\/folders\/[^/]+\/[^/]+\/T\/(.+)/)?.[1] ?? folder.match(/^(?:\/private)?\/tmp\/(.+)/)?.[1];
	return rest?.split("/")[0];
};
// temp:<word> for a folder T/<word>-…/…, where T is the OS temp folder: the name's first word (reorder-haiku-…-1 and
// reorder-glgp1a7n are both temp:reorder). A name counts when it ends in a random suffix (<word>-glgp1a7n) or has at
// least three words (<word>-a-b); else undefined.
export const tempKey = (folder: unknown) => {
	const name = tempName(folder);
	const m = name?.match(/^([A-Za-z][A-Za-z0-9]*)[-_](.+)$/);
	return m && (/^[a-z0-9]{6,}$/i.test(m[2]) || /[-_]/.test(m[2])) ? `temp:${m[1]}` : undefined;
};
// The run's label: the full folder name, for a folder tempKey keys.
export const tempLabel = (folder: unknown) => (tempKey(folder) ? tempName(folder) : undefined);

// Model calls from the transcript, in id order, each with its thread and cause: { at, thread, rid, model, cost, tokens,
// cause }. And the compaction entries: { at, thread }.
type EntryRow = { thread: number; kind: string; at: number | null; model: string | null; rid: string | null; usage: string | null; provider: string | null; rm: string | null; sr: string | null };
const readEntries = (db: DatabaseSync) => {
	const rows = db
		.prepare(
			`SELECT conversation_id AS thread, json_extract(record,'$.kind') AS kind, json_extract(record,'$.model[0].timestamp') AS at,
			        json_extract(record,'$.model[0].model') AS model, json_extract(record,'$.model[0].responseId') AS rid,
			        json_extract(record,'$.model[0].usage') AS usage, json_extract(record,'$.model[0].provider') AS provider,
			        json_extract(record,'$.model[0].responseModel') AS rm, json_extract(record,'$.model[0].stopReason') AS sr
			 FROM entries WHERE json_extract(record,'$.kind') IN ('pi.assistant','pi.compaction') ORDER BY id`,
		)
		.all() as EntryRow[];
	const prev = new Map<number, { at?: number | null; compacted: boolean }>();
	const calls: EntryCall[] = [];
	const compactions: CompactionEntry[] = [];
	for (const r of rows) {
		if (r.kind === "pi.compaction") {
			prev.set(r.thread, { ...prev.get(r.thread), compacted: true });
			if (isFiniteNumber(r.at)) compactions.push({ at: r.at, thread: r.thread });
			continue;
		}
		const u = r.usage ? (JSON.parse(r.usage) as EntryUsage | null) : undefined;
		if (!u) continue;
		// Own-tool stubs: zero-usage toolUse assistant entries that are not model calls.
		if (r.sr === "toolUse" && !r.rm && !r.rid && !(u.input ?? 0) && !(u.output ?? 0) && !(u.cacheRead ?? 0) && !(u.cacheWrite ?? 0) && !(u.cost?.total ?? 0)) continue;
		const p = prev.get(r.thread);
		const ctx = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
		const cause = (u.cacheRead ?? 0) >= 0.5 * ctx || !p?.at ? "turn" : p.compacted ? "compaction" : "idle";
		prev.set(r.thread, { at: r.at, compacted: false });
		if (!isFiniteNumber(r.at)) continue;
		calls.push({ at: r.at, thread: r.thread, rid: r.rid, model: shortModel(r.model ?? "unknown"), cost: u.cost ?? {}, tokens: u, cause });
	}
	return { calls, compactions };
};

// Compaction calls from telemetry: requests with a cost whose response matches no transcript entry, and isn't a ping.
// { since: the first request's time, list: [{ at, thread?, model, cost: { total }, tokens, cause }], warm: the pings,
// [{ ..., cause: "warm" }] }.
// A pi.ai.request span's attributes, the keys read here (telemetry writes them with these types).
type RequestAttrs = { model?: string; stop?: string; "response.id"?: string; "usage.input"?: number; "usage.output"?: number; "usage.cache_read"?: number; "usage.cache_write"?: number; "cost.total"?: number };
type RequestRow = { s: number; e: number; a: string | null; p: string | null; t: string };
const readCompactionCalls = (telemetryPath: string, calls: EntryCall[], compactions: CompactionEntry[]): CompactionCalls => {
	let db: DatabaseSync;
	try {
		db = new DatabaseSync(telemetryPath, { readOnly: true });
	} catch {
		return { since: Infinity, list: [], warm: [] };
	}
	try {
		const rows = db.prepare(`SELECT started_us / 1000.0 AS s, ended_us / 1000.0 AS e, attributes AS a, parent_id AS p, trace_id AS t FROM telemetry_spans WHERE name = 'pi.ai.request' ORDER BY started_us`).all() as RequestRow[];
		// Parent phases' outcomes, and the thread each trace names (conversation.id on pi.durable.submit, or log.thread).
		const phases = new Map<string | null, unknown>(db.prepare(`SELECT id, json_extract(attributes, '$.outcome') AS o FROM telemetry_spans WHERE name = 'pi.durable.phase' AND attributes LIKE '%aborted%'`).all().map((row) => {
			const r = row as { id: string; o: unknown };
			return [r.id, r.o] as const;
		}));
		const tools = new Set<string | null>(db.prepare(`SELECT id FROM telemetry_spans WHERE name = 'pi.durable.phase' AND json_extract(attributes, '$."task.name"') = 'pi.tool'`).all().map((r) => (r as { id: string }).id));
		const traceThread = new Map<string, ThreadRef>();
		for (const r of db.prepare(`SELECT trace_id AS t, attributes AS a FROM telemetry_spans WHERE name = 'pi.durable.submit' OR attributes LIKE '%log.thread%'`).all() as { t: string; a: string | null }[]) {
			try {
				const x = JSON.parse(r.a ?? "{}") as Record<string, unknown>;
				const th = x["conversation.id"] ?? x["log.thread"];
				if (th !== undefined && !traceThread.has(r.t)) traceThread.set(r.t, th);
			} catch {}
		}
		const pings = new Map(db.prepare(`SELECT id, attributes AS a FROM telemetry_spans WHERE name = 'log.warm'`).all().map((row) => {
			const r = row as { id: string; a: string | null };
			return [r.id, r.a] as const;
		}));
		const rids = new Set<string | null | undefined>(calls.map((c) => c.rid).filter(Boolean));
		const list: SpanCall[] = [];
		const warm: SpanCall[] = [];
		for (const r of rows) {
			let a: RequestAttrs;
			try {
				a = JSON.parse(r.a ?? "{}") as RequestAttrs;
			} catch {
				continue;
			}
			const total = a["cost.total"];
			const tokens = { input: a["usage.input"] ?? 0, output: a["usage.output"] ?? 0, cacheRead: a["usage.cache_read"] ?? 0, cacheWrite: a["usage.cache_write"] ?? 0 };
			if (r.p && pings.has(r.p)) {
				let thread: ThreadRef;
				try {
					thread = (JSON.parse(pings.get(r.p) ?? "{}") as Record<string, unknown>)["log.thread"];
				} catch {}
				if (total) warm.push({ at: r.s, thread, model: shortModel(a.model ?? "unknown"), cost: { total }, tokens, cause: "warm" });
				continue;
			}
			if (!total) {
				// A $0 (quota) compaction still matches its entry, so no Anthropic ledger gap lands on it.
				const zero = compactions.find((c) => Math.abs(c.at - r.e) <= COMPACTION_MATCH_MS);
				if (zero && !rids.has(a["response.id"])) zero.matched = true;
				continue;
			}
			if (rids.has(a["response.id"])) continue;
			// A script's own model call writes no entry; pi.usage has it in its tools bucket (an aborted one, not).
			if (tools.has(r.p) && a.stop !== "aborted" && phases.get(r.p) !== "aborted") {
				list.push({ at: r.s, thread: traceThread.get(r.t), model: shortModel(a.model ?? "unknown"), cost: { total }, tokens, cause: "query" });
				continue;
			}
			// Billed, then aborted before pi wrote its entry: not a compaction, and pi.usage never sees it.
			if (a.stop === "aborted" || phases.get(r.p) === "aborted") {
				list.push({ at: r.s, thread: traceThread.get(r.t), model: shortModel(a.model ?? "unknown"), cost: { total }, tokens, cause: "aborted" });
				continue;
			}
			const near = compactions.find((c) => Math.abs(c.at - r.e) <= COMPACTION_MATCH_MS);
			if (near) near.matched = true;
			list.push({
				at: r.s,
				thread: near?.thread,
				model: shortModel(a.model ?? "unknown"),
				cost: { total },
				tokens,
				cause: "compactionCall",
			});
		}
		// A call with no entry of its own that started with a matched compaction call is its dropped sibling.
		for (const c of list)
			if (c.thread === undefined && c.cause === "compactionCall") c.thread = list.find((o) => o !== c && o.cause === "compactionCall" && o.thread !== undefined && Math.abs(o.at - c.at) <= SIBLING_MS)?.thread;
		return { since: rows[0]?.s ?? Infinity, list, warm };
	} catch {
		return { since: Infinity, list: [], warm: [] };
	} finally {
		db.close();
	}
};

// pi-durable's ledger: each conversation's latest pi.usage document, lifetime totals per model ({ thread: cost }), the
// models and tools buckets together.
type LedgerBucket = { cost?: { total?: number } };
type LedgerDoc = { models?: Record<string, LedgerBucket>; tools?: Record<string, LedgerBucket> };
const readLedger = (db: DatabaseSync) => {
	const out: Record<string, LedgerTotals> = {};
	try {
		const rows = db
			.prepare(
				`SELECT d.owner_id AS thread, r.content AS c FROM documents d JOIN document_revisions r ON r.document_id = d.id
				 WHERE d.kind IN ('"pi.usage"','pi.usage') AND r.seq = (SELECT max(seq) FROM document_revisions WHERE document_id = d.id)`,
			)
			.all() as { thread: number; c: string }[];
		for (const r of rows) {
			const doc = JSON.parse(r.c) as LedgerDoc;
			const cost = (b: keyof LedgerDoc) => Object.values(doc[b] ?? {}).reduce((n, u) => n + (u.cost?.total ?? 0), 0);
			out[r.thread] = { models: cost("models"), tools: cost("tools") };
		}
	} catch {}
	return out;
};

// Each thread's name: the latest base revision's title of the artifact or room its conversation owns; 1 is the main chat.
const readTitles = (db: DatabaseSync) => {
	const titles: Record<string, string> = { 1: "main" };
	try {
		const rows = db
			.prepare(
				`SELECT d.owner_id AS thread, json_extract(r.content,'$.title') AS title FROM documents d
				 JOIN document_revisions r ON r.document_id = d.id AND r.kind = 'base'
				 WHERE d.scope_kind = 'conversation' AND d.kind IN ('"rexcel.artifact"','"rexcel.room"','rexcel.artifact','rexcel.room')
				 ORDER BY d.owner_id, d.id, r.seq`,
			)
			.all() as { thread: number; title: unknown }[];
		for (const r of rows) if (r.thread !== 1 && typeof r.title === "string" && r.title) titles[r.thread] = r.title;
	} catch {}
	return titles;
};

const readJson = (file: string, fallback: unknown): unknown => {
	try {
		const v: unknown = JSON.parse(readFileSync(file, "utf8"));
		return Array.isArray(fallback) && !Array.isArray(v) ? fallback : v;
	} catch {
		return fallback;
	}
};

// A moment's date: "2030-01-02" (taken as noon) or "2030-01-02T14:18", in local time unless it says otherwise.
// A JSON file's array (readJson's fallback for anything else).
const readJsonArray = (file: string): unknown[] => {
	const v = readJson(file, []);
	return Array.isArray(v) ? v : [];
};
const momentTime = (date: string) => new Date(date.length === 10 ? `${date}T12:00` : date).getTime();

const median = (xs: readonly number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const callTotal = (c: { cost: CallCost }) => c.cost.total ?? PARTS.reduce((s, p) => s + (c.cost[p] ?? 0), 0);

// The files, read once; dailyCost buckets what they hold.
// A lifetime snapshot (cost.ts, log_state "usage"): per model bucket, its cost.
type UsageSnapshot = { at: number; models?: Record<string, LedgerBucket> };
export const readAll = ({ dbPath, telemetryPath }: { dbPath: string; telemetryPath?: string }): History => {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	let entries: ReturnType<typeof readEntries>, titles: Record<string, string>, ledger: Record<string, LedgerTotals>, usage: UsageSnapshot[] = [];
	try {
		entries = readEntries(db);
		titles = readTitles(db);
		ledger = readLedger(db);
		try {
			usage = db.prepare("SELECT value FROM log_state WHERE store = 'usage' ORDER BY key").all().map((r) => JSON.parse((r as { value: string }).value) as UsageSnapshot);
		} catch {} // no log_state yet
	} finally {
		db.close();
	}
	const compactionCalls = telemetryPath ? readCompactionCalls(telemetryPath, entries.calls, entries.compactions) : { since: Infinity, list: [], warm: [] };
	const snaps = usage
		.map((s) => ({ at: s.at, models: Object.fromEntries(Object.entries(s.models ?? {}).map(([m, u]) => [shortModel(m), u.cost?.total ?? 0])) }))
		.sort((a, b) => a.at - b.at);
	return { ...entries, titles, compactionCalls, snaps, ledger };
};

// key(x) as a property key: String() of it.
const sumBy = <T,>(xs: readonly T[], key: (x: T) => ThreadRef, value: (x: T) => number) => {
	const out: Record<string, number> = {};
	for (const x of xs) out[String(key(x))] = (out[String(key(x))] ?? 0) + value(x);
	return out;
};

// The costs the series adds beyond the calls it saw, over log's whole life, once per read: { fills: [{ at, thread?,
// model, cost }], reconciled, ledger }. Windows only bucket them.
const fillsOf = (all: History): Fills => {
	if (all.fillsCache) return all.fillsCache;
	const { calls, compactions, compactionCalls, snaps } = all;
	const every: Call[] = [...calls, ...compactionCalls.list];
	const fills: Fill[] = [];
	// Before telemetry: what the lifetime snapshots count beyond the calls is compaction (or other) cost, put on that
	// interval's compaction entries, or at the snapshot. Telemetry's calls count as seen, so the interval it began in
	// adds nothing twice.
	let reconciled = 0;
	let prevAt = -Infinity;
	let prev: Record<string, number> = {};
	for (const s of snaps) {
		if (prevAt < compactionCalls.since)
			for (const [model, total] of Object.entries(s.models)) {
				const seen = every.filter((c) => c.model === model && c.at > prevAt && c.at <= s.at).reduce((n, c) => n + callTotal(c), 0);
				const gap = total - (prev[model] ?? 0) - seen;
				if (gap <= 0.005) continue;
				const where = compactions.filter((c) => c.at > prevAt && c.at <= s.at);
				const targets: { at: number; thread?: number }[] = where.length ? where : [{ at: s.at }];
				for (const target of targets) {
					reconciled += gap / targets.length;
					fills.push({ at: target.at, thread: target.thread, model, cost: gap / targets.length });
				}
			}
		prevAt = s.at;
		prev = s.models;
	}
	// The ledger. The series' lifetime per thread ("?" for calls no thread could be found for) against it. Pings
	// (the keep-warm pinger, since removed) are left out on purpose: pi.usage never sees them.
	const warmTotal = (compactionCalls.warm ?? []).reduce((n, c) => n + callTotal(c), 0);
	const abortedTotal = every.filter((c) => c.cause === "aborted").reduce((n, c) => n + callTotal(c), 0);
	const series = sumBy([...every.filter((c) => c.cause !== "aborted"), ...fills], (c) => c.thread ?? "?", (c) => (typeof c.cost === "number" ? c.cost : callTotal({ cost: c.cost })));
	const ledgerThreads = Object.fromEntries(Object.entries(all.ledger ?? {}).map(([t, l]) => [t, l.models + l.tools]));
	const ledgerTotal = Object.values(ledgerThreads).reduce((a, b) => a + b, 0);
	const tools = Object.values(all.ledger ?? {}).reduce((n, l) => n + l.tools, 0);
	const seriesTotal = Object.values(series).reduce((a, b) => a + b, 0);
	// Place a missing amount (after telemetry began) on the thread's unmatched compaction entries, up to the whole gap.
	let room = ledgerTotal - seriesTotal;
	let placed = 0;
	if (room > LEDGER_TOLERANCE)
		for (const [t, l] of Object.entries(ledgerThreads)) {
			const gap = l - (series[t] ?? 0);
			// The model is the thread's newest costed call at or before the compaction; a compaction that followed a $0
			// quota call is not where an Anthropic gap belongs.
			const mine = calls.filter((c) => String(c.thread) === t);
			const costed = mine.filter((c) => callTotal(c) > 0);
			const modelAt = (c: { at: number }) => costed.findLast((x) => x.at <= c.at)?.model ?? costed.findLast(() => true)?.model;
			const where = compactions.filter((c) => {
				if (String(c.thread) !== t || c.matched || c.at < compactionCalls.since) return false;
				const before = mine.findLast((x) => x.at <= c.at);
				return !(before && callTotal(before) === 0) && modelAt(c) !== undefined;
			});
			if (gap <= LEDGER_TOLERANCE || !where.length || room <= LEDGER_TOLERANCE) continue;
			const amount = Math.min(gap, room);
			room -= amount;
			placed += amount;
			for (const c of where) fills.push({ at: c.at, thread: c.thread, model: modelAt(c) ?? "unknown", cost: amount / where.length, ledger: true });
			series[t] = (series[t] ?? 0) + amount;
		}
	const gap = ledgerTotal - (seriesTotal + placed);
	const threadGaps: Record<string, number> = {};
	for (const t of new Set([...Object.keys(ledgerThreads), ...Object.keys(series)])) {
		const g = (ledgerThreads[t] ?? 0) - (series[t] ?? 0);
		if (Math.abs(g) > LEDGER_TOLERANCE) threadGaps[t] = round(g);
	}
	const ledger = {
		total: round(ledgerTotal),
		tools: round(tools),
		gap: round(gap),
		placed: round(placed),
		flag: Math.abs(gap) > LEDGER_TOLERANCE,
		threads: threadGaps,
		warm: round(warmTotal),
		aborted: round(abortedTotal),
	};
	return (all.fillsCache = { fills, reconciled, ledger });
};

// windowDays: the days before a day whose median judges a shock (limits.usageWindowDays); read only when shocks are.
// dbPath and telemetryPath are read unless data (readAll's) is given; claude: the Claude Code calls, else read from
// claudeRoot; moments: the moment rows (any JSON; a row with a string date and title is kept), else $LOG_MOMENTS's file.
export type DailyCostOptions = {
	dbPath?: string;
	telemetryPath?: string;
	momentsPath?: string;
	moments?: readonly unknown[];
	momentsMeta?: MomentsReviewMeta;
	jobsDir?: string;
	now?: number;
	by?: string;
	from?: number;
	to?: number;
	withCalls?: boolean;
	data?: History;
	claudeRoot?: string;
	claude?: ClaudeCodeCall[];
	configHome?: string;
	windowDays?: number;
};
// One call of a window (calls=1).
export type WindowCall = { at: number; thread: ThreadRef; title: string; model: string; tokens: Record<string, number>; cost: Record<string, number>; cause: Cause };
export type DailyCost = {
	at: number;
	by: string;
	first: string | undefined;
	last: string | undefined;
	total: number;
	models: Record<string, number>;
	causes: Record<Cause, number>;
	threads: Record<string, number>;
	titles: Record<string, string>;
	reconciled: number;
	ledger: Ledger;
	claudeCode: ClaudeCodeSummary;
	warm: ReturnType<typeof warmSummary>;
	days: Bucket[];
	shocks: ShockDay[];
	moments: Moment[];
	momentsReview?: ReturnType<typeof compactMomentsReview>;
	window?: { from: number; to: number };
	calls?: WindowCall[];
	// A window's: the lifetime totals (costHistory's get).
	lifetime?: number;
	lifetimeClaudeCode?: number;
};
type ClaudeCodeSummary = {
	total: number;
	calls: number;
	models: Record<string, number>;
	cwds: Record<string, { cost: number; calls: number }>;
	sources: Record<string, { cost: number; calls: number; labels?: Record<string, { cost: number; calls: number }> }>;
	unpriced: number;
	fast: number;
	first: number | null;
};
export const dailyCost = ({ dbPath, telemetryPath, momentsPath, moments: momentRows, momentsMeta, jobsDir, now = Date.now(), by = "day", from, to, withCalls = false, data, claudeRoot = CLAUDE_ROOT, claude, configHome = undefined, windowDays = undefined }: DailyCostOptions): DailyCost => {
	const bucket = keyOf(by);
	const windowed = from !== undefined || to !== undefined;
	const lo = from ?? -Infinity;
	const hi = to ?? Infinity;
	const inWindow = (at: number) => at >= lo && at < hi;
	// dbPath is required when no data is given (DatabaseSync throws on undefined, as before).
	const all = data ?? readAll({ dbPath: dbPath as string, telemetryPath });
	const { calls, titles, compactionCalls } = all;
	const byKey = new Map<string, Bucket>();
	const get = (key: string) => {
		let b = byKey.get(key);
		if (!b) byKey.set(key, (b = emptyBucket(key)));
		return b;
	};

	const every: Call[] = [...calls, ...compactionCalls.list, ...(compactionCalls.warm ?? [])].sort((a, b) => a.at - b.at);
	for (const c of every) {
		if (!inWindow(c.at)) continue;
		const d = get(bucket(c.at));
		const t = callTotal(c);
		for (const p of PARTS) d.tokens[p] += c.tokens[p] ?? 0;
		if (c.cause === "compactionCall" || c.cause === "query" || c.cause === "warm" || c.cause === "aborted") {
			d.cost.other += t;
			d.causes[c.cause] += t;
			if (c.cause === "warm") d.warm++;
		} else {
			for (const p of PARTS) d.cost[p] += c.cost[p] ?? 0;
			d.causes.io += (c.cost.input ?? 0) + (c.cost.output ?? 0);
			d.causes.cacheRead += c.cost.cacheRead ?? 0;
			d.causes[c.cause] += c.cost.cacheWrite ?? 0;
			d.calls++;
		}
		d.total += t;
		d.models[c.model] = (d.models[c.model] ?? 0) + t;
		const th = String(c.thread ?? "?");
		d.threads[th] = (d.threads[th] ?? 0) + t;
	}

	// What the snapshots and the ledger add (fillsOf), bucketed like any compaction call.
	const { fills, reconciled, ledger } = fillsOf(all);
	for (const f of fills) {
		if (!inWindow(f.at)) continue;
		const d = get(bucket(f.at));
		d.cost.other += f.cost;
		d.causes.compactionCall += f.cost;
		d.total += f.cost;
		d.models[f.model] = (d.models[f.model] ?? 0) + f.cost;
		const th = String(f.thread ?? "?");
		d.threads[th] = (d.threads[th] ?? 0) + f.cost;
	}

	// Claude Code, its own series (claudecode.ts).
	const cc = (claude ?? claudeCodeCalls({ root: claudeRoot, since: Number.isFinite(lo) ? lo : 0 })).filter((c) => inWindow(c.at));
	const ccAll: ClaudeCodeSummary = { total: 0, calls: 0, models: {}, cwds: {}, sources: {}, unpriced: 0, fast: 0, first: cc[0]?.at ?? null };
	const runs: JobRuns = jobsDir ? jobRuns(jobsDir) : new Map();
	// Folders under the home the sessions belong to (…/.claude/projects's), as ~.
	const home = claudeRoot.endsWith("/.claude/projects") ? claudeRoot.slice(0, -"/.claude/projects".length) : (process.env.HOME ?? "");
	for (const c of cc) {
		const cwd = home && c.cwd.startsWith(home) ? `~${c.cwd.slice(home.length)}` : c.cwd;
		ccAll.calls++;
		if (c.fast) ccAll.fast++;
		if (c.cost === undefined) {
			ccAll.unpriced++;
			continue;
		}
		const d = get(bucket(c.at));
		d.claudeCode.total += c.cost;
		d.claudeCode.calls++;
		for (const p of PARTS) d.claudeCode.tokens[p] += c.tokens?.[p] ?? 0;
		d.claudeCode.cwds[cwd] = (d.claudeCode.cwds[cwd] ?? 0) + c.cost;
		const src = sourceOf(c, runs, cwd);
		d.claudeCode.sources[src] = (d.claudeCode.sources[src] ?? 0) + c.cost;
		ccAll.total += c.cost;
		ccAll.models[c.model] = (ccAll.models[c.model] ?? 0) + c.cost;
		const w = (ccAll.cwds[cwd] ??= { cost: 0, calls: 0 });
		w.cost += c.cost;
		w.calls++;
		const v = (ccAll.sources[src] ??= { cost: 0, calls: 0 });
		v.cost += c.cost;
		v.calls++;
		const label = src.startsWith("temp:") ? tempLabel(c.cwd) : undefined;
		if (label) {
			const l = ((v.labels ??= {})[label] ??= { cost: 0, calls: 0 });
			l.cost += c.cost;
			l.calls++;
		}
	}
	// Non-Claude-Code worker jobs (Gemini Helium/Neon via pi), folded into the worker series so daily totals match views.
	const piJobs = jobsDir && claude === undefined ? readPiWorkerJobs(jobsDir, { from: lo, to: hi }) : [];
	for (const j of piJobs) {
		const cwd = home && j.cwd.startsWith(home) ? `~${j.cwd.slice(home.length)}` : j.cwd || "(worker)";
		const src = `job:${j.name}`;
		const d = get(bucket(j.at));
		d.claudeCode.total += j.cost;
		d.claudeCode.calls += j.calls;
		for (const p of PARTS) d.claudeCode.tokens[p] += j.tokens[p] ?? 0;
		d.claudeCode.cwds[cwd] = (d.claudeCode.cwds[cwd] ?? 0) + j.cost;
		d.claudeCode.sources[src] = (d.claudeCode.sources[src] ?? 0) + j.cost;
		ccAll.calls += j.calls;
		ccAll.total += j.cost;
		ccAll.models[j.model] = (ccAll.models[j.model] ?? 0) + j.cost;
		if (ccAll.first == null || j.at < ccAll.first) ccAll.first = j.at;
		const w = (ccAll.cwds[cwd] ??= { cost: 0, calls: 0 });
		w.cost += j.cost;
		w.calls += j.calls;
		const v = (ccAll.sources[src] ??= { cost: 0, calls: 0 });
		v.cost += j.cost;
		v.calls += j.calls;
	}

	// Every bucket from the first (or the window's start) to now (or the window's end), so gaps read as zero.
	const days: Bucket[] = [];
	const keys = [...byKey.keys()].sort();
	const first = windowed && Number.isFinite(lo) ? bucket(lo) : keys[0];
	const last = bucket(Math.min(now, Number.isFinite(hi) ? hi - 1 : now));
	if (first) for (let k = first; k <= last; k = nextKey(k)) days.push(byKey.get(k) ?? emptyBucket(k));
	for (const d of days) {
		d.total = round(d.total);
		for (const o of [d.cost, d.causes, d.models, d.threads, d.claudeCode.cwds, d.claudeCode.sources] as Record<string, number>[]) for (const k of Object.keys(o)) o[k] = round(o[k]);
		d.claudeCode.total = round(d.claudeCode.total);
	}
	ccAll.total = round(ccAll.total);
	for (const k of Object.keys(ccAll.models)) ccAll.models[k] = round(ccAll.models[k]);
	for (const w of [...Object.values(ccAll.cwds), ...Object.values(ccAll.sources)]) w.cost = round(w.cost);
	for (const v of Object.values(ccAll.sources)) for (const l of Object.values(v.labels ?? {})) l.cost = round(l.cost);

	// Shocks are judged per day over log's life; not for a window.
	const shocks: ShockDay[] = [];
	let dailyDays = days;
	if (!windowed) {
		dailyDays = by === "day" ? days : dailyCost({ by: "day", now, data: all, claude: [], windowDays: 0 }).days;
		const WINDOW_DAYS = windowDays ?? conf("limits.usageWindowDays", configHome ?? logHome());
		dailyDays.forEach((d, i) => {
			const before = dailyDays.slice(Math.max(0, i - WINDOW_DAYS), i).map((x) => x.total).filter((x) => x > 0);
			if (!before.length || d.total < MIN_SHOCK) return;
			const m = median(before);
			if (d.total > SHOCK * m) shocks.push({ date: d.date, total: d.total, median: round(m), ratio: Math.round((d.total / m) * 10) / 10 });
		});
	}

	const models: Record<string, number> = {};
	const causes = zero(CAUSES);
	const threads: Record<string, number> = {};
	for (const d of days) {
		for (const [m, v] of Object.entries(d.models)) models[m] = round((models[m] ?? 0) + v);
		for (const [k, v] of Object.entries(d.causes) as [Cause, number][]) causes[k] = round(causes[k] + v);
		for (const [k, v] of Object.entries(d.threads)) threads[k] = round((threads[k] ?? 0) + v);
	}
	const named = Object.fromEntries(Object.keys(threads).map((t) => [t, titles[t] ?? (t === "?" ? "unattributed" : `thread ${t}`)]));
	// Each kept row copied (a row is any JSON; the copy of a non-object never has a string date, so keeping first is the same).
	const moments: Moment[] = (momentRows ?? (momentsPath ? readJsonArray(momentsPath) : [])).filter(isMoment).map((m) => ({ ...m }));
	// Before and after each moment, from the calls' own timestamps: cost, calls, cost per call and per day (transcript
	// calls only). The story is in the ratio, e.g. around the cost controls. Lifetime only.
	const firstAt = calls[0]?.at;
	const side = (cs: EntryCall[], span: number): Side => {
		const cost = cs.reduce((n, c) => n + (c.cost.total ?? 0), 0);
		const days = Math.max(span / 86_400_000, 1 / 24);
		return { cost: round(cost), calls: cs.length, perCall: cs.length ? round(cost / cs.length) : undefined, perDay: round(cost / days), days: Math.round(days * 10) / 10 };
	};
	for (const m of moments) {
		const at = momentTime(m.date);
		if (!Number.isFinite(at) || firstAt === undefined) continue;
		m.at = at;
		if (windowed || at <= firstAt || at >= now) continue;
		m.split = { before: side(calls.filter((c) => c.at < at), at - firstAt), after: side(calls.filter((c) => c.at >= at), now - at) };
	}
	const momentsReview = windowed
		? undefined
		: compactMomentsReview(
			evaluateMomentsReview({
				days: dailyDays,
				shocks,
				moments,
				meta: momentsMeta ?? (momentsPath !== undefined ? {} : readMomentsMeta(configHome ?? logHome())),
				now,
			}),
		);
	const out: DailyCost = {
		at: now,
		by,
		first: days[0]?.date,
		last: days.at(-1)?.date,
		total: round(days.reduce((n, d) => n + d.total, 0)),
		models,
		causes,
		threads,
		titles: named,
		reconciled: round(reconciled),
		ledger,
		claudeCode: ccAll,
		warm: warmSummary((compactionCalls.warm ?? []).filter((c) => inWindow(c.at))),
		days,
		shocks,
		moments: windowed ? moments.filter((m) => m.at !== undefined && m.at >= lo && m.at < hi) : moments,
		...(momentsReview ? { momentsReview } : {}),
	};
	if (windowed) out.window = { from: lo, to: Math.min(hi, now) };
	if (withCalls)
		out.calls = every
			.filter((c) => inWindow(c.at))
			.map((c) => ({
				at: c.at,
				thread: c.thread ?? null,
				title: c.thread === undefined ? "unattributed" : (titles[String(c.thread)] ?? `thread ${c.thread}`),
				model: c.model,
				tokens: Object.fromEntries(PARTS.map((p) => [p, c.tokens[p] ?? 0])),
				cost: { ...Object.fromEntries(PARTS.map((p) => [p, round(c.cost[p] ?? 0)])), total: round(callTotal(c)) },
				cause: c.cause,
			}));
	return out;
};

// The pings (the keep-warm pinger, since removed) in a window: { cost, calls, hits (cacheWrite 0; any write is a miss), cacheRead, cacheWrite,
// threads: { thread: cost } }.
const warmSummary = (list: SpanCall[]) => ({
	cost: round(list.reduce((n, c) => n + callTotal(c), 0)),
	calls: list.length,
	hits: list.filter((c) => (c.tokens.cacheWrite ?? 0) === 0).length,
	cacheRead: list.reduce((n, c) => n + (c.tokens.cacheRead ?? 0), 0),
	cacheWrite: list.reduce((n, c) => n + (c.tokens.cacheWrite ?? 0), 0),
	threads: Object.fromEntries(Object.entries(sumBy(list, (c) => c.thread ?? "?", callTotal)).map(([k, v]) => [k, round(v)])),
});

const localMidnight = (t: number) => {
	const d = new Date(t);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

// The route, cached: refreshed at most once every 30s.
// claude: where Claude Code keeps its sessions (default ~/.claude/projects).
// tell(id, text): a third-person message into a thread, for cost-items.ts's $100 alert (GET /api/cost/items).
// costItems' threads() and weekThreads(from), both from one read(): costItems asks threads() first, which reads, then
// weekThreads() on that same data, so week ≤ lifetime for every thread. (get().threads is cached, and lagged a live
// thread's newest calls behind the fresh week.) About 8 ms over the read; /api/cost/daily's cache is untouched.
export const itemThreads = (read: () => History) => {
	let d: History | undefined;
	return {
		threads: () => dailyCost({ data: (d = read()), claude: [] }).threads,
		weekThreads: (from: number) => dailyCost({ data: d ?? read(), from, claude: [] }).threads,
	};
};

// ---- Acknowledging a ! (web/UI.md §Rules 7) ----
// The user acknowledges an item's ! from its popover (web/src/components/CostAlert.tsx), or by answering its todo's "Still
// worth it?" gate: the ! leaves every row in every client until the item reaches the next $100 above what it was
// acknowledged at (acknowledged at $134, it returns at $200). An artifact or room whose week falls below $80 loses its
// acknowledgement, so climbing back over is news too (checked once a minute, and on every GET).
// Store: log_state "cost-acks" (state.ts), { "<kind>:<id>": { usd, at } }.
// POST /api/cost/ack { key, usd } → { key, usd, at }; GET /api/cost/acks → { "<kind>:<id>": { usd, at } }.
export const ACK_STEP = 100;
const ACK_KEY = /^(job|todo|artifact|room):[\w.-]{1,128}$/;
// The cost at which an item acknowledged at usd shows ! again.
// Hysteresis: a weekly item (its figure slides) is rearmed, and loses its acknowledgement, only below this, not at $100.
export const REARM_BELOW = 0.8 * ACK_STEP;
export const ackReturnsAt = (usd: number) => (Math.floor(usd / ACK_STEP) + 1) * ACK_STEP;
// The week figure of a weekly item (artifact or room) from GET /api/cost/items, or undefined for the others.
type Weekly = { week: number };
export type ItemWeeks = { artifacts?: Record<string, Weekly>; rooms?: Record<string, Weekly> } | undefined;
const weekOf = (items: ItemWeeks, key: string) => {
	const [kind, id] = key.split(":");
	return kind === "artifact" || kind === "room" ? ((kind === "artifact" ? items?.artifacts : items?.rooms)?.[id]?.week ?? 0) : undefined;
};
// An acknowledgement: the cost it was given at, and when.
export type Ack = { usd: number; at: number };
export type Acks = Record<string, Ack>;
type Json = (req: IncomingMessage, res: ServerResponse, value: unknown) => void;
const messageOf = (e: unknown) => (e as { message?: unknown } | null | undefined)?.message ?? e;
export const costAcks = ({ home, items = () => undefined, tick = 60_000, now = Date.now }: { home: string; items?: () => ItemWeeks; tick?: number; now?: () => number }) => {
	// The stored document, as any JSON: an object is taken as acknowledgements.
	const read = (): Acks => {
		try {
			const d: unknown = getDoc("cost-acks", {}, home);
			return d && typeof d === "object" && !Array.isArray(d) ? (d as Acks) : {};
		} catch {
			return {};
		}
	};
	const write = (d: Acks) => setDoc("cost-acks", d, home);
	// Drop the acknowledgements of artifacts and rooms whose week is now below REARM_BELOW ($80).
	const prune = () => {
		const d = read();
		let v: ItemWeeks;
		try {
			v = items();
		} catch {
			return d;
		}
		if (!v) return d;
		const gone = Object.keys(d).filter((k) => {
			const w = weekOf(v, k);
			return w !== undefined && w < REARM_BELOW;
		});
		if (!gone.length) return d;
		for (const k of gone) delete d[k];
		write(d);
		return d;
	};
	if (tick) setInterval(prune, tick).unref?.();
	const ack = (key: string, usd: number) => {
		const d = read();
		d[key] = { usd: Math.round(usd * 100) / 100, at: now() };
		write(d);
		return { key, ...d[key] };
	};
	const body = (req: IncomingMessage) =>
		new Promise<string>((ok, no) => {
			let s = "";
			req.on("data", (c: Buffer | string) => {
				s += c;
				if (s.length > 4096) no(new Error("body too large"));
			});
			req.on("end", () => ok(s));
			req.on("error", no);
		});
	return {
		read,
		prune,
		ack,
		handle: async (req: IncomingMessage, res: ServerResponse, url: URL, { json }: { json: Json }) => {
			const bad = (code: number, error: string) => (res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify({ error })), true);
			if (url.pathname === "/api/cost/acks" && req.method === "GET") return (json(req, res, prune()), true);
			if (url.pathname !== "/api/cost/ack") return false;
			if (req.method !== "POST") return bad(405, "POST { key, usd }");
			try {
				const { key, usd } = JSON.parse((await body(req)) || "{}") as { key?: unknown; usd?: unknown };
				if (typeof key !== "string" || !ACK_KEY.test(key)) return bad(400, "key must be <job|todo|artifact|room>:<id>");
				if (!isFiniteNumber(usd) || usd < 0) return bad(400, "usd must be a number of dollars");
				json(req, res, ack(key, usd));
			} catch (e) {
				bad(500, String(messageOf(e)));
			}
			return true;
		},
	};
};

// Moments are records, log_state store "moments", one per date (`bun usage/moments.ts add|set|rm`). $LOG_MOMENTS, a
// JSON file, replaces them for tests only.
export const momentsPath = (env = process.env) => env.LOG_MOMENTS;
export const momentRows = (home: string, env = process.env): unknown[] | undefined =>
	env.LOG_MOMENTS ? undefined : entries("moments", home).map(([, m]) => m);
export const costHistory = ({ home, claude = CLAUDE_ROOT, tell }: { home: string; claude?: string; tell?: (id: number, text: string) => Promise<unknown> }) => {
	const paths = {
		dbPath: `${home}/log.sqlite`, telemetryPath: `${home}/telemetry.sqlite`, jobsDir: `${home}/jobs`, claudeRoot: claude, configHome: home,
		// Getters, so each call (dailyCost) reads the moments as they are now.
		get momentsPath() { return momentsPath(); },
		get moments() { return momentRows(home); },
	};
	const caches = new Map<string, DailyCost>();
	// One reader for concurrent HTTP requests, cost gates and alert rearming.
	const read = createCostReader({ dbPath: paths.dbPath, telemetryPath: paths.telemetryPath, jobsDir: paths.jobsDir, claudeRoot: claude });
	let snapshot: Awaited<ReturnType<typeof read>> | undefined;
	let checked = 0;
	const prepare = async () => {
		if (snapshot && Date.now() - checked < 30_000) return;
		const next = await read();
		if (snapshot !== next) caches.clear();
		snapshot = next;
		checked = Date.now();
	};
	const current = () => {
		if (!snapshot) throw new Error("Cost history is not ready");
		return snapshot;
	};
	// { by, from?, to?, calls? }: a window when any of from, to or calls is given, or by is minute.
	const get = ({ by = "day", from, to, calls = false }: { by?: string; from?: number; to?: number; calls?: boolean } = {}): DailyCost => {
		const t = Date.now();
		const windowed = from !== undefined || to !== undefined || calls || by === "minute";
		const id = JSON.stringify([by, windowed, from ?? null, to ?? null, calls]);
		const c = caches.get(id);
		if (c && keyOf(by)(c.at) === keyOf(by)(t)) return c;
		const value: DailyCost = windowed
			? { ...dailyCost({ ...paths, data: current().history, now: t, by, from: from ?? localMidnight(t), to: to ?? t + 1, withCalls: calls }), lifetime: get().total, lifetimeClaudeCode: get().claudeCode.total }
			: dailyCost({ ...paths, data: current().history, now: t, by });
		caches.set(id, value);
		return value;
	};
	const items = costItems({ home, claude, tell, jobSnapshot: current, acks: () => acks.read(), ...itemThreads(() => current().history) });
	const acks = costAcks({ home, tick: 0, items: () => items.get() });
	const num = (v: string | null) => (v === null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
	return {
		get: async (options: Parameters<typeof get>[0] = {}) => { await prepare(); return get(options); },
		refresh: async () => {
			await prepare();
			const result = items.get();
			acks.prune();
			return result;
		},
		items,
		acks,
		handle: async (req: IncomingMessage, res: ServerResponse, url: URL, { json }: { json: Json }) => {
			if (req.method === "GET" && ["/api/cost/items", "/api/cost/daily", "/api/cost/acks"].includes(url.pathname)) await prepare();
			if (url.pathname === "/api/cost/items") return items.handle(req, res, url, { json });
			if (url.pathname === "/api/cost/ack" || url.pathname === "/api/cost/acks") return acks.handle(req, res, url, { json });
			if (url.pathname !== "/api/cost/daily" || req.method !== "GET") return false;
			try {
				const q = url.searchParams;
				const b = q.get("by");
				const by = b === "minute" || b === "hour" ? b : "day";
				json(req, res, get({ by, from: num(q.get("from")), to: num(q.get("to")), calls: q.get("calls") === "1" }));
			} catch (e) {
				res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: String(messageOf(e)) }));
			}
			return true;
		},
	};
};

// `bun costhistory.ts [home] [by] [date]` prints the summary; with a date, that day's buckets and causes.
if (import.meta.url === `file://${process.argv[1]}`) {
	const home = process.argv[2] ?? logHome();
	const by = process.argv[3] ?? "day";
	const day = process.argv[4];
	const from = day ? new Date(`${day}T00:00`).getTime() : undefined;
	const to = from !== undefined ? new Date(new Date(from).setDate(new Date(from).getDate() + 1)).getTime() : undefined;
	const r = await costHistory({ home }).get({ by, from, to });
	const f = (x: number) => x.toFixed(2);
	const rows = r.days.map((d) => `${d.date} ${f(d.total)} calls ${d.calls} | ${CAUSES.map((k) => `${k} ${f(d.causes[k])}`).join(" ")}`);
	console.log(JSON.stringify({ ...r, days: rows, moments: r.moments.length }, null, 1));
}
