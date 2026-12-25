import { EventsExtension, EventsError } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";

// One cursor per event type and thread. Order by the storage commit, never by wall time.
const sources = {
	"message.created": `SELECT commit_seq AS seq, id AS entity, 0 AS version FROM entries
		WHERE conversation_id=? AND json_extract(record,'$.kind') IN ('log.user','pi.user','log.third')
		UNION ALL SELECT commit_seq,id,0 FROM entries WHERE conversation_id=? AND json_extract(record,'$.kind')='pi.assistant'
		AND EXISTS (SELECT 1 FROM json_each(record,'$.model[0].content') WHERE type='object' AND json_extract(value,'$.type')='text')`,
	"artifact.version_created": `SELECT r.seq, d.id AS entity,
		CASE WHEN r.kind='base' THEN json_extract(r.content,'$.version')
		ELSE (SELECT json_extract(value,'$[2]') FROM json_each(r.content)
			WHERE json_extract(value,'$[0]')='s' AND json_extract(value,'$[1]')='["version"]' ORDER BY key DESC LIMIT 1)
		END AS version FROM documents d JOIN document_revisions r ON r.document_id=d.id
		WHERE d.scope_kind='conversation' AND d.owner_id=? AND d.kind IN ('rexcel.artifact','"rexcel.artifact"')`,
};
type Name = keyof typeof sources;
type Row = { seq: number; entity: number; version: number };

export function replay(db: DatabaseSync, name: Name, thread: number, cursor: string | null, limit: number) {
	const prefix = name + "/" + thread + "/";
	const marker = (row: Row) => prefix + row.seq + "/" + row.entity;
	const query = "WITH changes AS (" + sources[name] + ") SELECT * FROM changes WHERE version " +
		(name === "message.created" ? "=0" : ">0");
	const args = name === "message.created" ? [thread, thread] : [thread];
	if (cursor === null) {
		const end = db.prepare(query + " ORDER BY seq DESC, entity DESC LIMIT 1").get(...args) as Row | undefined;
		return { events: [], cursor: end ? marker(end) : prefix + "0/0" };
	}
	const [seq, entity] = cursor.slice(prefix.length).split("/").map(Number);
	if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(entity) || seq < 0 || entity < 0 ||
		cursor !== prefix + seq + "/" + entity) throw new EventsError("invalidParams", "Invalid cursor");
	const bound = Math.min(100, limit);
	const rows = db.prepare(query + " AND (seq,entity)>=(?,?) ORDER BY seq,entity LIMIT ?")
		.all(...args, seq, entity, bound + 2) as Row[];
	const found = rows.length && marker(rows[0]) === cursor;
	if (found) rows.shift();
	const events = rows.slice(0, bound).map(row => ({
		eventId: marker(row), data: { thread, commitSeq: row.seq, entityId: row.entity, version: row.version },
	}));
	return { events, cursor: events.at(-1)?.eventId ?? cursor, truncated: seq !== 0 && !found, hasMore: rows.length > bound };
}

export function polling(db: DatabaseSync, app: string, allowed: (id: number) => boolean) {
	const events = new EventsExtension({ getPrincipal: () => app });
	for (const name of Object.keys(sources) as Name[]) {
		events.registerEvent(name, {
			delivery: { push: false, webhook: false },
			inputSchema: z.strictObject({ thread: z.int().positive() }),
			payloadSchema: z.strictObject({ thread: z.int(), commitSeq: z.int(), entityId: z.int(), version: z.int() }),
			check(ctx, { thread }, cursor) {
				if (!allowed(thread)) throw new EventsError("forbidden", "Unavailable");
				const page = replay(db, name, thread, cursor, ctx.maxEvents ?? 100);
				if (!allowed(thread)) throw new EventsError("forbidden", "Unavailable");
				return page;
			},
		});
	}
	return events;
}
