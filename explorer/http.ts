// The explorer's routes: GET /api/explorer (the week's movements), /api/explorer/node (one thread's sheet),
// /api/explorer/atlas (everything, by thread) and /api/services (the background services, server/services.ts).
// /api/explorer and /api/explorer/atlas use an in-memory stale-while-revalidate cache so repeat opens answer in <2 ms
// while refreshing asynchronously behind the scenes (?fresh=1 bypasses).
import { explorer, explorerNode } from "./api.ts";
import { atlas } from "./atlas.ts";
import { sheaf, SheafRoomNotFoundError } from "./sheaf.ts";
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
const STALE_MAX = 5 * 60_000;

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
	const value = await compute();
	cache.set(key, { at: Date.now(), value });
	if (cache.size > 32) {
		const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
		if (oldest) cache.delete(oldest[0]);
	}
	return { value, state: "miss", ms: performance.now() - t0 };
};

const bad = (res: any, why: string) => (res.writeHead(400, { "content-type": "text/plain" }).end(why), true);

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
		const rawSince = Number(url.searchParams.get("since") ?? NaN);
		// Bucket since to 60s so slightly varying client timestamps share the SWR entry.
		const key = Number.isFinite(rawSince) ? `exp:${Math.round(rawSince / 60_000)}` : "exp:day";
		const { value, state, ms } = await swr(key, 15_000, fresh, () =>
			explorer({ dbPath: c.dbPath, rooms: c.rooms(), items: c.items(), since: rawSince, decisions: c.decisions() }),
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
	if (p === "/api/explorer/atlas") {
		const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") ?? 7) || 7));
		const { value, state, ms } = await swr(`atlas:${days}`, 20_000, fresh, async () =>
			atlas({ dbPath: c.dbPath, rooms: c.rooms(), items: c.items(), todos: await c.allTodos().catch(() => []), days, root: c.root }),
		);
		res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
		return c.json(req, res, value), true;
	}
	if (p === "/api/explorer/sheaf") {
		const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") ?? 7) || 7));
		const rawRoom = url.searchParams.get("room");
		let room: number | undefined;
		if (rawRoom !== null && rawRoom !== "") {
			const parsed = Number(rawRoom);
			if (!Number.isInteger(parsed) || parsed <= 0) return bad(res, "room: a positive room id");
			room = parsed;
		}
		const rawSince = url.searchParams.get("since");
		const rawUntil = url.searchParams.get("until");
		let since: number | undefined;
		let until: number | undefined;
		if ((rawSince !== null && rawSince !== "") || (rawUntil !== null && rawUntil !== "")) {
			const s = Number(rawSince ?? NaN);
			const u = Number(rawUntil ?? NaN);
			if (!Number.isFinite(s) || !Number.isFinite(u) || s <= 0 || u <= s) {
				return bad(res, "since/until: valid epoch ms with since < until");
			}
			since = Math.round(s);
			until = Math.round(u);
		}
		const rangeKey =
			since !== undefined && until !== undefined
				? `w${Math.round(since / 15_000)}-${Math.round(until / 15_000)}`
				: `d${days}`;
		const key = room !== undefined ? `sheaf:${rangeKey}:r${room}` : `sheaf:${rangeKey}`;
		try {
			const { value, state, ms } = await swr(key, 15_000, fresh, async () =>
				sheaf({
					dbPath: c.dbPath,
					home: c.home,
					rooms: c.rooms(),
					items: c.items(),
					todos: await c.allTodos().catch(() => []),
					days,
					root: c.root,
					room,
					...(since !== undefined && until !== undefined ? { since, until } : {}),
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
