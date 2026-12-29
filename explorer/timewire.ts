// GET /api/explorer/timewire: whole-history daily rollup for Topos 4D Timewire.
// Persists incremental daily entry buckets in log_state keyed by (lastEntryId, tz) so immutable
// past days are never re-scanned and warm/incremental requests answer in <5 ms.
import { DatabaseSync } from "node:sqlite";
import { readOrgans, TZ } from "../server/organs.ts";
import { SheafRoomNotFoundError, subsiteOf } from "./sheaf-scope.ts";

export type TimewireRoom = {
	id: number;
	title: string;
	home: number | null;
	topRoomId: number;
	depth: number;
	isOrganRoom: boolean;
};

export type TimewireThread = {
	id: number;
	title: string;
	home: number | null;
	topRoomId: number | null;
	isRoom: boolean;
	isOrgan: boolean;
	organRole?: string;
	deleted?: boolean;
	firstDay: number;
	lastDay: number;
	total: number;
	maxDaily: number;
	counts: number[];
};

export type TimewireDaily = {
	user: number[];
	assistant: number[];
	third: number[];
	event: number[];
	total: number[];
	activeThreads: number[];
	newThreads: number[];
	runsAgent: number[];
	runsShell: number[];
	runsOther: number[];
};

export type TimewireLink = {
	from: number | string;
	fromKind: "thread" | "mcp";
	to: number;
	day: number;
	count: number;
};

export type TimewireMoment = {
	id: "first_wire" | "peak_shield" | "peak_crosstalk" | "peak_user" | "peak_active";
	day: number;
	date: string;
	label: string;
	value: number;
};

export type TimewireData = {
	root: number;
	tz: string;
	generatedAt: number;
	lastEntryId: number;
	scope: { roomId: number | null; title: string };
	days: string[];
	maxThreadDaily: number;
	rooms: TimewireRoom[];
	threads: TimewireThread[];
	daily: TimewireDaily;
	links: TimewireLink[];
	moments: TimewireMoment[];
};

type ItemLike = { id: number; title?: string; home?: number | null };

type DayBucket = {
	t: Record<string, number>;
	u: Record<string, number>;
	k: [number, number, number, number, number]; // [log.user, pi.user, pi.assistant, log.third, log.event]
	l: Record<string, number>; // "t:<from>-><to>" | "c:<client>-><to>"
};

type RollupState = {
	v: 1;
	tz: string;
	minId: number;
	lastEntryId: number;
	days: Record<string, DayBucket>;
	firstDay: Record<string, string>;
	lastDay: Record<string, string>;
};

const STORE = "explorer.timewire";
const VERSION = 1;
const MIN_VALID_MS = 946_684_800_000; // 2000-01-01T00:00:00Z — ignores corrupt/epoch-0 timestamps
const KIND_INDEX: Record<string, number> = {
	"log.user": 0,
	"pi.user": 1,
	"pi.assistant": 2,
	"log.third": 3,
	"log.event": 4,
};
const ART_BY_RE = /^(?:artifact|room)\s+(\d+)/;
const MCP_BY_RE = /^MCP app\s+([^\s/]+)/i;
const MAIL_HEADER_RE = /third person: from (?:(?:artifact|room) (\d+)|(log \(main chat\))|MCP app ([^\s/,\]]+))/g;

type CachedRun = { day: string; threadId: number | null; kindIdx: 0 | 1 | 2 };
type RunsCacheEntry = { count: number; maxAt: number; maxStarted: number; rows: CachedRun[] };

const memCache = new Map<string, RollupState>();
const runsCache = new Map<string, RunsCacheEntry>();
const fmtCache = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (tz: string): Intl.DateTimeFormat => {
	let fmt = fmtCache.get(tz);
	if (!fmt) {
		fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
		fmtCache.set(tz, fmt);
	}
	return fmt;
};

const dayKeyOf = (ms: number, tz: string): string => formatterFor(tz).format(ms);

const nextCalendarDay = (ymd: string): string => {
	const [y, m, d] = ymd.split("-").map(Number);
	const dt = new Date(Date.UTC(y, m - 1, d + 1));
	return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
};

const enumerateDays = (first: string, last: string): string[] => {
	if (first > last) return [];
	const out: string[] = [];
	let cur = first;
	// Hard ceiling (~100 years) guards against corrupt future/past timestamps in malformed records.
	for (let i = 0; i < 36_600 && cur <= last; i++) {
		out.push(cur);
		if (cur === last) break;
		cur = nextCalendarDay(cur);
	}
	return out;
};

const emptyBucket = (): DayBucket => ({ t: {}, u: {}, k: [0, 0, 0, 0, 0], l: {} });

const isValidState = (v: unknown, tz: string): v is RollupState => {
	if (!v || typeof v !== "object") return false;
	const s = v as Partial<RollupState>;
	return (
		s.v === VERSION &&
		s.tz === tz &&
		typeof s.minId === "number" &&
		typeof s.lastEntryId === "number" &&
		!!s.days &&
		typeof s.days === "object" &&
		!!s.firstDay &&
		typeof s.firstDay === "object" &&
		!!s.lastDay &&
		typeof s.lastDay === "object"
	);
};

const loadPersisted = (db: DatabaseSync, tz: string): RollupState | null => {
	try {
		const row = db
			.prepare("SELECT value FROM log_state WHERE store = ? AND key = ?")
			.get(STORE, `v${VERSION}:${tz}`) as { value?: string } | undefined;
		if (!row?.value) return null;
		const parsed: unknown = JSON.parse(row.value);
		return isValidState(parsed, tz) ? parsed : null;
	} catch {
		return null;
	}
};

const savePersisted = (dbPath: string, state: RollupState, now: number): void => {
	let wdb: DatabaseSync | undefined;
	try {
		wdb = new DatabaseSync(dbPath, { timeout: 5000 });
		wdb.exec(
			`CREATE TABLE IF NOT EXISTS log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (store, key))`,
		);
		wdb
			.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)")
			.run(STORE, `v${VERSION}:${state.tz}`, JSON.stringify(state), now);
	} catch {
		// Read-only DB or lock contention: keep in-memory cache and continue cleanly.
	} finally {
		wdb?.close();
	}
};

const addLink = (bucket: DayBucket, key: string): void => {
	bucket.l[key] = (bucket.l[key] ?? 0) + 1;
};

type EntryRow = {
	id: number;
	conversation_id: number;
	kind: string;
	at: number | null;
	from_id: number | null;
	by_str: string | null;
	mail_txt: string | null;
};

const mergeEntries = (state: RollupState, rows: EntryRow[], root: number, tz: string): void => {
	for (const r of rows) {
		if (typeof r.at !== "number" || !Number.isFinite(r.at) || r.at < MIN_VALID_MS) continue;
		const kindIdx = KIND_INDEX[r.kind];
		if (kindIdx === undefined) continue;
		const d = dayKeyOf(r.at, tz);
		const bucket = (state.days[d] ??= emptyBucket());
		const cid = String(r.conversation_id);
		bucket.t[cid] = (bucket.t[cid] ?? 0) + 1;
		bucket.k[kindIdx] += 1;
		if (kindIdx === 0) bucket.u[cid] = (bucket.u[cid] ?? 0) + 1;

		const prevFirst = state.firstDay[cid];
		if (!prevFirst || d < prevFirst) state.firstDay[cid] = d;
		const prevLast = state.lastDay[cid];
		if (!prevLast || d > prevLast) state.lastDay[cid] = d;

		if (kindIdx === 3) {
			if (typeof r.from_id === "number" && Number.isInteger(r.from_id) && r.from_id > 0) {
				if (r.from_id !== r.conversation_id) addLink(bucket, `t:${r.from_id}->${r.conversation_id}`);
				continue;
			}
			const by = typeof r.by_str === "string" ? r.by_str : "";
			if (!by) continue;
			const mArt = ART_BY_RE.exec(by);
			if (mArt) {
				const from = Number(mArt[1]);
				if (from > 0 && from !== r.conversation_id) addLink(bucket, `t:${from}->${r.conversation_id}`);
				continue;
			}
			if (by.startsWith("log (main chat)")) {
				if (root !== r.conversation_id) addLink(bucket, `t:${root}->${r.conversation_id}`);
				continue;
			}
			const mMcp = MCP_BY_RE.exec(by);
			if (mMcp) {
				addLink(bucket, `c:${mMcp[1]}->${r.conversation_id}`);
				continue;
			}
			if (by === "mail" && typeof r.mail_txt === "string") {
				MAIL_HEADER_RE.lastIndex = 0;
				let m: RegExpExecArray | null;
				while ((m = MAIL_HEADER_RE.exec(r.mail_txt)) !== null) {
					if (m[1]) {
						const from = Number(m[1]);
						if (from > 0 && from !== r.conversation_id) addLink(bucket, `t:${from}->${r.conversation_id}`);
					} else if (m[2]) {
						if (root !== r.conversation_id) addLink(bucket, `t:${root}->${r.conversation_id}`);
					} else if (m[3]) {
						addLink(bucket, `c:${m[3]}->${r.conversation_id}`);
					}
				}
			}
		}
	}
};

const fetchEntryRange = (db: DatabaseSync, afterId: number, upToId: number): EntryRow[] =>
	db
		.prepare(
			`SELECT id, conversation_id,
				json_extract(record, '$.kind') AS kind,
				coalesce(
					json_extract(record, '$.data.at'),
					json_extract(record, '$.at'),
					json_extract(record, '$.model[0].timestamp')
				) AS at,
				json_extract(record, '$.data.from') AS from_id,
				json_extract(record, '$.data.by') AS by_str,
				CASE
					WHEN json_extract(record, '$.kind') = 'log.third' AND json_extract(record, '$.data.by') = 'mail'
					THEN json_extract(record, '$.data.text')
					ELSE NULL
				END AS mail_txt
			FROM entries
			WHERE id > ? AND id <= ?
				AND json_extract(record, '$.kind') IN ('log.user','pi.user','pi.assistant','log.third','log.event')`,
		)
		.all(afterId, upToId) as EntryRow[];

type RunRow = { started: number; thread: string | null; kind: string | null };

const fetchRunsCached = (db: DatabaseSync, cacheKey: string, tz: string): CachedRun[] => {
	try {
		const sig = db
			.prepare("SELECT count(*) AS n, coalesce(max(at), 0) AS ma, coalesce(max(started), 0) AS ms FROM runs WHERE started IS NOT NULL")
			.get() as { n: number; ma: number; ms: number } | undefined;
		const count = sig?.n ?? 0;
		const maxAt = sig?.ma ?? 0;
		const maxStarted = sig?.ms ?? 0;
		const hit = runsCache.get(cacheKey);
		if (hit && hit.count === count && hit.maxAt === maxAt && hit.maxStarted === maxStarted) return hit.rows;
		const raw = db
			.prepare(
				`SELECT started, thread, coalesce(json_extract(record, '$.kind'), kind) AS kind
				FROM runs WHERE started IS NOT NULL`,
			)
			.all() as RunRow[];
		const rows: CachedRun[] = [];
		for (const r of raw) {
			if (typeof r.started !== "number" || !Number.isFinite(r.started) || r.started < MIN_VALID_MS) continue;
			const tid = r.thread != null ? Number(r.thread) : NaN;
			const kindIdx: 0 | 1 | 2 = r.kind === "agent" ? 0 : r.kind === "shell" ? 1 : 2;
			rows.push({ day: dayKeyOf(r.started, tz), threadId: Number.isInteger(tid) ? tid : null, kindIdx });
		}
		runsCache.set(cacheKey, { count, maxAt, maxStarted, rows });
		return rows;
	} catch {
		return [];
	}
};

const buildRoomTree = (
	rawRooms: readonly ItemLike[],
	root: number,
	organRoomId: number | undefined,
): { rooms: TimewireRoom[]; roomMap: Map<number, TimewireRoom> } => {
	const rawHome = new Map<number, number | null>();
	const titles = new Map<number, string>();
	rawHome.set(root, null);
	titles.set(root, "Main");
	for (const r of rawRooms) {
		if (r.id === root) {
			if (r.title) titles.set(root, r.title);
			continue;
		}
		rawHome.set(r.id, r.home ?? root);
		titles.set(r.id, r.title ?? `#${r.id}`);
	}

	const normHome = new Map<number, number | null>();
	for (const [id, h] of rawHome) {
		if (id === root) normHome.set(id, null);
		else normHome.set(id, h !== null && rawHome.has(h) && h !== id ? h : root);
	}

	const rooms: TimewireRoom[] = [];
	const roomMap = new Map<number, TimewireRoom>();
	for (const id of rawHome.keys()) {
		let cur: number | null = id;
		let topRoomId = id;
		let depth = 0;
		const seen = new Set<number>();
		while (cur !== null && cur !== root && !seen.has(cur)) {
			seen.add(cur);
			topRoomId = cur;
			depth += 1;
			cur = normHome.get(cur) ?? root;
		}
		if (id === root) {
			topRoomId = root;
			depth = 0;
		}
		const room: TimewireRoom = {
			id,
			title: titles.get(id) ?? `#${id}`,
			home: normHome.get(id) ?? null,
			topRoomId,
			depth,
			isOrganRoom: organRoomId !== undefined && id === organRoomId,
		};
		rooms.push(room);
		roomMap.set(id, room);
	}
	rooms.sort((a, b) => a.depth - b.depth || a.id - b.id);
	return { rooms, roomMap };
};

export const clearTimewireCache = (): void => {
	memCache.clear();
	runsCache.clear();
};

export const timewire = ({
	dbPath,
	home,
	rooms: rawRooms = [],
	items: rawItems = [],
	root = 1,
	room,
	tz = TZ,
	organs: organsArg,
	now = Date.now(),
	persist = true,
}: {
	dbPath: string;
	home?: string;
	rooms?: readonly ItemLike[];
	items?: readonly ItemLike[];
	root?: number;
	room?: number;
	tz?: string;
	organs?: Record<string, number>;
	now?: number;
	persist?: boolean;
}): TimewireData => {
	const organs = organsArg ?? (home ? readOrgans(home) : {});
	const organRoleById = new Map<number, string>();
	for (const [role, id] of Object.entries(organs)) {
		if (Number.isInteger(id) && id > 0) organRoleById.set(id, role);
	}

	const { rooms: allRooms, roomMap } = buildRoomTree(rawRooms, root, organs.room);
	const itemMap = new Map<number, { id: number; title: string; home: number }>();
	for (const it of rawItems) {
		if (roomMap.has(it.id)) continue;
		const h = it.home != null && roomMap.has(it.home) ? it.home : root;
		itemMap.set(it.id, { id: it.id, title: it.title ?? `#${it.id}`, home: h });
	}

	let subsite: Set<number> | null = null;
	let scopeTitle = roomMap.get(root)?.title ?? "Main";
	if (room !== undefined) {
		const seeds = [
			...allRooms.map((r) => ({ id: r.id, title: r.title, home: r.home, room: true })),
			...[...itemMap.values()].map((a) => ({ id: a.id, title: a.title, home: a.home, room: false })),
		];
		subsite = subsiteOf(seeds, room);
		if (!subsite) throw new SheafRoomNotFoundError(room);
		scopeTitle = roomMap.get(room)?.title ?? `#${room}`;
	}

	const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
	let state: RollupState;
	let runs: CachedRun[];
	try {
		const bounds = db.prepare("SELECT min(id) AS minId, max(id) AS maxId FROM entries").get() as
			| { minId: number | null; maxId: number | null }
			| undefined;
		const minId = bounds?.minId ?? 0;
		const maxId = bounds?.maxId ?? 0;
		const cacheKey = `${dbPath}\0${tz}`;
		let cached = memCache.get(cacheKey) ?? (persist ? loadPersisted(db, tz) : null);

		if (maxId === 0) {
			state = { v: VERSION, tz, minId: 0, lastEntryId: 0, days: {}, firstDay: {}, lastDay: {} };
			memCache.set(cacheKey, state);
		} else if (cached && cached.minId === minId && cached.lastEntryId <= maxId) {
			if (cached.lastEntryId < maxId) {
				const delta = fetchEntryRange(db, cached.lastEntryId, maxId);
				mergeEntries(cached, delta, root, tz);
				cached.lastEntryId = maxId;
				if (persist) savePersisted(dbPath, cached, now);
			}
			state = cached;
			memCache.set(cacheKey, state);
		} else {
			state = { v: VERSION, tz, minId, lastEntryId: maxId, days: {}, firstDay: {}, lastDay: {} };
			const rows = fetchEntryRange(db, 0, maxId);
			mergeEntries(state, rows, root, tz);
			memCache.set(cacheKey, state);
			if (persist) savePersisted(dbPath, state, now);
		}
		runs = fetchRunsCached(db, cacheKey, tz);
	} finally {
		db.close();
	}

	const scopedRooms = subsite ? allRooms.filter((r) => subsite!.has(r.id)) : allRooms;

	// Bucket runs by day (and by subsite when room-scoped).
	const runsByDay = new Map<string, [number, number, number]>();
	for (const r of runs) {
		if (subsite && (r.threadId === null || !subsite.has(r.threadId))) continue;
		const slot = runsByDay.get(r.day) ?? [0, 0, 0];
		slot[r.kindIdx] += 1;
		runsByDay.set(r.day, slot);
	}

	// Determine dense calendar day axis.
	const entryDayKeys = Object.keys(state.days);
	const runDayKeys = [...runsByDay.keys()];
	let firstCalDay: string | null = null;
	let lastCalDay: string | null = null;
	for (const d of entryDayKeys) {
		if (!firstCalDay || d < firstCalDay) firstCalDay = d;
		if (!lastCalDay || d > lastCalDay) lastCalDay = d;
	}
	for (const d of runDayKeys) {
		if (!firstCalDay || d < firstCalDay) firstCalDay = d;
		if (!lastCalDay || d > lastCalDay) lastCalDay = d;
	}
	const today = dayKeyOf(now, tz);
	if (firstCalDay && (!lastCalDay || today > lastCalDay)) lastCalDay = today;
	const days = firstCalDay && lastCalDay ? enumerateDays(firstCalDay, lastCalDay) : [];
	const dayIndex = new Map<string, number>();
	for (let i = 0; i < days.length; i++) dayIndex.set(days[i], i);

	// Assemble threads.
	const threadTotals = new Map<number, number>();
	const threadFirstIdx = new Map<number, number>();
	const threadLastIdx = new Map<number, number>();

	for (let dIdx = 0; dIdx < days.length; dIdx++) {
		const bucket = state.days[days[dIdx]];
		if (!bucket) continue;
		for (const [cidStr, count] of Object.entries(bucket.t)) {
			if (count <= 0) continue;
			const cid = Number(cidStr);
			if (!Number.isInteger(cid)) continue;
			if (subsite && !subsite.has(cid)) continue;
			threadTotals.set(cid, (threadTotals.get(cid) ?? 0) + count);
			if (!threadFirstIdx.has(cid)) threadFirstIdx.set(cid, dIdx);
			threadLastIdx.set(cid, dIdx);
		}
	}

	let maxThreadDaily = 0;
	const threads: TimewireThread[] = [];
	for (const [cid, total] of threadTotals) {
		const first = threadFirstIdx.get(cid)!;
		const last = threadLastIdx.get(cid)!;
		const counts = new Array<number>(last - first + 1).fill(0);
		let maxDaily = 0;
		const cidStr = String(cid);
		for (let i = first; i <= last; i++) {
			const c = state.days[days[i]]?.t[cidStr] ?? 0;
			counts[i - first] = c;
			if (c > maxDaily) maxDaily = c;
		}
		if (maxDaily > maxThreadDaily) maxThreadDaily = maxDaily;

		const rMeta = roomMap.get(cid);
		const iMeta = itemMap.get(cid);
		const isRoom = !!rMeta;
		const deleted = cid !== root && !rMeta && !iMeta;
		const homeId = cid === root ? null : rMeta ? rMeta.home : iMeta ? iMeta.home : null;
		const topRoomId =
			cid === root
				? root
				: rMeta
					? rMeta.topRoomId
					: iMeta
						? (roomMap.get(iMeta.home)?.topRoomId ?? null)
						: null;
		const organRole = organRoleById.get(cid);
		const thread: TimewireThread = {
			id: cid,
			title: rMeta?.title ?? iMeta?.title ?? (cid === root ? "Main" : `#${cid}`),
			home: homeId,
			topRoomId: topRoomId === root && cid !== root ? null : topRoomId,
			isRoom,
			isOrgan: organRole !== undefined || (homeId !== null && organs.room !== undefined && homeId === organs.room),
			...(organRole ? { organRole } : {}),
			...(deleted ? { deleted: true } : {}),
			firstDay: first,
			lastDay: last,
			total,
			maxDaily,
			counts,
		};
		threads.push(thread);
	}
	threads.sort((a, b) => (a.id === root ? -1 : b.id === root ? 1 : b.total - a.total || a.id - b.id));

	// Assemble daily series and links.
	const n = days.length;
	const daily: TimewireDaily = {
		user: new Array<number>(n).fill(0),
		assistant: new Array<number>(n).fill(0),
		third: new Array<number>(n).fill(0),
		event: new Array<number>(n).fill(0),
		total: new Array<number>(n).fill(0),
		activeThreads: new Array<number>(n).fill(0),
		newThreads: new Array<number>(n).fill(0),
		runsAgent: new Array<number>(n).fill(0),
		runsShell: new Array<number>(n).fill(0),
		runsOther: new Array<number>(n).fill(0),
	};

	for (const th of threads) {
		daily.newThreads[th.firstDay] += 1;
	}

	const links: TimewireLink[] = [];
	const crosstalkByDay = new Array<number>(n).fill(0);

	for (let i = 0; i < n; i++) {
		const d = days[i];
		const bucket = state.days[d];
		if (bucket) {
			if (!subsite) {
				daily.user[i] = bucket.k[0];
				daily.assistant[i] = bucket.k[2];
				daily.third[i] = bucket.k[3];
				daily.event[i] = bucket.k[4];
				daily.total[i] = bucket.k[0] + bucket.k[1] + bucket.k[2] + bucket.k[3] + bucket.k[4];
				let active = 0;
				for (const c of Object.values(bucket.t)) if (c > 0) active += 1;
				daily.activeThreads[i] = active;
			} else {
				let active = 0;
				let tot = 0;
				let usr = 0;
				for (const [cidStr, c] of Object.entries(bucket.t)) {
					if (c <= 0) continue;
					const cid = Number(cidStr);
					if (!subsite.has(cid)) continue;
					active += 1;
					tot += c;
					usr += bucket.u[cidStr] ?? 0;
				}
				daily.activeThreads[i] = active;
				daily.total[i] = tot;
				daily.user[i] = usr;
			}

			for (const [lk, count] of Object.entries(bucket.l)) {
				if (count <= 0) continue;
				const arrow = lk.indexOf("->");
				if (arrow < 3) continue;
				const prefix = lk.slice(0, 2);
				const rawFrom = lk.slice(2, arrow);
				const to = Number(lk.slice(arrow + 2));
				if (!Number.isInteger(to)) continue;
				if (subsite && !subsite.has(to)) continue;
				if (prefix === "t:") {
					const from = Number(rawFrom);
					if (!Number.isInteger(from) || from === to) continue;
					if (subsite && !subsite.has(from)) continue;
					links.push({ from, fromKind: "thread", to, day: i, count });
					crosstalkByDay[i] += count;
				} else if (prefix === "c:") {
					links.push({ from: rawFrom, fromKind: "mcp", to, day: i, count });
					crosstalkByDay[i] += count;
				}
			}
		}

		const rSlot = runsByDay.get(d);
		if (rSlot) {
			daily.runsAgent[i] = rSlot[0];
			daily.runsShell[i] = rSlot[1];
			daily.runsOther[i] = rSlot[2];
		}
	}

	links.sort((a, b) => a.day - b.day || b.count - a.count);

	// Derive live peak moments (zero hardcoded dates).
	const moments: TimewireMoment[] = [];
	const pushPeak = (id: TimewireMoment["id"], label: string, arr: readonly number[]): void => {
		let bestIdx = -1;
		let bestVal = 0;
		for (let i = 0; i < arr.length; i++) {
			if (arr[i] > bestVal) {
				bestVal = arr[i];
				bestIdx = i;
			}
		}
		if (bestIdx >= 0 && bestVal > 0) {
			moments.push({ id, day: bestIdx, date: days[bestIdx], label, value: bestVal });
		}
	};

	let firstWireDay = -1;
	let firstWireCount = 0;
	for (const th of threads) {
		if (th.id === root) continue;
		if (firstWireDay === -1 || th.firstDay < firstWireDay) {
			firstWireDay = th.firstDay;
			firstWireCount = 1;
		} else if (th.firstDay === firstWireDay) {
			firstWireCount += 1;
		}
	}
	if (firstWireDay >= 0) {
		moments.push({
			id: "first_wire",
			day: firstWireDay,
			date: days[firstWireDay],
			label: "First wire joins",
			value: firstWireCount,
		});
	}
	pushPeak("peak_shield", "Thickest shield", daily.runsAgent);
	pushPeak("peak_crosstalk", "Most cross-talk", crosstalkByDay);
	pushPeak("peak_user", "Most messages", daily.user);
	pushPeak("peak_active", "Most active threads", daily.activeThreads);
	moments.sort((a, b) => a.day - b.day);

	return {
		root,
		tz,
		generatedAt: now,
		lastEntryId: state.lastEntryId,
		scope: { roomId: room ?? null, title: scopeTitle },
		days,
		maxThreadDaily,
		rooms: scopedRooms,
		threads,
		daily,
		links,
		moments,
	};
};
