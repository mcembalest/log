// GET /api/mentions?path=<path>: which threads mention a file, for the nav shell (Library addendum), so a
// Library item opens beside the thread that talks about it most. Read-only, straight from log.sqlite: a thread mentions
// an item when one of its entries' records contains the item's file name without its extension (so x.pdf and its text
// twin x.txt both count). Answers [{thread, title, count, lastId}], most mentions first; titles from artifacts.ts.
// One scan of entries per path, kept a minute.
import { DatabaseSync } from "node:sqlite";

export function makeMentions({ dbPath, title }: { dbPath: string; title: (id: number) => string | undefined }) {
	let db: DatabaseSync | undefined;
	const cache = new Map<string, { at: number; rows: { thread: number; title: string | undefined; count: number; lastId: number }[] }>();
	const mentions = (path: string) => {
		const name = String(path).split("/").pop()!.replace(/\.[^.]+$/, "");
		if (name.length < 4) return [];
		const hit = cache.get(name);
		if (hit && Date.now() - hit.at < 60_000) return hit.rows;
		db ??= new DatabaseSync(dbPath, { readOnly: true });
		const rows = (db
			.prepare("SELECT conversation_id AS thread, count(*) AS count, max(id) AS lastId FROM entries WHERE instr(record, ?) > 0 GROUP BY conversation_id ORDER BY count DESC")
			.all(name) as { thread: number; count: number; lastId: number }[])
			.map((r) => ({ thread: Number(r.thread), title: title(Number(r.thread)), count: Number(r.count), lastId: Number(r.lastId) }))
			// Only threads the user can open (an artifact, a room, the main chat), not a task's inner conversations.
			.filter((r) => r.title);
		cache.set(name, { at: Date.now(), rows });
		const firstKey = cache.size > 200 ? cache.keys().next().value : undefined;
		if (firstKey !== undefined) cache.delete(firstKey);
		return rows;
	};
	return async (req: any, res: any, url: URL, { json }: { json: (req: any, res: any, v: unknown) => void }) => {
		if (url.pathname !== "/api/mentions" || req.method !== "GET") return false;
		const path = url.searchParams.get("path");
		if (!path) return res.writeHead(400).end("path"), true;
		return json(req, res, mentions(path)), true;
	};
}
