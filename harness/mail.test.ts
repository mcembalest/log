import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { query as queryBlackboard } from "../server/blackboard.ts";
import { flushMailbox, mailbox, mailer, onMailChange, pendingMail, post, sweepMail } from "./mail.ts";
import { set as setState } from "../server/state.ts";

const openHarness = async (dbPath: string) =>
	Harness.open(await openNodeSqliteStorage(dbPath), { models: createModels({}), registry: createRegistry() }, BACKGROUND_CONTEXT);

const mailEntries = async (h: any, conv: any) => {
	const page = await conv.entries({}, 100, undefined, BACKGROUND_CONTEXT);
	const placed = page.items.filter((e: any) => e.kind === "log.third").map((e: any) => e.data?.text);
	const inbox = (await h.snapshot(InboxDoc, conv.id, BACKGROUND_CONTEXT))?.items ?? [];
	const queued = inbox.filter((i: any) => i.entry?.kind === "log.third").map((i: any) => i.entry?.data?.text);
	return [...placed, ...queued];
};

test("inter-thread mail: retains across pre-submit failure, deduplicates post-commit crash across restart, preserves concurrent post", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-test-"));
	const dbPath = join(home, "log.sqlite");
	try {
		let h = await openHarness(dbPath);
		let root = await h.root(BACKGROUND_CONTEXT);
		const cid = root.id;

		post(cid, { text: "letter-1", at: 1000, data: { from: 25243, kind: "ask", text: "letter-1" } }, home);
		assert.equal(mailbox(cid, home).length, 1);
		assert.equal(queryBlackboard({ toThread: cid, status: "open" }, home).length, 1);

		// 1. Failure BEFORE submission: mail MUST remain in mailbox AND unread in blackboard
		await assert.rejects(
			() =>
				flushMailbox({
					cid,
					home,
					deliver: async () => {
						throw new Error("simulated crash before submit");
					},
				}),
			/simulated crash before submit/,
		);
		assert.equal(mailbox(cid, home).length, 1);
		assert.equal(queryBlackboard({ toThread: cid, status: "open" }, home).length, 1);
		assert.equal((await mailEntries(h, root)).length, 0);

		// 2. Crash AFTER durable pi-durable submit commits, BEFORE mailbox ack!
		await assert.rejects(
			() =>
				flushMailbox({
					cid,
					home,
					deliver: async (_cid, text, box, requestId) => {
						await root.submit(
							{
								type: "input",
								content: text,
								entry: { kind: "log.third", data: { text, at: 2000, by: "mail", letters: box.map((l) => l.data) } },
								whenBusy: "steer",
								requestId,
							},
							BACKGROUND_CONTEXT,
						);
						throw new Error("simulated crash after submit before ack");
					},
				}),
			/simulated crash after submit before ack/,
		);
		// Committed in pi-durable, still retained in mailbox & unread in blackboard
		assert.equal((await mailEntries(h, root)).length, 1);
		assert.equal(mailbox(cid, home).length, 1);
		assert.equal(queryBlackboard({ toThread: cid, status: "open" }, home).length, 1);

		// 3. Server restarts AND a second letter arrives concurrently before retry!
		await h.close(BACKGROUND_CONTEXT);
		h = await openHarness(dbPath);
		root = await h.root(BACKGROUND_CONTEXT);
		post(cid, { text: "letter-2", at: 3000, data: { from: 16685, kind: "ask", text: "letter-2" } }, home);
		assert.equal(mailbox(cid, home).length, 2);

		// Retry via normal mailer deliver: batch 1 hits pi-durable requestId dedup (NO duplicate!) and acks atomically;
		// batch 2 (letter-2) is delivered once cleanly.
		const m = mailer({
			conversation: async () => root,
			kind: "log.third",
			home,
			ctx: BACKGROUND_CONTEXT,
		});
		// Exercise flushMailbox with the real pi-durable requestId submit path
		const deliveredCount = await flushMailbox({
			cid,
			home,
			deliver: async (_cid, text, box, requestId) => {
				await root.submit(
					{
						type: "input",
						content: text,
						entry: { kind: "log.third", data: { text, at: 4000, by: "mail", letters: box.map((l) => l.data) } },
						whenBusy: "steer",
						requestId,
					},
					BACKGROUND_CONTEXT,
				);
			},
		});
		assert.equal(deliveredCount, 2);
		assert.equal(mailbox(cid, home).length, 0);
		assert.equal(queryBlackboard({ toThread: cid, status: "open" }, home).length, 0);
		assert.equal(queryBlackboard({ toThread: cid, status: "read" }, home).length, 2);

		// EXACTLY 2 entries total in pi-durable (letter-1 once, letter-2 once — ZERO duplicates, ZERO losses!)
		const texts = (await mailEntries(h, root)).sort();
		assert.deepEqual(texts, ["letter-1", "letter-2"]);
		assert.ok(m.hook);

		// 4. Concurrent post() arriving DURING deliver() must be preserved and drained cleanly
		post(cid, { text: "letter-3", at: 5000, data: { from: 16703, kind: "fyi", text: "letter-3" } }, home);
		let postedMidFlight = false;
		const count2 = await flushMailbox({
			cid,
			home,
			deliver: async (_cid, text, box, requestId) => {
				if (!postedMidFlight) {
					postedMidFlight = true;
					post(cid, { text: "letter-4", at: 6000, data: { from: 16703, kind: "fyi", text: "letter-4" } }, home);
				}
				await root.submit(
					{
						type: "input",
						content: text,
						entry: { kind: "log.third", data: { text, at: 6000, by: "mail", letters: box.map((l) => l.data) } },
						whenBusy: "steer",
						requestId,
					},
					BACKGROUND_CONTEXT,
				);
			},
		});
		assert.equal(count2, 2);
		assert.equal(mailbox(cid, home).length, 0);
		assert.equal((await mailEntries(h, root)).length, 4);

		await h.close(BACKGROUND_CONTEXT);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("artifact tell → idle mailbox → one durable admission for a burst; quiet traffic stays queued", async () => {
	const home = mkdtempSync(join(tmpdir(), "ask-test-"));
	const old = process.env.LOG_HOME;
	process.env.LOG_HOME = home;
	const h = await openHarness(join(home, "log.sqlite"));
	try {
		const { artifactTool } = await import("../files/tool.ts");
		const root = await h.root(BACKGROUND_CONTEXT);
		const cid = root.id;
		const api = { conversationId: 999, conversation: async () => root, snapshot: async () => ({ root: 999, items: [], rooms: [] }) };
		const tell = (kind: string) => (artifactTool as any).execute({ action: "tell", id: cid, text: "check", kind }, api, BACKGROUND_CONTEXT);
		const opts = { home, conversation: async () => root, kind: "log.third", ctx: BACKGROUND_CONTEXT };
		const m = mailer({ ...opts, askMode: "canary", askOwners: String(cid) });
		await tell("report");
		await tell("fyi");
		await m.sweep(Date.now() + 7 * 3600000);
		assert.equal(mailbox(cid, home).length, 2);
		await tell("ask");
		await tell("ask");
		const at = mailbox(cid, home)[2].at;
		await mailer(opts).sweep(at + 300000);
		await m.sweep(at + 29999);
		assert.equal(mailbox(cid, home).length, 4);
		const queued = mailbox(cid, home);
		await m.sweep(at + 30000);
		const page = await root.entries({}, 50, undefined, BACKGROUND_CONTEXT);
		const inbox = (await h.snapshot(InboxDoc, cid, BACKGROUND_CONTEXT))?.items ?? [];
		const entry = [...page.items, ...inbox.map(i => i.entry)].find(e => e?.kind === "log.third");
		const data = entry?.data as any;
		assert.match(data.requestId, /^mail:/);
		assert.deepEqual(data.letters.map((l: any) => [l.mailId, l.bbId]), queued.map(l => [l.id, l.bbId]));
		const submitted = queryBlackboard({ toThread: cid, status: "submitted" }, home);
		assert.equal(submitted.length, 4);
		assert.ok(submitted.every(row => row.readAt === null));
		assert.equal(mailbox(cid, home).length, 0);
		assert.equal((await mailEntries(h, root)).length, 1);
		assert.equal(queryBlackboard({ toThread: cid, status: "open" }, home).length, 0);
	} finally {
		if (old === undefined) delete process.env.LOG_HOME;
		else process.env.LOG_HOME = old;
		await h.close(BACKGROUND_CONTEXT);
		rmSync(home, { recursive: true, force: true });
	}
});

test("bounded sweep rotates owners, skips in-flight, retries sticky IDs and leaves late reports passive", async () => {
	const home = mkdtempSync(join(tmpdir(), "ask-limit-"));
	try {
		for (let i = 1; i <= 6; i++) post(i, { text: "ask", at: 1, data: { kind: "ask" } }, home);
		const calls = new Map<number, string>();
		let fail = true;
		const m = mailer({ home, askMode: "canary", askOwners: "1,2,3,4,5,6", conversation: (cid: number) => ({
			submit: async ({ requestId }: any) => {
				if (calls.has(cid)) assert.equal(requestId, calls.get(cid));
				calls.set(cid, requestId);
				if (fail) throw new Error("test failure");
				post(cid, { text: "late", at: 2, data: { kind: "report" } }, home);
			},
		}) });
		await Promise.all([m.sweep(60000), m.sweep(60000)]);
		assert.equal(calls.size, 4);
		fail = false;
		await m.sweep(120000);
		assert.equal(calls.size, 6);
		await m.sweep(180000);
		await m.sweep(240000);
		for (const cid of calls.keys()) assert.deepEqual(mailbox(cid, home).map(l => l.text), ["late"]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("a slow submit holds its slot across ticks without blocking other owners", async () => {
	const home = mkdtempSync(join(tmpdir(), "ask-slow-"));
	let release!: () => void;
	const slow = new Promise<void>((resolve) => { release = resolve; });
	const seen: number[] = [];
	try {
		const m = mailer({ home, askMode: "canary", askOwners: "1,2,3,4,5,6", conversation: (cid: number) => ({
			submit: () => { seen.push(cid); if (cid === 1) return slow; },
		}) });
		const ask = (cid: number) => post(cid, { text: "ask", at: cid, data: { kind: "ask" } }, home);
		ask(1);
		const pending = m.sweep(60000);
		for (let i = 2; i <= 5; i++) ask(i);
		await m.sweep(120000);
		release();
		await pending;
		assert.deepEqual(seen, [1, 2, 3, 4]);
		await m.sweep(180000);
		assert.deepEqual(seen, [1, 2, 3, 4, 5]);
	} finally {
		release();
		rmSync(home, { recursive: true, force: true });
	}
});

test("owner selection, shadow and rollback preserve legacy delivery for other owners", async () => {
	const home = mkdtempSync(join(tmpdir(), "ask-policy-"));
	const { conf, change } = await import("../server/config.ts");
	try {
		const seen: number[] = [];
		assert.equal(conf("threads.askMode", home), "off");
		for (const value of ["0", "1, 2", "-1", "1,", "1e2"]) {
			assert.throws(() => change({ set: { "threads.askOwners": value } }, "test", home));
		}
		change({ set: { "threads.askOwners": "1", "threads.askMode": "shadow" } }, "test", home);
		const open = () => mailer({ home, askMode: conf("threads.askMode", home), askOwners: conf("threads.askOwners", home),
			conversation: (id: number) => ({ submit: () => seen.push(id) }) });
		const at = Date.now();
		for (const cid of [1, 2]) post(cid, { text: "q", at, data: { kind: "ask" } }, home);
		await open().sweep(at + 60000);
		assert.equal(seen.length, 0);
		assert.equal(mailbox(1, home)[0].batchId, undefined);
		change({ set: { "threads.askMode": "canary" } }, "test", home);
		const canary = open();
		await canary.sweep(at + 60000);
		assert.deepEqual(seen, [1]);
		post(1, { text: "quiet", at, data: { kind: "report" } }, home);
		await canary.sweep(at + 7 * 3600000);
		assert.deepEqual(seen, [1, 2]);
		assert.equal(mailbox(1, home).length, 1);
		change({ set: { "threads.askMode": "off" } }, "test", home);
		post(1, { text: "ask", at, data: { kind: "ask" } }, home);
		await open().sweep(at + 60000);
		assert.equal(mailbox(1, home).length, 2);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("retry backoff, admission receipt, per-origin loop brake and destination ceiling survive mailer recreation", async () => {
	const home = mkdtempSync(join(tmpdir(), "ask-restart-"));
	const { get } = await import("../server/state.ts");
	try {
		const ids: string[] = [];
		const ask = (by = "loop-sender", at = 1) => post(1, { at, by, text: `ask from ${by}`, data: { kind: "ask", by } }, home);
		let failCount = 3; // 3 transient failures -> must still succeed on 4th attempt via exponential backoff (1m, 2m, 4m)
		const tick = (minutes: number) => mailer({ home, askMode: "canary", askOwners: "1",
			conversation: () => ({ submit: ({ requestId }: any) => {
				ids.push(requestId);
				if (failCount > 0) { failCount--; throw new Error("transient"); }
			} }) }).sweep(minutes * 60000);
		ask("loop-sender", 1);
		await tick(1); // fail 1 -> next=2m
		await tick(2); // fail 2 -> next=4m
		await tick(3); // skipped (next=4m)
		assert.equal(ids.length, 2);
		assert.equal(get("mail-wake", "1", null, home).receipt, undefined);
		await tick(4); // fail 3 -> next=8m
		assert.equal(ids.length, 3);
		await tick(7); // skipped (next=8m)
		await tick(8); // succeeds on 4th attempt with identical sticky requestId!
		assert.equal(ids.length, 4);
		assert.equal(new Set(ids).size, 1);
		assert.equal(get("mail-wake", "1", null, home).receipt.requestId, ids[0]);

		// Two more fresh asks from loop-sender reach per-origin limit (3 in 15m).
		ask("loop-sender", 8 * 60000);
		await tick(9);
		ask("loop-sender", 9 * 60000);
		await tick(10);
		assert.equal(mailbox(1, home).length, 0);

		// 4th fresh ask from loop-sender is blocked by per-origin brake, while an unrelated sender still wakes immediately.
		ask("loop-sender", 10 * 60000);
		await tick(11);
		assert.equal(mailbox(1, home).length, 1);
		ask("other-sender", 10 * 60000);
		await tick(12);
		assert.equal(mailbox(1, home).length, 0);

		// Destination ceiling (6 fresh batches / 15m) bounds multi-sender storms.
		ask("sender-c", 12 * 60000);
		await tick(13);
		ask("sender-d", 13 * 60000);
		await tick(14);
		assert.equal(mailbox(1, home).length, 0);
		ask("sender-e", 14 * 60000);
		await tick(15);
		assert.equal(mailbox(1, home).length, 1); // blocked at destination ceiling 6
		await tick(17); // 17m - 1m >= 15m: oldest start ages out -> unblocks cleanly
		assert.equal(mailbox(1, home).length, 0);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("passive-only previously claimed batch does not delay a newly arriving ask and preserves sticky IDs", async () => {
	const home = mkdtempSync(join(tmpdir(), "ask-passive-sticky-"));
	try {
		// 1. A natural wake stamps a passive-only fyi batch B1 and fails before ack.
		post(1, { at: 1, by: "room 2", text: "old fyi", data: { kind: "fyi", by: "room 2" } }, home);
		let passiveBatchId = "";
		await assert.rejects(() => flushMailbox({
			cid: 1,
			home,
			deliver: (_cid, _text, _box, requestId) => {
				passiveBatchId = requestId;
				throw new Error("interrupted before ack");
			},
		}));
		assert.match(passiveBatchId, /^mail:/);
		const stampedPassive = mailbox(1, home);
		assert.equal(stampedPassive.length, 1);
		assert.equal(`mail:${stampedPassive[0].batchId}`, passiveBatchId);

		// 2. Passive-only mailbox alone must still not wake under canary.
		const delivered: { requestId: string; texts: string[] }[] = [];
		let failAsk = true;
		const m = mailer({ home, askMode: "canary", askOwners: "1", conversation: () => ({
			submit: ({ requestId, entry }: any) => {
				delivered.push({ requestId, texts: entry.data.letters.map((l: any) => l.text ?? l.kind) });
				if (failAsk) { failAsk = false; throw new Error("transient ask failure"); }
			},
		}) });
		await m.sweep(60000);
		assert.equal(delivered.length, 0);

		// 3. A new unstamped ask arrives behind B1 -> claims fresh B2 at 30s, retries stickily on failure,
		//    and leaves B1 intact with its original sticky batchId!
		post(1, { at: 60000, by: "main", text: "urgent ask", data: { kind: "ask", by: "main" } }, home);
		await m.sweep(120000); // claims B2, throws transient error
		assert.equal(delivered.length, 1);
		assert.notEqual(delivered[0].requestId, passiveBatchId);
		const afterFail = mailbox(1, home);
		assert.equal(afterFail.length, 2);
		assert.equal(`mail:${afterFail[0].batchId}`, passiveBatchId);
		assert.equal(`mail:${afterFail[1].batchId}`, delivered[0].requestId);

		await m.sweep(180000); // retries B2 with exact same sticky requestId and succeeds
		assert.equal(delivered.length, 2);
		assert.equal(delivered[1].requestId, delivered[0].requestId);
		const remaining = mailbox(1, home);
		assert.equal(remaining.length, 1);
		assert.equal(`mail:${remaining[0].batchId}`, passiveBatchId);

		// 4. Subsequent natural wake (beforeRequest) drains B1 with its original sticky requestId.
		const naturalIds: string[] = [];
		await flushMailbox({
			cid: 1,
			home,
			deliver: (_cid, _text, _box, requestId) => { naturalIds.push(requestId); },
		});
		assert.deepEqual(naturalIds, [passiveBatchId]);
		assert.equal(mailbox(1, home).length, 0);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("pendingMail and onMailChange track queued letters, sender metadata, and ack notifications", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-pending-"));
	try {
		const changes: number[] = [];
		const off = onMailChange((id) => changes.push(id));
		post(
			42,
			{
				by: 'artifact 16703 "Artifacts"',
				at: 1000,
				text: "(fyi) queued update",
				data: {
					from: 16703,
					kind: "fyi",
					text: "(fyi) queued update",
					refs: [{ ref: "artifact:16703", ok: true, why: "exists" }],
				},
			},
			home,
		);
		const queued = pendingMail(42, home);
		assert.equal(queued.length, 1);
		assert.equal(queued[0].from, 16703);
		assert.equal(queued[0].kind, "fyi");
		assert.equal(queued[0].by, 'artifact 16703 "Artifacts"');
		assert.equal(queued[0].plugged, false);
		assert.equal(queued[0].refs.length, 1);
		assert.equal(typeof queued[0].bbId, "number");
		assert.deepEqual(changes, [42]);

		await flushMailbox({ cid: 42, home, deliver: async () => {} });
		assert.equal(pendingMail(42, home).length, 0);
		assert.deepEqual(changes, [42, 42]);
		off();

		post(42, { by: "main", at: 2000, text: "after unsubscribe", data: { kind: "fyi" } }, home);
		assert.deepEqual(changes, [42, 42]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("post: exact-id retries are idempotent and distinct letters without dedupKey are never suppressed", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-dedup-id-"));
	try {
		const a = post(7, { id: "tell:1:c1", at: 1000, text: "same words", data: { kind: "fyi" } }, home);
		assert.deepEqual(a, { posted: true, id: "tell:1:c1" });
		assert.deepEqual(post(7, { id: "tell:1:c1", at: 1000, text: "same words", data: { kind: "fyi" } }, home), { posted: false, id: "tell:1:c1", reason: "same_id" });
		// Identical text from another call (or no id at all) is a distinct message: kept.
		assert.equal(post(7, { id: "tell:1:c2", at: 1000, text: "same words", data: { kind: "fyi" } }, home).posted, true);
		assert.equal(post(7, { at: 1000, text: "same words", data: { kind: "fyi" } }, home).posted, true);
		assert.equal(post(7, { at: 1000, text: "same words", data: { kind: "fyi" } }, home).posted, true);
		assert.equal(mailbox(7, home).length, 4);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("post: dedupKey suppresses a recurring letter while one is pending, per receiver, without editing queued letters", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-dedup-key-"));
	try {
		const changes: number[] = [];
		const off = onMailChange((id) => changes.push(id));
		const first = post(8, { at: 1000, text: "daily round: 3 todos open", dedupKey: "round:daily", data: { kind: "report" } }, home);
		assert.equal(first.posted, true);
		const before = JSON.stringify(mailbox(8, home));
		const again = post(8, { at: 2000, text: "daily round: 4 todos open", dedupKey: "round:daily", data: { kind: "report" } }, home);
		assert.deepEqual(again, { posted: false, id: first.id, reason: "dedup_pending" });
		assert.equal(JSON.stringify(mailbox(8, home)), before, "queued letters are untouched");
		assert.deepEqual(changes, [8], "a suppressed post does not notify");
		assert.equal(queryBlackboard({ toThread: 8 }, home).length, 1, "a suppressed post publishes no blackboard row");
		// Another key, or the same key to another receiver, is independent.
		assert.equal(post(8, { at: 2000, text: "watcher", dedupKey: "watch:ci", data: { kind: "report" } }, home).posted, true);
		assert.equal(post(9, { at: 2000, text: "daily round", dedupKey: "round:daily", data: { kind: "report" } }, home).posted, true);
		// Without a cooldown, the key is free again once the pending letter is delivered.
		await flushMailbox({ cid: 8, home, deliver: async () => {} });
		assert.equal(mailbox(8, home).length, 0);
		assert.equal(post(8, { at: 3000, text: "daily round: 2 todos open", dedupKey: "round:daily", data: { kind: "report" } }, home).posted, true);
		assert.equal(mailbox(8, home)[0].dedupKey, "round:daily");
		off();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("post: dedupCooldownMs also suppresses a same-key letter delivered within the window, then allows it", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-dedup-cool-"));
	try {
		const letter = { text: "nightly backup ok", dedupKey: "backup:nightly", dedupCooldownMs: 60_000, data: { kind: "fyi" } };
		const first = post(10, letter, home);
		assert.equal(first.posted, true);
		assert.equal(mailbox(10, home)[0].dedupCooldownMs, undefined, "the cooldown is a posting option, not stored on the letter");
		await flushMailbox({ cid: 10, home, deliver: async () => {} });
		assert.deepEqual(post(10, letter, home), { posted: false, id: first.id, reason: "dedup_cooldown" });
		// Same key without a cooldown only checks pending letters.
		const { dedupCooldownMs: _c, ...noCooldown } = letter;
		assert.equal(post(10, noCooldown, home).posted, true);
		await flushMailbox({ cid: 10, home, deliver: async () => {} });
		// Window elapsed (stamp aged by hand), and a future stamp (clock skew) never suppresses.
		setState("mail-dedup", "10:backup:nightly", { at: Date.now() - 61_000, id: first.id }, home);
		assert.equal(post(10, letter, home).posted, true);
		await flushMailbox({ cid: 10, home, deliver: async () => {} });
		setState("mail-dedup", "10:backup:nightly", { at: Date.now() + 3_600_000, id: "x" }, home);
		assert.equal(post(10, letter, home).posted, true);
		// Non-finite cooldowns are ignored (treated as none).
		await flushMailbox({ cid: 10, home, deliver: async () => {} });
		assert.equal(post(10, { ...letter, dedupCooldownMs: Number.NaN }, home).posted, true);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("malformed mailboxes and non-finite timestamps never crash listing, flush or sweep, nor wake early", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-malformed-"));
	try {
		// post stamps a finite send time when `at` is missing or NaN.
		const before = Date.now();
		post(11, { at: Number.NaN, text: "nan at", data: { kind: "fyi" } }, home);
		post(11, { text: "no at", data: { kind: "fyi" } }, home);
		for (const l of mailbox(11, home)) assert.ok(Number.isFinite(l.at) && l.at >= before);

		// A legacy row holding junk entries and a non-array row.
		setState("mail", "12", [null, 5, "x", [1], { text: "real letter", at: "soon", data: { kind: "fyi", at: 1500 } }], home);
		setState("mail", "13", { not: "an array" }, home);
		assert.equal(mailbox(12, home).length, 1);
		assert.deepEqual(mailbox(13, home), []);
		const pending = pendingMail(12, home);
		assert.equal(pending.length, 1);
		assert.equal(pending[0].at, 1500, "falls back to the finite data.at");
		assert.equal(pending[0].text, "real letter");

		// Sweep: fresh letters (mailbox 11) are not old yet; fyi-only old mail (12) is plugged, never delivered.
		const delivered: (number | string)[] = [];
		await sweepMail({ home, deliver: async (cid: number | string) => void delivered.push(cid), localClassify: undefined, now: Date.now() });
		assert.deepEqual(delivered, []);
		assert.equal(pendingMail(12, home)[0].plugged, true);

		// A flush delivers only real letters.
		const texts: string[] = [];
		await flushMailbox({ cid: 12, home, deliver: async (_c, text) => void texts.push(text) });
		assert.deepEqual(texts, ["real letter"]);
		assert.equal(mailbox(12, home).length, 0);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("passive fyi mail never wakes: sweep plugs it and the ask-owner path ignores it", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-fyi-passive-"));
	try {
		const old = Date.now() - 7 * 3_600_000;
		post(14, { at: old, text: "(fyi) receipt: done", data: { kind: "fyi" } }, home);
		post(14, { at: old, text: "(fyi) more context", data: { kind: "fyi" } }, home);
		const delivered: (number | string)[] = [];
		const deliver = async (cid: number | string) => void delivered.push(cid);
		await sweepMail({ home, deliver, now: Date.now() });
		await sweepMail({ home, deliver, now: Date.now() }); // same snapshot: no re-triage
		assert.deepEqual(delivered, []);
		assert.equal(mailbox(14, home).length, 2);

		let submits = 0;
		const m = mailer({
			home,
			kind: "log.third",
			ctx: BACKGROUND_CONTEXT,
			askMode: "canary",
			askOwners: "14",
			conversation: async () => ({ submit: async () => void submits++ }),
		});
		await m.sweep(Date.now() + 60_000);
		assert.equal(submits, 0, "fyi letters do not qualify for an ask wake");

		// An ask to the same owner does wake (sender-typed), taking the passive letters along.
		post(14, { at: Date.now() - 60_000, text: "(ask) need a decision", data: { kind: "ask", by: "t1" } }, home);
		await m.sweep(Date.now() + 60_000);
		assert.equal(submits, 1);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
