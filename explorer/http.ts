// The explorer's routes: GET /api/explorer (the week's movements), /api/explorer/node (one thread's sheet),
// /api/explorer/threads (everything, by thread) and /api/services (the background services, server/services.ts).
// /api/explorer and /api/explorer/threads use an in-memory stale-while-revalidate cache so repeat opens answer in <2 ms
// while refreshing asynchronously behind the scenes (?fresh=1 bypasses).
import { explorer, explorerNode } from "./api.ts";
import { explorerThreads } from "./threads.ts";
import { sheaf, SheafRoomNotFoundError, subsiteOf } from "./sheaf.ts";
import { timewire } from "./timewire.ts";
import { toposEntities } from "./topos-entities.ts";
import { MAX_MINUTES_MS, weave, weaveMinutes, weavePreview } from "./weave.ts";
import { parseTimeWindow, queryTimeWindow, TimeWindowError } from "./time-window.ts";
import { services } from "../server/services.ts";
import { uiStudio } from "../server/ui-studio.ts";
export { hear } from "../server/services.ts";

type Ctx = {
	dbPath: string;
	home: string;
	rooms: () => any[];
	items: () => any[];
	decisions: () => string;
	openTodos: (id: number) => Promise<any[]>;
	allTodos: () => Promise<any[]>;
	root: number;
	json: (req: any, res: any, v: unknown) => unknown;
};

type CacheEntry = { at: number; value: unknown; refreshing?: Promise<void> };
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();
const STALE_MAX = 5 * 60_000;
const CACHE_LIMIT = 48;

const swr = async <T>(key: string, ttlMs: number, fresh: boolean, compute: () => Promise<T> | T): Promise<{ value: T; state: "hit" | "stale" | "miss"; ms: number }> => {
	const t0 = performance.now();
	const hit = !fresh ? cache.get(key) : undefined;
	const age = hit ? Date.now() - hit.at : Infinity;
	if (hit && age < ttlMs) return { value: hit.value as T, state: "hit", ms: performance.now() - t0 };
	if (hit && age < STALE_MAX) {
		if (!hit.refreshing) {
			hit.refreshing = Promise.resolve()
				.then(compute)
				.then((value) => {
					cache.set(key, { at: Date.now(), value });
				})
				.catch(() => {})
				.finally(() => {
					if (hit) hit.refreshing = undefined;
				});
		}
		return { value: hit.value as T, state: "stale", ms: performance.now() - t0 };
	}
	// Coalesce concurrent cache misses sharing the same quantized key so rapid scrubbing/zooming runs one SQLite scan.
	const existing = !fresh ? inflight.get(key) : undefined;
	if (existing) {
		const value = (await existing) as T;
		return { value, state: "hit", ms: performance.now() - t0 };
	}
	const run = Promise.resolve().then(compute);
	if (!fresh) inflight.set(key, run);
	let value: T;
	try {
		value = await run;
	} finally {
		if (inflight.get(key) === run) inflight.delete(key);
	}
	cache.set(key, { at: Date.now(), value });
	if (cache.size > CACHE_LIMIT) {
		const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
		if (oldest) cache.delete(oldest[0]);
	}
	return { value, state: "miss", ms: performance.now() - t0 };
};

const bad = (res: any, why: string) => (res.writeHead(400, { "content-type": "text/plain" }).end(why), true);

const parseRoom = (url: URL): { ok: true; room?: number } | { ok: false; error: string } => {
	const rawRoom = url.searchParams.get("room");
	if (rawRoom === null || rawRoom === "") return { ok: true, room: undefined };
	const parsed = Number(rawRoom);
	if (!Number.isInteger(parsed) || parsed <= 0) return { ok: false, error: "room: a positive room id" };
	return { ok: true, room: parsed };
};

export const handleExplorer = async (req: any, res: any, url: URL, c: Ctx) => {
	if (req.method === "GET" && url.pathname === "/api/services") return c.json(req, res, await services(c.home)), true;
	if (req.method === "GET" && url.pathname === "/api/ui/studio") {
		const rawThread = Number(url.searchParams.get("thread") ?? NaN);
		const thread = Number.isInteger(rawThread) && rawThread > 0 ? rawThread : undefined;
		return c.json(req, res, uiStudio({ dbPath: c.dbPath, home: c.home, rooms: c.rooms(), items: c.items(), todos: await c.allTodos().catch(() => []), root: c.root, thread })), true;
	}
	if (req.method !== "GET" || !url.pathname.startsWith("/api/explorer")) return false;
	const p = url.pathname;
	const fresh = url.searchParams.get("fresh") === "1";
	if (p === "/api/explorer") {
		let win;
		try {
			win = parseTimeWindow(url.searchParams, { defaultDays: 1, allowOpenUntil: true });
		} catch (e: unknown) {
			if (e instanceof TimeWindowError) return bad(res, e.message);
			throw e;
		}
		const key = `exp:${win.cacheKey}`;
		const { value, state, ms } = await swr(key, 15_000, fresh, () =>
			explorer({
				dbPath: c.dbPath,
				rooms: c.rooms(),
				items: c.items(),
				since: win.since,
				...(win.explicit ? { until: win.until } : {}),
				decisions: c.decisions(),
			}),
		);
		res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
		return c.json(req, res, value), true;
	}
	if (p === "/api/explorer/node") {
		const id = Number(url.searchParams.get("id"));
		if (!Number.isInteger(id)) return bad(res, "id: a thread id");
		const openTodos = (await c.openTodos(id).catch(() => [])) as any[];
		return c.json(req, res, explorerNode({ dbPath: c.dbPath, id, todos: openTodos as any })), true;
	}
	if (p === "/api/explorer/window") {
		const roomParsed = parseRoom(url);
		if (!roomParsed.ok) return bad(res, roomParsed.error);
		let win;
		try {
			win = parseTimeWindow(url.searchParams, { defaultDays: 7 });
		} catch (e: unknown) {
			if (e instanceof TimeWindowError) return bad(res, e.message);
			throw e;
		}
		const room = roomParsed.room;
		let threads: Set<number> | undefined;
		if (room !== undefined) {
			const seeds = [
				{ id: c.root, title: "Main", home: null as number | null, room: true },
				...c.rooms().filter((r: any) => r.id !== c.root).map((r: any) => ({ id: r.id, title: r.title ?? `#${r.id}`, home: r.home ?? c.root, room: true })),
				...c.items().map((a: any) => ({ id: a.id, title: a.title ?? `#${a.id}`, home: a.home ?? c.root, room: false })),
			];
			const known = new Set(seeds.map((s) => s.id));
			for (const s of seeds) if (s.home !== null && !known.has(s.home)) s.home = c.root;
			const sub = subsiteOf(seeds, room);
			if (!sub) {
				res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "unknown_room", roomId: room }));
				return true;
			}
			threads = sub;
		}
		const key = room !== undefined ? `win:${win.cacheKey}:r${room}` : `win:${win.cacheKey}`;
		const { value, state, ms } = await swr(key, 15_000, fresh, () =>
			queryTimeWindow({
				dbPath: c.dbPath,
				days: win.days,
				buckets: win.buckets,
				...(win.explicit ? { since: win.since, until: win.until } : {}),
				...(threads ? { threads } : {}),
			}),
		);
		res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
		return c.json(req, res, value), true;
	}
	if (p === "/api/explorer/threads" || p === "/api/explorer/atlas") {
		let win;
		try {
			win = parseTimeWindow(url.searchParams, { defaultDays: 7 });
		} catch (e: unknown) {
			if (e instanceof TimeWindowError) return bad(res, e.message);
			throw e;
		}
		const { value, state, ms } = await swr(`threads:${win.cacheKey}`, 20_000, fresh, async () =>
			explorerThreads({
				dbPath: c.dbPath,
				rooms: c.rooms(),
				items: c.items(),
				todos: await c.allTodos().catch(() => []),
				days: win.days,
				root: c.root,
				...(win.explicit ? { since: win.since, until: win.until } : {}),
			}),
		);
		res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
		return c.json(req, res, value), true;
	}
	if (p === "/api/explorer/sheaf") {
		const roomParsed = parseRoom(url);
		if (!roomParsed.ok) return bad(res, roomParsed.error);
		const room = roomParsed.room;
		let win;
		try {
			win = parseTimeWindow(url.searchParams, { defaultDays: 7 });
		} catch (e: unknown) {
			if (e instanceof TimeWindowError) return bad(res, e.message);
			throw e;
		}
		const key = room !== undefined ? `sheaf:${win.cacheKey}:r${room}` : `sheaf:${win.cacheKey}`;
		try {
			const { value, state, ms } = await swr(key, 15_000, fresh, async () =>
				sheaf({
					dbPath: c.dbPath,
					home: c.home,
					rooms: c.rooms(),
					items: c.items(),
					todos: await c.allTodos().catch(() => []),
					days: win.days,
					root: c.root,
					room,
					buckets: win.buckets,
					...(win.explicit ? { since: win.since, until: win.until } : {}),
				}),
			);
			res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
			return c.json(req, res, value), true;
		} catch (e: unknown) {
			if (e instanceof SheafRoomNotFoundError) {
				res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "unknown_room", roomId: e.roomId }));
				return true;
			}
			throw e;
		}
	}
	if (p === "/api/explorer/topos") {
		const { value, state, ms } = await swr("topos", 15_000, fresh, () => toposEntities({ dbPath: c.dbPath, home: c.home, rooms: c.rooms(), items: c.items(), root: c.root }));
		res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
		return c.json(req, res, value), true;
	}
	if (p === "/api/explorer/weave") {
		const { value, state, ms } = await swr("weave", 15_000, fresh, async () =>
			weave({ dbPath: c.dbPath, home: c.home, rooms: c.rooms(), items: c.items(), todos: await c.allTodos().catch(() => []), root: c.root }),
		);
		res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
		return c.json(req, res, value), true;
	}
	if (p === "/api/explorer/weave/preview") {
		const text = await weavePreview({ dbPath: c.dbPath, id: url.searchParams.get("id") ?? "", root: c.root });
		if (text === null) return res.writeHead(404, { "content-type": "text/plain" }).end("no such message"), true;
		return c.json(req, res, { text }), true;
	}
	if (p === "/api/explorer/weave/minutes") {
		const since = Number(url.searchParams.get("since") || NaN);
		const until = Number(url.searchParams.get("until") || NaN);
		if (!Number.isSafeInteger(since) || !Number.isSafeInteger(until) || since < 0 || until <= since) return bad(res, "since, until: epoch milliseconds, since before until");
		if (until - since > MAX_MINUTES_MS) return bad(res, "since, until: at most 8 days by the minute");
		const { value, state, ms } = await swr(`weave:minutes:${since}:${until}`, 15_000, fresh, () => weaveMinutes({ dbPath: c.dbPath, since, until, root: c.root }));
		res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
		return c.json(req, res, value), true;
	}
	if (p === "/api/explorer/timetube" || p === "/api/explorer/timewire") {
		const roomParsed = parseRoom(url);
		if (!roomParsed.ok) return bad(res, roomParsed.error);
		const room = roomParsed.room;
		const key = room !== undefined ? `timetube:r${room}` : "timetube:all";
		try {
			const { value, state, ms } = await swr(key, 15_000, fresh, () =>
				timewire({
					dbPath: c.dbPath,
					home: c.home,
					rooms: c.rooms(),
					items: c.items(),
					root: c.root,
					room,
				}),
			);
			res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
			return c.json(req, res, value), true;
		} catch (e: unknown) {
			if (e instanceof SheafRoomNotFoundError) {
				res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "unknown_room", roomId: e.roomId }));
				return true;
			}
			throw e;
		}
	}
	return false;
};
