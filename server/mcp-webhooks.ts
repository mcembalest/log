import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { EventsError, type WebhookSender } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { callbackUrl, callbackUrlPrefix, challenge, matchesCallbackPrefix, signingSecret, signed, type Destination } from "./mcp-callback.ts";
import { replay } from "./mcp-events.ts";

export const webhookGrant = z.strictObject({
	profile: z.enum(["standard", "openai"]),
	urls: z.array(callbackUrl).max(8).default([]),
	urlPrefixes: z.array(callbackUrlPrefix).max(4).default([]),
	threads: z.array(z.int().positive()).min(1).max(50),
}).refine(w => w.urls.length > 0 || w.urlPrefixes.length > 0, "At least one callback URL or URL prefix is required");
export function callbackUrlAllowed(grant: { urls?: readonly string[]; urlPrefixes?: readonly string[] }, url: string): boolean {
	return (grant.urls?.includes(url) ?? false) || (grant.urlPrefixes?.some(prefix => matchesCallbackPrefix(url, prefix)) ?? false);
}
export type Owner = { app: string; sha256: string; profile: "standard" | "openai" };
const target = z.object({
	name: z.enum(["message.created", "artifact.version_created"]),
	arguments: z.strictObject({ thread: z.int().positive() }),
	delivery: z.object({ url: callbackUrl, mode: z.literal("webhook").optional() }),
});
const subscribe = target.extend({
	delivery: target.shape.delivery.extend({ mode: z.literal("webhook"), secret: signingSecret }),
	ttlMs: z.int().nonnegative().nullish(), cursor: z.string().max(200).nullish(), maxAgeMs: z.int().nonnegative().optional(),
});
type RecordState = Destination & Owner & {
	thread: number; name: z.output<typeof target>["name"]; cursor: string; expires: number;
	minTime?: number; failures: number; truncated: boolean;
	pending?: { id: string; body: string; next: string };
};
type Allow = (owner: Owner, thread: number, url: string) => boolean;
const denied = () => new EventsError("forbidden", "Unavailable");
const invalid = () => new EventsError("invalidParams", "Invalid webhook parameters");
const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
const retry = [1000, 5000, 30000, 120000, 600000];
const ttl = 86_400_000;

// A lease and at most one unacknowledged POST per subscription. The source of
// events remains Pi Durable. A refresh or removal invalidates any outstanding lease.
export function webhooks(path: string, source: DatabaseSync, allow: Allow, send: WebhookSender, now = Date.now) {
	const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) || info.uid !== process.getuid?.())
			throw Error("Webhook database must be private");
	} finally { closeSync(fd); }
	const db = new DatabaseSync(path);
	db.exec(`PRAGMA secure_delete=ON;
		CREATE TABLE IF NOT EXISTS subscriptions(id TEXT PRIMARY KEY, state TEXT NOT NULL, expires INTEGER, due INTEGER, lease TEXT);
		CREATE INDEX IF NOT EXISTS by_due ON subscriptions(due);`);
	const shutdown = new AbortController();
	const checking = new Set<string>();
	const verified = new Map<string, number>();
	const inFlight = new Map<string, AbortController>();
	const remove = (id: string) => {
		inFlight.get(id)?.abort();
		db.prepare("DELETE FROM subscriptions WHERE id=?").run(id);
	};
	function current(id: string): RecordState | undefined {
		const row = db.prepare("SELECT state FROM subscriptions WHERE id=? AND expires>?").get(id, now());
		return row && JSON.parse(String(row.state));
	}
	function permitted(owner: Owner, thread: number, url: string) {
		try { return !shutdown.signal.aborted && allow(owner, thread, url); } catch { return false; }
	}
	async function control(owner: Owner, raw: unknown, unsubscribe = false) {
		const parsed = target.safeParse(raw);
		if (!parsed.success) throw invalid();
		const { name, arguments: { thread }, delivery: { url } } = parsed.data;
		if (!permitted(owner, thread, url)) throw denied();
		const id = "sub_" + hash(owner.app, url, name, thread);
		if (unsubscribe) {
			if (checking.has(id)) throw new EventsError("resourceExhausted", "Verification in progress");
			remove(id);
			return {};
		}
		const input = subscribe.safeParse(raw);
		if (!input.success) throw invalid();
		const { delivery: { secret }, ttlMs, maxAgeMs } = input.data;
		const old = current(id);
		const same = old && old.sha256 === owner.sha256 && old.profile === owner.profile ? old : undefined;
		let cursor = same?.cursor ?? input.data.cursor ?? null;
		let truncated = false;
		try {
			const start = replay(source, name, thread, cursor, 1);
			if (cursor === null) cursor = start.cursor;
			truncated = !!start.truncated;
		} catch { throw invalid(); }
		const cacheKey = hash(owner.app, owner.sha256, url);
		if (checking.has(id)) throw new EventsError("resourceExhausted", "Verification in progress");
		if ((verified.get(cacheKey) ?? 0) <= now()) {
			if (checking.has(cacheKey) || checking.size >= 16) throw new EventsError("resourceExhausted", "Verification busy");
			const verification = challenge({ id, url, secret }, send, shutdown.signal);
			checking.add(id);
			checking.add(cacheKey);
			try { await verification; } finally { checking.delete(id); checking.delete(cacheKey); }
			if (!permitted(owner, thread, url)) throw denied();
			for (const [key, expiry] of verified) if (expiry <= now()) verified.delete(key);
			verified.set(cacheKey, now() + 300000);
		}
		if (!permitted(owner, thread, url)) throw denied();
		const live = current(id);
		if (live && live.sha256 === owner.sha256 && live.profile === owner.profile) cursor = live.cursor;
		db.prepare("DELETE FROM subscriptions WHERE expires<=?").run(now());
		if (!live && Number(db.prepare("SELECT count(*) AS n FROM subscriptions").get()?.n) >= 256)
			throw new EventsError("resourceExhausted", "Subscription limit");
		const expires = now() + Math.max(1000, Math.min(ttl, ttlMs ?? ttl));
		const state: RecordState = {
			...owner, id, name, thread, url, secret, cursor, expires, truncated, failures: 0,
			...(same && live && { pending: live.pending, previous: live.secret === secret ? live.previous : { secret: live.secret, until: now() + 60000 } }),
			...(maxAgeMs !== undefined && { minTime: now() - maxAgeMs }),
		};
		inFlight.get(id)?.abort();
		db.prepare("INSERT OR REPLACE INTO subscriptions VALUES(?,?,?,?,NULL)").run(id, JSON.stringify(state), expires, now());
		return { id, refreshBefore: new Date(expires).toISOString(), cursor, truncated };
	}

	function prepare(s: RecordState) {
		for (let scanned = 0; scanned < 100; scanned++) {
			const page = replay(source, s.name, s.thread, s.cursor, 1);
			if (page.truncated && !s.truncated) {
				s.truncated = true;
				if (s.profile === "standard") {
					const cursor = replay(source, s.name, s.thread, null, 1).cursor;
					s.pending = { id: "msg_gap_" + randomUUID(), body: JSON.stringify({ type: "gap", cursor }), next: cursor };
					return;
				}
			}
			const e = page.events[0];
			if (!e) return;
			// Do not wake the app on its own attributed follow-ups.
			const by = s.name === "message.created" && source.prepare(
				"SELECT json_extract(record,'$.data.by') AS sender FROM entries WHERE id=? AND conversation_id=? AND json_extract(record,'$.kind')='log.third'"
			).get(e.data.entityId, s.thread)?.sender;
			if ((typeof by === "string" && by.startsWith("MCP app " + s.app + " / ")) ||
				(s.minTime !== undefined && e.timestamp && Date.parse(e.timestamp) < s.minTime)) {
				s.cursor = e.eventId;
				continue;
			}
			const body = JSON.stringify({ ...e, name: s.name, timestamp: e.timestamp ?? new Date(now()).toISOString(), cursor: s.cursor });
			s.pending = { id: s.profile === "openai" ? e.eventId : "msg_" + randomUUID(), body, next: e.eventId };
			return;
		}
	}

	async function tick() {
		if (shutdown.signal.aborted) return;
		const time = now();
		db.prepare("DELETE FROM subscriptions WHERE expires<=?").run(time);
		const lease = randomUUID();
		const row = db.prepare(`UPDATE subscriptions SET lease=?, due=? WHERE id=(
			SELECT id FROM subscriptions WHERE due<=? ORDER BY due LIMIT 1) RETURNING state`).get(lease, time + 15000, time);
		if (!row) return;
		const s: RecordState = JSON.parse(String(row.state));
		const save = (due: number) => db.prepare("UPDATE subscriptions SET state=?,due=? WHERE id=? AND lease=?")
			.run(JSON.stringify(s), due, s.id, lease).changes;
		if (!permitted(s, s.thread, s.url)) return remove(s.id);
		if (!s.pending) prepare(s);
		if (!s.pending) { save(now() + 5000); return; }
		if (!save(time + 15000)) return;
		const { id, body, next } = s.pending;
		const abort = new AbortController();
		inFlight.set(s.id, abort);
		const timer = setTimeout(() => abort.abort(), Math.min(9000, Math.max(0, s.expires - now())));
		try {
			if (s.expires <= now() || !permitted(s, s.thread, s.url)) return remove(s.id);
			const result = await send({ ...signed(s, id, body, now()), signal: abort.signal }).catch(() => null);
			if (shutdown.signal.aborted || abort.signal.aborted) return;
			const status = result && "status" in result ? result.status : 0;
			if ((status >= 200 && status < 300) || status === 410 || status === 413) {
				s.cursor = next;
				delete s.pending;
				s.truncated = false;
				s.failures = 0;
				save(now());
			} else {
				const delay = retry[s.failures++];
				save(delay === undefined ? s.expires : now() + delay);
			}
		} finally {
			clearTimeout(timer);
			if (inFlight.get(s.id) === abort) inFlight.delete(s.id);
		}
	}
	return { control, tick, close() {
		if (shutdown.signal.aborted) return;
		shutdown.abort();
		for (const abort of inFlight.values()) abort.abort();
		db.close();
	} };
}
