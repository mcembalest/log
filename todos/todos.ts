// log's todo list: the Todos doc, the todo tool, GET /api/todos/<id> for a todo's modal in the view, and GET /api/todos
// for every open item's live line (liveLines). Whose move (who), due, someday, reviewed and a review gate's review ids;
// touched (when it last changed) is server-held like created.
// The model sends the list; the server keeps each item's times itself, carried over by id: `created`, `done`, and
// `spans` ([startMs, endMs|null] for each stretch it was active), and a `detail` (markdown, carried; dropped with its gate when the gate goes, kept without a gate). A todo's work is declared: its `outcome` (one sentence,
// carried by id like spans), commits with a `Todo: <id>` trailer in any repo, and the user's [todo <id>] messages. What
// happened during its spans (time, other messages and commits) is only a guess, shown apart and faint.
//
// Safety (Sestoft, Little, van der Aalst; LOG.md, the Log design; it was analysis/substrate-reading.md §5 E, G, H). Also server-held and carried by id:
// `error` ({ why, at, attempts }: its worker failed `fails` times, set by log.ts markTodo, cleared when log
// sends it done or an attempt succeeds); a gate's `gateAt` (when it opened; carried while the gate text is unchanged),
// and `parked`. Open gates are capped (the config's limits.*); parked gates
// aren't counted. A write over the cap is kept, and its result
// says so. sweepGates silently parks a gate older than parkDays (7); the Sunday weekly review is the one
// keep/someday/drop asker.
//
// The user's tap, shown at once: `pending` ({ text, at }) is their [todo <id>] word, written by
// /api/send (withPending) the moment they tap, before the Todos thread acts. A todo write keeps it while the item's gate,
// status, next and text are unchanged, and drops it once any of them changes. Left PENDING_MS (30 min) with no change,
// it turns into `unhandled` (same shape, expirePending), so a stuck thread shows; that lasts until the item changes or he
// taps again. A gate with pending no longer waits on the user: out of openGates, gateCount and /api/needs.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { conf } from "../server/config.ts";
import { logHome } from "../server/places.ts";
import { DatabaseSync } from "node:sqlite";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, defineTool, type ConversationId, type ToolNamespace } from "@earendil-works/pi-durable";
import { MAIN, ORGANS } from "../server/organs.ts";
import { taskTitle } from "../workers/sheet.ts";
import { dataRootOf, HARD_FLAGS, hardEnv, inWritable, stagedGitAsync } from "../workers/safegit.ts";

export type TodoStatus = "pending" | "active" | "done";
export type TodoWho = "max" | "log";
export type TodoOwner = "main" | number;
export type TodoSpan = [number, number | null];
export type TodoRetry = { why: string; n: number };
export type TodoPending = { text: string; at: number };
export type TodoError = { why?: string; at?: number; attempts?: JsonValue[] };
export type TodoItem = {
	id: string;
	text: string;
	status: TodoStatus;
	parent?: string;
	next?: string;
	worker?: string;
	gate?: string;
	waits?: string;
	choices?: string[];
	who?: TodoWho;
	due?: string;
	priority?: true;
	someday?: true;
	review?: string[];
	created?: number;
	done?: number;
	owner?: TodoOwner;
	outcome?: string;
	detail?: string;
	retry?: TodoRetry;
	spans?: TodoSpan[];
	reviewed?: number;
	touched?: number;
	gateAt?: number;
	parked?: true;
	error?: TodoError;
	costAlertAt?: number;
	cap?: number;
	costGate?: true;
	pending?: TodoPending;
	unhandled?: TodoPending;
	request?: JsonValue;
};
export type TodoInput = {
	id?: string | number;
	text: string;
	status: TodoStatus;
	parent?: string | null;
	next?: string | null;
	worker?: string | null;
	gate?: string | null;
	waits?: string | null;
	choices?: unknown[];
	who?: string | null;
	due?: string | null;
	priority?: boolean;
	someday?: boolean;
	review?: unknown[];
	owner?: string | number | null;
	outcome?: string | null;
	detail?: string | null;
	retry?: { why?: unknown; n?: unknown } | null;
	reviewed?: boolean | number;
	cap?: number;
	[key: string]: unknown;
};
export type TodoPatch = { id: string; [key: string]: unknown };
export type TodosDoc = {
	items: TodoItem[];
	rev?: number;
	revs?: Record<string, number>;
};
export type JobRecord = {
	id?: string;
	name?: string;
	todo?: string;
	addr?: string;
	block?: string;
	brief?: string;
	outcome?: string;
	result?: string;
	verdict?: unknown;
	model?: string;
	role?: string;
	checks?: unknown;
	set?: number;
	start?: number;
	end?: number;
	closed?: number;
	events?: { at?: number }[];
	runs?: { start?: number; end?: number }[];
	stuck?: StuckRecord;
	usage?: { cost?: number };
};
export type StuckRecord = { why?: string; text?: string; at?: number };
export type PendingRestart = { since?: number; landed?: unknown; todos?: string[] };
export type LiveLine = {
	live: boolean;
	state: string;
	at?: number;
	since?: number;
	cel?: string;
	block?: string;
	doing?: string;
	outcome?: string;
	why?: string;
	tries?: number;
	model?: string;
	builderDoneAt?: number;
	queuedCheck?: boolean;
	waits?: string;
	landed?: unknown;
};
export type ViewMessage = { id?: unknown; role?: string; at?: number; text?: string; cost?: number };
type CommitInfo = {
	repo: string;
	hash: string;
	at: number;
	subject: string;
	todos: string[];
	files: string[];
};
type CollapsedCommit = CommitInfo & { copies: number; landed: boolean };
export type TodoViewOptions = {
	todos: () => TodoItem[];
	messages: () => ViewMessage[];
	threadMessages?: (id?: number) => ViewMessage[] | Promise<ViewMessage[]>;
	dbPath?: string;
	jobs?: () => JobRecord[];
	stuck?: (block?: string) => StuckRecord | undefined;
	home?: string;
};

export const Todos = defineDoc<TodosDoc>({
	kind: "log.todos",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: (): TodosDoc => ({ items: [] }),
	checkpointWhen: () => true, // each write replaces the whole list
});

const STATUS = ["pending", "active", "done"] as const;
const FIELDS = ["parent", "next", "worker", "gate", "waits"] as const;
// Whose move it is: the user's or log's. An open gate counts as the user's whatever this says.
const WHO: readonly string[] = ["max", "log"];
const DUE = /^\d{4}-\d{2}-\d{2}$/;

// A todo's owner: the thread that answers for it, a thread id (number) or "main" for the main
// chat (conversation 1). Others tell the owner; they don't gate or set jobs for it. undefined when not a thread id.
export const ownerOf = (v: unknown, main: number = sharedList.root ?? 1): TodoOwner | undefined => {
	if (v === "main" || (v != null && v !== "" && Number(v) === main)) return "main";
	return /^\d+$/.test(String(v ?? "")) ? Number(v) : undefined;
};
// The owner as a conversation id (main chat -> its id), to compare with the thread that acts.
export const ownerId = <M extends number = number>(o: TodoOwner | undefined, main: M = (sharedList.root ?? 1) as M): number | undefined =>
	o === "main" ? main : o;

// The new list, with each item's times carried over from the old one by id. creator: the conversation writing the list,
// the default owner of an item new to it (no prev, no owner given).
export const merge = (old: TodoItem[], incoming: TodoInput[], now = Date.now(), creator?: number): TodoItem[] => {
	const before = new Map(old.map((t) => [t.id, t]));
	return incoming.map((t, i) => {
		const id = String(t.id || i + 1);
		const prev = before.get(id);
		const spans: TodoSpan[] = (prev?.spans ?? []).map((s): TodoSpan => [s[0], s[1]]);
		const lastSpan = spans.at(-1);
		const open = lastSpan?.[1] === null;
		if (t.status === "active" && !open) spans.push([now, null]);
		if (t.status !== "active" && open && lastSpan) lastSpan[1] = now;
		const item: TodoItem = { id, text: t.text, status: t.status };
		for (const f of FIELDS) if (t[f] != null && t[f] !== "") item[f] = String(t[f]);
		// An either-or gate: the answers the user picks between (one button each), in place of the single Approve.
		const choices = Array.isArray(t.choices) ? t.choices.map((c) => String(c).trim()).filter(Boolean) : [];
		if (item.gate && choices.length) item.choices = choices;
		if (typeof t.who === "string" && WHO.includes(t.who)) item.who = t.who as TodoWho;
		const due = String(t.due ?? "").trim().slice(0, 10);
		if (DUE.test(due)) item.due = due;
		// Someday: kept on the list, folded under Quiet, off the weekly review's "keep" pile.
		// Priority (a star user taps in the modal): kept while open; starred items are never parked, so priority wins over someday.
		// Omitted, it is carried from prev (the model rewriting the list must not drop the user's star); false clears; an explicit someday without priority parks it.
		const star = t.priority === true || (t.priority === undefined && prev?.priority === true && t.someday !== true);
		if (star && t.status !== "done") item.priority = true;
		else if (t.someday === true && t.status !== "done") item.someday = true;
		// The weekly review gate: the ids it asks keep / someday / drop about, one toggle each.
		const review = Array.isArray(t.review) ? t.review.map((r) => String(r).trim()).filter(Boolean) : [];
		if (item.gate && review.length) item.review = review;
		item.created = prev?.created ?? now;
		if (t.status === "done") item.done = prev?.status === "done" && prev.done ? prev.done : now;
		// Owner: kept like the other carried fields; a new item defaults to the thread that wrote it.
		const owner = ownerOf(t.owner) ?? ownerOf(prev?.owner) ?? (prev ? undefined : ownerOf(creator));
		if (owner !== undefined) item.owner = owner;
		const outcome = String(t.outcome ?? "").trim() || prev?.outcome;
		if (outcome) item.outcome = outcome;
		// A detail (markdown): an incoming one is always kept, with or without a gate. Omitted, it is carried like outcome,
		// except when this write removes the gate (prev had one, the item has none): then the gate's detail goes with it.
		const detail = String(t.detail ?? "").trim() || (prev?.gate && !item.gate ? "" : prev?.detail);
		if (detail) item.detail = detail;
		// A re-request after a failed try ({ why, n }): kept with an open gate, carried while the gate text stays, dropped with it.
		if (item.gate && item.status !== "done") {
			const r = t.retry;
			const why = typeof r?.why === "string" ? r.why.trim().slice(0, 160).trim() : "";
			const n = r && typeof r.n === "number" ? r.n : NaN;
			const retry = why && Number.isInteger(n) && n >= 1 ? { why, n } : r === null ? undefined : prev?.gate === item.gate ? prev.retry : undefined; // retry: null clears it
			if (retry) item.retry = retry;
		}
		if (spans.length) item.spans = spans;
		// When the weekly review last covered it: true stamps now, a time is kept as sent, absent carries it.
		const reviewed = t.reviewed === true ? now : typeof t.reviewed === "number" && Number.isFinite(t.reviewed) && t.reviewed > 0 ? t.reviewed : prev?.reviewed;
		if (reviewed) item.reviewed = reviewed;
		// When it last changed (a revision of anything the user sees), for Quiet's "untouched 3+ days".
		item.touched = prev && same(prev, item) ? (prev.touched ?? lastSeen(prev)) : now;
		// Safety fields: an open gate's start (and its parking) last while its text does; #ERR until done.
		if (item.gate && item.status !== "done") {
			const sameGate = prev?.gate === item.gate && prev.gateAt;
			item.gateAt = sameGate ? prev.gateAt : now;
			if (sameGate && prev.parked) item.parked = true;
		}
		if (prev?.error && item.status !== "done") item.error = prev.error;
		// The cost gate (costGates): costAlertAt is server-held and never cleared, so the $100 gate opens once; a cap
		// (dollars, from the user's "Cap at $N") is sent by the Todos thread and carried until it gates; 0 clears it. The
		// gate's own mark and choices are carried while its text is, so a write that echoes the gate keeps its buttons.
		if (prev?.costAlertAt) item.costAlertAt = prev.costAlertAt;
		const cap = t.cap === 0 ? undefined : Number(t.cap) > 0 ? Number(t.cap) : prev?.cap;
		if (cap && item.status !== "done") item.cap = cap;
		if (item.gate && prev?.costGate && prev.gate === item.gate) {
			item.costGate = true;
			if (!item.choices && prev.choices) item.choices = prev.choices;
		}
		// The user's tap: kept while the Todos thread hasn't touched the item, dropped once it has.
		if (prev && unchanged(prev, item)) {
			if (prev.pending) item.pending = prev.pending;
			if (prev.unhandled) item.unhandled = prev.unhandled;
		}
		return item;
	});
};

// ---- Naming a todo in a message ----
// The ids of todos on the list that a message names: "todo <id>", "Todo: <id>" or "[todo <id>]", an explicit id first.
// Only ids that exist count, so ordinary prose ("the todo list") names nothing.
export const namedTodos = (text: unknown, items: TodoItem[] | undefined, explicit?: unknown): string[] => {
	const ids = new Set((items ?? []).map((t) => t.id));
	const out: string[] = [];
	const add = (id: string) => ids.has(id) && !out.includes(id) && out.push(id);
	if (explicit != null && String(explicit).trim()) add(String(explicit).trim());
	for (const m of String(text ?? "").matchAll(/\btodo:?\s+\[?([A-Za-z0-9][\w.-]*)\]?/gi)) add(m[1]) || add(m[1].replace(/[.-]+$/, ""));
	return out;
};
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
// The one-line current state of a todo, read from the list at delivery time: what a tell or a flag naming it ends with.
// ownerName(owner): the owner's name (a thread's, "the main chat"); none when it has no owner.
export const todoLine = (t: TodoItem, ownerName: (o: TodoOwner) => string = (o) => String(o)) =>
	`[todo ${t.id} now: ${t.status} · next: ${t.next || "none"} · worker: ${t.worker || "none"} · gate: ${t.gate ? "yes" : "no"} · owner: ${t.owner !== undefined ? ownerName(t.owner) : "none"} · touched ${hhmm(t.touched ?? lastSeen(t))}]`;

// ---- Whose move, due dates and the live line ----

// The latest time an item shows a sign of life of its own: touched, created, done, its spans' edges.
export const lastSeen = (t: TodoItem): number =>
	Math.max(t.touched ?? 0, t.created ?? 0, t.done ?? 0, ...(t.spans ?? []).flat().filter((x): x is number => x != null));
// Today's date, local, as YYYY-MM-DD (a due date is a local day).
export const localDay = (ms = Date.now()): string => {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
// Open items whose due day has passed (the menu bar's /api/needs counts them).
export const overdueOf = (items: TodoItem[], now = Date.now()): TodoItem[] =>
	items.filter((t) => t.due && t.status !== "done" && t.due < localDay(now));

// The live line of each open item that is active or has a job: from the latest job record whose todo is the item's id
// (or, for an item naming a worker, whose name is that worker). A job counts as live while it isn't closed and has
// shown activity (an event, its start) in the last STALE_MS; otherwise the line reads "no worker · quiet <age>", the
// age from the latest of the job's activity and the item's own (lastSeen).
export const STALE_MS = 30 * 60_000;
const jobSeen = (j: JobRecord): number =>
	Math.max(j.set ?? 0, j.start ?? 0, j.end ?? 0, j.closed ?? 0, ...(j.events ?? []).map((e) => e.at ?? 0), ...(j.runs ?? []).flatMap((r) => [r.start ?? 0, r.end ?? 0]));
// shortModel("anthropic/claude-sonnet-5-5") -> "Sonnet": the model's family for a holdup line; a clean fallback otherwise.
export const shortModel = (m: unknown): string | undefined => {
	if (typeof m !== "string" || !m.trim() || m === "default") return undefined;
	const raw = m.trim().replace(/^[a-z0-9-]+\//i, "").replace(/^claude-/i, "");
	const fam = raw.match(/sonnet|haiku|opus|neon|fable/i)?.[0];
	if (fam) return fam[0].toUpperCase() + fam.slice(1).toLowerCase();
	const clean = raw.replace(/[-_.]?v?\d+([-_.]\d+)*/g, "").replace(/[-_]+/g, " ").trim();
	return clean ? clean[0].toUpperCase() + clean.slice(1) : undefined;
};
const isChecker = (j: JobRecord): boolean => !!j.checks || j.role === "checker" || /^CHECK-/i.test(j.name ?? "");
const isFailedJob = (j: JobRecord): boolean => j.outcome === "FAILED" || j.outcome === "#CYCLE";
// opts: { stuck?: (block) => stuck record, pendingRestart?: { since, landed, todos? } }. Each entry keeps the old fields
// (live, cel, block, doing, outcome, at, since) and adds the holdup's: `state` (first match wins: failed, tap, blocked,
// restart, restarting, checking, running, waiting, idle) and what that state reads from the records (why, tries, model,
// builderDoneAt, queuedCheck, waits, landed). Computed from the records only; web/src/lib/holdup.ts words it.
export const liveLines = (
	items: TodoItem[],
	jobs: JobRecord[],
	now = Date.now(),
	title: (brief: string) => string | undefined = () => undefined,
	opts: { stuck?: (block?: string) => StuckRecord | undefined; pendingRestart?: PendingRestart } = {},
): Record<string, LiveLine> => {
	const out: Record<string, LiveLine> = {};
	const pr = opts.pendingRestart;
	for (const t of items) {
		if (t.status === "done") continue;
		// The latest one running (a builder rather than its checker waiting on it), else the latest.
		const mine = jobs.filter((x) => x.todo === t.id || (t.worker && x.name === t.worker));
		const j = mine.findLast((x) => !x.closed && x.outcome === "running") ?? mine.at(-1);
		const last = mine.at(-1);
		const fresh = !!j && !j.closed && now - jobSeen(j) < STALE_MS;
		const at = Math.max(lastSeen(t), j ? jobSeen(j) : 0);
		const base = fresh
			? { live: true, cel: j.addr, block: j.block, doing: (j.brief && title(j.brief)) || j.name, outcome: j.outcome, at: jobSeen(j), since: j.start ?? j.set }
			: { live: false, at, ...(j && { cel: j.addr, block: j.block, outcome: j.outcome }) };
		const model = shortModel(j?.model);
		const failedJob = last && isFailedJob(last) && !(fresh && !isFailedJob(j)) ? last : undefined;
		const stuck = j && !j.closed ? (j.stuck ?? opts.stuck?.(j.block)) : undefined;
		let e: LiveLine;
		if (t.error || failedJob) {
			const fails = t.error?.attempts?.length ?? mine.filter(isFailedJob).length;
			e = { ...base, state: "failed", why: t.error?.why ?? failedJob?.result, at: t.error?.at ?? failedJob?.end ?? (failedJob ? jobSeen(failedJob) : at), ...(fails > 1 && { tries: fails }), ...(failedJob && { cel: failedJob.addr, block: failedJob.block }) };
		} else if (t.gate && !t.pending && !t.parked) e = { ...base, state: "tap", at: t.gateAt ?? lastSeen(t) };
		else if (j && !j.closed && (stuck || j.outcome === "blocked")) e = { ...base, state: "blocked", live: true, why: stuck?.why ?? stuck?.text ?? j.result, at: stuck?.at ?? jobSeen(j) };
		else if (pr && (!pr.todos || pr.todos.includes(t.id))) e = { ...base, state: "restart", since: pr.since, landed: pr.landed };
		else if (j && !j.closed && j.outcome === "stopped") e = { ...base, state: "restarting", live: false, at: jobSeen(j) };
		else if (fresh && isChecker(j)) {
			const builderDoneAt = mine.findLast((x) => !isChecker(x) && x.outcome === "DONE")?.end;
			e = { ...base, state: "checking", ...(model && { model }), ...(builderDoneAt && { builderDoneAt }) };
		} else if (fresh) e = { ...base, state: "running", ...(model && { model }), ...(mine.some((x) => isChecker(x) && (x.outcome === "waiting" || x.outcome === "queued")) && { queuedCheck: true }) };
		else if (t.waits) e = { ...base, state: "waiting", waits: t.waits, live: false };
		else if (j || t.status === "active") e = { ...base, state: "idle", live: false };
		else continue;
		out[t.id] = e;
	}
	return out;
};

// ---- the user's tap (pending), #ERR, gate cap and time-outs ----

const UNCHANGED_KEYS = ["gate", "status", "next", "text"] as const;
const unchanged = (a: TodoItem, b: TodoItem): boolean => UNCHANGED_KEYS.every((k) => (a[k] ?? "") === (b[k] ?? ""));
export const PENDING_MS = Number(process.env.REXCEL_PENDING_MS) || 30 * 60_000;
// The list with id's pending set to { text, at } (a new tap replaces the last, and clears a "not handled"). Only a tap
// counts: text that is not one of the todo's current choices (exact, trimmed; "Approve" when it has none, as the modal's
// button) is talk, and leaves the item as it was.
// extra: words that count as a tap besides the gate's own (a request gate's "Not now", which the view sends as text).
export const withPending = (items: TodoItem[], id: string, text: unknown, now = Date.now(), extra: string[] = []): TodoItem[] =>
	items.map((t) => {
		if (t.id !== id) return t;
		const said = String(text ?? "").trim();
		const own = t.choices?.length ? t.choices : ["Approve"];
		// "approved" is what the plain Approve button says (sent via /api/send); it counts as the gate's Approve.
		if (![...own, ...extra].includes(said) && !(said === "approved" && own.some((c) => /^approve$/i.test(c)))) return t;
		const { unhandled: _, ...rest } = t;
		return { ...rest, pending: { text: said, at: now } };
	});
// The list with id's priority star on or off (the user's tap in the modal). On unparks someday. A missing or done item: unchanged.
// Returns { items, changed, prev, item, wasSomeday }.
export const withPriority = (
	items: TodoItem[],
	id: string,
	on: boolean,
	now = Date.now(),
): { items: TodoItem[]; changed: boolean; prev?: TodoItem; item?: TodoItem; wasSomeday?: boolean } => {
	const prev = items.find((t) => t.id === id);
	if (!prev || prev.status === "done") return { items, changed: false };
	const { priority: _p, someday: _s, ...rest } = prev;
	const item: TodoItem = on ? { ...rest, priority: true, touched: now } : { ...rest, ...(prev.someday && { someday: true }), touched: now };
	return { items: items.map((t) => (t.id === id ? item : t)), changed: true, prev, item, wasSomeday: !!prev.someday };
};
// Pending taps older than ms turn into unhandled ("not handled").
export const expirePending = (items: TodoItem[], now = Date.now(), ms = PENDING_MS): { items: TodoItem[]; changed: boolean } => {
	let changed = false;
	const next = items.map((t) => {
		if (!t.pending || now - t.pending.at < ms) return t;
		changed = true;
		const { pending, ...rest } = t;
		return { ...rest, unhandled: pending };
	});
	return { items: changed ? next : items, changed };
};

export const HOME = logHome();
export const gateConfig = (home?: string): { cap: number; parkDays: number } => ({ cap: conf("limits.gates", home), parkDays: conf("limits.parkDays", home) });
// Open gates that wait on the user (the menu bar's), not parked ones, nor ones they have just answered (pending).
export const openGates = (items: TodoItem[]): TodoItem[] => items.filter((t) => t.gate && t.status !== "done" && !t.parked && !t.pending);
// The count the cap is about: open gates, one each.
export const gateCount = (items: TodoItem[]): number => openGates(items).length;
// The list with id's error set (an object) or cleared (undefined).
export const withError = (items: TodoItem[], id: string, error?: TodoError): TodoItem[] =>
	items.map((t) => {
		if (t.id !== id) return t;
		const { error: _, ...rest } = t;
		return error && t.status !== "done" ? { ...rest, error } : rest;
	});
// What a job's end does to its todo's #ERR: set at 3 failures in a day with no success since, null to clear it after a
// success, undefined for no change.
export const errorAfter = (items: TodoItem[], jobs: JobRecord[], job: JobRecord, now = Date.now()): TodoError | null | undefined => {
	const t = items.find((x) => x.id === job.todo);
	if (!t) return undefined;
	if (job.outcome === "DONE") return t.error ? null : undefined;
	if (job.outcome !== "FAILED") return undefined;
	const mine = jobs.filter((j) => j.todo === t.id && (j.end ?? 0) > now - 86_400_000).sort((a, b) => (a.end ?? 0) - (b.end ?? 0));
	const fails = mine.slice(mine.findLastIndex((j) => j.outcome === "DONE") + 1).filter((j) => j.outcome === "FAILED");
	if (fails.length < 3) return undefined;
	return { why: `its jobs failed ${fails.length} times: ${job.result ?? ""}`, at: now, attempts: fails.map((j) => ({ at: j.end ?? now, cel: j.name ?? j.id, result: "fail", why: j.result ?? "" })) } as TodoError;
};
// Gates older than parkDays are parked, silently. A gate from before gateAt existed starts now.
export const sweepGates = (items: TodoItem[], now = Date.now(), cfg = gateConfig()): { items: TodoItem[]; changed: boolean } => {
	let changed = false;
	const next = items.map((t) => {
		if (!t.gate || t.status === "done") return t;
		const u: TodoItem = { ...t };
		if (!u.gateAt) u.gateAt = now;
		if ((now - u.gateAt) / 86_400_000 > cfg.parkDays) u.parked = true;
		if (JSON.stringify(u) !== JSON.stringify(t)) changed = true;
		return u;
	});
	return { items: changed ? next : items, changed };
};
// Gates the user closed per day over the last 7 days, from the todo tool's history (each call's list, in log.sqlite): an
// open gate whose id has no open gate in the next list was closed then.
export const closedPerDay = (dbPath: string, now = Date.now()): number | undefined => {
	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(dbPath, { readOnly: true });
		const rows = db
			.prepare(
				`SELECT json_extract(record, '$.model[0].timestamp') AS at, json_extract(j.value, '$.arguments') AS args
				 FROM entries, json_each(json_extract(record, '$.model[0].content')) j
				 WHERE json_extract(record, '$.model[0].role') = 'assistant' AND json_extract(j.value, '$.type') = 'toolCall'
				   AND json_extract(j.value, '$.name') = 'todo' AND json_extract(record, '$.model[0].timestamp') >= ? ORDER BY at`,
			)
			.all(now - 14 * 86_400_000) as { at: number | null; args: string | null }[];
		const from = now - 7 * 86_400_000;
		let open = new Set<string>();
		let closed = 0;
		for (const r of rows) {
			let items: TodoItem[];
			try {
				items = (JSON.parse(String(r.args ?? "{}")) as { items?: TodoItem[] }).items ?? [];
			} catch {
				continue;
			}
			const next = new Set(items.filter((t) => t.gate && t.status !== "done").map((t) => String(t.id)));
			if (typeof r.at === "number" && r.at >= from) for (const id of open) if (!next.has(id)) closed++;
			open = next;
		}
		return Math.round((closed / 7) * 10) / 10;
	} catch {
		return undefined;
	} finally {
		db?.close();
	}
};

// Threads that keep the user's one list (the main chat's) rather than a list of their own: the Todos memo thread, which
// runs the daily todo note, and the Workers thread. log.ts fills it.
export const sharedList: {
	root: ConversationId | undefined;
	threads: Set<number>;
	ids: () => Set<string>;
	ownedBy: (id: ConversationId | number) => Set<string>;
} = { root: undefined, threads: new Set(), ids: () => new Set(), ownedBy: (_id) => new Set() };
export const listOwner = (id: ConversationId): ConversationId => (sharedList.root !== undefined && sharedList.threads.has(id) ? sharedList.root : id);
// Any other thread's todo tool keeps that thread's own small plan. A write from such a thread that carries the user's list
// (3 or more of its ids) would go to a private copy no one sees; refuse it and point at the Todos thread instead.
const privatePlan = (conversationId: ConversationId): boolean =>
	sharedList.root !== undefined && conversationId !== sharedList.root && !sharedList.threads.has(conversationId);
export const strayCopy = (conversationId: ConversationId, items: readonly { id?: unknown }[] | undefined): string[] => {
	if (!privatePlan(conversationId)) return [];
	const shared = sharedList.ids();
	return (items ?? []).map((t) => String(t?.id ?? "")).filter((id) => shared.has(id));
};
// A gate or a move of the user's written to a private plan is never seen: neither the Todos view nor /api/needs reads
// private plans (APlang thread). Refuse it; the ids that carry one.
export const strayGates = (conversationId: ConversationId, items: readonly Record<string, unknown>[] | undefined): string[] =>
	!privatePlan(conversationId) ? [] : (items ?? []).filter((t) => String(t?.gate ?? "").trim() || t?.who === "max").map((t) => String(t?.id ?? t?.text ?? ""));

// A todo list as the tool answers it: the changed items first, then the open ones, then a count of the done ones left out
// (all = true shows every item as the whole list). Dropped ids (changed but gone) are named in one line.
const renderList = (items: TodoItem[], changed: string[], all?: boolean): string => {
	const mark: Record<TodoStatus, string> = { pending: "[ ]", active: "[>]", done: "[x]" };
	const line = (t: TodoItem) => `${mark[t.status]} ${t.id}. ${t.text}${t.who === "max" ? " (the user's)" : ""}${t.due ? ` (due ${t.due})` : ""}${t.priority ? " (priority)" : ""}${t.someday ? " (someday)" : ""}${t.cap ? ` (cap $${t.cap})` : ""}${t.waits ? ` (waits on ${t.waits})` : ""}${t.retry ? ` (try ${t.retry.n}: ${t.retry.why})` : ""}${t.gate ? ` (gate: ${t.gate}${t.choices ? `: ${t.choices.join(" / ")}` : ""})` : ""}`;
	if (all) return items.map(line).join("\n") || "Todo list cleared.";
	const ids = new Set(changed);
	const byId = new Map(items.map((t) => [t.id, t]));
	const head = changed.filter((id) => byId.has(id)).map((id) => line(byId.get(id)!));
	const gone = changed.filter((id) => !byId.has(id));
	const open = items.filter((t) => t.status !== "done" && !ids.has(t.id)).map(line);
	const hidden = items.filter((t) => t.status === "done" && !ids.has(t.id)).length;
	const parts: string[] = [];
	if (head.length) parts.push(`changed:\n${head.join("\n")}`);
	if (gone.length) parts.push(`dropped: ${gone.join(", ")}`);
	// A write answers with what it changed; the open list only on a bare read, so each write isn't a copy of the list.
	if (open.length) parts.push(changed.length ? `${open.length} other open items not shown` : open.join("\n"));
	if (hidden) parts.push(`${hidden} done items not shown`);
	return parts.join("\n") || "Todo list cleared.";
};
export const TODO_INSTRUCTIONS =
	"Optional per-item fields:\n" +
	"- parent: parent todo id; next: short next step; worker: worker cel name; waits: todo id this waits on (skips stall timer).\n" +
	"- owner: thread id or 'main' (defaults to creator; tell the owner—never gate or set jobs for a todo you don't own).\n" +
	"- gate: approval needed from the user; choices: e.g. ['Keep', 'Discard'] (each becomes a button); detail: markdown context (what is decided and why now, choices and where they lead, your pick, where to read more; kept until replaced).\n" +
	"- outcome: one plain sentence when done/progressing (what was done and where, e.g. commit hash); who: 'max' | 'log'; due: YYYY-MM-DD; someday: true (folded under Quiet); priority: true (the user's tap only, preserve it).\n" +
	"- Weekly review: reviewed: true (stamps time, skips next 7d); review: [ids] on weekly review gate (the user answers keep/someday/drop).\n" +
	"- Cost gate ($100 auto-opened by server as 'Still worth it?' Keep going / Cap at $N / Stop): Keep going -> drop gate; Cap -> drop gate + cap: N (0 clears); Stop -> stop work and close with outcome.\n" +
	"- retry: { n, why } only after a refused/failed/spent approval (retry: null clears stale); #ERR worker items should become a gate like ['Retry', 'Rewrite the brief', 'Drop'].\n" +
	"- Commits for a todo end with trailer 'Todo: <id>'. Pass revision as base on writes; with set, base is optional and refuses only if a named item changed. With items, omitted open items are removed (done kept).";

export const todoNamespace: ToolNamespace = {
	name: "log_todos",
	description: "Detailed todo fields, gates, cost caps, weekly review, retry and conflict rules",
	instructions: TODO_INSTRUCTIONS,
};

type TodoToolArgs = {
	set?: TodoPatch[];
	drop?: string[];
	done?: boolean;
	base?: number;
	items?: TodoInput[];
};

export const todoTool = defineTool({
	name: "todo",
	subject: (rawArgs): Record<string, string | number | string[]> => {
		const args = (rawArgs ?? {}) as TodoToolArgs;
		if (Array.isArray(args.set)) return { action: "set", ids: args.set.map((x) => String(x?.id ?? "")).filter(Boolean).slice(0, 8) };
		if (Array.isArray(args.drop)) return { action: "drop", ids: args.drop.map(String).slice(0, 8) };
		if (Array.isArray(args.items)) return { action: "replace", count: args.items.length };
		return { action: args.done ? "list-all" : "list" };
	},
	description:
		"Read or patch the todo list shown at the top of Log (use for 3+ step work). Bare call lists open items + done count (done: true shows all). " +
		"Prefer patches: set: [{id, ...fields}] (null removes a field; unknown id appends with text+status) and drop: [ids]; pass base revision to avoid races. " +
		"Key fields: status (pending|active|done), next, owner, gate, choices, detail (with every gate), outcome, who (max|log), due (YYYY-MM-DD), parent, waits, someday. " +
		"Commits for a todo end with trailer 'Todo: <id>'. For full field/cost-gate/review/retry rules, call describeNamespace('log_todos') in codemode.",
	parameters: {
		type: "object",
		properties: {
			set: { type: "array", description: "Patch: [{id, ...fields}]; only the named items and fields change; null removes a field", items: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: true } },
			drop: { type: "array", items: { type: "string" }, description: "Ids of items to remove" },
			done: { type: "boolean", description: "true: show done items too (a write or a bare read lists open items and what changed)" },
			base: { type: "number", description: "The revision your copy of the list is from (the last todo result's \"revision N\")" },
			items: {
				type: "array",
				items: {
					type: "object",
					required: ["text", "status"],
					properties: {
						id: { type: "string", description: "Keep an item's id across updates" },
						text: { type: "string" },
						status: { anyOf: STATUS.map((s) => ({ type: "string", const: s })) },
						parent: { type: "string" },
						next: { type: "string" },
						worker: { type: "string" },
						gate: { type: "string" },
						waits: { type: "string", description: "id of another todo this one waits on; the stall timer skips it while that todo is open" },
						retry: {
							anyOf: [
								{ type: "object", properties: { why: { type: "string" }, n: { type: "integer" } }, required: ["why", "n"] },
								{ type: "null" },
							],
							description: "a re-request after a failed try: n = which try this is, why = what went wrong last time (one short line, e.g. 'bench failed: chat-parity 54/56'). Set retry only after a refused, failed or spent approval; send retry: null to clear a stale one. A request superseded by our own choice is not a retry: keep n as is, or drop retry.",
						},
						choices: { type: "array", items: { type: "string" } },
						outcome: { type: "string" },
						detail: { type: "string" },
						who: { anyOf: WHO.map((w) => ({ type: "string", const: w })) },
						due: { type: "string", description: "YYYY-MM-DD" },
						someday: { type: "boolean" },
						priority: { type: "boolean", description: "true: the user starred this as high priority (floats to Today / top of Log's move; cleared when done)" },
						reviewed: { type: "boolean", description: "true: the weekly review covered it just now" },
						review: { type: "array", items: { type: "string" }, description: "On the weekly review gate: the ids it asks keep / someday / drop about" },
						owner: { type: "string", description: "The thread that answers for this todo: a thread id, or \"main\" for the main chat. Defaults to the thread that creates it. Tell the owner; don't gate or set jobs for a todo you don't own." },
						cap: { type: "number", description: "Dollars: after the user's \"Cap at $N\" on a cost gate, N; 0 clears it" },
					},
				},
			},
		},
	},
	replay: "safe",
	execute: async (rawArgs, api, context) => {
		const args = (rawArgs ?? {}) as TodoToolArgs;
		const patch = args.items == null && (args.set || args.drop);
		// Any other thread that owns todos on the user's list edits those, and only those, in place (set / drop by id).
		const owner = privatePlan(api.conversationId) && sharedList.ownedBy(api.conversationId);
		if (owner) {
			const named = [...(args.set ?? []).map((t) => String(t?.id ?? "")), ...(args.drop ?? []).map(String)];
			const not = named.filter((id) => !owner.has(id));
			if (args.items != null || not.length)
				return { output: [{ type: "text", text: `Refused: this thread changes only the todos it owns on the user's list (${[...owner].join(", ") || "none"}), by set or drop. ${not.length ? `${not.join(", ")} ${not.length > 1 ? "aren't" : "isn't"} yours: tell the owner, or ask Todos (16694) for a new one.` : "Send set: [{id, ...fields}]."}` }] };
		}
		const listOf = (): ConversationId => (owner && sharedList.root !== undefined ? sharedList.root : listOwner(api.conversationId));
		if (args.items == null && !patch) {
			if (args.base != null) return { output: [{ type: "text", text: "Refused: send items (the whole list), or set / drop." }] };
			// A bare call reads: the open items, a count of the done ones, the revision.
			let cur: TodoItem[] = [];
			let crev = 0;
			await api.commit(async (tx) => {
				const doc = await tx.doc(Todos, listOf());
				cur = (JSON.parse(JSON.stringify(doc.items ?? [])) as TodoItem[]).filter((t) => !owner || owner.has(t.id));
				crev = doc.rev ?? 0;
			}, context);
			return { output: [{ type: "text", text: `${renderList(cur, [], args.done)}\nrevision ${crev}` }] };
		}
		const sets = patch ? (args.set ?? []) : [];
		const drops = new Set((args.drop ?? []).map(String));
		const touchedItems = patch ? sets : (args.items ?? []);
		const stray = owner ? [] : strayCopy(api.conversationId, touchedItems);
		if (stray.length >= 3)
			return {
				output: [{ type: "text", text: `Refused: this thread's todo tool keeps only its own plan, not the user's list (${stray.slice(0, 5).join(", ")}${stray.length > 5 ? ", ..." : ""} are their). To change their list, tell the Todos thread: artifact tell {id: 16694, text}.` }],
			};
		if (!owner && strayGates(api.conversationId, touchedItems).length)
			return {
				output: [{ type: "text", text: `Refused: gates and the user's moves go on the user's list, which this thread can't write. Tell the Todos thread: artifact tell {id: ${ORGANS.todos ?? MAIN}, text}, with the gate, choices and detail, and it adds it.` }],
			};
		let items: TodoItem[] = [];
		let changed: string[] = [];
		let before = 0;
		let rev = 0;
		let stale: string[] = [];
		let gone: TodoItem[] = [];
		let bad: string | undefined;
		await api.commit(async (tx) => {
			const doc = await tx.doc(Todos, listOf());
			const old: TodoItem[] = doc.items ?? [];
			let next: TodoItem[];
			let named: Set<string> | undefined;
			if (patch) {
				// Only the named items change: each is its old self plus the fields given (null removes one), merged alone.
				const byId = new Map(old.map((t) => [t.id, t]));
				named = new Set([...sets.map((p) => String(p.id)), ...drops]);
				const built: TodoInput[] = [];
				for (const p of sets) {
					const id = String(p.id);
					const { id: _id, ...fields } = p;
					const item: Record<string, unknown> = { ...(byId.get(id) ?? {}), ...fields, id };
					for (const k of Object.keys(item)) if (item[k] === null) delete item[k];
					if (!byId.has(id) && (!String(item.text ?? "").trim() || !item.status)) return void (bad = id);
					built.push(item as TodoInput);
				}
				const done = new Map(merge(old, built, Date.now(), api.conversationId).map((t) => [t.id, t]));
				next = old.filter((t) => !drops.has(t.id)).map((t) => done.get(t.id) ?? t);
				for (const [id, t] of done) if (!byId.has(id)) next.push(t);
			} else {
				next = merge(old, args.items ?? [], Date.now(), api.conversationId);
				// Done items left out of a whole-list write are kept (a shorter answer hides them), unless named in drop.
				const sent = new Set(next.map((t) => t.id));
				for (const t of old) if (t.status === "done" && !sent.has(t.id) && !drops.has(t.id)) next.push(t);
			}
			rev = doc.rev ?? 0;
			stale = staleIds(doc, next, args.base).filter((id) => !named || named.has(id));
			if (stale.length) return;
			before = gateCount(old);
			gone = JSON.parse(JSON.stringify(droppedGates(old, next))) as TodoItem[]; // plain copies: these are overlay items, unusable after the commit settles
			const revs: Record<string, number> = { ...(doc.revs ?? {}) };
			rev += 1;
			changed = changedIds(old, next);
			for (const id of changed) revs[id] = rev;
			// Keep the last 200 revisions' worth; an older base than that is refused only by rev, never wrongly passed.
			for (const id of Object.keys(revs)) if (revs[id] <= rev - 200) delete revs[id];
			doc.items = next;
			items = JSON.parse(JSON.stringify(next)) as TodoItem[]; // plain copies: next holds overlay items, unusable after the commit settles
			doc.rev = rev;
			doc.revs = revs;
		}, context);
		if (bad) return { output: [{ type: "text", text: `Refused: ${bad} is not on the list; a new item needs text and status.` }] };
		if (stale.length)
			return {
				output: [{ type: "text", text: `Refused: the list is at revision ${rev}, your copy is from ${args.base}, and since then ${stale.join(", ")} changed. Read the list again and send it with base ${rev}.` }],
			};
		// Over the cap the write still stands; the result says so (Little: more open gates only means longer waits).
		const { cap } = gateConfig();
		const count = gateCount(items);
		const list = renderList(owner ? items.filter((t) => owner.has(t.id) || changed.includes(t.id)) : items, changed, args.done);
		const over = count > cap && count > before ? `\nover the gate cap (${count}/${cap}): fold new questions into an existing gate` : "";
		const removed = gone.map((t) => `\ngate removed on ${t.id}: ${t.gate}`).join("");
		return { output: [{ type: "text", text: (list || "Todo list cleared.") + over + removed + `\nrevision ${rev}` }] };
	},
});

// ---- Two writers, one list ----
// The main chat and the Todos thread each send the whole list. The doc keeps its own revision, `rev` (bumped by each
// todo write), and `revs` ({ id: rev it last changed or was dropped at }); durable keeps only the latest revision, so
// this is what says what changed since a writer's copy. A write with `base` older than rev that changes or drops an
// item changed since base is refused; a write without base goes through as before.
const SHOWN: readonly (keyof TodoItem)[] = ["owner", "text", "status", "parent", "next", "worker", "gate", "choices", "outcome", "detail", "who", "due", "someday", "priority", "review", "reviewed", "cap", "waits", "retry"];
const same = (a: TodoItem | undefined, b: TodoItem | undefined): boolean =>
	(!a && !b) || (!!a && !!b && SHOWN.every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null)));
// Ids whose item differs between two lists (changed, added or dropped).
const changedIds = (old: TodoItem[], next: TodoItem[]): string[] => {
	const a = new Map(old.map((t) => [t.id, t]));
	const b = new Map(next.map((t) => [t.id, t]));
	return [...new Set([...a.keys(), ...b.keys()])].filter((id) => !same(a.get(id), b.get(id)));
};
// The ids a write from base would overwrite: changed since base, and this write makes them differ from now.
export const staleIds = (doc: Partial<TodosDoc>, next: TodoItem[], base?: number): string[] => {
	if (base == null || !(Number(base) < (doc.rev ?? 0))) return [];
	const since = new Set(Object.entries(doc.revs ?? {}).filter(([, r]) => r > Number(base)).map(([id]) => id));
	return changedIds(doc.items ?? [], next).filter((id) => since.has(id));
};
// Open gates a write takes away (the item kept but its gate gone, or the item dropped), for the result to name.
export const droppedGates = (old: TodoItem[], next: TodoItem[]): TodoItem[] => {
	const after = new Map(next.map((t) => [t.id, t]));
	return old.filter((t) => t.gate && t.status !== "done" && !after.get(t.id)?.gate && after.get(t.id)?.status !== "done");
};

// ---- GET /api/todos/<id> ----

// Every repo log works in: each git repo directly under ~/Code.
const repos = (): string[] => {
	const under = (dir: string): string[] => {
		try {
			return readdirSync(dir).sort().map((n) => `${dir}/${n}`);
		} catch {
			return [];
		}
	};
	// One entry per real repo: a symlinked name resolves to the repo it points at and is kept once.
	const seen = new Set<string>();
	return under(`${homedir()}/Code`)
		.filter((d) => existsSync(`${d}/.git`))
		.filter((d) => {
			let real = d;
			try {
				real = realpathSync(d);
			} catch {}
			return !seen.has(real) && !!seen.add(real);
		});
};
// Hardened (workers/safegit.ts HARD_FLAGS, hardEnv). On a data repo
// (~/Artifacts: the log shell writes the tree) only through stagedGitAsync (its own .git over a Mac-only staging tree;
// these calls read history only, so nothing is copied); any other folder a container writes gets no git (skipped, as a
// failed git). The rest (~/Code/*) is read-only to every container.
const route = (cwd: string): { data?: string; no?: boolean } => {
	const d = dataRootOf(cwd);
	if (d && d.rel === "") return { data: d.root };
	return d || inWritable(cwd) ? { no: true } : {};
};
const run = async (cwd: string, args: string[], maxBuffer: number): Promise<{ ok: boolean; out: string }> => {
	const r = route(cwd);
	if (r.no) return { ok: false, out: "" };
	if (r.data) {
		const s = await stagedGitAsync(r.data, args, { timeout: 5000, maxBuffer });
		return { ok: s.status === 0, out: s.status === 0 ? s.stdout : "" };
	}
	return new Promise((resolve) =>
		execFile("git", [...HARD_FLAGS, "-C", cwd, ...args], { timeout: 5000, maxBuffer, env: hardEnv() }, (e, out) => resolve({ ok: !e, out: e ? "" : out })),
	);
};
const gitOk = async (cwd: string, args: string[]): Promise<boolean> => (await run(cwd, args, 1 << 20)).ok;
const git = async (cwd: string, args: string[]): Promise<string> => (await run(cwd, args, 4 << 20)).out;

// Commits in a repo (git log args): short hash, time, subject, Todo: trailer values and the files they touched.
const commits = async (repo: string, args: string[]): Promise<CommitInfo[]> => {
	const out = await git(repo, ["log", "--all", ...args, "--format=%x1e%h%x1f%ct%x1f%s%x1f%(trailers:key=Todo,valueonly,separator=%x2c)", "--name-only"]);
	return out
		.split("\x1e")
		.filter((s) => s.trim())
		.map((s) => {
			const [head, ...files] = s.split("\n");
			const [hash, ct, subject, todo = ""] = head.split("\x1f");
			const todos = todo.split(/[\s,]+/).filter(Boolean);
			return { repo: repo.replace(homedir(), "~"), hash, at: Number(ct) * 1000, subject, todos, files: files.filter(Boolean).slice(0, 8) };
		});
};
// Commits that share a subject within one repo are one change (`git log --all` also finds unlanded worktree branches
// and cherry-picks): one entry, the copy reachable from main (else the newest), copies: n, landed: whether any copy is.
const mainOf = async (repo: string): Promise<string> => {
	for (const b of ["main", "master"]) if (await gitOk(repo, ["rev-parse", "--verify", "-q", b])) return b;
	return "HEAD";
};
const collapse = async (list: CommitInfo[]): Promise<CollapsedCommit[]> => {
	const groups = new Map<string, CommitInfo[]>();
	for (const c of list) {
		const k = `${c.repo}\x1f${c.subject}`;
		let g = groups.get(k);
		if (!g) {
			g = [];
			groups.set(k, g);
		}
		g.push(c);
	}
	const mains = new Map<string, Promise<string>>();
	const out: CollapsedCommit[] = [];
	for (const g of groups.values()) {
		const repo = g[0].repo.replace(/^~/, homedir());
		let mainP = mains.get(repo);
		if (!mainP) {
			mainP = mainOf(repo);
			mains.set(repo, mainP);
		}
		const main = await mainP;
		const on = await Promise.all(g.map((c) => gitOk(repo, ["merge-base", "--is-ancestor", c.hash, main])));
		const i = on.indexOf(true);
		const keep = i >= 0 ? g[i] : g.reduce((a, b) => (b.at > a.at ? b : a));
		out.push({ ...keep, copies: g.length, landed: i >= 0 });
	}
	return out;
};
// The commits that name this todo in a Todo: trailer (several ids allowed, by comma or space), across every repo.
const declared = async (id: string, rs: string[]): Promise<CommitInfo[]> => {
	const all = await Promise.all(rs.map((r) => commits(r, ["-i", "--grep=^Todo:"])));
	return all.flat().filter((c) => c.todos.includes(id));
};

// opts: { stuck: (block) => stuck record (optional), todos: () => items, messages: () => view messages, threadMessages: (id?) => (or a promise of) a thread's view messages (default: Todos thread), dbPath, jobs: () => job records (jobs.ts) }
export const todoView = ({ todos, messages, threadMessages = () => [], dbPath: _dbPath, jobs = () => [], stuck, home: _home = HOME }: TodoViewOptions) => {
	// Work tied to the todo, not to the hours it was active: the assistant turns that answer its own [todo <id>] messages
	// across main, Todos and its owner thread (up to the next user, event or third message) and its jobs' usage.cost. No tied work: no cost (not $0.00).
	const tied = (streams: ViewMessage[][], tag: RegExp, id: string) => {
		let turns = 0;
		let cost = 0;
		let has = false;
		for (const stream of streams) {
			let answering = false;
			for (const m of stream) {
				if (m.role === "assistant") {
					if (!answering) continue;
					turns++;
					if (m.cost && m.cost > 0) (cost += m.cost), (has = true);
				} else answering = m.role === "user" && tag.test(m.text ?? "");
			}
		}
		let steps = turns;
		for (const j of jobs())
			if (j.todo === id && j.usage?.cost !== undefined) (cost += j.usage.cost), (has = true), steps++;
		return { ...(has && { cost }), steps };
	};
	// The todo's worker: its latest job record (events.ts) by the worker's name, else by the todo's id.
	const worker = (name: string | undefined, id: string) => {
		const j = jobs().findLast((x) => (name && x.name === name) || x.todo === id);
		if (!j) return name ? { name } : undefined;
		return { name: j.name, block: j.block, at: j.start ?? j.set, task: j.brief, job: j.id, outcome: j.outcome, ...(j.usage?.cost !== undefined && { cost: j.usage.cost }) };
	};
	const detail = async (id: string) => {
		const list = todos();
		const t = list.find((x) => x.id === id);
		if (!t) return undefined;
		const now = Date.now();
		const spans = t.spans ?? [];
		const w = worker(t.worker, id);
		const tag = new RegExp(`^\\[todo ${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`, "i");
		const brief = (m: ViewMessage, thread?: number) => ({
			id: m.id,
			role: m.role,
			at: m.at,
			text: (m.text ?? "").slice(0, 280),
			...(thread !== undefined ? { thread } : {}),
		});
		const all = messages();
		const todosTid = ORGANS.todos;
		const todosMs = await Promise.resolve(threadMessages()).catch(() => []);
		const ownerTid = typeof t.owner === "number" && t.owner !== todosTid && t.owner !== MAIN ? t.owner : undefined;
		const ownerMs = ownerTid !== undefined ? await Promise.resolve(threadMessages(ownerTid)).catch(() => []) : [];
		// Declared: the user's [todo <id>] messages (a gate's answer among them) and the commits with its Todo: trailer.
		// Main, the Todos thread and the todo's owner thread are all read: merged, the same text within 2 s once, oldest first.
		const mine_ = (ms: ViewMessage[], thread?: number) =>
			ms.filter((m) => m.role === "user" && tag.test(m.text ?? "")).map((m) => brief(m, thread));
		const said = [...mine_(all), ...mine_(todosMs, todosTid), ...mine_(ownerMs, ownerTid)]
			.sort((x, y) => (x.at ?? 0) - (y.at ?? 0))
			.filter((m, i, a) => !a.slice(0, i).some((o) => o.text === m.text && Math.abs((o.at ?? 0) - (m.at ?? 0)) <= 2000))
			.slice(-40);
		const streams = ownerMs === todosMs ? [all, todosMs] : [all, todosMs, ownerMs];
		const rs = repos(); // read once per request
		const raw = await declared(id, rs);
		const mine = (await collapse(raw)).sort((x, y) => y.at - x.at);
		// The jobs: records of this todo's and its parts' (all the way down), newest first.
		const ids = new Set([id]);
		for (let grew = true; grew; ) {
			grew = false;
			for (const x of list) if (x.parent && ids.has(x.parent) && !ids.has(x.id)) ids.add(x.id), (grew = true);
		}
		const jobList = jobs()
			.filter((j) => j.todo != null && ids.has(j.todo))
			.map((j) => ({ id: j.id, cel: j.addr, brief: j.brief ? String(j.brief).split("/").pop() : undefined, start: j.start ?? j.set, end: j.end, outcome: j.outcome, result: j.result, verdict: j.verdict }))
			.sort((x, y) => (y.start ?? 0) - (x.start ?? 0));
		return {
			todo: t,
			messages: said,
			jobs: jobList,
			commits: mine.slice(0, 30),
			around: { time: spans.reduce((n, [a, b]) => n + ((b ?? now) - a), 0), ...tied(streams, tag, id) }, // cost and steps of its own work
			worker: w,
			children: list.filter((x) => x.parent === id).map(({ id, text, status }) => ({ id, text, status })),
		};
	};
	return {
		detail,
		handle: async (
			req: IncomingMessage,
			res: ServerResponse,
			url: URL,
			{ json }: { json: (req: IncomingMessage, res: ServerResponse, body: unknown) => unknown },
		): Promise<boolean> => {
			// GET /api/todos: each open item's live line (liveLines), for the list.
			if (url.pathname === "/api/todos" && req.method === "GET") {
				return json(req, res, { live: liveLines(todos(), jobs(), Date.now(), taskTitle, { stuck }) }), true;
			}
			const m = url.pathname.match(/^\/api\/todos\/([^/]+)$/);
			if (!m || req.method !== "GET") return false;
			const d = await detail(decodeURIComponent(m[1]));
			if (!d) res.writeHead(404).end();
			else json(req, res, d);
			return true;
		},
	};
};
