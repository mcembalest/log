// GET /api/explorer/weave: everything Timeweave draws at any span, with messages counted by hour over all of history,
// and GET /api/explorer/weave/minutes: the same counts by minute for a short window. /weave/preview gives one message's first words. All read the shared message index.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { localDay } from "../server/organs.ts";
import type { WeaveCells, WeaveData, WeaveLink, WeaveMinutes, WeaveState, WeaveThread, WeaveTruth, WeaveWorker } from "../web/src/components/explorer/weave-types.ts";
import { cleanPreview, eventIndexFor, MIN_VALID_MS, writerOf } from "./event-index.ts";

const MINUTE_MS = 60_000;
export const MAX_MINUTES_MS = 8 * 86_400_000;

type Item = { id: number; title?: string; home?: number | null };
type Todo = { status?: string; owner?: number | string; gate?: string; parked?: boolean; pending?: unknown; due?: string };
type Letter = { id?: string; bbId?: number; by?: string; at?: number; text?: string; data?: { from?: unknown; kind?: unknown; text?: unknown; at?: unknown } };
type Row = Record<string, unknown>;

/** The first words of one delivered message, by its link id ("7", or "7.1" for a later message in the same entry). */
export const weavePreview = async ({ dbPath, id, root = 1, indexFile }: { dbPath: string; id: string; root?: number; indexFile?: string }): Promise<string | null> => {
	const m = /^(\d+)(?:\.(\d+))?$/.exec(id);
	if (!m) return null;
	const index = eventIndexFor(dbPath, root, indexFile);
	await index.follow();
	const row = index.db.prepare("SELECT preview FROM links WHERE entry = ? AND n = ?").get(Number(m[1]), Number(m[2] ?? 0)) as Row | undefined;
	return row ? String(row.preview) : null;
};

/** Rows of a query, or none when this log.sqlite has not grown the table yet. */
const reader = (db: DatabaseSync) => (sql: string, ...args: SQLInputValue[]): Row[] => {
	try {
		return db.prepare(sql).all(...args) as Row[];
	} catch (e: unknown) {
		if (/no such (table|column)/i.test(e instanceof Error ? e.message : String(e))) return [];
		throw e;
	}
};

const lettersIn = (raw: unknown): Letter[] => {
	try {
		const list: unknown = JSON.parse(String(raw ?? "[]"));
		return Array.isArray(list) ? list.filter((l): l is Letter => !!l && typeof l === "object") : [];
	} catch {
		return [];
	}
};

const cellsByThread = (rows: Row[]): Map<number, WeaveCells> => {
	const out = new Map<number, WeaveCells>();
	for (const r of rows) {
		const thread = Number(r.thread);
		let cells = out.get(thread);
		if (!cells) out.set(thread, (cells = []));
		cells.push(Number(r.slot), Number(r.received), Number(r.written));
	}
	return out;
};

export const weave = async ({
	dbPath,
	rooms,
	items,
	todos,
	root = 1,
	now = Date.now(),
	indexFile,
}: {
	dbPath: string;
	rooms: readonly Item[];
	items: readonly Item[];
	todos: readonly Todo[];
	root?: number;
	now?: number;
	indexFile?: string;
}): Promise<WeaveData> => {
	const index = eventIndexFor(dbPath, root, indexFile);
	await index.follow();
	const ix = reader(index.db);
	const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
	try {
		const all = reader(db);
		const hours = cellsByThread(ix("SELECT thread, hour AS slot, received, written FROM hours ORDER BY thread, hour"));

		// Letters still waiting to be read: undelivered mail rows, then queued letters without one.
		const pending: WeaveLink[] = [];
		const queued = new Map<number, number>();
		const letters: Array<{ to: number; letter: Letter }> = [];
		for (const r of all("SELECT key, value FROM log_state WHERE store = 'mail'")) {
			const to = Number(r.key);
			const list = lettersIn(r.value);
			if (!Number.isInteger(to) || !list.length) continue;
			queued.set(to, list.length);
			for (const letter of list) letters.push({ to, letter });
		}
		const letterFrom = (l: Letter): number | string | null => {
			if (typeof l.data?.from === "number" && l.data.from > 0) return l.data.from;
			const w = writerOf(String(l.by ?? ""), root);
			return !w ? null : "app" in w ? `app:${w.app}` : w.thread;
		};
		const letterByBb = new Map(letters.flatMap(({ letter }) => (typeof letter.bbId === "number" ? [[letter.bbId, letter] as const] : [])));
		const delivered = new Set(ix("SELECT bb FROM links WHERE bb IS NOT NULL").map((r) => Number(r.bb)));
		const listed = new Set<number>();
		for (const r of all("SELECT id, from_thread, to_thread, kind, substr(text, 1, 600) AS text, created_at FROM blackboard WHERE to_thread IS NOT NULL AND status IN ('open', 'plugged')")) {
			const bb = Number(r.id);
			const letter = letterByBb.get(bb);
			if (delivered.has(bb) && !letter) continue;
			const from = Number(r.from_thread) > 0 ? Number(r.from_thread) : letter ? letterFrom(letter) : null;
			const to = Number(r.to_thread);
			if (from === null || from === to) continue;
			listed.add(bb);
			pending.push({ id: `bb:${bb}`, at: Number(r.created_at), from, to, kind: String(r.kind ?? "tell"), truth: "queued", preview: cleanPreview(r.text) });
		}
		for (const { to, letter } of letters) {
			if (typeof letter.bbId === "number" && listed.has(letter.bbId)) continue;
			const from = letterFrom(letter);
			if (from === null || from === to) continue;
			const at = Number(letter.at ?? letter.data?.at ?? now);
			const id = typeof letter.bbId === "number" ? `bb:${letter.bbId}` : `mail:${letter.id ?? `${from}-${to}-${at}`}`;
			pending.push({ id, at, from, to, kind: String(letter.data?.kind ?? "tell"), truth: "queued", preview: cleanPreview(letter.data?.text ?? letter.text) });
		}

		// A delivered message was read once its thread answered, and used once that thread then saved something durable.
		const answeredSeq = new Map(ix("SELECT thread, seq FROM written").map((r) => [Number(r.thread), Number(r.seq)]));
		const lastKey = new Map(all("SELECT conversation_id AS t, max(entry_id) AS e FROM keys GROUP BY conversation_id").map((r) => [Number(r.t), Number(r.e)]));
		const lastSave = new Map<number, number>();
		for (const r of [
			...all("SELECT cid AS t, max(ts) AS at FROM standing GROUP BY cid"),
			...all('SELECT by AS t, max(at) AS at FROM memory GROUP BY by'),
		]) {
			const t = Number(r.t);
			if (Number.isInteger(t)) lastSave.set(t, Math.max(lastSave.get(t) ?? 0, Number(r.at)));
		}
		const links: WeaveLink[] = ix("SELECT entry, n, at, from_ref, to_thread, kind, seq FROM links").map((r) => {
			const to = Number(r.to_thread);
			const at = Number(r.at);
			const entry = Number(r.entry);
			const from = String(r.from_ref);
			const truth: WeaveTruth =
				(answeredSeq.get(to) ?? 0) <= Number(r.seq)
					? "submitted"
					: (lastKey.get(to) ?? 0) > entry || (lastSave.get(to) ?? 0) >= at
						? "incorporated"
						: "read";
			return {
				id: Number(r.n) ? `${entry}.${r.n}` : String(entry),
				at,
				from: from.startsWith("app:") ? from : Number(from),
				to,
				kind: String(r.kind),
				truth,
			};
		});
		links.push(...pending);
		links.sort((a, b) => a.at - b.at);

		const workers: WeaveWorker[] = [];
		const running = new Map<number, number>();
		for (const r of all(
			`SELECT id, thread, status, started, ended, json_extract(record, '$.name') AS name, json_extract(record, '$.cel') AS cel
			 FROM runs WHERE kind IN ('job', 'run') AND thread IS NOT NULL AND started >= ? ORDER BY started`,
			MIN_VALID_MS,
		)) {
			const thread = Number(r.thread);
			if (!Number.isInteger(thread) || thread <= 0) continue;
			const status = String(r.status ?? "unknown").toLowerCase();
			const ended = r.ended != null ? Number(r.ended) : null;
			if (ended === null && ["running", "queued", "active"].includes(status)) running.set(thread, (running.get(thread) ?? 0) + 1);
			workers.push({ id: String(r.id), thread, name: String(r.name || r.id).slice(0, 72), ...(r.cel ? { cel: String(r.cel) } : {}), status, started: Number(r.started), ended });
		}

		const active = new Set(all("SELECT DISTINCT conversation_id AS t FROM submissions WHERE status IN ('queued', 'placed')").map((r) => Number(r.t)));
		const waits = new Map(
			all(
				`SELECT conversation_id AS t, count(*) AS n FROM keys
				 WHERE rowid IN (SELECT max(rowid) FROM keys GROUP BY conversation_id, name) AND retired = 0 AND kind = 'wait'
				 GROUP BY conversation_id`,
			).map((r) => [Number(r.t), Number(r.n)]),
		);
		const openTodos = new Map<number, number>();
		const gates = new Map<number, number>();
		const today = localDay(now);
		for (const t of todos) {
			if (t.status === "done") continue;
			const owner = Number(t.owner) || root;
			openTodos.set(owner, (openTodos.get(owner) ?? 0) + 1);
			if ((t.gate && !t.parked && !t.pending) || (t.due && t.due < today)) gates.set(owner, (gates.get(owner) ?? 0) + 1);
		}
		const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
		const stateOf = (id: number): { state: WeaveState; stateReason?: string } => {
			const [runs, gated, mail, waiting] = [running, gates, queued, waits].map((m) => m.get(id) ?? 0);
			if (runs) return { state: "running", stateReason: `${plural(runs, "worker")} active` };
			if (active.has(id)) return { state: "running", stateReason: "turn in progress" };
			if (gated) return { state: "gated", stateReason: `${plural(gated, "gate")} waiting` };
			if (mail) return { state: "blocked", stateReason: `${mail} queued mail` };
			if (waiting) return { state: "blocked", stateReason: plural(waiting, "open wait") };
			return { state: "idle" };
		};

		const roomIds = new Set([root, ...rooms.map((r) => r.id)]);
		const threads = new Map<number, WeaveThread>();
		const put = (id: number, title: string, home: number | null, room: boolean, deleted = false) =>
			threads.set(id, {
				id,
				title,
				home,
				room,
				...(deleted ? { deleted } : {}),
				...(deleted ? { state: "idle" as const } : stateOf(id)),
				openTodos: openTodos.get(id) ?? 0,
				gates: gates.get(id) ?? 0,
				hours: hours.get(id) ?? [],
			});
		const homeOf = (i: Item) => (i.home != null && i.home !== i.id && roomIds.has(i.home) ? i.home : root);
		put(root, rooms.find((r) => r.id === root)?.title ?? "Main", null, true);
		for (const r of rooms) if (r.id !== root) put(r.id, r.title ?? `#${r.id}`, homeOf(r), true);
		for (const a of items) if (!threads.has(a.id)) put(a.id, a.title ?? `#${a.id}`, homeOf(a), false);
		// Threads gone from the catalogue still wrote history, sent mail or ran workers.
		const seen = new Set([...hours.keys(), ...workers.map((w) => w.thread), ...links.flatMap((l) => (typeof l.from === "number" ? [l.from, l.to] : [l.to]))]);
		for (const id of [...seen].sort((a, b) => a - b)) if (!threads.has(id)) put(id, `#${id}`, null, false, true);

		const first = ix("SELECT min(at) AS at FROM events")[0]?.at;
		return { now, root, bounds: { minAt: first == null ? now : Math.min(now, Number(first)), maxAt: now }, threads: [...threads.values()], links, workers };
	} finally {
		db.close();
	}
};

/** Counts by minute in [since, until). */
export const weaveMinutes = async ({ dbPath, since, until, root = 1, indexFile }: { dbPath: string; since: number; until: number; root?: number; indexFile?: string }): Promise<WeaveMinutes> => {
	const index = eventIndexFor(dbPath, root, indexFile);
	await index.follow();
	const rows = index.db
		.prepare(
			`SELECT thread, at / ${MINUTE_MS} AS slot, sum(kind <> 2) AS received, sum(kind = 2) AS written
			 FROM events WHERE at >= ? AND at < ? GROUP BY thread, slot ORDER BY thread, slot`,
		)
		.all(since, until) as Row[];
	return { since, until, threads: Object.fromEntries(cellsByThread(rows)) };
};
