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
import { conf } from "../server/config.ts";
import { logHome } from "../server/places.ts";
import { DatabaseSync } from "node:sqlite";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, type ConversationId } from "@earendil-works/pi-durable";
import { normalizeTodoPrs, projectTodoPrs, shortSha, type PrProjection, type TodoPr, type TodoPrInput } from "./prs.ts";

export type TodoStatus = "pending" | "active" | "done";
export type TodoDisposition = "done" | "wont_do";
export type TodoBoundary = "pinned" | "interior";
export type TodoScope = "goal" | "system";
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
	disposition?: TodoDisposition;
	boundary?: TodoBoundary;
	scope?: TodoScope;
	reviewDismissedAt?: number;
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
	// The organ view this todo relates to (a thread id, or a role like "ui"): a passive link for that view, never its owner.
	organ?: string | number;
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
	prs?: TodoPr[];
};
export type TodoInput = {
	id?: string | number;
	text: string;
	status: TodoStatus;
	disposition?: TodoDisposition | null;
	boundary?: TodoBoundary | null;
	scope?: TodoScope | null;
	reviewDismissedAt?: number | null;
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
	organ?: string | number | null;
	outcome?: string | null;
	detail?: string | null;
	retry?: { why?: unknown; n?: unknown } | null;
	reviewed?: boolean | number;
	cap?: number;
	prs?: TodoPrInput[] | null;
	[key: string]: unknown;
};
export type TodoPatch = { id: string; [key: string]: unknown };
export type TodosDoc = {
	items: TodoItem[];
	rev?: number;
	revs?: Record<string, number>;
	dismissedReviews?: Record<string, number>;
};
export type BlockedRecipient = "user" | "max" | "owner" | "log" | string;
export type JobRecord = {
	id?: string;
	name?: string;
	todo?: string;
	from?: string;
	addr?: string;
	block?: string;
	brief?: string;
	outcome?: string;
	recipient?: BlockedRecipient;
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
export type StuckRecord = { why?: string; text?: string; at?: number; recipient?: BlockedRecipient };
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
	recipient?: "user" | "owner";
	why?: string;
	tries?: number;
	model?: string;
	builderDoneAt?: number;
	queuedCheck?: boolean;
	waits?: string;
	landed?: unknown;
	prs?: PrProjection[];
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
// A related organ as stored: a thread id (positive integer) or a short role name ("ui", "todos"); undefined otherwise.
export const organOf = (v: unknown): string | number | undefined => {
	if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : undefined;
	if (typeof v !== "string") return undefined;
	const s = v.trim();
	if (/^[1-9]\d{0,14}$/.test(s)) return Number(s);
	return /^[A-Za-z][\w -]{0,39}$/.test(s) ? s.toLowerCase() : undefined;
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
		// Boundary override: "pinned" forces onto the active boundary (wins over someday); "interior" quiets off the boundary
		// into the collapsed interior (clears priority). Only kept while open; null clears back to automatic projection.
		const boundary: TodoBoundary | undefined =
			t.status === "done"
				? undefined
				: t.boundary === "pinned" || t.boundary === "interior"
					? t.boundary
					: t.boundary === null
						? undefined
						: prev?.boundary;
		const scope: TodoScope | undefined =
			t.scope === "goal" || t.scope === "system" ? t.scope : t.scope === null ? undefined : prev?.scope;
		if (scope) item.scope = scope;
		// Someday: kept on the list, folded under Quiet, off the weekly review's "keep" pile.
		// Priority (a star user taps in the modal): kept while open; starred items are never parked, so priority wins over someday.
		// Omitted, it is carried from prev (the model rewriting the list must not drop the user's star); false clears; an explicit someday without priority parks it.
		const star =
			t.boundary !== "interior" &&
			(t.priority === true || (t.priority === undefined && prev?.priority === true && t.someday !== true));
		if (star && t.status !== "done") item.priority = true;
		else if (t.someday === true && t.status !== "done" && boundary !== "pinned") item.someday = true;
		if (boundary && !(boundary === "interior" && t.priority === true)) item.boundary = boundary;
		// The weekly review gate: the ids it asks keep / someday / drop about, one toggle each.
		const review = Array.isArray(t.review) ? t.review.map((r) => String(r).trim()).filter(Boolean) : [];
		if (item.gate && review.length) item.review = review;
		item.created = prev?.created ?? now;
		if (t.status === "done") {
			item.done = prev?.status === "done" && prev.done ? prev.done : now;
			const disp: TodoDisposition | undefined =
				t.disposition === "done" || t.disposition === "wont_do"
					? t.disposition
					: t.disposition === null
						? undefined
						: prev?.status === "done"
							? prev.disposition
							: undefined;
			if (disp) item.disposition = disp;
		}
		// Review dismissal timestamp (not in SHOWN so dismissing a review card never bumps touched).
		const reviewDismissedAt =
			t.reviewDismissedAt === null
				? undefined
				: typeof t.reviewDismissedAt === "number" && Number.isFinite(t.reviewDismissedAt) && t.reviewDismissedAt > 0
					? t.reviewDismissedAt
					: prev?.reviewDismissedAt;
		if (reviewDismissedAt) item.reviewDismissedAt = reviewDismissedAt;
		// Owner: kept like the other carried fields; a new item defaults to the thread that wrote it.
		const owner = ownerOf(t.owner) ?? ownerOf(prev?.owner) ?? (prev ? undefined : ownerOf(creator));
		if (owner !== undefined) item.owner = owner;
		// Related organ: a passive view link, carried like owner; null clears it. Never makes that organ the coordinator.
		const organ = t.organ === null ? undefined : (organOf(t.organ) ?? prev?.organ);
		if (organ !== undefined) item.organ = organ;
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
		// Pull request obligations: omitted carries prev, null or [] clears, array merges by repo#number and invalidates stale reviews on head changes.
		const prs = normalizeTodoPrs(t.prs, prev?.prs, now);
		if (prs?.length) item.prs = prs;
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
export const todoLine = (t: TodoItem, ownerName: (o: TodoOwner) => string = (o) => String(o)) => {
	const activePrs = projectTodoPrs(t).filter((p) => p.active);
	const prPart = activePrs.length
		? ` · prs: ${activePrs.map((p) => `#${p.number}@${shortSha(p.mergeSha ?? p.head)}(${p.phase}${p.actor ? `:${p.actor}` : ""})`).join(", ")}`
		: "";
	return `[todo ${t.id} now: ${t.status} · next: ${t.next || "none"} · worker: ${t.worker || "none"} · gate: ${t.gate ? "yes" : "no"} · owner: ${t.owner !== undefined ? ownerName(t.owner) : "none"}${prPart} · touched ${hhmm(t.touched ?? lastSeen(t))}]`;
};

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
export const staleMs = (home?: string): number => conf("limits.todoStaleMin", home) * 60_000;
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
const isUserRecipient = (v: unknown): boolean => {
	if (typeof v !== "string") return false;
	const s = v.trim().toLowerCase();
	return s === "user" || s === "max";
};
const recipientOf = (j: JobRecord | undefined, stuck?: StuckRecord): "user" | "owner" =>
	isUserRecipient(stuck?.recipient ?? j?.recipient) ? "user" : "owner";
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
	const isAskingOrBlocked = (x: JobRecord, st?: StuckRecord): boolean =>
		!x.closed && (Boolean(st) || x.outcome === "blocked" || x.outcome === "asking");
	const isUserBlocked = (x: JobRecord): boolean => {
		const st = x.stuck ?? opts.stuck?.(x.block);
		return isAskingOrBlocked(x, st) && recipientOf(x, st) === "user";
	};
	for (const t of items) {
		if (t.status === "done") continue;
		// Prefer an open user-targeted blocker, then an open running/asking/blocked job, else the latest.
		const mine = jobs
			.filter((x) => x.todo === t.id || (t.worker && x.name === t.worker))
			.sort((a, b) => jobSeen(a) - jobSeen(b));
		const j =
			mine.findLast(isUserBlocked) ??
			mine.findLast((x) => !x.closed && (x.outcome === "running" || x.outcome === "asking" || x.outcome === "blocked")) ??
			mine.at(-1);
		const last = mine.at(-1);
		const fresh = !!j && !j.closed && now - jobSeen(j) < staleMs();
		const at = Math.max(lastSeen(t), j ? jobSeen(j) : 0);
		const stuck = j && !j.closed ? (j.stuck ?? opts.stuck?.(j.block)) : undefined;
		const askingOrBlocked = !!j && isAskingOrBlocked(j, stuck);
		const recipient = askingOrBlocked ? recipientOf(j, stuck) : undefined;
		const base = fresh
			? { live: true, cel: j.addr, block: j.block, doing: (j.brief && title(j.brief)) || j.name, outcome: j.outcome, at: jobSeen(j), since: j.start ?? j.set, ...(recipient && { recipient }) }
			: { live: false, at, ...(j && { cel: j.addr, block: j.block, outcome: j.outcome }), ...(recipient && { recipient }) };
		const model = shortModel(j?.model);
		const failedJob =
			last && isFailedJob(last) && !(fresh && !isFailedJob(j)) && lastSeen(t) <= jobSeen(last) ? last : undefined;
		const activePrs = projectTodoPrs(t, now).filter((p) => p.active);
		let e: LiveLine;
		if (t.error || failedJob) {
			const fails = t.error?.attempts?.length ?? mine.filter(isFailedJob).length;
			e = { ...base, state: "failed", why: t.error?.why ?? failedJob?.result, at: t.error?.at ?? failedJob?.end ?? (failedJob ? jobSeen(failedJob) : at), ...(fails > 1 && { tries: fails }), ...(failedJob && { cel: failedJob.addr, block: failedJob.block }) };
		} else if (t.gate && !t.pending && !t.parked) e = { ...base, ...(askingOrBlocked && { live: true }), state: "tap", at: t.gateAt ?? lastSeen(t) };
		else if (askingOrBlocked && recipient === "user") e = { ...base, state: "blocked", live: true, recipient: "user", why: stuck?.why ?? stuck?.text ?? j.result, at: stuck?.at ?? jobSeen(j) };
		else if (pr && (!pr.todos || pr.todos.includes(t.id))) e = { ...base, state: "restart", since: pr.since, landed: pr.landed };
		else if (j && !j.closed && j.outcome === "stopped") e = { ...base, state: "restarting", live: false, at: jobSeen(j) };
		else if (fresh && isChecker(j)) {
			const builderDoneAt = mine.findLast((x) => !isChecker(x) && x.outcome === "DONE")?.end;
			e = { ...base, state: "checking", ...(model && { model }), ...(builderDoneAt && { builderDoneAt }) };
		} else if (fresh) e = { ...base, state: "running", ...(model && { model }), ...(mine.some((x) => isChecker(x) && (x.outcome === "waiting" || x.outcome === "queued")) && { queuedCheck: true }) };
		else if (activePrs.length) e = { ...base, state: "pr", live: false, at: Math.max(at, ...activePrs.map((p) => p.updatedAt ?? 0)) };
		else if (t.waits) e = { ...base, state: "waiting", waits: t.waits, live: false };
		else if (j || t.status === "active") e = { ...base, state: "idle", live: false };
		else continue;
		if (activePrs.length) e.prs = activePrs;
		out[t.id] = e;
	}
	return out;
};

// ---- the user's tap (pending), #ERR, gate cap and time-outs ----

const UNCHANGED_KEYS = ["gate", "status", "next", "text"] as const;
const unchanged = (a: TodoItem, b: TodoItem): boolean => UNCHANGED_KEYS.every((k) => (a[k] ?? "") === (b[k] ?? ""));
export const PENDING_MS = Number(process.env.REXCEL_PENDING_MS) || 30 * 60_000;
export const pendingMs = (home?: string): number => Number(process.env.REXCEL_PENDING_MS) || conf("limits.todoPendingMin", home) * 60_000;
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
export const expirePending = (items: TodoItem[], now = Date.now(), ms = pendingMs()): { items: TodoItem[]; changed: boolean } => {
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
export const privatePlan = (conversationId: ConversationId): boolean =>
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

const SHOWN: readonly (keyof TodoItem)[] = ["owner", "organ", "text", "status", "disposition", "boundary", "scope", "parent", "next", "worker", "gate", "choices", "outcome", "detail", "who", "due", "someday", "priority", "review", "reviewed", "cap", "waits", "retry", "prs"];
export const same = (a: TodoItem | undefined, b: TodoItem | undefined): boolean =>
	(!a && !b) || (!!a && !!b && SHOWN.every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null)));

export {
	DEFAULT_PR_OVERDUE_MS,
	prOverdueMs,
	extractTodoIdsFromPr,
	isActivePrObligation,
	normalizeRepo,
	normalizeTodoPr,
	normalizeTodoPrs,
	prKey,
	projectPr,
	projectTodoPrs,
	prOverdueAt,
	prOverdueKey,
	prPhase,
	prTransitionKey,
	reconcilePrs,
	sameHead,
	sameTransitionKey,
	shortSha,
	type PrAction,
	type PrActionKind,
	type PrObservation,
	type PrProjection,
	type PrWhoseMove,
	type ReconcilePrsOptions,
	type ReconcilePrsResult,
	type TodoPr,
	type TodoPrChecks,
	type TodoPrDeployGate,
	type TodoPrInput,
	type TodoPrReview,
	type TodoPrReviewStatus,
	type TodoPrState,
} from "./prs.ts";
export {
	applyBoundaryAction,
	DEFAULT_MOTION_DECAY_MS,
	DEFAULT_REVIEW_WINDOW_MS,
	DEFAULT_STALL_MS,
	projectGlobalBoundary,
	projectRoomBoundary,
	type ApplyBoundaryActionResult,
	type BoundaryAction,
	type BoundaryArtifactInput,
	type BoundaryCard,
	type BoundaryCardAction,
	type BoundaryCardKind,
	type BoundaryCommitInput,
	type BoundaryDispatch,
	type BoundaryGoal,
	type BoundaryGoalSource,
	type BoundaryGoalStatus,
	type BoundaryJumpLink,
	type BoundaryJumpLinkKind,
	type BoundaryLane,
	type BoundaryObserveInput,
	type BoundaryRoomInput,
	type BoundaryRoomSummary,
	type BoundarySheafInput,
	type GlobalBoundaryInput,
	type GlobalBoundarySnapshot,
	type InteriorReason,
	type RoomBoundaryInput,
	type RoomBoundaryLane,
	type RoomBoundarySnapshot,
	type RoomCard,
} from "./boundary.ts";
export { droppedGates, staleIds, TODO_INSTRUCTIONS, todoNamespace, todoTool } from "./tool.ts";
export { discoverRepos, todoView, type TodoViewOptions, type ViewMessage } from "./view.ts";
