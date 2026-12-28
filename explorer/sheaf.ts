// GET /api/explorer/sheaf?days=N: live interactive data for the Topos Sheaf diagram (read-only from log.sqlite).
// Base space X (Main -> nested rooms -> artifacts), conversation stalks/fibers (turns above/below axis),
// temporary worker spurs (runs leaving a thread and returning), and cross-branch overlap curves with multi-valued
// Omega truth states (incorporated | read | submitted | queued | unknown) computed strictly from SQLite records,
// plus `overlaps`: real mereotopological connections across rooms (shared memory topics, cross-thread todo links).
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readMcpClients } from "../server/mesh-stream.ts";
import {
	bracketEntries,
	buildActivityHistogram,
	DEFAULT_BUCKETS,
	globalTimeBounds,
	resolveWindowRange,
	type ActivityEvent,
} from "./time-window.ts";
import {
	ancestorsOf,
	buildBoundaryStubs,
	classifyCrossing,
	restrictClients,
	restrictSheaf,
	SheafRoomNotFoundError,
	subsiteOf,
	type MereoOverlap,
	type MereoOverlapKind,
	type OmegaTruth,
	type SheafAncestor,
	type SheafBoundaryStub,
	type SheafClient,
	type SheafClientEvidence,
	type SheafClientKind,
	type SheafClientStatus,
	type SheafData,
	type SheafEdge,
	type SheafNode,
	type SheafScope,
	type SheafState,
	type SheafTruncation,
	type SheafTurn,
	type SheafWorker,
} from "./sheaf-scope.ts";
export {
	restrictSheaf,
	SheafRoomNotFoundError,
	subsiteOf,
	type MereoOverlap,
	type MereoOverlapKind,
	type OmegaTruth,
	type SheafAncestor,
	type SheafBoundaryStub,
	type SheafClient,
	type SheafClientEvidence,
	type SheafClientKind,
	type SheafClientStatus,
	type SheafData,
	type SheafEdge,
	type SheafNode,
	type SheafScope,
	type SheafState,
	type SheafTruncation,
	type SheafTurn,
	type SheafWorker,
};

const DAY = 86_400_000;
const MAX_TURNS_PER_NODE = 64;
const MAX_EDGES = 140;
const MAX_WORKERS = 180;
const MAX_OVERLAPS = 80;

type Item = { id: number; title?: string; type?: string; home?: number | null; path?: string; updatedAt?: number };
type Todo = {
	id: string;
	text: string;
	status?: string;
	owner?: number | string;
	gate?: string;
	parked?: boolean;
	pending?: unknown;
	due?: string;
	parent?: string;
	waits?: string;
};

type QueuedLetter = {
	id?: string;
	bbId?: number;
	by?: string;
	at?: number;
	text?: string;
	plugged?: number | boolean;
	data?: { from?: number; to?: number; kind?: string; text?: string; at?: number; refs?: unknown[] };
};

type DeliveredInfo = {
	id: number;
	commitSeq: number;
	at: number;
	from: number | null;
	kind: string;
	requestId: string | null;
	bbIds: number[];
	mailIds: string[];
	letterAts: number[];
	preview: string;
	refsOk: number;
	refsBad: number;
};

const safeJson = <T>(raw: string | null | undefined, fallback: T): T => {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
};

const localToday = (now: number) => {
	const d = new Date(now);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const senderFromBy = (by: string | null | undefined, root: number): number | null => {
	const s = String(by ?? "");
	const m = /^(?:artifact|room) (\d+)/.exec(s);
	if (m) return Number(m[1]);
	if (s.startsWith("log (main chat)")) return root;
	return null;
};

const mcpClientFromBy = (by: string | null | undefined): string | null => {
	const m = /^MCP app\s+([^\s/]+)/i.exec(String(by ?? ""));
	return m ? m[1] : null;
};

const cleanPreview = (raw: unknown): string => {
	const s = String(raw ?? "")
		.replace(/^\[[^\]]*third person[^\]]*\]\s*/i, "")
		.replace(/^\((?:ask|report|fyi)\)\s*/i, "")
		.replace(/\s+/g, " ")
		.trim();
	return s.length > 96 ? `${s.slice(0, 95)}…` : s;
};

const countRefs = (raw: unknown): { ok: number; bad: number } => {
	if (!Array.isArray(raw)) return { ok: 0, bad: 0 };
	let ok = 0;
	let bad = 0;
	for (const r of raw) {
		if (r && typeof r === "object" && "ok" in r) {
			if ((r as { ok?: unknown }).ok) ok++;
			else bad++;
		} else if (typeof r === "string") {
			ok++;
		}
	}
	return { ok, bad };
};

// Keep stalk traces legible and bounded: preserve density across the window without thousands of overlapping ticks.
const compressTurns = (list: SheafTurn[], since: number, now: number): SheafTurn[] => {
	if (list.length <= MAX_TURNS_PER_NODE) return list;
	const span = Math.max(1, now - since);
	const buckets = Math.floor(MAX_TURNS_PER_NODE / 2);
	const byKey = new Map<string, SheafTurn>();
	for (const t of list) {
		const b = Math.min(buckets - 1, Math.max(0, Math.floor(((t.at - since) / span) * buckets)));
		const k = `${t.side}:${b}`;
		const prev = byKey.get(k);
		if (!prev) byKey.set(k, { ...t });
		else {
			prev.w = Math.min(4, Math.max(prev.w, t.w) + 0.35);
			prev.at = Math.round((prev.at + t.at) / 2);
		}
	}
	return [...byKey.values()]
		.map((t) => ({ ...t, w: Number(Math.min(4, t.w).toFixed(2)) }))
		.sort((a, b) => a.at - b.at);
};

type AllFn = (sql: string, ...args: SQLInputValue[]) => Record<string, unknown>[];

// Real non-tree connections between threads, read-only and bounded: (a) memory topics live-written by >=2 distinct
// numeric thread IDs; (b) open todos whose `waits` / `parent` link points at a todo owned by a different thread.
const mereoOverlapsWithMeta = ({
	all,
	known,
	seeds,
	todos,
	root,
	subsite,
}: {
	all: AllFn;
	known: Set<number>;
	seeds: Array<{ id: number; home: number | null }>;
	todos: Todo[];
	root: number;
	subsite?: ReadonlySet<number> | null;
}): { overlaps: MereoOverlap[]; cut: boolean } => {
	const homeOf = new Map(seeds.map((s) => [s.id, s.home]));
	const topRoom = (id: number): number => {
		let cur = id;
		for (let hops = 0; hops < 16; hops++) {
			const h = homeOf.get(cur);
			if (h == null || h === root) return cur;
			cur = h;
		}
		return cur;
	};
	const roomsOf = (threads: number[]) => [...new Set(threads.map(topRoom))].sort((a, b) => a - b);
	const out: MereoOverlap[] = [];
	let cut = false;

	const memCols = new Set(all(`PRAGMA table_info(memory)`).map((r) => String(r.name)));
	if (memCols.has("topic") && memCols.has("by")) {
		const live = memCols.has("deleted")
			? `WHERE deleted = 0 AND topic NOT IN (SELECT m.topic FROM memory m WHERE m.deleted = 1 AND m.id = (SELECT max(n.id) FROM memory n WHERE n.topic = m.topic))`
			: "";
		const byTopic = new Map<string, { threads: Set<number>; weight: number; lastAt: number }>();
		for (const r of all(`SELECT topic, by, count(*) AS n, max(at) AS last FROM memory ${live} GROUP BY topic, by`)) {
			const by = String(r.by ?? "").trim();
			if (!/^\d+$/.test(by)) continue;
			const tid = Number(by);
			if (!known.has(tid) || !r.topic) continue;
			const topic = String(r.topic);
			let agg = byTopic.get(topic);
			if (!agg) byTopic.set(topic, (agg = { threads: new Set(), weight: 0, lastAt: 0 }));
			agg.threads.add(tid);
			agg.weight += Number(r.n ?? 0);
			agg.lastAt = Math.max(agg.lastAt, Number(r.last ?? 0));
		}
		const mem: MereoOverlap[] = [];
		for (const [topic, agg] of byTopic) {
			if (agg.threads.size < 2) continue;
			const threads = [...agg.threads].sort((a, b) => a - b);
			if (subsite && !threads.some((tid) => subsite.has(tid))) continue;
			mem.push({ id: `mem:${topic}`, kind: "memory", label: topic, threads, rooms: roomsOf(threads), weight: agg.weight, lastAt: agg.lastAt || null });
		}
		mem.sort((a, b) => b.threads.length - a.threads.length || (b.lastAt ?? 0) - (a.lastAt ?? 0) || a.label.localeCompare(b.label));
		if (mem.length > MAX_OVERLAPS) cut = true;
		out.push(...mem.slice(0, MAX_OVERLAPS));
	}

	const ownerOf = (t: Todo): number => {
		const n = typeof t.owner === "number" ? t.owner : Number(t.owner);
		return Number.isInteger(n) && known.has(n) ? n : root;
	};
	const byId = new Map(todos.map((t) => [String(t.id), t]));
	const todoOut: MereoOverlap[] = [];
	for (const t of todos) {
		if (t.status === "done") continue;
		for (const rel of ["waits", "parent"] as const) {
			const ref = t[rel];
			if (!ref) continue;
			const other = byId.get(String(ref));
			if (!other) continue;
			const a = ownerOf(t);
			const b = ownerOf(other);
			if (a === b) continue;
			const threads = [a, b].sort((x, y) => x - y);
			if (subsite && !threads.some((tid) => subsite.has(tid))) continue;
			const text = String(t.text ?? "").replace(/\s+/g, " ").trim();
			todoOut.push({
				id: `todo:${t.id}:${rel}`,
				kind: "todo",
				label: text.length > 80 ? `${text.slice(0, 79)}…` : text || String(t.id),
				threads,
				rooms: roomsOf(threads),
				weight: 1,
				lastAt: null,
				rel,
				todo: String(t.id),
			});
		}
	}
	if (todoOut.length > MAX_OVERLAPS) cut = true;
	out.push(...todoOut.slice(0, MAX_OVERLAPS));
	return { overlaps: out, cut };
};

export const mereoOverlaps = (args: {
	all: AllFn;
	known: Set<number>;
	seeds: Array<{ id: number; home: number | null }>;
	todos: Todo[];
	root: number;
	subsite?: ReadonlySet<number> | null;
}): MereoOverlap[] => mereoOverlapsWithMeta(args).overlaps;

export const sheaf = ({
	dbPath,
	home,
	rooms,
	items,
	todos,
	days = 7,
	root = 1,
	room,
	since: sinceArg,
	until: untilArg,
	buckets = DEFAULT_BUCKETS,
}: {
	dbPath: string;
	home?: string;
	rooms: Item[];
	items: Item[];
	todos: Todo[];
	days?: number;
	root?: number;
	room?: number;
	since?: number;
	until?: number;
	buckets?: number;
}): SheafData => {
	const range = resolveWindowRange({ since: sinceArg, until: untilArg, days });
	const { since, now, days: effectiveDays, explicit: hasExplicitRange, lod } = range;
	const today = localToday(now);
	const isRoom = new Set(rooms.map((r) => r.id));
	const seeds: Array<{ id: number; title: string; home: number | null; room: boolean; type?: string; path?: string }> = [
		{ id: root, title: "Main", home: null, room: true },
		...rooms.filter((r) => r.id !== root).map((r) => ({ id: r.id, title: r.title ?? `#${r.id}`, home: r.home ?? root, room: true })),
		...items.map((a) => ({ id: a.id, title: a.title ?? `#${a.id}`, home: a.home ?? root, room: false, type: a.type, path: a.path })),
	];
	const known = new Set(seeds.map((s) => s.id));
	for (const s of seeds) if (s.home !== null && !known.has(s.home)) s.home = root;
	const seedsById = new Map(seeds.map((s) => [s.id, s]));

	let subsite: Set<number> | null = null;
	if (room !== undefined) {
		if (!Number.isInteger(room)) throw new SheafRoomNotFoundError(room);
		subsite = subsiteOf(seeds, room);
		if (!subsite) throw new SheafRoomNotFoundError(room);
	}
	const subsiteIds = subsite ? [...subsite].sort((a, b) => a - b) : [];
	const subsitePh = subsiteIds.map(() => "?").join(",");

	const db = new DatabaseSync(dbPath, { readOnly: true });

	try {
		const all = (sql: string, ...args: SQLInputValue[]) => {
			try {
				return db.prepare(sql).all(...args) as Record<string, unknown>[];
			} catch (e: unknown) {
				if (/no such table/i.test(e instanceof Error ? e.message : String(e))) return [];
				throw e;
			}
		};

		const bounds = globalTimeBounds(db, now);
		const { firstId, lastId } = bracketEntries(db, since, now, { explicitUntil: hasExplicitRange });

		// 1. Live active submissions (running / placed / queued) + done answers for truth resolution
		const activeSubs = new Set<number>();
		const subDoneByEntry = new Map<number, boolean>();
		const subDoneByReq = new Map<string, boolean>();
		for (const r of all(`SELECT conversation_id AS cid, request_id, status, record FROM submissions WHERE status IN ('queued','placed') OR id >= (SELECT coalesce(max(id), 0) - 2000 FROM submissions)`)) {
			const cid = Number(r.cid);
			const status = String(r.status ?? "");
			if (status === "queued" || status === "placed") activeSubs.add(cid);
			if (status === "done") {
				const rec = safeJson<{ entry?: number; answer?: number | null }>(String(r.record ?? ""), {});
				const answered = rec.answer != null;
				if (typeof rec.entry === "number") subDoneByEntry.set(rec.entry, answered);
				if (r.request_id) subDoneByReq.set(String(r.request_id), answered);
			}
		}

		// 2. Queued mail in log_state('mail')
		const queuedCount = new Map<number, number>();
		const queuedBbIds = new Set<number>();
		const queuedRaw: Array<{ to: number; letter: QueuedLetter }> = [];
		for (const r of all(`SELECT key, value FROM log_state WHERE store = 'mail'`)) {
			const to = Number(r.key);
			if (!known.has(to)) continue;
			const list = safeJson<QueuedLetter[]>(String(r.value ?? ""), []);
			if (!Array.isArray(list) || !list.length) continue;
			queuedCount.set(to, (queuedCount.get(to) ?? 0) + list.length);
			for (const letter of list) {
				if (typeof letter?.bbId === "number") queuedBbIds.add(letter.bbId);
				queuedRaw.push({ to, letter });
			}
		}

		// 3. Unretired wait keys per thread
		const keyCols = new Set(all(`PRAGMA table_info(keys)`).map((r) => String(r.name)));
		const waits = new Map<number, number>();
		if (keyCols.has("kind")) {
			for (const r of all(
				`SELECT conversation_id AS cid, count(*) AS n FROM keys
				 WHERE rowid IN (SELECT max(rowid) FROM keys GROUP BY conversation_id, name) AND retired = 0 AND kind = 'wait'
				 GROUP BY conversation_id`,
			)) {
				waits.set(Number(r.cid), Number(r.n));
			}
		}

		// 4. Workers (runs leaving a thread and returning) — pre-filtered by subsite in SQL before LIMIT
		const workers: SheafWorker[] = [];
		const runningWorkersByThread = new Map<number, number>();
		const workerCountByThread = new Map<number, number>();
		const rawWorkerRows = subsite
			? all(
					`SELECT id, thread, status, started, ended, coalesce(cost, 0) AS cost,
					        json_extract(record, '$.name') AS name,
					        json_extract(record, '$.cel') AS cel
					 FROM runs
					 WHERE kind IN ('job', 'run') AND thread IS NOT NULL AND CAST(thread AS INTEGER) IN (${subsitePh})
					   AND started <= ?
					   AND (started >= ? OR ended IS NULL OR ended >= ? OR lower(coalesce(status, '')) IN ('running', 'queued'))
					 ORDER BY started DESC LIMIT ?`,
					...subsiteIds,
					now,
					since,
					since,
					MAX_WORKERS + 1,
				)
			: all(
					`SELECT id, thread, status, started, ended, coalesce(cost, 0) AS cost,
					        json_extract(record, '$.name') AS name,
					        json_extract(record, '$.cel') AS cel
					 FROM runs
					 WHERE kind IN ('job', 'run') AND thread IS NOT NULL
					   AND started <= ?
					   AND (started >= ? OR ended IS NULL OR ended >= ? OR lower(coalesce(status, '')) IN ('running', 'queued'))
					 ORDER BY started DESC LIMIT ?`,
					now,
					since,
					since,
					MAX_WORKERS + 1,
				);
		const workersCut = rawWorkerRows.length > MAX_WORKERS;
		for (const r of workersCut ? rawWorkerRows.slice(0, MAX_WORKERS) : rawWorkerRows) {
			const thread = Number(r.thread);
			if (!known.has(thread) || (subsite && !subsite.has(thread))) continue;
			const status = String(r.status ?? "unknown").toLowerCase();
			const started = Number(r.started ?? now);
			const ended = r.ended != null ? Number(r.ended) : null;
			const running = ended === null && (status === "running" || status === "queued" || status === "active");
			if (running) runningWorkersByThread.set(thread, (runningWorkersByThread.get(thread) ?? 0) + 1);
			workerCountByThread.set(thread, (workerCountByThread.get(thread) ?? 0) + 1);
			workers.push({
				id: String(r.id),
				thread,
				name: String(r.name || r.id).slice(0, 72),
				...(r.cel ? { cel: String(r.cel) } : {}),
				status,
				started,
				ended,
				cost: Number(Number(r.cost ?? 0).toFixed(2)),
			});
		}
		workers.sort((a, b) => a.started - b.started);

		// 5. Single pass over entries in window: stalk turns, spend, delivered mail, assistant commits, tool writes
		const rawTurns = new Map<number, SheafTurn[]>();
		const turnCount = new Map<number, number>();
		const usdMap = new Map<number, number>();
		const lastAtMap = new Map<number, number>();
		const deliveredByThread = new Map<number, DeliveredInfo[]>();
		const assistantSeqByThread = new Map<number, number[]>();
		// Real local web & delegated MCP boundary provenance (only observed records in window)
		const webEvidence = new Map<number, { count: number; lastAt: number; preview?: string }>();
		const mcpEvidence = new Map<string, Map<number, { count: number; lastAt: number; preview?: string }>>();
		// Verifiable downstream writes per thread: { entryId, at, label }
		const writesByThread = new Map<number, Array<{ entryId: number; at: number; label: string }>>();
		const pushWrite = (cid: number, entryId: number, at: number, label: string) => {
			let list = writesByThread.get(cid);
			if (!list) writesByThread.set(cid, (list = []));
			list.push({ entryId, at, label });
		};

		for (const r of all(
			`SELECT id, conversation_id AS cid, commit_seq,
			        json_extract(record, '$.kind') AS kind,
			        json_extract(record, '$.data.at') AS data_at,
			        json_extract(record, '$.data.by') AS data_by,
			        json_extract(record, '$.data.kind') AS data_kind,
			        json_extract(record, '$.data.requestId') AS req_id,
			        json_extract(record, '$.data.letters') AS letters,
			        json_extract(record, '$.data.refs') AS refs,
			        substr(coalesce(json_extract(record, '$.data.text'), ''), 1, 180) AS data_text,
			        length(coalesce(json_extract(record, '$.data.text'), '')) AS data_len,
			        json_extract(record, '$.model[0].role') AS role,
			        json_extract(record, '$.model[0].timestamp') AS model_ts,
			        coalesce(json_extract(record, '$.model[0].usage.cost.total'), 0) AS usd,
			        length(coalesce(json_extract(record, '$.model[0].content'), '')) AS model_len,
			        json_extract(record, '$.details.artifact.id') AS art_id,
			        json_extract(record, '$.details.artifact.version') AS art_ver
			 FROM entries
			 WHERE id >= ? AND id <= ?
			   AND (
			     json_extract(record, '$.kind') IN ('log.user', 'log.third', 'log.event')
			     OR json_extract(record, '$.model[0].role') = 'assistant'
			     OR json_extract(record, '$.details.artifact.id') IS NOT NULL
			   )`,
			firstId,
			lastId,
		)) {
			const cid = Number(r.cid);
			if (!known.has(cid)) continue;
			const id = Number(r.id);
			const commitSeq = Number(r.commit_seq ?? id);
			const kind = r.kind ? String(r.kind) : null;
			const role = r.role ? String(r.role) : null;

			if (r.art_id != null && r.art_ver != null) {
				const at = Number(r.model_ts ?? r.data_at ?? now);
				if (at <= now) pushWrite(cid, id, at, `artifact:${r.art_id} v${r.art_ver}`);
			}

			if (role === "assistant") {
				const ts = Number(r.model_ts ?? 0);
				if (ts < since || ts > now) continue;
				let seqs = assistantSeqByThread.get(cid);
				if (!seqs) assistantSeqByThread.set(cid, (seqs = []));
				seqs.push(commitSeq);
				turnCount.set(cid, (turnCount.get(cid) ?? 0) + 1);
				const usd = Number(r.usd ?? 0);
				if (usd > 0) usdMap.set(cid, (usdMap.get(cid) ?? 0) + usd);
				if (ts > (lastAtMap.get(cid) ?? 0)) lastAtMap.set(cid, ts);
				const len = Number(r.model_len ?? 0);
				const w = len >= 8000 ? 4 : len >= 2000 ? 3 : len >= 400 ? 2 : 1;
				let list = rawTurns.get(cid);
				if (!list) rawTurns.set(cid, (list = []));
				list.push({ at: ts, side: "out", w });
				continue;
			}

			if (kind === "log.user" || kind === "log.third" || kind === "log.event") {
				const ts = Number(r.data_at ?? 0);
				if (ts < since || ts > now) continue;
				const len = Number(r.data_len ?? 0);
				const w = len >= 320 ? 3 : len >= 80 ? 2 : 1;
				let list = rawTurns.get(cid);
				if (!list) rawTurns.set(cid, (list = []));
				list.push({ at: ts, side: "in", w });
				if (ts > (lastAtMap.get(cid) ?? 0)) lastAtMap.set(cid, ts);

				if (kind === "log.user") {
					const prev = webEvidence.get(cid);
					const preview = cleanPreview(r.data_text);
					if (!prev) {
						webEvidence.set(cid, { count: 1, lastAt: ts, ...(preview ? { preview } : {}) });
					} else {
						prev.count++;
						if (ts >= prev.lastAt) {
							prev.lastAt = ts;
							if (preview) prev.preview = preview;
						}
					}
				}

				if (kind === "log.third") {
					const byStr = r.data_by ? String(r.data_by) : null;
					const mcpId = mcpClientFromBy(byStr);
					if (mcpId) {
						let perThread = mcpEvidence.get(mcpId);
						if (!perThread) mcpEvidence.set(mcpId, (perThread = new Map()));
						const prev = perThread.get(cid);
						const preview = cleanPreview(r.data_text);
						if (!prev) {
							perThread.set(cid, { count: 1, lastAt: ts, ...(preview ? { preview } : {}) });
						} else {
							prev.count++;
							if (ts >= prev.lastAt) {
								prev.lastAt = ts;
								if (preview) prev.preview = preview;
							}
						}
					}
					const letters = safeJson<Array<Record<string, unknown>>>(r.letters ? String(r.letters) : null, []);
					const bbIds: number[] = [];
					const mailIds: string[] = [];
					const letterAts: number[] = [];
					for (const l of letters) {
						if (typeof l?.bbId === "number") bbIds.push(l.bbId);
						if (typeof l?.mailId === "string") mailIds.push(l.mailId);
						if (typeof l?.at === "number") letterAts.push(l.at);
					}
					const refCounts = countRefs(safeJson<unknown>(r.refs ? String(r.refs) : null, []));
					let dList = deliveredByThread.get(cid);
					if (!dList) deliveredByThread.set(cid, (dList = []));
					dList.push({
						id,
						commitSeq,
						at: ts,
						from: senderFromBy(byStr, root),
						kind: String(r.data_kind ?? "tell"),
						requestId: r.req_id ? String(r.req_id) : null,
						bbIds,
						mailIds,
						letterAts,
						preview: cleanPreview(r.data_text),
						refsOk: refCounts.ok,
						refsBad: refCounts.bad,
					});
				}
			}
		}

		// 6. Downstream durable writes (keys, standing, memory) in window for strict `incorporated` verification
		for (const r of all(`SELECT conversation_id AS cid, entry_id, name, retired FROM keys WHERE entry_id >= ?`, firstId)) {
			const cid = Number(r.cid);
			if (!known.has(cid) || !r.name) continue;
			pushWrite(cid, Number(r.entry_id ?? 0), now, `key:${r.name}`);
		}
		for (const r of all(`SELECT cid, id, key, ts FROM standing WHERE ts >= ?`, since)) {
			const cid = Number(r.cid);
			if (!known.has(cid)) continue;
			pushWrite(cid, Number.MAX_SAFE_INTEGER, Number(r.ts ?? 0), `standing:${r.key ?? r.id}`);
		}
		for (const r of all(`SELECT by, topic, at FROM memory WHERE at >= ?`, since)) {
			const cid = Number(r.by);
			if (!Number.isInteger(cid) || !known.has(cid) || !r.topic) continue;
			pushWrite(cid, Number.MAX_SAFE_INTEGER, Number(r.at ?? 0), `memory:${r.topic}`);
		}

		const hasAnswerAfter = (cid: number, d: DeliveredInfo): boolean => {
			if (subDoneByEntry.get(d.id)) return true;
			if (d.requestId && subDoneByReq.get(d.requestId)) return true;
			const seqs = assistantSeqByThread.get(cid);
			if (!seqs || !seqs.length) return false;
			return seqs[seqs.length - 1] > d.commitSeq;
		};

		const appliedAfter = (cid: number, afterEntryId: number, afterAt: number): string | null => {
			const list = writesByThread.get(cid);
			if (!list || !list.length) return null;
			for (let i = list.length - 1; i >= 0; i--) {
				const w = list[i];
				if ((w.entryId !== Number.MAX_SAFE_INTEGER && w.entryId > afterEntryId) || (w.entryId === Number.MAX_SAFE_INTEGER && w.at >= afterAt)) {
					return w.label;
				}
			}
			return null;
		};

		const matchDelivered = (to: number, bbId: number | null, createdAt: number): DeliveredInfo | null => {
			const list = deliveredByThread.get(to);
			if (!list || !list.length) return null;
			if (bbId != null) {
				const exact = list.find((d) => d.bbIds.includes(bbId));
				if (exact) return exact;
			}
			return (
				list.find((d) => d.letterAts.some((t) => Math.abs(t - createdAt) <= 1500) || Math.abs(d.at - createdAt) <= 1500) ?? null
			);
		};

		// 7. Cross-branch edges with Omega multi-valued truth states — pre-filtered by subsite in SQL before LIMIT
		const edges: SheafEdge[] = [];
		const seenEdgeKey = new Set<string>();
		const seenBb = new Set<number>();
		const matchedEntryIds = new Set<number>();

		const rawBbRows = subsite
			? hasExplicitRange
				? all(
						`SELECT id, from_thread, to_thread, kind, substr(text, 1, 160) AS text, refs, status, created_at
						 FROM blackboard
						 WHERE to_thread IS NOT NULL AND (from_thread IN (${subsitePh}) OR to_thread IN (${subsitePh}))
						   AND created_at >= ? AND created_at <= ?
						 ORDER BY created_at DESC LIMIT ?`,
						...subsiteIds,
						...subsiteIds,
						since,
						now,
						MAX_EDGES + 1,
					)
				: all(
						`SELECT id, from_thread, to_thread, kind, substr(text, 1, 160) AS text, refs, status, created_at
						 FROM blackboard
						 WHERE to_thread IS NOT NULL AND (from_thread IN (${subsitePh}) OR to_thread IN (${subsitePh}))
						   AND (created_at >= ? OR status IN ('open', 'plugged', 'woken', 'submitted'))
						 ORDER BY created_at DESC LIMIT ?`,
						...subsiteIds,
						...subsiteIds,
						since,
						MAX_EDGES + 1,
					)
			: hasExplicitRange
				? all(
						`SELECT id, from_thread, to_thread, kind, substr(text, 1, 160) AS text, refs, status, created_at
						 FROM blackboard
						 WHERE to_thread IS NOT NULL AND created_at >= ? AND created_at <= ?
						 ORDER BY created_at DESC LIMIT ?`,
						since,
						now,
						MAX_EDGES + 1,
					)
				: all(
						`SELECT id, from_thread, to_thread, kind, substr(text, 1, 160) AS text, refs, status, created_at
						 FROM blackboard
						 WHERE to_thread IS NOT NULL AND (created_at >= ? OR status IN ('open', 'plugged', 'woken', 'submitted'))
						 ORDER BY created_at DESC LIMIT ?`,
						since,
						MAX_EDGES + 1,
					);
		const bbCut = rawBbRows.length > MAX_EDGES;
		const bbRows = bbCut ? rawBbRows.slice(0, MAX_EDGES) : rawBbRows;

		for (const bb of bbRows) {
			const bbId = Number(bb.id);
			const to = Number(bb.to_thread);
			const createdAt = Number(bb.created_at ?? 0);
			if (!known.has(to)) continue;
			seenBb.add(bbId);

			const delivered = matchDelivered(to, bbId, createdAt);
			const rawFrom = Number(bb.from_thread ?? 0);
			const from = rawFrom > 0 && known.has(rawFrom) ? rawFrom : delivered?.from ?? null;
			if (from == null || !known.has(from) || from === to) continue;
			if (subsite && !subsite.has(from) && !subsite.has(to)) continue;

			const refCounts = countRefs(safeJson<unknown>(bb.refs ? String(bb.refs) : null, []));
			const bbStatus = String(bb.status ?? "");
			let truth: OmegaTruth;
			let applied: string | null = null;

			if (queuedBbIds.has(bbId)) {
				truth = "queued";
			} else if (delivered) {
				matchedEntryIds.add(delivered.id);
				if (!hasAnswerAfter(to, delivered)) {
					truth = "submitted";
				} else {
					applied = appliedAfter(to, delivered.id, delivered.at);
					truth = applied ? "incorporated" : "read";
				}
			} else if (bbStatus === "open" || bbStatus === "plugged") {
				truth = "queued";
			} else if (bbStatus === "submitted") {
				truth = "submitted";
			} else {
				truth = "unknown";
			}

			const dedupKey = `${from}>${to}:${Math.floor(createdAt / 2500)}`;
			seenEdgeKey.add(dedupKey);
			const crossing = subsite ? classifyCrossing(from, to, subsite) : undefined;
			edges.push({
				id: `bb:${bbId}`,
				from,
				to,
				at: createdAt,
				kind: String(bb.kind ?? "tell"),
				truth,
				applied,
				bbId,
				refsOk: refCounts.ok,
				refsBad: refCounts.bad,
				preview: cleanPreview(bb.text),
				...(crossing ? { crossing } : {}),
			});
		}

		// Queued mailbox letters without a blackboard row
		for (const { to, letter } of queuedRaw) {
			if (typeof letter.bbId === "number" && seenBb.has(letter.bbId)) continue;
			const from = (typeof letter.data?.from === "number" && known.has(letter.data.from) ? letter.data.from : null) ?? senderFromBy(letter.by, root);
			if (from == null || !known.has(from) || from === to) continue;
			if (subsite && !subsite.has(from) && !subsite.has(to)) continue;
			const at = Number(letter.at ?? letter.data?.at ?? now);
			const dedupKey = `${from}>${to}:${Math.floor(at / 2500)}`;
			if (seenEdgeKey.has(dedupKey)) continue;
			seenEdgeKey.add(dedupKey);
			const refCounts = countRefs(letter.data?.refs);
			const crossing = subsite ? classifyCrossing(from, to, subsite) : undefined;
			edges.push({
				id: `q:${letter.id ?? `${from}-${to}-${at}`}`,
				from,
				to,
				at,
				kind: String(letter.data?.kind ?? "tell"),
				truth: "queued",
				applied: null,
				bbId: letter.bbId ?? null,
				refsOk: refCounts.ok,
				refsBad: refCounts.bad,
				preview: cleanPreview(letter.data?.text ?? letter.text),
				...(crossing ? { crossing } : {}),
			});
		}

		// Cross-branch delivered log.third entries not covered by blackboard (direct tells / older rows)
		for (const [to, dList] of deliveredByThread) {
			for (const d of dList) {
				if (matchedEntryIds.has(d.id)) continue;
				if (d.from == null || !known.has(d.from) || d.from === to) continue;
				if (subsite && !subsite.has(d.from) && !subsite.has(to)) continue;
				const dedupKey = `${d.from}>${to}:${Math.floor(d.at / 2500)}`;
				if (seenEdgeKey.has(dedupKey)) continue;
				seenEdgeKey.add(dedupKey);
				let truth: OmegaTruth;
				let applied: string | null = null;
				if (!hasAnswerAfter(to, d)) {
					truth = "submitted";
				} else {
					applied = appliedAfter(to, d.id, d.at);
					truth = applied ? "incorporated" : "read";
				}
				const crossing = subsite ? classifyCrossing(d.from, to, subsite) : undefined;
				edges.push({
					id: `e:${d.id}`,
					from: d.from,
					to,
					at: d.at,
					kind: d.kind,
					truth,
					applied,
					bbId: null,
					refsOk: d.refsOk,
					refsBad: d.refsBad,
					preview: d.preview,
					...(crossing ? { crossing } : {}),
				});
			}
		}

		edges.sort((a, b) => a.at - b.at);
		const edgesCut = bbCut || edges.length > MAX_EDGES;
		const trimmedEdges = edges.length > MAX_EDGES ? edges.slice(-MAX_EDGES) : edges;
		const boundaryStubs = subsite ? buildBoundaryStubs(trimmedEdges, subsite, seedsById, root) : [];

		const incidentThreads = new Set<number>();
		for (const e of trimmedEdges) {
			incidentThreads.add(e.from);
			incidentThreads.add(e.to);
		}

		// 7b. Real boundary clients: built-in Log web UI + public grant metadata (never tokens/hashes) + observed MCP provenance.
		// Strictly separate CURRENT authorization (`threads`, `send`) from observed per-thread activity (`evidence`) and historical-only provenance (`historicalThreads`).
		const allKnownThreads = [...known];
		const webEvidenceList: SheafClientEvidence[] = [...webEvidence.entries()]
			.filter(([tid]) => known.has(tid))
			.map(([thread, v]) => ({ thread, count: v.count, lastAt: v.lastAt, ...(v.preview ? { preview: v.preview } : {}) }))
			.sort((a, b) => b.lastAt - a.lastAt);
		const webUserTurns = webEvidenceList.reduce((sum, ev) => sum + ev.count, 0);
		const lastWebAt = webEvidenceList.length ? Math.max(...webEvidenceList.map((ev) => ev.lastAt)) : null;
		const clients: SheafClient[] = [
			{
				id: "log-web",
				label: "Log web",
				kind: "web",
				status: "connected",
				readOnly: false,
				threads: allKnownThreads,
				send: allKnownThreads,
				historicalThreads: [],
				evidence: webEvidenceList,
				lastAt: lastWebAt,
				eventCount: webUserTurns,
			},
		];
		const seenClientIds = new Set<string>(["log-web"]);
		const grants = home ? readMcpClients(home) : [];
		for (const g of grants) {
			if (seenClientIds.has(g.id)) continue;
			seenClientIds.add(g.id);
			const evMap = mcpEvidence.get(g.id);
			const evidence: SheafClientEvidence[] = evMap
				? [...evMap.entries()]
						.filter(([tid]) => known.has(tid))
						.map(([thread, v]) => ({ thread, count: v.count, lastAt: v.lastAt, ...(v.preview ? { preview: v.preview } : {}) }))
						.sort((a, b) => b.lastAt - a.lastAt)
				: [];
			const grantedThreads = g.allThreads
				? [...known]
				: [...new Set(g.threads.filter((tid) => known.has(tid)))];
			const readSet = new Set(grantedThreads);
			const grantedSend = g.allSend
				? [...readSet]
				: [...new Set(g.send.filter((tid) => readSet.has(tid)))];
			const historicalThreads = evidence.map((e) => e.thread).filter((tid) => !readSet.has(tid));
			const currentEvidenceCount = evidence.filter((e) => readSet.has(e.thread)).reduce((sum, e) => sum + e.count, 0);
			const eventCount = evidence.reduce((sum, e) => sum + e.count, 0);
			const lastAt = evidence.length ? Math.max(...evidence.map((e) => e.lastAt)) : null;
			for (const e of evidence) incidentThreads.add(e.thread);
			clients.push({
				id: g.id,
				label: g.id,
				kind: "mcp",
				status: (!g.allThreads && grantedThreads.length === 0) ? "historical" : currentEvidenceCount > 0 ? "connected" : "scoped",
				readOnly: g.readOnly && grantedSend.length === 0,
				threads: grantedThreads,
				send: grantedSend,
				historicalThreads,
				evidence,
				lastAt,
				eventCount,
			});
		}
		for (const [mcpId, evMap] of mcpEvidence) {
			if (seenClientIds.has(mcpId)) continue;
			seenClientIds.add(mcpId);
			const evidence: SheafClientEvidence[] = [...evMap.entries()]
				.filter(([tid]) => known.has(tid))
				.map(([thread, v]) => ({ thread, count: v.count, lastAt: v.lastAt, ...(v.preview ? { preview: v.preview } : {}) }))
				.sort((a, b) => b.lastAt - a.lastAt);
			if (!evidence.length) continue;
			const historicalThreads = evidence.map((e) => e.thread);
			const eventCount = evidence.reduce((sum, e) => sum + e.count, 0);
			const lastAt = Math.max(...evidence.map((e) => e.lastAt));
			for (const e of evidence) incidentThreads.add(e.thread);
			clients.push({
				id: mcpId,
				label: mcpId,
				kind: "mcp",
				status: "historical",
				readOnly: true,
				threads: [],
				send: [],
				historicalThreads,
				evidence,
				lastAt,
				eventCount,
			});
		}

		// 8. Todos per owner thread (open + gated/overdue)
		const openTodos = todos.filter((t) => t.status !== "done");
		const ownerOf = (t: Todo) => (typeof t.owner === "number" ? t.owner : Number(t.owner) || root);
		const todoCount = new Map<number, number>();
		const gateCount = new Map<number, number>();
		for (const t of openTodos) {
			const owner = ownerOf(t);
			todoCount.set(owner, (todoCount.get(owner) ?? 0) + 1);
			const isGate = Boolean(t.gate && !t.parked && !t.pending);
			const isOverdue = Boolean(t.due && t.due < today);
			if (isGate || isOverdue) gateCount.set(owner, (gateCount.get(owner) ?? 0) + 1);
		}

		const scopedClients = subsite ? restrictClients(clients, subsite) : clients;
		const activeSeeds = subsite ? seeds.filter((s) => subsite.has(s.id)) : seeds;
		const stateCounts: Record<SheafState, number> = { running: 0, gated: 0, blocked: 0, idle: 0, muted: 0 };
		const nodes: SheafNode[] = activeSeeds.map((s) => {
			const turns = compressTurns(
				(rawTurns.get(s.id) ?? []).sort((a, b) => a.at - b.at),
				since,
				now,
			);
			const tc = turnCount.get(s.id) ?? 0;
			const openN = todoCount.get(s.id) ?? 0;
			const gates = gateCount.get(s.id) ?? 0;
			const queued = queuedCount.get(s.id) ?? 0;
			const runW = runningWorkersByThread.get(s.id) ?? 0;
			const waitN = waits.get(s.id) ?? 0;
			const hasActivity = tc > 0 || turns.length > 0 || (workerCountByThread.get(s.id) ?? 0) > 0 || incidentThreads.has(s.id);

			let state: SheafState;
			let stateReason: string | undefined;
			if (activeSubs.has(s.id) || runW > 0) {
				state = "running";
				stateReason = runW > 0 ? `${runW} worker${runW === 1 ? "" : "s"} active` : "turn in progress";
			} else if (gates > 0) {
				state = "gated";
				stateReason = `${gates} gate${gates === 1 ? "" : "s"} waiting`;
			} else if (queued > 0 || waitN > 0) {
				state = "blocked";
				stateReason = queued > 0 ? `${queued} queued mail` : `${waitN} open wait${waitN === 1 ? "" : "s"}`;
			} else if (hasActivity) {
				state = "idle";
			} else {
				state = "muted";
			}
			stateCounts[state]++;

			return {
				id: s.id,
				title: s.title,
				home: s.home,
				room: isRoom.has(s.id) || s.id === root,
				...(s.type ? { type: s.type } : {}),
				...(s.path ? { path: s.path } : {}),
				state,
				...(stateReason ? { stateReason } : {}),
				turns,
				turnCount: tc,
				usd: Number((usdMap.get(s.id) ?? 0).toFixed(2)),
				lastAt: lastAtMap.get(s.id) ?? null,
				openTodos: openN,
				gates,
				queuedMail: queued,
				runningWorkers: runW,
				waits: waitN,
			};
		});

		const { overlaps, cut: overlapsCut } = mereoOverlapsWithMeta({ all, known, seeds, todos, root, subsite });

		const truthCounts: Record<OmegaTruth, number> = { incorporated: 0, read: 0, submitted: 0, queued: 0, unknown: 0 };
		for (const e of trimmedEdges) truthCounts[e.truth]++;

		const scope: SheafScope =
			subsite && room !== undefined
				? { kind: "room", roomId: room, title: seedsById.get(room)!.title, ancestors: ancestorsOf(seeds, room), nodeCount: nodes.length }
				: { kind: "global" };

		const histogramEvents: ActivityEvent[] = [];
		for (const n of nodes) {
			for (const t of n.turns) histogramEvents.push({ at: t.at, kind: "turn" });
		}
		for (const e of trimmedEdges) histogramEvents.push({ at: e.at, kind: "edge" });
		for (const w of workers) histogramEvents.push({ at: w.started, kind: "worker" });
		const histogram = buildActivityHistogram(histogramEvents, since, now, buckets);

		return {
			since,
			now,
			days: effectiveDays,
			root,
			bounds,
			histogram,
			lod,
			scope,
			truncation: {
				edgesCut,
				edgeLimit: MAX_EDGES,
				oldestEdgeAt: trimmedEdges.length ? trimmedEdges[0].at : null,
				workersCut,
				workerLimit: MAX_WORKERS,
				oldestWorkerAt: workers.length ? workers[0].started : null,
				overlapsCut,
				overlapLimit: MAX_OVERLAPS,
			},
			nodes,
			workers,
			edges: trimmedEdges,
			boundaryStubs,
			clients: scopedClients,
			overlaps,
			counts: {
				states: stateCounts,
				truths: truthCounts,
				activeWorkers: workers.filter((w) => w.ended === null && (w.status === "running" || w.status === "queued" || w.status === "active")).length,
				clients: scopedClients.length,
			},
		};
	} finally {
		db.close();
	}
};
