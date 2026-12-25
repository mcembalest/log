// GET /api/explorer/atlas?days=N: everything the user has in Log, by thread, and how the threads bear on one another, read
// from what Log already keeps (no copy): rooms & artifacts, todos, standing & keys, memory (plus pins & size),
// jobs, model calls (turns, cost, sparklines, codemode share, circadian hours, daily ledger) and mail.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { uiPrefs } from "../server/installation.ts";

const DAY = 86_400_000;

type Item = { id: number; title?: string; type?: string; home?: number | null; path?: string; updatedAt?: number };
type Todo = { id: string; text: string; status?: string; owner?: number | string; gate?: string };

const localDay = (ts: number) => {
	const d = new Date(ts);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Binary-search the first entry id whose timestamp >= since (~18 lookups instead of a full-table JSON scan).
const findFirstId = (db: DatabaseSync, since: number) => {
	const bounds = db.prepare(`SELECT min(id) AS lo, max(id) AS hi FROM entries`).get() as { lo?: number; hi?: number } | undefined;
	let lo = Number(bounds?.lo ?? 1);
	let hi = Number(bounds?.hi ?? 0);
	if (!hi || lo > hi) return Number.MAX_SAFE_INTEGER;
	const probe = db.prepare(
		`SELECT id, coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) AS ts
		 FROM entries WHERE id >= ? AND coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) IS NOT NULL
		 ORDER BY id ASC LIMIT 1`,
	);
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		const row = probe.get(mid) as { id?: number; ts?: number } | undefined;
		if (!row || Number(row.ts ?? 0) >= since) hi = mid;
		else lo = Math.max(mid + 1, Number(row.id) + 1);
	}
	return Math.max(1, lo - 1500);
};

export const atlas = ({ dbPath, rooms, items, todos, days = 7, root = 1 }: { dbPath: string; rooms: Item[]; items: Item[]; todos: Todo[]; days?: number; root?: number }) => {
	const now = Date.now();
	const since = now - days * DAY;
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const all = (sql: string, ...a: SQLInputValue[]) => {
			try {
				return db.prepare(sql).all(...a) as Record<string, unknown>[];
			} catch (e: unknown) {
				if (/no such table/i.test(e instanceof Error ? e.message : String(e))) return [];
				throw e;
			}
		};
		const firstId = findFirstId(db, since);

		const asks = new Map(all(`SELECT cid AS id, count(*) AS n FROM standing WHERE state = 'live'
			AND id IN (SELECT max(id) FROM standing WHERE history = 0 GROUP BY cid, key) GROUP BY cid`).map((r) => [Number(r.id), Number(r.n)]));
		const keyCols = new Set(all(`PRAGMA table_info(keys)`).map((r) => String(r.name)));
		const hasKeyKind = keyCols.has("kind");
		const keys = new Map<number, number>();
		const waits = new Map<number, string[]>();
		for (const r of all(
			hasKeyKind
				? `SELECT conversation_id AS id, name, kind FROM keys
				   WHERE rowid IN (SELECT max(rowid) FROM keys GROUP BY conversation_id, name) AND retired = 0
				   ORDER BY rowid DESC`
				: `SELECT conversation_id AS id, name FROM keys
				   WHERE rowid IN (SELECT max(rowid) FROM keys GROUP BY conversation_id, name) AND retired = 0`,
		)) {
			const id = Number(r.id);
			keys.set(id, (keys.get(id) ?? 0) + 1);
			if (hasKeyKind && String(r.kind) === "wait") {
				const list = waits.get(id) ?? [];
				if (list.length < 8) list.push(String(r.name));
				waits.set(id, list);
			}
		}
		// Legacy jobs and structured runs are disjoint rows (server/runs.ts).
		// Keep names and outcomes local to this view. Never send prompts or result bodies.
		type JobGroup = { n: number; usd: number; recent: { name: string; status: string }[] };
		const jobs = new Map<number, JobGroup>();
		for (const row of all(
			`SELECT thread, cost, status, json_extract(record, '$.name') AS name
			 FROM runs WHERE kind IN ('job', 'run') AND started >= ? AND thread IS NOT NULL
			 ORDER BY started DESC, id DESC`, since,
		)) {
			const id = Number(row.thread);
			const group: JobGroup = jobs.get(id) ?? { n: 0, usd: 0, recent: [] };
			group.n++;
			group.usd += Number(row.cost ?? 0);
			if (group.recent.length < 5) group.recent.push({ name: String(row.name || "Job"), status: String(row.status ?? "unknown") });
			jobs.set(id, group);
		}
		for (const group of jobs.values()) group.usd = Number(group.usd.toFixed(2));

		// Single pass over assistant entries in the window: cost, turns, sparklines, codemode share, circadian hours, daily book.
		const bins = days <= 1 ? 24 : days <= 7 ? days * 4 : Math.min(days, 30);
		const width = Math.max(1, (now - since) / bins);
		const cost = new Map<number, number>();
		const spark = new Map<number, number[]>();
		const lastAt = new Map<number, number>();
		const turns = new Map<number, number>();
		const toolsMap = new Map<number, number>();
		const codemodeMap = new Map<number, number>();
		const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, turns: 0 }));
		const dailyMap = new Map<string, { day: string; turns: number; usd: number }>();

		// Pre-seed every day in the window so quiet days still appear cleanly in the Day Book.
		for (let i = days - 1; i >= 0; i--) {
			const k = localDay(now - i * DAY);
			if (!dailyMap.has(k)) dailyMap.set(k, { day: k, turns: 0, usd: 0 });
		}

		for (const r of all(
			`SELECT conversation_id AS id,
			        json_extract(record, '$.model[0].timestamp') AS ts,
			        coalesce(json_extract(record, '$.model[0].usage.cost.total'), 0) AS usd,
			        json_extract(record, '$.model[0].content') AS content
			 FROM entries
			 WHERE id >= ? AND json_extract(record, '$.model[0].role') = 'assistant'`,
			firstId,
		)) {
			const ts = Number(r.ts ?? 0);
			if (ts < since) continue;
			const id = Number(r.id);
			const usd = Number(r.usd ?? 0);

			turns.set(id, (turns.get(id) ?? 0) + 1);
			if (usd > 0) cost.set(id, (cost.get(id) ?? 0) + usd);
			if (ts > (lastAt.get(id) ?? 0)) lastAt.set(id, ts);

			const b = Math.min(bins - 1, Math.max(0, Math.floor((ts - since) / width)));
			const row = spark.get(id) ?? Array(bins).fill(0);
			row[b] += 1;
			spark.set(id, row);

			const dt = new Date(ts);
			hourly[dt.getHours()].turns += 1;
			const dk = localDay(ts);
			const dRow = dailyMap.get(dk) ?? { day: dk, turns: 0, usd: 0 };
			dRow.turns += 1;
			dRow.usd += usd;
			dailyMap.set(dk, dRow);

			const c = String(r.content ?? "");
			if (c.includes("toolCall")) {
				try {
					const arr = JSON.parse(c) as { type?: string; name?: string }[];
					if (Array.isArray(arr)) {
						let tc = 0;
						let cm = 0;
						for (const blk of arr) {
							if (blk?.type === "toolCall") {
								tc++;
								if (blk.name === "codemode") cm++;
							}
						}
						if (tc) toolsMap.set(id, (toolsMap.get(id) ?? 0) + tc);
						if (cm) codemodeMap.set(id, (codemodeMap.get(id) ?? 0) + cm);
					}
				} catch {
					// ignore malformed content
				}
			}
		}

		// Knowledge: live memory topics, pinned status, size, recency, and citing threads.
		const pinnedSet = new Set(all(`SELECT path FROM pins`).map((r) => String(r.path ?? "").replace(/\.md$/, "")));
		const topics = all(
			`SELECT m.topic, length(m.text) AS chars, m.at,
			        (SELECT group_concat(DISTINCT e.conversation_id) FROM json_each(m.cites) c JOIN entries e ON e.id = c.value) AS cids
			 FROM memory m WHERE m.id IN (SELECT max(id) FROM memory GROUP BY topic) AND m.deleted = 0`,
		).map((r) => {
			const topic = String(r.topic);
			return {
				topic,
				pinned: pinnedSet.has(topic),
				chars: Number(r.chars ?? 0),
				at: Number(r.at ?? 0),
				threads: String(r.cids ?? "").split(",").filter(Boolean).map(Number),
			};
		});

		// Mail & user messages in window.
		const mail = new Map<string, number>();
		const asked = new Map<number, number>();
		for (const r of all(
			`SELECT conversation_id AS cid,
			        json_extract(record, '$.kind') AS kind,
			        json_extract(record, '$.data.at') AS at,
			        json_extract(record, '$.data.by') AS by
			 FROM entries
			 WHERE id >= ? AND json_extract(record, '$.kind') IN ('log.third', 'log.user')`,
			firstId,
		)) {
			if (Number(r.at ?? 0) < since) continue;
			const cid = Number(r.cid);
			if (r.kind === "log.user") {
				asked.set(cid, (asked.get(cid) ?? 0) + 1);
				continue;
			}
			const by = String(r.by ?? "");
			const from = /^(?:artifact|room) (\d+)/.exec(by)?.[1] ?? (by.startsWith("log (main chat)") ? String(root) : undefined);
			if (!from || Number(from) === cid) continue;
			const k = `${from}>${cid}`;
			mail.set(k, (mail.get(k) ?? 0) + 1);
		}

		const open = todos.filter((t) => t.status !== "done");
		const ownerOf = (t: Todo) => (typeof t.owner === "number" ? t.owner : Number(t.owner) || root);
		const isRoom = new Set(rooms.map((r) => r.id));
		const seeds: Array<{ id: number; title: string; home: number | null; room: boolean; type?: string; path?: string; updatedAt?: number }> = [
			{ id: root, title: "the main chat", home: null, room: true },
			...rooms.filter((r) => r.id !== root).map((r) => ({ id: r.id, title: r.title ?? `#${r.id}`, home: r.home ?? root, room: true })),
			...items.map((a) => ({ id: a.id, title: a.title ?? `#${a.id}`, home: a.home ?? root, room: false, type: a.type, path: a.path, updatedAt: a.updatedAt })),
		];
		const threads = seeds.map((t) => {
			const mine = open.filter((x) => ownerOf(x) === t.id);
			return {
				...t,
				room: isRoom.has(t.id) || t.id === root,
				todos: mine.map((x) => ({
					id: x.id,
					text: x.text,
					...(x.status && { status: x.status }),
					...(x.gate && { gate: x.gate }),
				})),
				asks: asks.get(t.id) ?? 0,
				keys: keys.get(t.id) ?? 0,
				waits: waits.get(t.id) ?? [],
				jobs: jobs.get(t.id) ?? { n: 0, usd: 0, recent: [] },
				usd: Number((cost.get(t.id) ?? 0).toFixed(2)),
				turns: turns.get(t.id) ?? 0,
				tools: toolsMap.get(t.id) ?? 0,
				codemode: codemodeMap.get(t.id) ?? 0,
				lastAt: lastAt.get(t.id) ?? null,
				spark: spark.get(t.id) ?? [],
				said: asked.get(t.id) ?? 0,
				knows: topics.filter((k) => k.threads.includes(t.id)).map((k) => k.topic),
			};
		});

		const known = new Set(threads.map((t) => t.id));
		for (const t of threads) if (t.home !== null && !known.has(t.home)) t.home = root;

		const edges = [...mail]
			.map(([k, n]) => {
				const [from, to] = k.split(">").map(Number);
				return { from, to, n };
			})
			.filter((e) => known.has(e.from) && known.has(e.to));

		const knowledge = topics
			.map((k) => ({ ...k, threads: k.threads.filter((id) => known.has(id)) }))
			.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.threads.length - a.threads.length || b.chars - a.chars);

		const daily = [...dailyMap.values()]
			.sort((a, b) => a.day.localeCompare(b.day))
			.map((d) => ({ ...d, usd: Number(d.usd.toFixed(2)) }));

		return { since, now, days, threads, edges, topics: topics.length, knowledge, hourly, daily, focusRooms: [...uiPrefs.focusRooms] };
	} finally {
		db.close();
	}
};
