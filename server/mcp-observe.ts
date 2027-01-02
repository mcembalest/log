import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Artifact, type ArtifactDoc } from "../files/docs.ts";
import { liveTopics, readTopic, searchTopics } from "../memory/memtable.ts";
import { Todos, type TodosDoc } from "../todos/todos.ts";
import { configSnapshot, SCHEMA } from "./config.ts";
import { DEFAULT_HOME_DIR } from "./home.ts";
import { visibleMessage } from "./mcp-mail.ts";
import { observe } from "./observe.ts";
import { dayStartMs } from "./organs.ts";
import { placePath } from "./places.ts";
import type { PluginSetupContext } from "./plugins.ts";
import { qCached } from "../usage/qcache.ts";
import { run as runUsageView } from "../usage/view.ts";

export type IdScope = "*" | number[];

export const idScope = (id: z.ZodNumber) => z.union([z.literal("*"), z.array(id).max(200)]);
export const isWildcard = (s: IdScope): s is "*" => s === "*";
export const allowsId = (s: IdScope, cid: number): boolean => s === "*" || s.includes(cid);
export const hasScope = (s: IdScope): boolean => s === "*" || s.length > 0;
export const intersects = (a: IdScope, b: IdScope): boolean =>
	a === "*" ? hasScope(b) : b === "*" ? a.length > 0 : a.some((x) => b.includes(x));

const MAX_READ_BYTES = 65_536;
const SECRET_KEY_RE = /token|secret|password|apikey|api_key|bearer|credential/i;

// These settings direct a credential-bearing request or choose the credential used by it.
// They are not ordinary non-secret config: changing a destination can disclose a Keychain value.
const CREDENTIAL_ROUTING = new Set(["local.url", "local.keyItem", "wiring.deadman"]);
export const allowsConfigKey = (key: string) => Object.hasOwn(SCHEMA, key) && !SECRET_KEY_RE.test(key) && !CREDENTIAL_ROUTING.has(key);

export function scrubSecrets(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(scrubSecrets);
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (SECRET_KEY_RE.test(k)) continue;
			out[k] = scrubSecrets(v);
		}
		return out;
	}
	return value;
}

function projectAllowedConfig(raw: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(raw)) {
		if (!allowsConfigKey(k)) continue;
		out[k] = scrubSecrets(v);
	}
	return out;
}

export async function readArtifact(c: PluginSetupContext, cid: number, version?: number) {
	const doc = (await c.harness.snapshot(Artifact, cid, c.ctx)) as ArtifactDoc | undefined;
	if (!doc || !Array.isArray(doc.versions)) throw Error("Unavailable");
	const picked = version === undefined
		? doc.versions.at(-1)
		: doc.versions.find((v) => v.n === version);
	if (version !== undefined && !picked) throw Error("Unavailable");
	const source = typeof picked?.source === "string" ? picked.source : String(doc.source ?? "");
	const truncated = source.length > MAX_READ_BYTES;
	return {
		thread: cid,
		title: doc.title ?? "",
		type: doc.type ?? "markdown",
		...(doc.language ? { language: doc.language } : {}),
		version: picked?.n ?? doc.version ?? doc.versions.length,
		source: truncated ? source.slice(0, MAX_READ_BYTES) : source,
		truncated,
		versions: doc.versions.slice(-40).map((v) => ({ n: v.n, at: v.at, ...(v.by !== undefined ? { by: v.by } : {}) })),
	};
}

export async function readTodos(c: PluginSetupContext, root: number, includeDone = false) {
	const doc = (await c.harness.snapshot(Todos, root, c.ctx)) as TodosDoc | undefined;
	const items = Array.isArray(doc?.items) ? doc.items : [];
	const open = items.filter((t) => t.status !== "done");
	const done = items.filter((t) => t.status === "done");
	return {
		revision: doc?.rev ?? 0,
		open,
		doneCount: done.length,
		...(includeDone ? { done } : {}),
	};
}

export function readMemoryList(db: DatabaseSync) {
	return {
		topics: liveTopics(db).map((r) => ({
			topic: r.topic,
			id: r.id,
			at: r.at,
			by: r.by,
			bytes: r.text.length,
		})),
	};
}

export function readMemoryTopic(db: DatabaseSync, topic: string) {
	const row = readTopic(db, topic);
	if (!row) return { found: false, topic };
	const truncated = row.text.length > MAX_READ_BYTES;
	return {
		found: true,
		topic: row.topic,
		id: row.id,
		at: row.at,
		by: row.by,
		cites: row.cites,
		text: truncated ? row.text.slice(0, MAX_READ_BYTES) : row.text,
		truncated,
	};
}

export function searchMemoryTopics(db: DatabaseSync, query: string, limit = 20) {
	const hits = searchTopics(db, query).slice(0, limit);
	return { query, hits };
}

export function readStanding(db: DatabaseSync, { thread, allowedIds }: { thread?: number; allowedIds?: number[] } = {}) {
	if (allowedIds !== undefined) {
		const targets = thread !== undefined
			? (allowedIds.includes(thread) ? [thread] : (() => { throw Error("Unavailable"); })())
			: allowedIds;
		if (!targets.length) return { asks: [] };
		const ph = targets.map(() => "?").join(",");
		const rows = db.prepare(`
			SELECT cid, key, topic, quote, how, at, by, ts FROM standing
			WHERE state = 'live' AND cid IN (${ph}) AND id IN (
				SELECT max(id) FROM standing WHERE cid IN (${ph}) AND history = 0 GROUP BY cid, key
			) ORDER BY cid ASC, id ASC LIMIT 200
		`).all(...targets, ...targets);
		return { asks: rows };
	}
	const sql = thread !== undefined
		? `SELECT cid, key, topic, quote, how, at, by, ts FROM standing
			WHERE state = 'live' AND cid = ? AND id IN (
				SELECT max(id) FROM standing WHERE cid = ? AND history = 0 GROUP BY key
			) ORDER BY id ASC LIMIT 200`
		: `SELECT cid, key, topic, quote, how, at, by, ts FROM standing
			WHERE state = 'live' AND id IN (
				SELECT max(id) FROM standing WHERE history = 0 GROUP BY cid, key
			) ORDER BY cid ASC, id ASC LIMIT 200`;
	const rows = thread !== undefined
		? db.prepare(sql).all(thread, thread)
		: db.prepare(sql).all();
	return { asks: rows };
}

export function readConfig(home: string, full = false) {
	const { generation, settings } = configSnapshot(home, { full });
	return { generation, settings: projectAllowedConfig(settings) };
}

function libraryRoot(home: string): string | null {
	const candidate = existsSync(join(home, "library")) ? join(home, "library") : placePath("library");
	if (!existsSync(candidate)) return null;
	try { return realpathSync(candidate); } catch { return null; }
}

function resolveInside(root: string, rel: string): string {
	const cleaned = rel.replace(/^\/+/, "");
	if (rel.startsWith("/") || rel.includes("\0")) throw Error("Unavailable");
	const parts = cleaned ? cleaned.split(/[\\/]+/) : [];
	if (parts.some((p) => p === ".." || p === "." || p.startsWith("."))) throw Error("Unavailable");
	const target = resolve(root, cleaned);
	const real = realpathSync(target);
	if (real !== root && !real.startsWith(root + sep)) throw Error("Unavailable");
	return real;
}

export function listLibrary(home: string, subpath = "", limit = 100) {
	const root = libraryRoot(home);
	if (!root) return { path: subpath, entries: [] };
	const dir = subpath ? resolveInside(root, subpath) : root;
	const entries = readdirSync(dir, { withFileTypes: true })
		.filter((d) => !d.name.startsWith("."))
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, limit)
		.map((d) => ({
			name: d.name,
			path: relative(root, join(dir, d.name)),
			kind: d.isDirectory() ? "dir" : d.isFile() ? "file" : "other",
		}));
	return { path: relative(root, dir), entries };
}

export function readLibraryFile(home: string, relPath: string) {
	const root = libraryRoot(home);
	if (!root || !relPath.trim()) throw Error("Unavailable");
	const target = resolveInside(root, relPath);
	let fd: number | undefined;
	try {
		fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		const st = fstatSync(fd);
		if (!st.isFile()) throw Error("Unavailable");
		const toRead = Math.min(st.size, MAX_READ_BYTES);
		const buf = Buffer.alloc(toRead);
		const n = toRead > 0 ? readSync(fd, buf, 0, toRead, 0) : 0;
		const slice = buf.subarray(0, n);
		if (slice.includes(0)) throw Error("Unavailable");
		return {
			path: relative(root, target),
			size: st.size,
			truncated: st.size > MAX_READ_BYTES,
			text: slice.toString("utf8"),
		};
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

export function listJobs(
	db: DatabaseSync,
	{ thread, status, limit = 25, allowedIds }: { thread?: number; status?: string; limit?: number; allowedIds?: number[] },
) {
	const clauses = ["kind IN ('job', 'run')"];
	const params: (string | number)[] = [];
	if (allowedIds !== undefined) {
		const targets = thread !== undefined
			? (allowedIds.includes(thread) ? [thread] : (() => { throw Error("Unavailable"); })())
			: allowedIds;
		if (!targets.length) return { jobs: [] };
		clauses.push(`thread IN (${targets.map(() => "?").join(",")})`);
		for (const cid of targets) params.push(String(cid));
	} else if (thread !== undefined) {
		clauses.push("thread = ?");
		params.push(String(thread));
	}
	if (status) { clauses.push("status = ?"); params.push(status); }
	params.push(limit);
	const jobs = db.prepare(`
		SELECT id, kind, thread, todo, status, started, ended, cost, result, parent
		FROM runs WHERE ${clauses.join(" AND ")}
		ORDER BY started DESC, id DESC LIMIT ?
	`).all(...params);
	return { jobs };
}

export function searchThreads(
	db: DatabaseSync,
	allowedIds: number[],
	{ query, before, role, limit = 20 }: { query: string; before?: number; role?: "user" | "assistant" | "third_person"; limit?: number },
) {
	if (!allowedIds.length) return { matches: [], before: undefined };
	if (before === 1) return { matches: [], before: undefined };
	const batch = 300;
	const rows = db.prepare(`
		SELECT id, conversation_id, record FROM entries
		WHERE conversation_id IN (${allowedIds.map(() => "?").join(",")}) AND id < ?
		ORDER BY id DESC LIMIT ?
	`).all(...allowedIds, before ?? Number.MAX_SAFE_INTEGER, batch) as Array<{ id: number; conversation_id: number; record: string }>;
	const needle = query.toLowerCase();
	const matches: Array<Record<string, unknown>> = [];
	for (const r of rows) {
		let parsed: Record<string, unknown>;
		try { parsed = JSON.parse(r.record); } catch { continue; }
		const msg = visibleMessage({ ...parsed, id: r.id });
		if (!msg) continue;
		if (role && msg.role !== role) continue;
		const idx = msg.text.toLowerCase().indexOf(needle);
		if (idx < 0) continue;
		matches.push({
			thread: r.conversation_id,
			...msg,
			text: msg.text.slice(Math.max(0, idx - 80), idx + 220),
		});
		if (matches.length === limit) break;
	}
	const nextBefore = matches.length === limit
		? (matches.at(-1)?.id as number | undefined)
		: rows.length === batch
			? rows.at(-1)?.id
			: undefined;
	return { matches, ...(nextBefore !== undefined ? { before: nextBefore } : {}) };
}

export function runObserve(
	home: string,
	dir: string | undefined,
	input: Record<string, unknown>,
	allowedIds?: number[],
) {
	const explicit = Array.isArray(input.threads) ? input.threads : undefined;
	// A mail-only request covers the whole grant, independent of the default
	// four thread samples. An explicit list narrows both mailboxes and senders.
	const options = { home, ...(dir ? { repo: dir } : {}), allowedThreads: input.mail && explicit ? explicit : allowedIds };
	if (allowedIds === undefined) return observe(input, options);
	if (input.workers || input.release || input.congestion || input.orphans) throw Error("Unavailable");
	const allowed = new Set(allowedIds);
	if (!allowed.size || (explicit && (!explicit.length || explicit.some(id => !allowed.has(id))))) throw Error("Unavailable");
	if (input.mail && !input.threads) return observe({ mail: true }, options);
	return observe({ threads: explicit ?? allowedIds.slice(0, 4), mail: input.mail }, options);
}

const nyDay = (ms: number) => new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/New_York",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
}).format(new Date(ms));

const VIEW_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "usage", "view.ts");

export async function readUsageOverview(
	home: string,
	{ days = 7 }: { days?: number } = {},
	opts: { now?: number; useCache?: boolean } = {},
) {
	const now = opts.now ?? Date.now();
	const spanDays = Math.min(90, Math.max(1, Math.trunc(days)));
	const today = nyDay(now);
	const from = nyDay(dayStartMs(today) - (spanDays - 1) * 86_400_000 + 12 * 3_600_000);
	// usage/view.ts treats --to YYYY-MM-DD as exclusive midnight, so use tomorrow NY day to include today.
	const toExclusive = nyDay(dayStartMs(today) + 36 * 3_600_000);
	const defaultLiveHome = join(process.env.HOME || homedir(), DEFAULT_HOME_DIR);
	const isLiveHome = resolve(home) === resolve(defaultLiveHome);
	const useCache = opts.useCache ?? true;

	const safeView = async (name: string): Promise<unknown> => {
		try {
			if (useCache) {
				const args = [
					VIEW_SCRIPT,
					name,
					"--api",
					"--from",
					from,
					"--to",
					toExclusive,
					...(!isLiveHome && !process.env.LOG_API_URL ? ["--no-api"] : []),
				];
				const res = await qCached(args, { to: toExclusive, home });
				if (res && !res.error && "value" in res) return res.value;
			}
			return runUsageView(name, { home, jobsHome: home, params: { from, to: toExclusive } });
		} catch {
			return null;
		}
	};

	const [costByDayRaw, bottleneckBalance, userMessages, jobOutcomes] = await Promise.all([
		safeView("cost-by-day"),
		safeView("bottleneck-balance"),
		safeView("max-messages"),
		safeView("job-outcomes"),
	]);
	const costByDay = Array.isArray(costByDayRaw)
		? costByDayRaw.filter((r: unknown) => {
			const day = typeof r === "object" && r !== null ? (r as { day?: unknown }).day : null;
			return typeof day === "string" && day >= from && day <= today;
		})
		: costByDayRaw;

	return {
		generatedAt: new Date(now).toISOString(),
		days: spanDays,
		window: { from, to: today, toExclusive, timezone: "America/New_York" },
		costByDay,
		bottleneckBalance,
		userMessages,
		jobOutcomes,
		accountingNote: "API list-price equivalent; payer/entitlement unverified unless backed by explicit provider evidence.",
	};
}
