// Messages between threads as mail (docs/threads.md): a tell joins the receiver's current work when it is busy, and
// otherwise waits in its mailbox (log_state "mail", key = conversation id) until it next wakes for another reason (the user,
// a job note, its daily round, an urgent tell). Waking a thread to read a message it could read later was 58% of
// log-thread spend (11-27..12-05). The sender marks a tell `now` when it can't wait (the user is waiting on the answer).
// Delivery retains letters in SQLite until pi-durable confirms submission (with a sticky batchId -> requestId so
// retries across crashes are idempotent), then removes the delivered batch and marks blackboard read in one transaction.
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { GenerationTask, hook } from "@earendil-works/pi-durable";
import { bradleyGate, type GateResult, makeLocalD1Classifier, publish, updateGate } from "../server/blackboard.ts";
import { entries, get, set, stateDb } from "../server/state.ts";

const STORE = "mail";
const inFlight = new Map<string, Promise<void>>();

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

export const mailbox = (cid: number | string, home?: string): any[] => get(STORE, String(cid), [], home);

export const post = (cid: number | string, letter: any, home?: string) => {
	let bbId = letter?.bbId;
	if (!bbId) {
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
				{ home, status: "open", now: letter?.at ?? Date.now() },
			);
			bbId = row.id;
		} catch {}
	}
	const entry = { ...letter, id: letter?.id ?? randomUUID(), ...(bbId ? { bbId } : {}) };
	runTx(home, (db) => {
		const row = db.prepare("SELECT value FROM log_state WHERE store = ? AND key = ?").get(STORE, String(cid)) as { value: string } | undefined;
		const cur: any[] = row ? JSON.parse(row.value) : [];
		db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(
			STORE,
			String(cid),
			JSON.stringify([...cur, entry]),
			Date.now(),
		);
	});
};

// Claims the next pending batch in SQLite without removing it: if a prior attempt already stamped a batchId (and
// crashed before ack), reuses that exact batchId + slice so retries send the identical pi-durable requestId even if
// new letters arrived meanwhile.
const claimBatch = (cid: number | string, home?: string): { batchId: string; batch: any[] } | null =>
	runTx(home, (db) => {
		const key = String(cid);
		const row = db.prepare("SELECT value FROM log_state WHERE store = ? AND key = ?").get(STORE, key) as { value: string } | undefined;
		const box: any[] = row ? JSON.parse(row.value) : [];
		if (!box.length) return null;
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

// Atomically removes the confirmed batch from log_state and marks its blackboard rows read in one SQLite transaction,
// leaving any concurrently-arrived letters (without this batchId) untouched.
const ackBatch = (cid: number | string, batchId: string, batch: any[], home?: string, now = Date.now()) =>
	runTx(home, (db) => {
		const key = String(cid);
		const row = db.prepare("SELECT value FROM log_state WHERE store = ? AND key = ?").get(STORE, key) as { value: string } | undefined;
		const box: any[] = row ? JSON.parse(row.value) : [];
		const rest = box.filter((l) => l?.batchId !== batchId);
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
		const ids = batch.map((l: any) => l?.bbId).filter((id: unknown): id is number => typeof id === "number");
		if (ids.length) {
			try {
				db.prepare(`UPDATE blackboard SET status = 'read', read_at = ? WHERE id IN (${ids.map(() => "?").join(",")}) AND status != 'read'`).run(
					now,
					...ids,
				);
			} catch {}
		}
	});

// Drains pending batches for `cid` sequentially with crash-safe retain-until-confirmed semantics and idempotent requestId.
export const flushMailbox = async ({
	cid,
	home,
	deliver,
	format = letters,
}: {
	cid: number | string;
	home?: string;
	deliver: (cid: number | string, text: string, box: any[], requestId: string) => unknown;
	format?: (box: any[]) => string;
}): Promise<number> => {
	const lockKey = `${home ?? ""}::${String(cid)}`;
	const prev = inFlight.get(lockKey);
	let delivered = 0;
	const run = (async () => {
		if (prev) await prev.catch(() => {});
		while (true) {
			const claimed = claimBatch(cid, home);
			if (!claimed || !claimed.batch.length) break;
			const requestId = `mail:${claimed.batchId}`;
			await deliver(cid, format(claimed.batch), claimed.batch, requestId);
			ackBatch(cid, claimed.batchId, claimed.batch, home);
			delivered += claimed.batch.length;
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
export const sweepMail = async ({ deliver, home, classify = undefined, localClassify = undefined, maxAge = 6 * 3_600_000, now = Date.now() }: any) => {
	for (const [cid, box] of entries(STORE, home)) {
		if (!Array.isArray(box) || !box.length) continue;
		const oldest = Math.min(...box.map((l) => l.at ?? now));
		const waitMs = now - oldest;
		if (waitMs < maxAge) continue;
		// Already plugged for this exact mailbox snapshot — wait for a new letter or natural wake.
		if (box.at(-1)?.plugged === box.length) continue;

		const gate = await triageMailbox(cid, box, waitMs, classify, localClassify ?? makeLocalD1Classifier(), home);
		const bbIds = box.map((l) => l?.bbId).filter((id): id is number => typeof id === "number");
		if (gate.action === "plug") {
			if (bbIds.length) {
				try {
					updateGate(bbIds, "plugged", gate, home);
				} catch {}
			}
			const latest = mailbox(cid, home);
			if (latest.length === box.length) {
				latest[latest.length - 1] = { ...latest[latest.length - 1], plugged: latest.length };
				set(STORE, cid, latest, home);
			}
			continue;
		}
		if (bbIds.length) {
			try {
				updateGate(bbIds, "woken", gate, home);
			} catch {}
		}
		try {
			await flushMailbox({
				cid,
				home,
				deliver,
				format: (got) => `[mail · waited over ${Math.round(maxAge / 3_600_000)} h]\n${letters(got)}`,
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
export const mailHook = ({ deliver, home }: { deliver: (cid: number | string, text: string, box: any[], requestId: string) => unknown; home?: string }) =>
	hook(GenerationTask, {
		beforeRequest: async (_request, api) => {
			try {
				await flushMailbox({ cid: api.conversationId, home, deliver });
			} catch (e: any) {
				console.error(`log: mail for ${api.conversationId} not delivered; retained in mailbox:`, e?.message ?? e);
			}
			return undefined;
		},
	});

// Wiring for log.ts: the hook for the harness, and a 10-minute sweep for old mail once the harness is open.
export const mailer = ({ conversation, kind, home, ctx, classify = undefined }: any) => {
	const deliver = async (cid: number | string, text: string, box: any[], requestId: string) => {
		const conv = await conversation(Number(cid));
		if (!conv) throw new Error(`conversation ${cid} not found`);
		await conv.submit(
			{
				type: "input",
				content: text,
				entry: { kind, data: { text, at: Date.now(), by: "mail", letters: box.map((l: any) => l.data ?? { by: l.by, at: l.at }) } },
				whenBusy: "steer",
				requestId,
			},
			ctx,
		);
	};
	const sweep = () => {
		Promise.resolve(sweepMail({ deliver, home, classify })).catch((e) => console.log("log: mail sweep failed", e?.message ?? e));
	};
	return { hook: mailHook({ home, deliver }), start: () => setInterval(sweep, 600_000).unref() };
};
