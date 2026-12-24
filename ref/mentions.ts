// GET /api/mentions?path=... matches a file and its text twin by basename.
// Keep the linear SQLite scan off the HTTP event loop, with one reader at a time.
import { execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

type Hit = { thread: number; count: number; lastId: number };
const run = promisify(execFile);

if (import.meta.main) {
	const db = new DatabaseSync(process.argv[2], { readOnly: true });
	try {
		const rows = db.prepare("SELECT conversation_id AS thread, count(*) AS count, max(id) AS lastId FROM entries WHERE instr(record, ?) > 0 GROUP BY conversation_id ORDER BY count DESC").all(process.argv[3]);
		process.stdout.write(JSON.stringify(rows));
	} finally {
		db.close();
	}
}

async function scan(dbPath: string, name: string): Promise<Hit[]> {
	const { stdout } = await run(process.execPath, [fileURLToPath(import.meta.url), dbPath, name], { timeout: 20_000, maxBuffer: 4 << 20 });
	return JSON.parse(stdout);
}

export function makeMentions({ dbPath, title }: { dbPath: string; title: (id: number) => string | undefined }, search = scan) {
	const cache = new Map<string, { at: number; rows: Hit[] }>();
	const pending = new Map<string, Promise<Hit[]>>();
	let tail = Promise.resolve();
	function lookup(name: string) {
		const hit = cache.get(name);
		if (hit && Date.now() - hit.at < 60_000) return hit.rows;
		const prior = pending.get(name);
		if (prior) return prior;
		if (pending.size >= 4) return;
		const result = tail.then(() => search(dbPath, name));
		pending.set(name, result);
		tail = result.then((rows) => {
			cache.set(name, { at: Date.now(), rows });
			if (cache.size > 200) cache.delete(cache.keys().next().value!);
		}, () => {}).finally(() => pending.delete(name));
		return result;
	}
	return async (req: IncomingMessage, res: ServerResponse, url: URL, { json }: { json: (req: IncomingMessage, res: ServerResponse, v: unknown) => void }) => {
		if (url.pathname !== "/api/mentions" || req.method !== "GET") return false;
		const path = url.searchParams.get("path");
		if (!path || path.includes("\0")) return res.writeHead(400).end("path"), true;
		const name = path.split("/").pop()!.replace(/\.[^.]+$/, "");
		const rows = name.length < 4 ? [] : await Promise.resolve(lookup(name)).catch(() => undefined);
		if (res.destroyed) return true;
		if (!rows) return res.writeHead(503, { "retry-after": "2" }).end(), true;
		// Resolve current titles on every read. Inner task conversations have no public title.
		json(req, res, rows.map((r) => ({ ...r, thread: Number(r.thread), title: title(Number(r.thread)) })).filter((r) => r.title));
		return true;
	};
}
