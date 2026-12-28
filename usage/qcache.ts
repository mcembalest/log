import { TZ, dayStartMs } from "../server/organs.ts";
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

type CacheValue = Record<string, unknown> & { error?: string };
type CacheEntry = { v?: CacheValue; at?: number; ver?: string; p?: Promise<CacheValue> };

const dir = join(import.meta.dirname, "..");
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
const qCache = new Map<string, CacheEntry>();
// /api/q results, cached until views.sql / view.ts change: a past day (or a window ending before today) for an hour, anything
// touching today for 60 s; a stale hit answers at once and refreshes behind, and identical calls share one child.
const qRun = (args: string[], home?: string): Promise<CacheValue> =>
	new Promise((ok) =>
		execFile(process.execPath, args, { timeout: 30_000, maxBuffer: 64 << 20, env: { ...process.env, LOG_HOME: home } }, (e, out, err) => {
			if (e) return ok({ error: (err || e.message).trim().split("\n").at(-1) });
			try {
				ok(JSON.parse(out.trim().split("\n").at(-1) ?? "") as CacheValue);
			} catch {
				ok({ error: "unreadable view output" });
			}
		}),
	);

export async function qCached(rawArgs: Array<string | null | undefined>, { day, to, home }: { day?: string | null; to?: string | null; home?: string }): Promise<CacheValue> {
	const args = rawArgs.filter((a): a is string => typeof a === "string");
	const today = dayFormat.format(Date.now());
	const key = `${home ?? ""}\0${day || today}\0${args.slice(1).join("\0")}`;
	const ver = ["usage/views.sql", "usage/view.ts", "usage/entry-window.ts"]
		.map((f) => {
			try {
				return statSync(join(dir, f)).mtimeMs;
			} catch {
				return 0;
			}
		})
		.join();
	const past = to ? (/^\d+$/.test(to) ? Number(to) <= dayStartMs(today) : to <= today) : !args.includes("--from") && Boolean(day && day < today);
	const hit = qCache.get(key);
	const fresh = Boolean(hit?.v && hit.ver === ver && hit.at !== undefined && Date.now() - hit.at < (past ? 3_600_000 : 60_000));
	const load = (): Promise<CacheValue> => {
		if (hit?.p) return hit.p;
		const p = qRun(args, home).then((v) => {
			if (v.error) qCache.delete(key);
			else qCache.set(key, { v, at: Date.now(), ver });
			return v;
		});
		qCache.set(key, { ...hit, p });
		return p;
	};
	if (fresh && hit?.v) return hit.v;
	if (hit?.v && hit.ver === ver && hit.at !== undefined && Date.now() - hit.at < 600_000) {
		void load();
		return hit.v;
	}
	if (qCache.size > 500) qCache.clear();
	return load();
}
