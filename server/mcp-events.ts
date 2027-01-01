import { EventsExtension, EventsError } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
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

export type EventAccess = { principal: string; allowed: (thread: number | undefined) => boolean };
export type EventAuthRequest = { authInfo?: { extra?: Record<string, unknown> }; envelope?: Record<string, unknown> };

export function polling(db: DatabaseSync, authorize: (req: EventAuthRequest) => EventAccess | null, jobs = false) {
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
	const check = <T>(signal: AbortSignal, thread: number | undefined, read: () => T) => {
		const allowed = accessBySignal.get(signal);
		if (!allowed?.(thread)) throw new EventsError("forbidden", "Unavailable");
		const page = read();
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
