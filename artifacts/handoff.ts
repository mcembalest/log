// Canonical SQLite handoff-state resolver (Artifacts ↔ UI shared evidence contract).
// Computes delivery strictly from SQLite records (log_state 'mail', blackboard, submissions, entries, and verifiable
// downstream writes) — never from sender prose and never from blackboard.status alone.
import { DatabaseSync } from "node:sqlite";
import type { ArtifactIndexRef, CheckedRef } from "../harness/refs.ts";

export type DeliveryState = "queued" | "submitted" | "read" | "incorporated" | "unknown";

export interface HandoffOwner {
	roomId: number | null;
	roomTitle: string | null;
	threadId: number;
	threadTitle: string | null;
}

export interface HandoffRow {
	owner: HandoffOwner;
	delivery: DeliveryState;
	applied: string | null;
	evidence: CheckedRef[];
	uncertain: string[];
	bbId: number | null;
	mailId: string | null;
	entryId: number | null;
	submissionId: number | null;
	fromThread: number | null;
	toThread: number;
	kind: string | null;
	at: number;
	text: string;
}

interface QueuedLetter {
	id?: string;
	bbId?: number;
	by?: string;
	at?: number;
	text?: string;
	plugged?: number | boolean;
	data?: {
		from?: number;
		to?: number;
		kind?: string;
		text?: string;
		at?: number;
		refs?: CheckedRef[];
	};
}

interface BbRow {
	id: number;
	from_thread: number;
	to_thread: number | null;
	kind: string;
	text: string;
	refs: string | null;
	status: string;
	gate_tier: string | null;
	created_at: number;
	read_at: number | null;
}

interface EntryRow {
	id: number;
	commit_seq: number;
	record: string;
}

interface SubmissionRow {
	id: number;
	request_id: string | null;
	status: string;
	record: string;
}

const tableExists = (db: DatabaseSync, name: string): boolean => {
	const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(name) as { ok?: number } | undefined;
	return Boolean(row?.ok);
};

const safeJson = <T>(raw: string | null | undefined, fallback: T): T => {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
};

const parseRefs = (raw: unknown): CheckedRef[] => {
	if (!Array.isArray(raw)) return [];
	const out: CheckedRef[] = [];
	for (const r of raw) {
		if (r && typeof r === "object" && "ref" in r) {
			const o = r as { ref?: unknown; ok?: unknown; why?: unknown };
			out.push({ ref: String(o.ref ?? ""), ok: Boolean(o.ok), why: String(o.why ?? "") });
		} else if (typeof r === "string") {
			out.push({ ref: r, ok: true, why: "recorded" });
		}
	}
	return out;
};

export const resolveOwner = (threadId: number, artifactIndex?: ArtifactIndexRef): HandoffOwner => {
	const item = artifactIndex?.items?.find((i) => i.id === threadId);
	if (item) {
		const homeId = item.home ?? artifactIndex?.root ?? null;
		const room = homeId != null ? artifactIndex?.rooms?.find((r) => r.id === homeId) : undefined;
		return {
			roomId: homeId,
			roomTitle: room?.title ?? (homeId === artifactIndex?.root ? "Main chat" : null),
			threadId,
			threadTitle: item.title ?? null,
		};
	}
	const room = artifactIndex?.rooms?.find((r) => r.id === threadId);
	if (room) {
		const parentId = room.home ?? null;
		const parent = parentId != null ? artifactIndex?.rooms?.find((r) => r.id === parentId) : undefined;
		return {
			roomId: parentId ?? room.id,
			roomTitle: parent?.title ?? room.title ?? null,
			threadId,
			threadTitle: room.title ?? null,
		};
	}
	return { roomId: null, roomTitle: null, threadId, threadTitle: null };
};

// Finds the first verifiable downstream state write by `toThread` strictly after `afterEntryId` / `afterAt`.
const findApplied = (db: DatabaseSync, toThread: number, entries: EntryRow[], afterEntryId: number, afterAt: number): string | null => {
	// 1. Artifact create/update tool result written by this thread after delivery
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (e.id <= afterEntryId) break;
		const rec = safeJson<{ kind?: string; details?: { artifact?: { id?: number; version?: number; room?: boolean } } }>(e.record, {});
		const art = rec.details?.artifact;
		if (art && typeof art.id === "number" && typeof art.version === "number") {
			return `artifact:${art.id} v${art.version}`;
		}
	}
	// 2. Artifact document revision on `toThread` itself after delivery
	if (tableExists(db, "documents") && tableExists(db, "document_revisions")) {
		const doc = db
			.prepare("SELECT id FROM documents WHERE kind = 'rexcel.artifact' AND owner_id = ? LIMIT 1")
			.get(toThread) as { id?: number } | undefined;
		if (doc?.id != null) {
			const revs = db
				.prepare("SELECT kind, content FROM document_revisions WHERE document_id = ? ORDER BY seq DESC LIMIT 20")
				.all(doc.id) as { kind?: string; content?: string }[];
			for (const r of revs) {
				if (r.kind !== "base") continue;
				const parsed = safeJson<{ versions?: { n?: number; at?: number }[] }>(r.content, {});
				const newer = (parsed.versions ?? []).filter((v) => typeof v.at === "number" && v.at >= afterAt && typeof v.n === "number");
				if (newer.length > 0) {
					const latest = newer[newer.length - 1];
					return `artifact:${toThread} v${latest.n}`;
				}
				break;
			}
		}
	}
	// 3. Durable key written by this thread after delivery
	if (tableExists(db, "keys")) {
		const keyRow = db
			.prepare("SELECT name, retired FROM keys WHERE conversation_id = ? AND entry_id > ? ORDER BY id DESC LIMIT 1")
			.get(toThread, afterEntryId) as { name?: string; retired?: number } | undefined;
		if (keyRow?.name) return keyRow.retired ? `key:${keyRow.name} (retired)` : `key:${keyRow.name}`;
	}
	// 4. Standing ask recorded on this thread after delivery
	if (tableExists(db, "standing")) {
		const stRow = db
			.prepare("SELECT id, key FROM standing WHERE cid = ? AND ts >= ? ORDER BY id DESC LIMIT 1")
			.get(toThread, afterAt) as { id?: number; key?: string | null } | undefined;
		if (stRow?.id != null) return `standing:${stRow.key ?? stRow.id}`;
	}
	// 5. Memory topic written by this thread after delivery
	if (tableExists(db, "memory")) {
		const memRow = db
			.prepare("SELECT topic FROM memory WHERE by = ? AND at >= ? ORDER BY id DESC LIMIT 1")
			.get(String(toThread), afterAt) as { topic?: string } | undefined;
		if (memRow?.topic) return `memory:${memRow.topic}`;
	}
	return null;
};

const findMatchingEntry = (
	entries: EntryRow[],
	bbId: number | null,
	mailId: string | null,
	createdAt: number,
): { entry: EntryRow; data: Record<string, unknown> } | null => {
	// 1. Exact join via bbId or mailId inside entries.data.letters
	for (const e of entries) {
		const rec = safeJson<{ kind?: string; data?: Record<string, unknown> }>(e.record, {});
		if (rec.kind !== "log.third") continue;
		const data = rec.data ?? {};
		const letters = Array.isArray(data.letters) ? (data.letters as Record<string, unknown>[]) : [];
		for (const l of letters) {
			if (bbId != null && Number(l?.bbId) === bbId) return { entry: e, data };
			if (mailId && String(l?.mailId ?? "") === mailId) return { entry: e, data };
		}
	}
	// 2. Historical fallback: direct tell or pre-bbId mail matching timestamp window (>= createdAt - 1000)
	for (const e of entries) {
		const rec = safeJson<{ kind?: string; data?: Record<string, unknown> }>(e.record, {});
		if (rec.kind !== "log.third") continue;
		const data = rec.data ?? {};
		const letters = Array.isArray(data.letters) ? (data.letters as Record<string, unknown>[]) : [];
		if (letters.some((l) => typeof l?.at === "number" && Math.abs(l.at - createdAt) <= 1000)) {
			return { entry: e, data };
		}
		if (typeof data.at === "number" && Math.abs(data.at - createdAt) <= 1000) {
			return { entry: e, data };
		}
	}
	return null;
};

// Resolves all handoff rows (queued mailbox + blackboard rows) targeting `toThread` directly from `dbPath`.
export const resolveThreadHandoffs = (
	dbPath: string,
	toThread: number,
	opts: { artifactIndex?: ArtifactIndexRef; limit?: number } = {},
): HandoffRow[] => {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const owner = resolveOwner(toThread, opts.artifactIndex);
		const limit = Math.max(1, Math.min(200, opts.limit ?? 50));

		// Read currently queued mail in log_state('mail')
		const queuedBox: QueuedLetter[] = tableExists(db, "log_state")
			? safeJson<QueuedLetter[]>(
					(
						db
							.prepare("SELECT value FROM log_state WHERE store = 'mail' AND key = ?")
							.get(String(toThread)) as { value?: string } | undefined
					)?.value,
					[],
				)
			: [];
		const queuedByBbId = new Map<number, QueuedLetter>();
		for (const q of queuedBox) {
			if (typeof q.bbId === "number") queuedByBbId.set(q.bbId, q);
		}

		// Read blackboard rows targeting this thread
		const bbRows: BbRow[] = tableExists(db, "blackboard")
			? (db
					.prepare(
						"SELECT id, from_thread, to_thread, kind, text, refs, status, gate_tier, created_at, read_at FROM blackboard WHERE to_thread = ? ORDER BY id DESC LIMIT ?",
					)
					.all(toThread, limit) as unknown as BbRow[])
			: [];

		// Read thread's entries & submissions for SQLite-verified delivery transitions
		const entries: EntryRow[] = tableExists(db, "entries")
			? (db
					.prepare("SELECT id, commit_seq, record FROM entries WHERE conversation_id = ? ORDER BY id ASC")
					.all(toThread) as unknown as EntryRow[])
			: [];
		const submissions: SubmissionRow[] = tableExists(db, "submissions")
			? (db
					.prepare("SELECT id, request_id, status, record FROM submissions WHERE conversation_id = ? ORDER BY id ASC")
					.all(toThread) as unknown as SubmissionRow[])
			: [];

		const subByEntry = new Map<number, SubmissionRow>();
		const subByReq = new Map<string, SubmissionRow>();
		for (const s of submissions) {
			const rec = safeJson<{ entry?: number }>(s.record, {});
			if (typeof rec.entry === "number") subByEntry.set(rec.entry, s);
			if (s.request_id) subByReq.set(s.request_id, s);
		}

		const assistantEntries = entries.filter((e) => {
			const rec = safeJson<{ kind?: string; model?: { role?: string }[] }>(e.record, {});
			return rec.kind === "pi.assistant" || rec.model?.[0]?.role === "assistant";
		});

		const rows: HandoffRow[] = [];
		const seenBb = new Set<number>();

		for (const bb of bbRows) {
			seenBb.add(bb.id);
			const q = queuedByBbId.get(bb.id);
			const evidence = parseRefs(safeJson<unknown>(bb.refs, []));
			const uncertain: string[] = [];
			for (const ref of evidence) {
				if (!ref.ok) uncertain.push(`✗ ${ref.ref}`);
			}

			// Case 1: still sitting in log_state('mail') -> strictly queued
			if (q) {
				uncertain.push(bb.status === "plugged" ? "queued · plugged (waits for next wake)" : "queued · unread");
				rows.push({
					owner,
					delivery: "queued",
					applied: null,
					evidence,
					uncertain,
					bbId: bb.id,
					mailId: q.id ?? null,
					entryId: null,
					submissionId: null,
					fromThread: bb.from_thread > 0 ? bb.from_thread : null,
					toThread,
					kind: bb.kind,
					at: bb.created_at,
					text: String(q.data?.text ?? bb.text),
				});
				continue;
			}

			// Case 2: locate matching delivered log.third entry in entries
			const matched = findMatchingEntry(entries, bb.id, null, bb.created_at);
			if (!matched) {
				// Not in mailbox and no delivered entry found -> unknown (never guess read from blackboard.status!)
				uncertain.push("no verified transition");
				rows.push({
					owner,
					delivery: "unknown",
					applied: null,
					evidence,
					uncertain,
					bbId: bb.id,
					mailId: null,
					entryId: null,
					submissionId: null,
					fromThread: bb.from_thread > 0 ? bb.from_thread : null,
					toThread,
					kind: bb.kind,
					at: bb.created_at,
					text: bb.text,
				});
				continue;
			}

			const { entry, data } = matched;
			const reqId = typeof data.requestId === "string" ? data.requestId : null;
			const sub = subByEntry.get(entry.id) ?? (reqId ? subByReq.get(reqId) : undefined) ?? null;
			const subRec = sub ? safeJson<{ answer?: number | null }>(sub.record, {}) : {};
			const letters = Array.isArray(data.letters) ? (data.letters as Record<string, unknown>[]) : [];
			const matchedLetter = letters.find((l) => Number(l?.bbId) === bb.id);
			const mailId = typeof matchedLetter?.mailId === "string" ? matchedLetter.mailId : null;

			// Determine read: submissions.status='done' with non-null answer, OR a subsequent assistant entry
			const answeredViaSub = sub?.status === "done" && subRec.answer != null;
			const answeredViaEntry = assistantEntries.some((a) => a.commit_seq > entry.commit_seq);
			const isRead = answeredViaSub || answeredViaEntry;

			if (!isRead) {
				uncertain.push("submitted · awaiting reply");
				rows.push({
					owner,
					delivery: "submitted",
					applied: null,
					evidence,
					uncertain,
					bbId: bb.id,
					mailId,
					entryId: entry.id,
					submissionId: sub?.id ?? null,
					fromThread: bb.from_thread > 0 ? bb.from_thread : null,
					toThread,
					kind: bb.kind,
					at: bb.created_at,
					text: bb.text,
				});
				continue;
			}

			const deliveredAt = typeof data.at === "number" ? data.at : bb.created_at;
			const applied = findApplied(db, toThread, entries, entry.id, deliveredAt);
			rows.push({
				owner,
				delivery: applied ? "incorporated" : "read",
				applied,
				evidence,
				uncertain,
				bbId: bb.id,
				mailId,
				entryId: entry.id,
				submissionId: sub?.id ?? null,
				fromThread: bb.from_thread > 0 ? bb.from_thread : null,
				toThread,
				kind: bb.kind,
				at: bb.created_at,
				text: bb.text,
			});
		}

		// Include any queued mailbox letters without a blackboard row
		for (const q of queuedBox) {
			if (typeof q.bbId === "number" && seenBb.has(q.bbId)) continue;
			const evidence = parseRefs(q.data?.refs);
			const uncertain = evidence.filter((r) => !r.ok).map((r) => `✗ ${r.ref}`);
			uncertain.push(q.plugged ? "queued · plugged (waits for next wake)" : "queued · unread");
			rows.push({
				owner,
				delivery: "queued",
				applied: null,
				evidence,
				uncertain,
				bbId: typeof q.bbId === "number" ? q.bbId : null,
				mailId: q.id ?? null,
				entryId: null,
				submissionId: null,
				fromThread: typeof q.data?.from === "number" && q.data.from > 0 ? q.data.from : null,
				toThread,
				kind: q.data?.kind ?? null,
				at: Number(q.at ?? q.data?.at ?? 0),
				text: String(q.data?.text ?? q.text ?? ""),
			});
		}

		return rows;
	} finally {
		db.close();
	}
};
