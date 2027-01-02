import { EventsExtension, EventsError } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { visibleMessage } from "./mcp-mail.ts";
import type { DatabaseSync } from "node:sqlite";

// One cursor per event type and thread. Order by the storage commit, never by wall time.
const sources = {
	"message.created": `SELECT commit_seq AS seq, id AS entity, 0 AS version,
		coalesce(json_extract(record,'$.data.at'), json_extract(record,'$.at'), json_extract(record,'$.model[0].timestamp')) AS at
		FROM entries WHERE conversation_id=? AND (
			(json_extract(record,'$.kind') IN ('log.user','pi.user','log.third')
				AND NOT (json_extract(record,'$.kind')='log.user' AND coalesce(json_type(record,'$.data.text'),'')='text' AND length(json_extract(record,'$.data.text'))=0))
			OR (json_extract(record,'$.kind')='pi.assistant' AND (
				(coalesce(json_type(record,'$.model[0].content'),'')='text' AND length(json_extract(record,'$.model[0].content'))>0)
				OR (coalesce(json_type(record,'$.model[0].content'),'')='array' AND EXISTS (
					SELECT 1 FROM json_each(record,'$.model[0].content')
					WHERE type='object' AND json_extract(value,'$.type')='text' AND length(coalesce(json_extract(value,'$.text'),''))>0
				))
			))
		)`,
	"artifact.version_created": `SELECT seq, entity, version, at FROM (
		SELECT seq, entity, version, at,
			MAX(version) OVER (PARTITION BY entity ORDER BY seq ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_version
		FROM (
			SELECT r.seq, d.id AS entity,
				CASE WHEN r.kind='base' THEN json_extract(r.content,'$.version')
				ELSE (SELECT json_extract(value,'$[2]') FROM json_each(r.content)
					WHERE json_extract(value,'$[0]')='s' AND json_extract(value,'$[1]')='["version"]' ORDER BY key DESC LIMIT 1)
				END AS version,
				CASE WHEN r.kind='base' THEN coalesce(json_extract(r.content,'$.versions[#-1].at'), json_extract(r.content,'$.updatedAt'), json_extract(r.content,'$.at'))
				ELSE (SELECT json_extract(value,'$[4][#-1].at') FROM json_each(r.content)
					WHERE json_extract(value,'$[0]')='p' AND json_extract(value,'$[1]')='["versions"]' ORDER BY key DESC LIMIT 1)
				END AS at
			FROM documents d JOIN document_revisions r ON r.document_id=d.id
			WHERE d.scope_kind='conversation' AND d.owner_id=? AND d.kind IN ('rexcel.artifact','"rexcel.artifact"')
		)
	) WHERE version > 0 AND (prev_version IS NULL OR version > prev_version)`,
};
// Both wire profiles describe the same committed thread events. Keep the job feed poll-only.
export const threadEventInput = z.strictObject({ thread: z.int().positive() });
export const threadEventPayload = z.strictObject({ thread: z.int(), commitSeq: z.int(), entityId: z.int(), version: z.int() });
export const descriptions: Record<Name, string> = {
	"message.created": "Visible user, third-person, and textual assistant messages committed to a granted thread.",
	"artifact.version_created": "Version revisions committed to a granted artifact thread.",
};
type Name = keyof typeof sources;
type Row = { seq: number; entity: number; version: number; at?: number | string | null };

function isoTimestamp(raw: number | string | null | undefined): string | undefined {
	if (typeof raw === "number" && Number.isFinite(raw)) return new Date(raw).toISOString();
	if (typeof raw === "string" && raw) {
		const ms = Date.parse(raw);
		if (Number.isFinite(ms)) return new Date(ms).toISOString();
	}
	return undefined;
}

export function replay(db: DatabaseSync, name: Name, thread: number, cursor: string | null, limit: number, opts?: { excludeApp?: string; stopAtGap?: boolean }) {
	const selfPrefix = name === "message.created" && opts?.excludeApp ? "MCP app " + opts.excludeApp + " / " : undefined;
	const sourceSql = selfPrefix
		? sources[name] + " AND NOT (json_extract(record,'$.kind')='log.third' AND substr(coalesce(json_extract(record,'$.data.by'),''),1,length(?))=?)"
		: sources[name];
	const baseArgs: (number | string)[] = selfPrefix ? [thread, selfPrefix, selfPrefix] : [thread];
	const query = "WITH changes AS (" + sourceSql + ") SELECT * FROM changes WHERE version " +
		(name === "message.created" ? "=0" : ">0");
	return readPage(db, name, thread, cursor, limit, query, baseArgs, opts?.stopAtGap,
		(row: Row) => ({ thread, commitSeq: row.seq, entityId: row.entity, version: row.version }));
}

const jobEvent = "job.status_changed";
type JobRow = { seq: number; entity: number; jobId: string; status: string; at: number; thread: string };
export function replayJobs(db: DatabaseSync, thread: number | undefined, cursor: string | null, limit: number) {
	// Keep the original per-thread counter and cursor, independent of both
	// owner order and Pi's commit sequence. The outer seek always uses the projected seq.
	const order = thread === undefined ? "owner_seq" : "seq";
	const filter = thread === undefined ? "seq IS NOT NULL" : "thread=?";
	const query = `SELECT * FROM (SELECT ${order} AS seq, marker AS entity, job_id AS jobId, status, at, thread
		FROM run_status_changes) WHERE ${filter}`;
	return readPage(db, jobEvent, thread ?? "all", cursor, limit, query, thread === undefined ? [] : [String(thread)], false,
		(row: JobRow) => ({ thread: row.thread === "" ? null : Number(row.thread),
			changeSeq: row.seq, jobId: row.jobId, status: row.status }));
}

function readPage<R extends Row | JobRow, D>(db: DatabaseSync, name: Name | typeof jobEvent, thread: number | "all",
	cursor: string | null, limit: number, query: string, baseArgs: (number | string)[], stopAtGap: boolean | undefined, payload: (row: R) => D) {
	const prefix = name + "/" + thread + "/";
	const marker = (row: R) => prefix + row.seq + "/" + row.entity;
	if (cursor === null) {
		const end = db.prepare(query + " ORDER BY seq DESC, entity DESC LIMIT 1").get(...baseArgs) as R | undefined;
		return { events: [], cursor: end ? marker(end) : prefix + "0/0" };
	}
	const [seq, entity] = cursor.slice(prefix.length).split("/").map(Number);
	if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(entity) || seq < 0 || entity < 0 ||
		(seq === 0 && entity !== 0) || cursor !== prefix + seq + "/" + entity)
		throw new EventsError("invalidParams", "Invalid cursor");
	const bound = Math.max(1, Math.min(100, Math.floor(limit)));
	// Job sequence numbers are unique within a thread. Include a replacement at the
	// same sequence even if its new marker sorts before the pre-restore cursor.
	const seekEntity = name === jobEvent ? 0 : entity;
	const rows = db.prepare(query + " AND (seq,entity)>=(?,?) ORDER BY seq,entity LIMIT ?")
		.all(...baseArgs, seq, seekEntity, bound + 2) as R[];
	const found = rows.length > 0 && marker(rows[0]) === cursor;
	if (found) rows.shift();
	// A restored database may end before the supplied cursor. Anchor a reset
	// strictly before the missing marker, never past a surviving successor.
	if (!found && seq !== 0 && (!rows.length || stopAtGap)) {
		const before = db.prepare(query + " AND (seq,entity)<(?,?) ORDER BY seq DESC,entity DESC LIMIT 1")
			.get(...baseArgs, seq, seekEntity) as R | undefined;
		return { events: [], cursor: before ? marker(before) : prefix + "0/0", truncated: true, hasMore: rows.length > 0 };
	}
	const events = rows.slice(0, bound).map(row => {
		const timestamp = isoTimestamp(row.at);
		return {
			eventId: marker(row),
			...(timestamp !== undefined && { timestamp }),
			data: payload(row),
		};
	});
	return { events, cursor: events.at(-1)?.eventId ?? cursor, truncated: seq !== 0 && !found, hasMore: rows.length > bound };
}

// Pi Durable 1.12 SqliteStorage.commit gives all writes in one accepted batch
// the same seq (PendingWrites.add). IDs order ties, not the transaction clock.
// Build once on the host writer. Polls only use the read-only listener connection.
export function indexThreadChanges(db: DatabaseSync) {
	db.exec(`CREATE INDEX IF NOT EXISTS log_entries_commit ON entries(commit_seq,id);
		CREATE INDEX IF NOT EXISTS log_revisions_commit ON document_revisions(seq,document_id)`);
}

const feed = "thread.changed";
const scan = 256;
type Key = { seq: number; kind: number; id: number };
const position = ({ seq, kind, id }: Key) => `${feed}/${seq}/${kind}/${id}`;
const origin = { seq: 0, kind: 0, id: 0 };
const order = (a: Key, b: Key) => a.seq - b.seq || a.kind - b.kind || a.id - b.id;
const streams = [
	["entries INDEXED BY log_entries_commit", "commit_seq", "id"],
	["document_revisions INDEXED BY log_revisions_commit", "seq", "document_id"],
] as const;

// Seek both covering indexes before touching JSON. Even a backlog of hidden
// entries or unrelated documents costs at most two bounded slices per page.
function keys(db: DatabaseSync, after?: Key) {
	return streams.flatMap(([table, seq, id], kind) => {
		const query = `SELECT ${seq} AS seq, ${kind} AS kind, ${id} AS id FROM ${table}`;
		if (!after) return db.prepare(query + ` ORDER BY ${seq} DESC, ${id} DESC LIMIT 1`).all() as Key[];
		// SQLite may seek only the first column of a tuple comparison when
		// id aliases rowid. Seek within a large tied commit explicitly.
		const tied = kind < after.kind ? [] : db.prepare(query + ` WHERE ${seq}=? AND ${id}>? ORDER BY ${id} LIMIT ?`)
			.all(after.seq, kind === after.kind ? after.id : 0, scan + 1) as Key[];
		if (tied.length > scan) return tied;
		return tied.concat(db.prepare(query + ` WHERE ${seq}>? ORDER BY ${seq},${id} LIMIT ?`)
			.all(after.seq, scan + 1 - tied.length) as Key[]);
	}).sort(order);
}

type Revision = { kind: string; content: string };
// Artifact stores a full object at checkpoints, otherwise Chord sets
// version and splices the new writer record onto versions in the same delta.
function versionOf(row: Revision): { version?: number; last?: { by?: unknown; writer?: { via?: string }; at?: number } } {
	const value = JSON.parse(row.content);
	if (row.kind === "base") return { version: value.version, last: value.versions?.at(-1) };
	let version, last;
	for (const [op, path, arg, , added] of value) {
		if (path.length !== 1) continue;
		if (op === "s" && path[0] === "version") version = arg;
		if (path[0] === "versions" && (op === "p" || op === "s")) last = (op === "p" ? added : arg)?.at(-1);
	}
	return { version, last };
}

export function replayThreads(db: DatabaseSync, cursor: string | null, limit: number, app: string) {
	// One SQLite snapshot across both seeks and the bounded point lookups.
	db.exec("SAVEPOINT thread_feed");
	try {
		if (cursor === null) return { events: [], cursor: position(keys(db).at(-1) ?? origin) };
		const [, seq, kind, id] = cursor.split("/").map(Number);
		const after = { seq, kind, id };
		if (![seq, kind, id].every(Number.isSafeInteger) || seq < 0 || id < 0 || kind < 0 || kind > 1 ||
			((!seq || !id) && cursor !== position(origin)) || cursor !== position(after))
			throw new EventsError("invalidParams", "Invalid cursor");
		const rows = keys(db, after);
		// Current-only Pi documents routinely lose older revisions. Only a missing
		// durable anchor or a rewind past the database clock signals a gap.
		if (seq) {
			const anchor = kind === 0
				? db.prepare("SELECT 1 FROM entries WHERE id=? AND commit_seq=?").get(id, seq)
				: db.prepare(`SELECT 1 FROM documents d WHERE id=? AND
					(d.kind NOT IN ('rexcel.artifact','"rexcel.artifact"') OR EXISTS
					(SELECT 1 FROM document_revisions WHERE document_id=d.id AND seq=?))`).get(id, seq);
			if (!anchor || !db.prepare("SELECT 1 FROM durable_metadata WHERE singleton=1 AND next_seq>?").get(seq))
				return { events: [], cursor: position(origin), truncated: true, hasMore: true };
		}
		const events = [];
		const bound = Math.max(1, Math.min(100, Math.floor(limit)));
		if (!rows.length) return { events: [], cursor, hasMore: false };
		const message = db.prepare(`SELECT conversation_id AS thread, record FROM entries WHERE id=?`);
		const file = db.prepare(`SELECT d.owner_id AS thread, r.kind, r.content FROM documents d
			JOIN document_revisions r ON r.document_id=d.id WHERE d.id=? AND r.seq=?
			AND d.scope_kind='conversation' AND d.kind IN ('rexcel.artifact','"rexcel.artifact"')`);
		const prior = db.prepare(`SELECT kind, content FROM document_revisions WHERE document_id=? AND seq<? ORDER BY seq DESC LIMIT 21`);
		let n = 0;
		while (n < rows.length && n < scan && events.length < bound) {
			const key = rows[n++];
			const { seq: commitSeq, id: entityId } = key;
			const change = key.kind === 0 ? "message.created" : "artifact.version_created";
			let thread: number, timestamp: string | undefined, version = 0;
			if (key.kind === 0) {
				const entry = message.get(entityId) as { thread: number; record: string };
				thread = entry.thread;
				const visible = visibleMessage(JSON.parse(entry.record));
				if (!visible || visible.by?.startsWith("MCP app " + app + " / ")) continue;
				timestamp = visible.at;
			} else {
				const revision = file.get(entityId, commitSeq) as (Revision & { thread: number }) | undefined;
				if (!revision) continue;
				thread = revision.thread;
				const v = versionOf(revision);
				version = v.version ?? 0;
				if (!Number.isSafeInteger(version) || version < 1 || v.last?.by === "mcp:" + app || v.last?.writer?.via === "mcp:" + app) continue;
				// Delta writes increment version. A base can also be a metadata-only
				// checkpoint. Artifact.checkpointWhen bounds the preceding chain at 20 deltas.
				if (revision.kind === "base") {
					let last: number | undefined;
					for (const prev of prior.iterate(entityId, commitSeq)) {
						last = versionOf(prev as Revision).version;
						if (last !== undefined) break;
					}
					if (version <= (last ?? 0)) continue;
				}
				timestamp = isoTimestamp(v.last?.at);
			}
			events.push({ eventId: `${change}/${thread}/${commitSeq}/${entityId}`, ...(timestamp && { timestamp }),
				data: { change, thread, commitSeq, entityId, version } as const });
		}
		return { events, cursor: position(rows[n - 1]), hasMore: n < rows.length };
	} finally {
		db.exec("RELEASE thread_feed");
	}
}

export type EventAccess = { principal: string; allowed: (thread: number | undefined) => boolean };
export type EventAuthRequest = { authInfo?: { extra?: Record<string, unknown> }; envelope?: Record<string, unknown> };

export function polling(db: DatabaseSync, authorize: (req: EventAuthRequest) => EventAccess | null, jobs = false, ownerThreads?: () => Promise<Set<number>>) {
	const accessBySignal = new WeakMap<AbortSignal, EventAccess["allowed"]>();
	const events = new EventsExtension({
		getPrincipal: (requestCtx) => {
			const access = authorize({
				authInfo: requestCtx.http?.authInfo,
				envelope: requestCtx.mcpReq.envelope as Record<string, unknown> | undefined,
			});
			if (!access) return null;
			accessBySignal.set(requestCtx.mcpReq.signal, access.allowed);
			return access.principal;
		},
	});
	const check = async <T>(signal: AbortSignal, thread: number | undefined, read: () => T | Promise<T>) => {
		const allowed = accessBySignal.get(signal);
		if (!allowed?.(thread)) throw new EventsError("forbidden", "Unavailable");
		const page = await read();
		if (!allowed(thread)) throw new EventsError("forbidden", "Unavailable");
		return page;
	};
	for (const name of Object.keys(sources) as Name[]) {
		events.registerEvent(name, {
			description: descriptions[name],
			delivery: { push: false, webhook: false },
			inputSchema: threadEventInput,
			payloadSchema: threadEventPayload,
			check(ctx, { thread }, cursor) {
				return check(ctx.signal, thread, () => replay(db, name, thread, cursor, ctx.maxEvents ?? 100, { excludeApp: ctx.principal ?? undefined }));
			},
		});
	}
	if (ownerThreads) events.registerEvent(feed, {
		description: "Owner only. Poll new visible messages and file versions in all currently listed threads. Excludes your own attributed writes. Save the returned cursor even on empty pages and drain hasMore.",
		delivery: { push: false, webhook: false },
		inputSchema: z.strictObject({}),
		payloadSchema: threadEventPayload.extend({ change: z.enum(["message.created", "artifact.version_created"]) }),
		check(ctx, _args, cursor) {
			return check(ctx.signal, undefined, async () => {
				const page = replayThreads(db, cursor, ctx.maxEvents ?? 100, ctx.principal!);
				if (!page.events.length) return page;
				// Read the committed index *after* the candidate keys. The UI's
				// asynchronous watcher can lag a new thread's first commit.
				const live = await ownerThreads();
				return { ...page, events: page.events.filter(e => live.has(e.data.thread)) };
			});
		},
	});
	if (jobs) events.registerEvent(jobEvent, {
		description: "Poll a granted thread. Only principal-admin may omit thread for all threads and direct MCP jobs without a thread. Persist a separate cursor per filter.",
		delivery: { push: false, webhook: false },
		inputSchema: z.strictObject({ thread: z.int().positive().optional() }),
		payloadSchema: z.strictObject({ thread: z.int().nullable(), changeSeq: z.int(), jobId: z.string(), status: z.string() }),
		check(ctx, { thread }, cursor) {
			return check(ctx.signal, thread, () => replayJobs(db, thread, cursor, ctx.maxEvents ?? 100));
		},
	});
	return events;
}
