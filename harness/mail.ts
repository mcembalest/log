// Messages between threads as mail (docs/threads.md): a tell joins the receiver's current work when it is busy, and
// otherwise waits in its mailbox (log_state "mail", key = conversation id) until it next wakes for another reason (the user,
// a job note, its daily round, an urgent tell). Waking a thread to read a message it could read later was 58% of
// log-thread spend (11-27..12-05). The sender marks a tell `now` when it can't wait (the user is waiting on the answer).
// Delivery retains letters in SQLite until pi-durable confirms submission (with a sticky batchId -> requestId so
// retries across crashes are idempotent), then removes the delivered batch and marks blackboard submission (legacy: read) in one transaction.
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { GenerationTask, hook } from "@earendil-works/pi-durable";
import { bradleyGate, type GateResult, makeLocalD1Classifier, publish } from "../server/blackboard.ts";
import { conf } from "../server/config.ts";
import { entries, get, set, stateDb } from "../server/state.ts";

const STORE = "mail";
const inFlight = new Map<string, Promise<void>>();
type MailListener = (cid: number) => void;
const mailListeners = new Set<MailListener>();

export const onMailChange = (fn: MailListener) => {
	mailListeners.add(fn);
	return () => {
		mailListeners.delete(fn);
	};
};

const notifyMail = (cid: number | string) => {
	const id = Number(cid);
	if (!Number.isInteger(id)) return;
	for (const fn of mailListeners) {
		try {
			fn(id);
		} catch {}
	}
};

export type PendingMailItem = {
	id: string;
	bbId: number | null;
	by: string;
	from: number | null;
	kind: string | null;
	at: number;
	text: string;
	refs: { ref: string; ok: boolean; why: string }[];
	plugged: boolean;
};

const isBusyErr = (e: any): boolean =>
	e?.code === "ERR_SQLITE_ERROR" && (e?.errcode === 5 || e?.errcode === 6 || /database is locked/i.test(String(e?.message ?? "")));

// Non-blocking SQLite write transaction for async callers sharing log.sqlite with pi-durable's async commits:
// setting busy_timeout=0 prevents blocking the JS event loop while an in-process chord transaction yields across awaits.
const runTxAsync = async <T>(home: string | undefined, fn: (db: any) => T, deadlineMs = 5_000): Promise<T> => {
	const db = stateDb(home);
	const deadline = Date.now() + deadlineMs;
	let delay = 2;
	while (true) {
		db.exec("PRAGMA busy_timeout = 0");
		try {
			db.exec("BEGIN IMMEDIATE");
		} catch (e) {
			db.exec("PRAGMA busy_timeout = 5000");
			if (!isBusyErr(e) || Date.now() >= deadline) throw e;
			await new Promise((r) => setTimeout(r, delay));
			delay = Math.min(25, delay * 2);
			continue;
		}
		try {
			const out = fn(db);
			db.exec("COMMIT");
			return out;
		} catch (e) {
			try {
				db.exec("ROLLBACK");
			} catch {}
			throw e;
		} finally {
			db.exec("PRAGMA busy_timeout = 5000");
		}
	}
};

const runTx = <T>(home: string | undefined, fn: (db: any) => T): T => {
	const db = stateDb(home);
	db.exec("BEGIN IMMEDIATE");
	try {
		const out = fn(db);
		db.exec("COMMIT");
		return out;
	} catch (e) {
		db.exec("ROLLBACK");
		throw e;
	}
};

// A stored mailbox as letters: a non-array value reads as empty and non-object entries are skipped, so one malformed
// row never crashes a sweep, a flush or a listing. Corrupt JSON still throws (as every log_state reader does).
const letterBox = (raw: unknown): any[] =>
	Array.isArray(raw) ? raw.filter((l) => l !== null && typeof l === "object" && !Array.isArray(l)) : [];
const readBox = (db: any, key: string): any[] => {
	const row = db.prepare("SELECT value FROM log_state WHERE store = ? AND key = ?").get(STORE, key) as { value: string } | undefined;
	return row ? letterBox(JSON.parse(row.value)) : [];
};
// A finite, positive epoch-ms timestamp, or undefined (NaN, Infinity, strings, negatives).
const finiteAt = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

// The exact identity of a mailbox snapshot: every letter as stored, minus the sweep's own `plugged` marker. Two
// snapshots match only when they hold the same letters (ids, batch stamps, bodies) in the same order, so a stale
// triage decision can be told apart from one about the mailbox that is there now, even at equal length.
export const boxFingerprint = (box: any[]): string =>
	JSON.stringify(box.map((l) => {
		const { plugged: _plugged, ...rest } = l ?? {};
		return rest;
	}));

// Blackboard receipts only move forward: open -> plugged|woken -> submitted -> read (and any later terminal state).
// A gate decision may re-decide between plugged and woken, but never rewrites a row that was already submitted, read
// or incorporated, so a triage result that settles late is a no-op for letters the receiver already has.
const GATE_FROM = ["open", "plugged", "woken"] as const;
const gateInTx = (db: any, ids: number[], status: "plugged" | "woken", gate: GateResult): number => {
	if (!ids.length) return 0;
	try {
		const info = db
			.prepare(
				`UPDATE blackboard SET status = ?, gate_tier = ?, gate_p = ?, gate_cost = ? WHERE id IN (${ids.map(() => "?").join(",")}) AND status IN (${GATE_FROM.map(() => "?").join(",")})`,
			)
			.run(status, gate.tier, gate.p, gate.cost, ...ids, ...GATE_FROM);
		return Number(info?.changes ?? 0);
	} catch {
		return 0; // no blackboard table yet (letters posted without a row)
	}
};
const bbIdsOf = (box: any[]): number[] => box.map((l) => l?.bbId).filter((id: unknown): id is number => typeof id === "number");

export const mailbox = (cid: number | string, home?: string): any[] => letterBox(get(STORE, String(cid), [], home));

export const pendingMail = (cid: number | string, home?: string): PendingMailItem[] => {
	const box = mailbox(cid, home);
	if (!box.length) return [];
	const pluggedAll = box.some((l: any) => typeof l?.plugged === "number" && l.plugged > 0);
	return box.map((l: any) => ({
		id: String(l?.id ?? ""),
		bbId: typeof l?.bbId === "number" ? l.bbId : null,
		by: String(l?.by ?? l?.data?.by ?? "someone"),
		from: Number.isInteger(Number(l?.data?.from)) && Number(l?.data?.from) > 0 ? Number(l.data.from) : null,
		kind: typeof l?.data?.kind === "string" ? l.data.kind : null,
		at: finiteAt(l?.at) ?? finiteAt(l?.data?.at) ?? 0,
		text: String(l?.data?.text ?? l?.text ?? ""),
		refs: Array.isArray(l?.data?.refs) ? l.data.refs : [],
		plugged: pluggedAll || Boolean(l?.plugged),
	}));
};

// Duplicate suppression for automated/recurring letters (a daily round, a watcher re-reporting the same state). It is
// opt-in: only a letter carrying `dedupKey` can be suppressed, and only by a letter with the same key to the same
// receiver, so distinct user/agent messages (no key) are never dropped. A same-key letter still waiting in the mailbox
// suppresses the new one; with `dedupCooldownMs`, so does one posted within that window even if already delivered.
// Suppression never edits the letters already queued. `id` stays the exact-retry key (a retried tell's requestId).
export type PostResult =
	| { posted: true; id: string }
	| { posted: false; id: string; reason: "same_id" | "dedup_pending" | "dedup_cooldown" };
const DEDUP = "mail-dedup";
const dedupKeyOf = (letter: any): string | undefined =>
	typeof letter?.dedupKey === "string" && letter.dedupKey.trim() ? letter.dedupKey.trim() : undefined;
const duplicateOf = (
	db: any,
	key: string,
	box: any[],
	id: string | undefined,
	dedupKey: string | undefined,
	cooldownMs: number,
	now: number,
): { id: string; reason: "same_id" | "dedup_pending" | "dedup_cooldown" } | undefined => {
	const same = id ? box.find((l) => l.id === id) : undefined;
	if (same) return { id: String(same.id), reason: "same_id" };
	// An exact-id letter admitted earlier and already drained is still the same letter: a retry never re-posts it.
	if (id && admissionIn(db, key, id)) return { id, reason: "same_id" };
	if (!dedupKey) return undefined;
	const pending = box.find((l) => dedupKeyOf(l) === dedupKey);
	if (pending) return { id: String(pending.id ?? ""), reason: "dedup_pending" };
	if (cooldownMs > 0) {
		const row = db.prepare("SELECT value FROM log_state WHERE store = ? AND key = ?").get(DEDUP, `${key}:${dedupKey}`) as { value: string } | undefined;
		const last = row ? JSON.parse(row.value) : undefined;
		const lastAt = finiteAt(last?.at);
		// A stamp from the future (clock skew) is ignored rather than suppressing indefinitely.
		if (lastAt !== undefined && lastAt <= now && now - lastAt < cooldownMs) return { id: String(last?.id ?? ""), reason: "dedup_cooldown" };
	}
	return undefined;
};

// Admission evidence for exact-id letters (a tell's requestId): written in the same transaction that inserts the
// letter, kept when the letter is drained (updated with the batch's delivery requestId), and pruned only after
// ADMIT_TTL. A sender that crashed after post() but before recording it can ask on replay whether the letter was
// admitted, and where it went, even after the mailbox emptied.
const ADMIT = "mail-admit";
const ADMIT_TTL = 14 * 24 * 3_600_000;
export type MailAdmission = { cid: string; id: string; at: number; bbId?: number; deliveredAt?: number; deliveryRequestId?: string };
const admitKey = (key: string, id: string) => `${key}\u0000${id}`;
const admissionIn = (db: any, key: string, id: string): MailAdmission | undefined => {
	const row = db.prepare("SELECT value FROM log_state WHERE store = ? AND key = ?").get(ADMIT, admitKey(key, id)) as { value: string } | undefined;
	if (!row) return undefined;
	try {
		const v = JSON.parse(row.value);
		return v && typeof v === "object" ? (v as MailAdmission) : undefined;
	} catch {
		return undefined;
	}
};
export const mailAdmission = (cid: number | string, id: string, home?: string): MailAdmission | undefined =>
	admissionIn(stateDb(home), String(cid), id);

// Test seam: runs between post()'s early read-only duplicate check and its write transaction, where a concurrent post
// (another connection or process) can land. Never set outside tests.
export const __mailTestHooks: { afterEarlyCheck?: (key: string) => void } = {};

// The letter's blackboard row, written inside post()'s write tx. A failed insert is rolled back to its savepoint and
// the letter still posts (without a bbId), as before.
const publishInTx = (db: any, cid: number | string, letter: any, at: number, home?: string): number | undefined => {
	db.exec("SAVEPOINT mail_publish");
	try {
		const row = publish(
			{
				topic: String(letter?.data?.topic ?? "mail"),
				fromThread: Number(letter?.data?.from ?? 0) || 0,
				toThread: Number(cid) || null,
				kind: (["ask", "report", "fyi", "fact"].includes(letter?.data?.kind) ? letter.data.kind : "fyi") as any,
				text: String(letter?.text ?? ""),
				refs: Array.isArray(letter?.data?.refs) ? letter.data.refs : [],
			},
			{ home, status: "open", now: at },
		);
		db.exec("RELEASE mail_publish");
		return row.id;
	} catch {
		try {
			db.exec("ROLLBACK TO mail_publish");
			db.exec("RELEASE mail_publish");
		} catch {}
		return undefined;
	}
};

export const post = (cid: number | string, letter: any, home?: string): PostResult => {
	const key = String(cid);
	const existingId = typeof letter?.id === "string" && letter.id ? letter.id : undefined;
	const dedupKey = dedupKeyOf(letter);
	const cooldownMs = finiteAt(letter?.dedupCooldownMs) ?? 0;
	const now = Date.now();
	// A finite send time: a NaN/absent `at` would otherwise make the sweep's age check misfire.
	const at = finiteAt(letter?.at) ?? now;
	// A cheap read-only early answer for the common retry; the authoritative check is the one inside the tx below.
	const early = duplicateOf(stateDb(home), key, mailbox(cid, home), existingId, dedupKey, cooldownMs, now);
	if (early) return { posted: false, ...early };
	__mailTestHooks.afterEarlyCheck?.(key);
	const { dedupCooldownMs: _cooldown, bbId: givenBbId, ...rest } = letter ?? {};
	// Dedup, the blackboard row and the mailbox letter commit together (both tables live in log.sqlite on this one
	// connection): a post suppressed under the write lock publishes nothing, so no orphaned "open" row can outlive it.
	const result = runTx(home, (db): PostResult => {
		const cur = readBox(db, key);
		// Re-checked under the write lock: a concurrent post of the same id/key may have landed since the early check.
		const dup = duplicateOf(db, key, cur, existingId, dedupKey, cooldownMs, now);
		if (dup) return { posted: false, ...dup };
		const bbId = givenBbId || publishInTx(db, cid, letter, at, home);
		const entry = { ...rest, at, id: existingId ?? randomUUID(), ...(dedupKey ? { dedupKey } : {}), ...(bbId ? { bbId } : {}) };
		db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(STORE, key, JSON.stringify([...cur, entry]), now);
		if (existingId) {
			db.prepare("DELETE FROM log_state WHERE store = ? AND at < ?").run(ADMIT, now - ADMIT_TTL);
			const admission: MailAdmission = { cid: key, id: existingId, at: now, ...(bbId ? { bbId } : {}) };
			db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(ADMIT, admitKey(key, existingId), JSON.stringify(admission), now);
		}
		if (dedupKey && cooldownMs > 0) {
			db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(
				DEDUP,
				`${key}:${dedupKey}`,
				JSON.stringify({ at: now, id: entry.id }),
				now,
			);
		}
		return { posted: true, id: entry.id };
	});
	if (result.posted) notifyMail(cid);
	return result;
};

// Called inside the claim transaction. One row per participating owner, no body text.
// Leases recover after process death. Native request IDs fence a late submit.
type Wake = {
	at: number; lease: number; failures: number; next: number; starts: number[];
	originStarts?: Record<string, number[]>;
	batchId?: string; receipt?: { requestId: string; admittedAt: number };
};
const WAKES = "mail-wake";
const minute = 60_000;
const LOOP_WINDOW = 15 * minute;
const wakeOf = (key: string, home?: string): Wake | undefined => get(WAKES, key, undefined, home);
const askOrigins = (batch: any[]): string[] => [
	...new Set(batch.filter(l => l?.data?.kind === "ask").map(l => String(l?.data?.by ?? l?.by ?? "unknown"))),
];
const reserve = (key: string, batchId: string, now: number, batch: any[], home?: string) => {
	const prior = wakeOf(key, home);
	if (prior && (prior.lease > now || prior.next > now)) return false;
	const isRetry = prior?.batchId === batchId;
	const starts = (prior?.starts ?? []).filter(at => now - at < LOOP_WINDOW);
	const originStarts: Record<string, number[]> = {};
	for (const [origin, list] of Object.entries(prior?.originStarts ?? {})) {
		const fresh = list.filter(at => now - at < LOOP_WINDOW);
		if (fresh.length) originStarts[origin] = fresh;
	}
	const origins = askOrigins(batch);
	if (!isRetry) {
		// Loop ceilings (limits.mailOriginLoopLimit / limits.mailDestLoopLimit), per LOOP_WINDOW.
		const ORIGIN_LOOP_LIMIT = conf("limits.mailOriginLoopLimit", home);
		const DEST_LOOP_LIMIT = conf("limits.mailDestLoopLimit", home);
		if (starts.length >= DEST_LOOP_LIMIT) return false; // destination ceiling bounds multi-sender/indirect storms
		if (origins.length && !origins.some(o => (originStarts[o]?.length ?? 0) < ORIGIN_LOOP_LIMIT)) return false;
	}
	const rows = entries(WAKES, home).map(([, row]) => row as Wake);
	if (rows.filter(r => r.lease > now).length >= 4 || rows.filter(r => now - r.at < minute).length >= 4) return false;
	const nextStarts = isRetry ? starts : [...starts, now];
	if (!isRetry) {
		for (const o of origins) originStarts[o] = [...(originStarts[o] ?? []), now];
	}
	set(WAKES, key, {
		at: now, lease: now + 5 * minute, failures: isRetry ? prior.failures : 0,
		next: now + minute, starts: nextStarts, originStarts, batchId, receipt: prior?.receipt,
	}, home);
	return true;
};

const failedWake = (key: string, at: number, home?: string) => runTxAsync(home, () => {
	const row = wakeOf(key, home);
	if (!row || row.at !== at || !row.batchId) return;
	const failures = Math.min(6, row.failures + 1);
	set(WAKES, key, { ...row, lease: 0, failures, next: at + minute * 2 ** (failures - 1) }, home);
});

// Claims the next pending batch in SQLite without removing it: if a prior attempt already stamped a batchId (and
// crashed before ack), reuses that exact batchId + slice so retries send the identical pi-durable requestId even if
// new letters arrived meanwhile. In canary ask mode, a previously stamped passive-only batch never delays newly
// arriving unstamped asks: unstamped letters claim a fresh batchId while the passive batch keeps its sticky ID.
// An empty mailbox is answered by a plain read before any write lock: flushes run on every model request, and taking
// BEGIN IMMEDIATE for nothing would queue them behind any other writer. A non-empty box is re-read inside the write
// transaction (it may have emptied or changed since), so the sticky batchId rules below are unchanged.
// `expect` (from a sweep's triage): claim only if the mailbox is still exactly the triaged snapshot, and record the
// wake decision in the same transaction; otherwise the decision is stale and nothing is claimed.
const claimBatch = async (
	cid: number | string,
	home?: string,
	askAt?: number,
	expect?: { fingerprint: string; gate: GateResult },
): Promise<{ batchId: string; batch: any[] } | null | "stale"> => {
	if (!readBox(stateDb(home), String(cid)).length) return expect ? "stale" : null;
	return runTxAsync(home, (db): { batchId: string; batch: any[] } | null | "stale" => {
		const key = String(cid);
		const box = readBox(db, key);
		if (expect) {
			if (boxFingerprint(box) !== expect.fingerprint) return "stale";
			gateInTx(db, bbIdsOf(box), "woken", expect.gate);
		}
		if (!box.length) return null;
		if (askAt !== undefined) {
			const existingAsk = box.find((l) => typeof l?.batchId === "string" && l.batchId && l.data?.kind === "ask")?.batchId as string | undefined;
			if (existingAsk) {
				const slice = box.filter((l) => l?.batchId === existingAsk);
				if (askAt - oldestAsk(slice) < 30_000 || !reserve(key, existingAsk, askAt, slice, home)) return null;
				return { batchId: existingAsk, batch: slice };
			}
			const unstamped = box.filter((l) => !(typeof l?.batchId === "string" && l.batchId));
			if (!unstamped.length || askAt - oldestAsk(unstamped) < 30_000) return null;
			const batchId = randomUUID();
			if (!reserve(key, batchId, askAt, unstamped, home)) return null;
			const stamped: any[] = [];
			const nextBox = box.map((l) => {
				if (typeof l?.batchId === "string" && l.batchId) return l;
				const s = { ...l, id: l?.id ?? randomUUID(), batchId };
				stamped.push(s);
				return s;
			});
			db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(
				STORE,
				key,
				JSON.stringify(nextBox),
				Date.now(),
			);
			return { batchId, batch: stamped };
		}
		const existing = box.find((l) => typeof l?.batchId === "string" && l.batchId)?.batchId as string | undefined;
		if (existing) {
			return { batchId: existing, batch: box.filter((l) => l?.batchId === existing) };
		}
		const batchId = randomUUID();
		const stamped = box.map((l) => ({ ...l, id: l?.id ?? randomUUID(), batchId }));
		db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(
			STORE,
			key,
			JSON.stringify(stamped),
			Date.now(),
		);
		return { batchId, batch: stamped };
	});
};

// Atomically removes the confirmed batch from log_state and updates its blackboard rows in one SQLite transaction,
// leaving any concurrently-arrived letters (without this batchId) untouched.
const ackBatch = async (cid: number | string, batchId: string, batch: any[], home?: string, now = Date.now(), present?: Set<string>) => {
	const changed = await runTxAsync(home, (db) => {
		const key = String(cid);
		const box = readBox(db, key);
		if (!box.some(l => l?.batchId === batchId)) return false; // late duplicate ack
		const wake = wakeOf(key, home);
		if (wake?.batchId === batchId) {
			const requestId = `mail:${batchId}`;
			set(WAKES, key, { ...wake, batchId: undefined, lease: 0, failures: 0,
				receipt: { requestId, admittedAt: now } }, home);
		}
		const rest = box.filter((l) => l?.batchId !== batchId);
		// Drained letters keep their admission evidence, pointing at the Pi requestId that holds them (their own id
		// if Pi already admitted them directly, otherwise the batch's mail:<batchId>).
		for (const l of box) {
			if (l?.batchId !== batchId || typeof l?.id !== "string") continue;
			const prior = admissionIn(db, key, l.id);
			if (!prior) continue;
			const deliveryRequestId = present?.has(l.id) ? l.id : `mail:${batchId}`;
			const next: MailAdmission = { ...prior, deliveredAt: now, deliveryRequestId };
			db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(ADMIT, admitKey(key, l.id), JSON.stringify(next), now);
		}
		if (rest.length) {
			db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(
				STORE,
				key,
				JSON.stringify(rest),
				now,
			);
		} else {
			db.prepare("DELETE FROM log_state WHERE store = ? AND key = ?").run(STORE, key);
		}
		// Forward-only receipts: submitted only from a gate state, read only from a gate state or submitted.
		const ids = bbIdsOf(batch);
		if (ids.length) {
			const marks = ids.map(() => "?").join(",");
			try {
				if (wake?.batchId === batchId) {
					db.prepare(`UPDATE blackboard SET status = 'submitted' WHERE id IN (${marks}) AND status IN ('open', 'plugged', 'woken')`).run(...ids);
				} else {
					db.prepare(`UPDATE blackboard SET status = 'read', read_at = ? WHERE id IN (${marks}) AND status IN ('open', 'plugged', 'woken', 'submitted')`).run(now, ...ids);
				}
			} catch {}
		}
		return true;
	});
	if (changed) notifyMail(cid);
};

// Drains pending batches for `cid` sequentially with crash-safe retain-until-confirmed semantics and idempotent requestId.
export const flushMailbox = async ({
	cid,
	home,
	deliver,
	format = letters,
	askAt,
	expect,
	alreadyIn,
}: {
	cid: number | string;
	home?: string;
	deliver: (cid: number | string, text: string, box: any[], requestId: string) => unknown;
	format?: (box: any[]) => string;
	askAt?: number;
	expect?: { fingerprint: string; gate: GateResult };
	// Letter ids the target conversation already holds under their own Pi requestId (e.g. a tell replayed as a direct
	// submit after it was mailed): those letters are acknowledged without a second delivery.
	alreadyIn?: (cid: number | string, batch: any[]) => Promise<Iterable<string>> | Iterable<string>;
}): Promise<number> => {
	const lockKey = `${home ?? ""}::${String(cid)}`;
	const prev = inFlight.get(lockKey);
	if (prev && askAt !== undefined) return 0;
	let delivered = 0;
	const run = (async () => {
		if (prev) await prev.catch(() => {});
		let guard = expect;
		while (true) {
			const claimed = await claimBatch(cid, home, askAt, guard);
			guard = undefined; // only the triaged snapshot is checked; later batches drain as usual
			if (!claimed || claimed === "stale" || !claimed.batch.length) break;
			const requestId = `mail:${claimed.batchId}`;
			let present: Set<string> | undefined;
			try {
				present = alreadyIn ? new Set(await alreadyIn(cid, claimed.batch)) : undefined;
				const fresh = present?.size ? claimed.batch.filter((l) => !present!.has(String(l?.id ?? ""))) : claimed.batch;
				if (fresh.length) await deliver(cid, format(fresh), fresh, requestId);
			} catch (error) {
				if (askAt !== undefined) await failedWake(String(cid), askAt, home);
				throw error;
			}
			await ackBatch(cid, claimed.batchId, claimed.batch, home, Date.now(), present);
			delivered += claimed.batch.length;
			if (askAt !== undefined) break; // arrivals during submit wait for the hook or next sweep
		}
	})();
	inFlight.set(lockKey, run);
	try {
		await run;
		return delivered;
	} finally {
		if (inFlight.get(lockKey) === run) inFlight.delete(lockKey);
	}
};

// Layer 3 Bradley operad plug gate (●) over queued mailbox letters:
//   - explicit `ask` -> wake immediately (100% ask recall)
//   - all `fyi` -> plug into Layer 1 blackboard at $0 (rides next natural wake, never cold-wakes Layer 4)
//   - `report`/untagged -> Tier 3a local $0 d1-2B (if LOG_D1_URL) -> Tier 3b cloud gemini-decision-2 (pWake < 0.50 -> plug ●)
const triageMailbox = async (
	cid: string,
	box: any[],
	ageMs: number,
	classify?: (ctx: any, timeoutMs?: number) => Promise<any>,
	localClassify = makeLocalD1Classifier(),
	home?: string,
): Promise<GateResult> => {
	const hasAsk = box.some((l) => l.data?.kind === "ask");
	if (hasAsk) return { action: "wake", tier: "typed_ask", p: 1, cost: 0, ms: 0 };
	if (box.every((l) => l.data?.kind === "fyi")) return { action: "plug", tier: "typed_fyi", p: 0, cost: 0, ms: 0 };

	const combined = box.map((l) => `[${l.data?.kind ?? "untagged"} from ${l.data?.by ?? l.by ?? "?"}] ${String(l.text ?? "").slice(0, 1200)}`).join("\n\n");
	const cloudClassify = classify
		? async () => {
				const t0 = Date.now();
				const res = await classify(
					{
						state: {
							receiver_thread: Number(cid),
							waiting_hours: +(ageMs / 3_600_000).toFixed(2),
							letters: box.map((l) => ({ kind: l.data?.kind ?? "untagged", from: l.data?.by ?? l.by, text: String(l.text ?? "").slice(0, 1200) })),
						},
						questions: {
							needs_wake: {
								type: "bool",
								instructions:
									"Does this mailbox require waking an idle frontier LLM thread right now (ask, question, bug, blocker, conflict, or decision), or can it stay plugged in the SQLite blackboard until the next natural wake?",
								criteria: {
									true: "Contains an active ask, question, bug, blocker, conflict, or decision needed from the receiver.",
									false: "Routine FYI, completion report, status update, or passive context safe to plug in the blackboard.",
								},
							},
						},
					},
					2000,
				);
				const w = res?.answers?.needs_wake;
				if (w?.probability === undefined) return null;
				return {
					p: Number(w.probability),
					cost: Number(res.usage?.cost?.total ?? 0),
					ms: Date.now() - t0,
				};
			}
		: undefined;

	const gate = await bradleyGate(
		{ kind: "report", topic: "mail", text: combined },
		{ localClassify, cloudClassify, policy: { lo1: 0.25, hi1: 0.80, th2: 0.50, directAsk: true } },
	);
	try {
		if (home) {
			appendFileSync(
				`${home}/mail-triage.jsonl`,
				JSON.stringify({
					at: Date.now(),
					cid: Number(cid),
					count: box.length,
					ageH: +(ageMs / 3_600_000).toFixed(2),
					action: gate.action,
					tier: gate.tier,
					pWake: +gate.p.toFixed(3),
					cost: +gate.cost.toFixed(6),
				}) + "\n",
			);
		}
	} catch {}
	return gate;
};

// Bounded delivery for actionable mail (maxAge = 6 h); Bradley-plugged fyi/reports stay in the Layer 1 blackboard
// and ride the thread's next natural wake (user message, ask, job note, daily round) with zero Layer 4 cold wake.
export const sweepMail = async ({ deliver, home, exclude = new Set<string>(), classify = undefined, localClassify = undefined, maxAge = 6 * 3_600_000, now = Date.now(), alreadyIn = undefined }: any) => {
	for (const [cid, raw] of entries(STORE, home)) {
		const box = letterBox(raw);
		if (exclude.has(cid) || !box.length) continue;
		// Age comes from letters with a finite send time only: a malformed/legacy entry with no timestamp must not make
		// a fresh letter beside it look hours old. It waits with them and is delivered when they come due. A mailbox
		// whose letters all lack a finite time counts as old (bounded schedule, never stranded).
		const times = box.map((l) => finiteAt(l.at) ?? finiteAt(l.data?.at)).filter((t): t is number => t !== undefined);
		const oldest = times.length ? Math.min(...times) : 0;
		const waitMs = now - oldest;
		if (waitMs < maxAge) continue;
		// Already plugged for this exact mailbox snapshot — wait for a new letter or natural wake.
		if (box.at(-1)?.plugged === box.length) continue;

		// The classifier awaits (local d1, cloud): the mailbox may be flushed, replaced or grown meanwhile. The decision
		// applies only to this exact snapshot, re-checked inside the write transaction that records it.
		const fingerprint = boxFingerprint(box);
		const gate = await triageMailbox(cid, box, waitMs, classify, localClassify ?? makeLocalD1Classifier(), home);
		if (gate.action === "plug") {
			try {
				const plugged = await runTxAsync(home, (db) => {
					const latest = readBox(db, cid);
					if (!latest.length || boxFingerprint(latest) !== fingerprint) return false; // stale: leave the new mailbox alone
					gateInTx(db, bbIdsOf(latest), "plugged", gate);
					latest[latest.length - 1] = { ...latest[latest.length - 1], plugged: latest.length };
					db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(STORE, cid, JSON.stringify(latest), Date.now());
					return true;
				});
				if (plugged) notifyMail(cid);
			} catch (e: any) {
				console.error(`log: mail triage for ${cid} not recorded; re-triaged next sweep:`, e?.message ?? e);
			}
			continue;
		}
		try {
			await flushMailbox({
				cid,
				home,
				deliver,
				format: (got) => `[mail · waited over ${Math.round(maxAge / 3_600_000)} h]\n${letters(got)}`,
				expect: { fingerprint, gate },
				alreadyIn,
			});
		} catch (e: any) {
			console.error(`log: old mail for ${cid} not delivered; retained in mailbox:`, e?.message ?? e);
		}
	}
};

// One message holding every letter, oldest first.
export const letters = (box: any[]): string =>
	box.length === 1
		? box[0].text
		: `${box.length} messages from other threads, read now:\n\n${box.map((l: any, i: number) => `${i + 1}. ${l.text}`).join("\n\n")}`;

// deliver(cid, text, box, requestId): durably submits the mail into the thread's running work (a steer). home: log's folder.
type AlreadyIn = (cid: number | string, batch: any[]) => Promise<Iterable<string>> | Iterable<string>;
export const mailHook = ({ deliver, home, alreadyIn }: { deliver: (cid: number | string, text: string, box: any[], requestId: string) => unknown; home?: string; alreadyIn?: AlreadyIn }) =>
	hook(GenerationTask, {
		beforeRequest: async (_request, api) => {
			try {
				await flushMailbox({ cid: api.conversationId, home, deliver, alreadyIn });
			} catch (e: any) {
				console.error(`log: mail for ${api.conversationId} not delivered; retained in mailbox:`, e?.message ?? e);
			}
			return undefined;
		},
	});

const oldestAsk = (box: any[]): number =>
	box.reduce((at, l) => l?.data?.kind === "ask" && Number.isFinite(l.at) ? Math.min(at, l.at) : at, Infinity);

// One existing timer. Rotate attempted owners behind untouched ones, including on failed submits.

export const mailer = ({ conversation, kind, home, ctx, classify = undefined, askMode = "off", askOwners = "" }: any) => {
	const deliver = async (cid: number | string, text: string, box: any[], requestId: string) => {
		const conv = await conversation(Number(cid));
		if (!conv) throw new Error(`conversation ${cid} not found`);
		await conv.submit(
			{
				type: "input",
				content: text,
				entry: {
					kind,
					data: {
						text,
						at: Date.now(),
						by: "mail",
						requestId,
						letters: box.map((l: any) => ({
							...(l.data ?? { by: l.by, at: l.at }),
							...(l?.id ? { mailId: l.id } : {}),
							...(typeof l?.bbId === "number" ? { bbId: l.bbId } : {}),
						})),
					},
				},
				whenBusy: "steer",
				requestId,
			},
			ctx,
		);
	};
	// Pi's request-id domain, rechecked at drain time: a letter whose own id (a tell's requestId) the target already
	// admitted as a direct submission is not delivered again inside a mail batch.
	const alreadyIn: AlreadyIn = async (cid, batch) => {
		const ids = [...new Set(batch.map((l: any) => l?.id).filter((id: unknown): id is string => typeof id === "string" && id.length > 0))];
		if (!ids.length) return [];
		const conv = await conversation(Number(cid));
		if (!conv || typeof conv.commit !== "function") return [];
		return conv.commit(async (tx: any) => {
			const found: string[] = [];
			for (const id of ids) if (await tx.submissionByRequest(conv.id, id)) found.push(id);
			return found;
		}, ctx);
	};
	const owners = new Set<string>(String(askOwners).split(",").filter(Boolean));
	const enabled = owners.size > 0 && (askMode === "canary" || askMode === "shadow");
	let legacyAt = Date.now() + 10 * minute;
	let active = 0;
	const sweep = async (now = Date.now()) => {
		if (!enabled) return sweepMail({ deliver, home, classify, now, alreadyIn });
		const tasks: Promise<unknown>[] = [];
		if (now >= legacyAt) {
			legacyAt = now + 10 * minute;
			tasks.push(sweepMail({ deliver, home, classify, now, alreadyIn, exclude: askMode === "canary" ? owners : undefined }));
		}
		const due = [...owners].map(cid => {
			const first = oldestAsk(mailbox(cid, home));
			return { cid, first, priority: Math.max(wakeOf(cid, home)?.at ?? 0, first) };
		}).filter(item => now - item.first >= 30_000).sort((a, b) => a.priority - b.priority);
		if (askMode === "shadow") {
			if (due.length) console.log("log: eligible queued ask owners", due.length);
		} else for (const { cid } of due) {
			if (active >= 4) break;
			if (inFlight.has(`${home ?? ""}::${cid}`)) continue;
			active++;
			const task = flushMailbox({ cid, home, deliver, askAt: now, alreadyIn })
				.catch((e) => console.error(`log: mail for ${cid} retained:`, e?.message ?? e))
				.finally(() => { active--; });
			tasks.push(task);
			// A denied reservation returns immediately. Avoid starving later eligible owners.
			if (wakeOf(cid, home)?.at !== now) await task;
		}
		await Promise.all(tasks);
	};
	const tick = () => sweep().catch((e) => console.log("log: mail sweep failed", e?.message ?? e));
	const deliverNow = (cid: number | string) => flushMailbox({ cid, home, deliver, alreadyIn });
	return { hook: mailHook({ home, deliver, alreadyIn }), sweep, deliverNow, start: () => setInterval(tick, enabled ? minute : 10 * minute).unref() };
};
