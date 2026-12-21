import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..");
const qCache = new Map();
// /api/q results, cached until views.sql / view.ts change: a past day (or a window ending before today) for an hour, anything
// touching today for 60 s; a stale hit answers at once and refreshes behind, and identical calls share one child.
const qRun = (args, home) => new Promise((ok) => execFile(process.execPath, args, { timeout: 30_000, maxBuffer: 64 << 20, env: { ...process.env, LOG_HOME: home } }, (e, out, err) =>
{
	if (e) return ok({ error: (err || e.message).trim().split("\n").at(-1) });
	try { ok(JSON.parse(out.trim().split("\n").at(-1))); } catch { ok({ error: "unreadable view output" }); }
}));
export async function qCached(args, { day, to, home }) {
	const today = new Date().toLocaleDateString("sv"), key = args.slice(1).join("\0");
	const ver = ["usage/views.sql", "usage/view.ts"].map((f) => { try { return statSync(join(dir, f)).mtimeMs; } catch { return 0; } }).join();
	const past = day ? day < today : to ? (/^\d+$/.test(to) ? Number(to) <= new Date(today + "T00:00").getTime() : to < today) : false;
	const hit = qCache.get(key), fresh = hit && hit.ver === ver && Date.now() - hit.at < (past ? 3_600_000 : 60_000);
	const load = () => (hit?.p ?? (qCache.set(key, { ...hit, p: qRun(args, home).then((v) => (v.error ? qCache.delete(key) : qCache.set(key, { v, at: Date.now(), ver }), v)) }), qCache.get(key).p));
	if (fresh) return hit.v;
	if (hit?.v && hit.ver === ver && Date.now() - hit.at < 600_000) return load(), hit.v;
	if (qCache.size > 500) qCache.clear();
	return load();
}
