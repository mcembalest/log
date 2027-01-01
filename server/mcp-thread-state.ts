// A projection of the existing granted tree. No transcript watches or conversation opens.
// The live/inbox pair, worker mirror and shared Todo revision are sampled independently.
import type { DatabaseSync } from "node:sqlite";
import { InboxDoc, LiveDoc, type InboxState, type LiveState } from "@earendil-works/pi-durable";
import { z } from "zod";
import { Todos, type TodosDoc } from "../todos/todos.ts";
import { jobReceiptInput } from "./mcp-jobs.ts";
import type { PluginSetupContext } from "./plugins.ts";

const id = z.int().positive();
export const threadRef = z.union([id, z.string().min(1).max(256)]);
const count = z.int().nonnegative();
const maxPage = 200;
export const stateBytes = 65_536;
export const treeInput = z.strictObject({
	archived: z.boolean().default(false),
	projection: z.literal("state").optional(),
	threads: z.array(threadRef).min(1).max(maxPage).optional(),
	after: id.optional(),
	limit: id.max(maxPage).optional(),
	todos: z.boolean().optional(),
});
type Input = Omit<z.output<typeof treeInput>, "threads"> & { threads?: number[] };
const listing = z.strictObject({
	id, title: z.string(), kind: z.enum(["room", "artifact", "archived"]), parent: id.optional(),
	address: z.string().optional(),
});
const worker = z.strictObject({
	id: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,63}$/),
	kind: z.enum(["job", "run"]),
	status: z.enum(["waiting", "running", "queued", "asking", "blocked", "DONE", "VERIFIED", "FAILED", "done",
		"stopped", "replaced", "unknown"]),
	updatedMs: count.nullable(), stale: z.boolean(),
});
const directJob = worker.omit({ kind: true }).extend({ admittedMs: count.nullable(), closedMs: count.nullable() });
const directSummary = z.strictObject({ items: z.array(directJob).max(8), truncated: z.boolean() });
const obligations = z.strictObject({
	open: count, someday: count, gates: count,
	top: z.array(z.strictObject({ id: z.string().min(1).max(80), status: z.enum(["pending", "active"]), gated: z.boolean() })).max(2),
});
const detail = listing.extend({
	state: z.enum(["active", "idle", "queued", "unknown"]),
	taskId: id.optional(), queued: count.nullable(),
	latest: z.strictObject({ entryId: id, commitSeq: count, atMs: count.optional() }).nullable()
		.describe("Latest durable entry, including non-message progress. Source time when recorded. Not an Events cursor."),
	runs: z.array(worker).max(2).optional(), moreRuns: z.literal(true).optional(),
	obligations: obligations.optional(),
	unavailable: z.array(z.enum(["live", "inbox", "latest", "runs"])).optional(),
});
export const treeOutput = z.strictObject({
	threads: z.array(z.union([listing, detail])),
	directJobs: directSummary.nullable().optional().describe("Owner only, first unfiltered page. Unthreaded MCP agents, open first. Null if unavailable."),
	sample: z.strictObject({
		fromMs: count, toMs: count, nextAfter: id.optional(),
		todosRevision: count.nullable().optional(),
		runsTruncated: z.literal(true).optional().describe("Only the newest 4096 authorized run rows by insertion were ranked. Older work may be missing."),
	}).optional(),
});
type Row = z.infer<typeof detail>;
type Item = { id: number; title: string; kind: string; parent?: number; address?: string };
type Runs = Pick<Row, "runs" | "moreRuns">;

// The mirror has no thread index. Read only scoped metadata in one pass, never one scan
// per thread. Prioritize open work over newer terminal rows, then most recently updated.
// An open mirror record is not a process liveness check. No costs, raw records or links.
function workerRows(db: DatabaseSync, ids: number[], root: number) {
	const owners = ids.map(String);
	if (ids.includes(root)) owners.push("main");
	const result = new Map<number, Runs>();
	if (!owners.length) return { result, truncated: false };
	// Scope before the cap so other threads cannot crowd out or signal their own rows.
	const rows = db.prepare(`WITH recent AS MATERIALIZED (
		SELECT rowid AS pos, thread, id, kind, status, at, ended, stale_by IS NOT NULL AS replaced
		FROM runs WHERE kind IN ('job','run') AND thread IN (${owners.map(() => "?").join(",")})
		ORDER BY rowid DESC LIMIT 4097
	), ranked AS (
		SELECT thread, id, kind, status, at, replaced OR status IN ('stopped','replaced') AS stale,
			row_number() OVER (PARTITION BY CASE WHEN thread='main' THEN ? ELSE thread END
				ORDER BY (NOT replaced AND ended IS NULL AND status IN ('waiting','queued','running','asking','blocked')) DESC,
					at DESC, id DESC) AS n
		FROM (SELECT * FROM recent ORDER BY pos DESC LIMIT 4096)
	) SELECT *, (SELECT count(*) FROM recent) AS total FROM ranked WHERE n<=3 ORDER BY n`).all(...owners, String(root));
	for (const r of rows) {
		const cid = r.thread === "main" ? root : Number(r.thread);
		const group: Runs = result.get(cid) ?? { runs: [] };
		result.set(cid, group);
		if (r.n === 3) { group.moreRuns = true; continue; }
		const value = worker.safeParse({ id: r.id, kind: r.kind, status: worker.shape.status.catch("unknown").parse(r.status),
			updatedMs: count.nullable().catch(null).parse(r.at), stale: r.stale === 1 });
		if (!value.success) delete group.runs;
		else group.runs?.push(value.data);
	}
	return { result, truncated: Number(rows[0]?.total) > 4096 };
}

// #216 permits a direct agent to have no thread or Todo. Match job_receipt's
// provenance checks before emitting its ID. Never select the record into JS.
// "started" on the mirror is set/start, not an actual launch timestamp.
function directJobs(db: DatabaseSync): z.infer<typeof directSummary> {
	const rows = db.prepare(`WITH candidates AS MATERIALIZED (
		SELECT id, status, at, ended, stale_by IS NOT NULL OR status IN ('stopped','replaced') AS stale,
			CASE WHEN octet_length(record)<=262144 THEN CASE WHEN json_valid(record) THEN record END END AS doc
		FROM runs WHERE kind='run' AND thread IS NULL ORDER BY rowid DESC LIMIT 129
	) SELECT id, status, at, ended, stale, doc IS NULL AS skipped, json_extract(doc,'$.set') AS admitted,
		json_extract(doc,'$.id')=id AND json_extract(doc,'$.runner')='structured' AND json_extract(doc,'$.kind')='agent'
		AND json_extract(doc,'$.from') IS NULL AND json_extract(doc,'$.via') GLOB 'mcp:?*' AS direct
		FROM candidates ORDER BY (NOT stale AND ended IS NULL AND status IN ('waiting','queued','running','asking','blocked')) DESC,
			at DESC, id DESC`).all();
	const items: z.infer<typeof directJob>[] = [];
	let truncated = rows.length === 129;
	for (const r of rows) {
		if (r.skipped) truncated = true;
		if (!r.direct) continue;
		if (items.length === 8 || !jobReceiptInput.safeParse({ id: r.id }).success) { truncated = true; continue; }
		items.push(directJob.parse({ id: r.id, status: worker.shape.status.catch("unknown").parse(r.status), stale: r.stale === 1,
			updatedMs: count.nullable().catch(null).parse(r.at), admittedMs: count.nullable().catch(null).parse(r.admitted),
			closedMs: count.nullable().catch(null).parse(r.ended) }));
	}
	return { items, truncated };
}

// Like todos/obligations.test.ts, load the shared pure Web projection on demand.
// Only the principal-admin can read this shared document. Use persisted obligations,
// including someday and the Web's child folding, without claiming live worker enrichment.
async function todoRows(c: PluginSetupContext, root: number, now: number) {
	const doc: TodosDoc | undefined = await c.harness.snapshot(Todos, root, c.ctx);
	if (!Array.isArray(doc?.items) || doc.items.length > 5000) throw Error();
	const path = "../web/src/lib/obligations.ts";
	const { projectObligations } = await import(path);
	const { byOwner } = projectObligations(doc.items, {}, { rootId: root, now, includeSomeday: true });
	const result = new Map<number, z.infer<typeof obligations>>();
	for (const key of Object.keys(byOwner)) {
		const group = byOwner[key];
		result.set(Number(key), obligations.parse({ open: group.openCount, someday: group.somedayCount, gates: group.gateCount,
			top: group.rows.slice(0, 2).map(({ id, status, gated }: { id: string; status: string; gated: boolean }) => ({ id, status, gated })) }));
	}
	return { revision: count.parse(doc.rev ?? 0), result };
}

// One indexed tail lookup. Keep the watermark even when the newest entry has
// no timestamp or carries an oversized model payload. Do not return its text.
function progress(db: DatabaseSync) {
	const tail = db.prepare(`SELECT id AS entryId, commit_seq AS commitSeq,
		CASE WHEN octet_length(record) <= 65536 AND json_valid(record)
			THEN coalesce(json_extract(record,'$.data.at'),json_extract(record,'$.at'),json_extract(record,'$.model[0].timestamp'))
		END AS atMs FROM entries WHERE conversation_id=? ORDER BY id DESC LIMIT 1`);
	return (cid: number) => {
		const row = tail.get(cid);
		if (!row) return null;
		const at = count.safeParse(row.atMs);
		return { entryId: id.parse(row.entryId), commitSeq: count.parse(row.commitSeq), ...(at.success && { atMs: at.data }) };
	};
}

async function motion(c: PluginSetupContext, item: Item): Promise<Row> {
	const unavailable: NonNullable<Row["unavailable"]> = [];
	let queued: number | null = null, taskId: number | undefined;
	try {
		const live: LiveState = await c.harness.snapshot(LiveDoc, item.id, c.ctx);
		if (!live || typeof live !== "object" || Array.isArray(live)) throw Error();
		if (live.run !== undefined) taskId = id.parse(live.run.taskId);
	} catch { unavailable.push("live"); }
	try {
		const inbox: InboxState = await c.harness.snapshot(InboxDoc, item.id, c.ctx);
		if (!Array.isArray(inbox?.items) || !inbox.items.every(i => ["steer", "followUp", "write"].includes(i?.mode))) throw Error();
		queued = inbox.items.reduce((n, i) => n + Number(i.mode !== "write"), 0);
	} catch { unavailable.push("inbox"); }
	return { ...listing.parse(item), state: taskId ? "active" : unavailable.length ? "unknown" : queued ? "queued" : "idle",
		...(taskId && { taskId }), queued, latest: null, unavailable };
}

export async function threadState(c: PluginSetupContext, db: DatabaseSync, items: Map<number, Item>, root: number, a: Input, owner: boolean) {
	const fromMs = Date.now();
	const ids = a.threads ? [...new Set(a.threads)] : [...items.keys()];
	if (ids.some(cid => !items.has(cid))) throw Error();
	const matching = ids.filter(cid => cid > (a.after ?? 0)).sort((x, y) => x - y);
	const page = matching.slice(0, a.limit ?? maxPage);
	const todos = a.todos && page.length ? await todoRows(c, root, fromMs).catch(() => null) : undefined;
	const threads: Row[] = [];
	let runs: ReturnType<typeof workerRows> | undefined;
	let latest: ReturnType<typeof progress> | undefined;
	try { runs = workerRows(db, page, root); } catch { /* mirror absent or unavailable */ }
	try { latest = progress(db); } catch { /* no usable entry index */ }
	let direct: z.infer<typeof directSummary> | null | undefined;
	if (owner && !a.threads && !a.after) {
		try { direct = directJobs(db); } catch { direct = null; }
	}
	let bytes = 512 + (direct ? Buffer.byteLength(JSON.stringify(direct)) : 0); // reserve envelope, sample and cursor
	for (const cid of page) {
		const row = await motion(c, items.get(cid)!);
		const missing = row.unavailable!;
		if (!latest) missing.push("latest");
		else try { row.latest = latest(cid); } catch { missing.push("latest"); }
		const jobs = runs?.result.get(cid);
		if (!runs || (jobs && !jobs.runs)) missing.push("runs");
		else if (jobs) Object.assign(row, jobs);
		if (todos?.result.has(cid)) row.obligations = todos.result.get(cid);
		if (!missing.length) delete row.unavailable;
		bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
		if (bytes > stateBytes) break;
		threads.push(row);
	}
	return { threads, ...(direct !== undefined && { directJobs: direct }), sample: { fromMs, toMs: Date.now(),
		...(runs?.truncated && { runsTruncated: true as const }),
		...(todos !== undefined && { todosRevision: todos?.revision ?? null }),
		...(threads.length < matching.length && { nextAfter: threads.at(-1)!.id }) } };
}
