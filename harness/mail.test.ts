import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { DatabaseSync } from "node:sqlite";
import { markRead, query as queryBlackboard } from "../server/blackboard.ts";
import { __mailTestHooks, flushMailbox, mailAdmission, mailbox, mailer, onMailChange, pendingMail, post, sweepMail } from "./mail.ts";
import { set as setState, stateDb } from "../server/state.ts";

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

// ---- Adversarial: triage decisions are bound to the exact mailbox snapshot they judged (finding #1) ----

const HOUR = 3_600_000;
const bbStatus = (home: string, id: number) =>
	(stateDb(home).prepare("SELECT status FROM blackboard WHERE id = ?").get(id) as { status: string } | undefined)?.status;
// A local classifier that runs `during` while "thinking" (the window a real d1/cloud call leaves open), then scores p.
const slowClassifier = (p: number, during: () => Promise<void> | void) => async () => {
	await during();
	return { p, cost: 0, ms: 1 };
};

test("race: a stale 0.01 plug decision never plugs a replacement ask that arrived during classification", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-race-plug-"));
	try {
		const cid = 701;
		const old = Date.now() - 7 * HOUR;
		post(cid, { text: "old report", at: old, data: { from: 2, kind: "report", text: "old report" } }, home);
		const oldBb = mailbox(cid, home)[0].bbId as number;
		const delivered: string[] = [];
		await sweepMail({
			home,
			now: Date.now(),
			deliver: async (_c: unknown, text: string) => void delivered.push(text),
			localClassify: slowClassifier(0.01, async () => {
				// Meanwhile: the thread woke naturally (flushing the report) and a new ask arrived, same length.
				await flushMailbox({ cid, home, deliver: async (_c, text) => void delivered.push(`natural:${text}`) });
				post(cid, { text: "new ask", at: old, data: { from: 3, kind: "ask", text: "new ask" } }, home);
			}),
		});
		const box = mailbox(cid, home);
		assert.equal(box.length, 1);
		assert.equal(box[0].text, "new ask");
		assert.equal(box[0].plugged, undefined, "the new ask must not carry the stale plug marker");
		assert.deepEqual(pendingMail(cid, home).map((l) => l.plugged), [false]);
		assert.equal(bbStatus(home, box[0].bbId), "open", "the new ask's receipt is untouched by the stale decision");
		assert.equal(bbStatus(home, oldBb), "read", "the flushed report's receipt stays read (no regress to plugged)");
		assert.deepEqual(delivered, ["natural:old report"]);
		// The next sweep judges the new ask on its own merits and wakes for it.
		await sweepMail({ home, now: Date.now(), deliver: async (_c: unknown, text: string) => void delivered.push(text) });
		assert.equal(delivered.length, 2);
		assert.match(delivered[1], /new ask/);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("race: a stale 0.99 wake decision never wakes on a replacement fyi that arrived during classification", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-race-wake-"));
	try {
		const cid = 702;
		const old = Date.now() - 7 * HOUR;
		post(cid, { text: "old report", at: old, data: { from: 2, kind: "report", text: "old report" } }, home);
		const oldBb = mailbox(cid, home)[0].bbId as number;
		const delivered: string[] = [];
		await sweepMail({
			home,
			now: Date.now(),
			deliver: async (_c: unknown, text: string) => void delivered.push(text),
			localClassify: slowClassifier(0.99, async () => {
				await flushMailbox({ cid, home, deliver: async (_c, text) => void delivered.push(`natural:${text}`) });
				post(cid, { text: "just fyi", at: old, data: { from: 3, kind: "fyi", text: "just fyi" } }, home);
			}),
		});
		assert.deepEqual(delivered, ["natural:old report"], "the sweep must not wake the thread for the replacement fyi");
		const box = mailbox(cid, home);
		assert.equal(box.length, 1);
		assert.equal(box[0].text, "just fyi");
		assert.equal(box[0].batchId, undefined, "the fyi was not claimed");
		assert.equal(bbStatus(home, box[0].bbId), "open", "the fyi's receipt is not marked woken");
		assert.equal(bbStatus(home, oldBb), "read", "the flushed report's receipt stays read (no regress to woken)");
		// The next sweep plugs the fyi at $0 instead of waking.
		await sweepMail({ home, now: Date.now(), deliver: async (_c: unknown, text: string) => void delivered.push(text) });
		assert.equal(delivered.length, 1);
		assert.equal(bbStatus(home, box[0].bbId), "plugged");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("race: a grown mailbox (same letters plus one) is also a different snapshot; the stale decision is dropped", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-race-grow-"));
	try {
		const cid = 703;
		const old = Date.now() - 7 * HOUR;
		post(cid, { text: "report a", at: old, data: { from: 2, kind: "report", text: "report a" } }, home);
		await sweepMail({
			home,
			now: Date.now(),
			deliver: async () => assert.fail("must not deliver"),
			localClassify: slowClassifier(0.01, () => void post(cid, { text: "ask b", at: old, data: { from: 3, kind: "ask", text: "ask b" } }, home)),
		});
		const box = mailbox(cid, home);
		assert.deepEqual(box.map((l) => l.plugged), [undefined, undefined]);
		assert.deepEqual(box.map((l) => bbStatus(home, l.bbId)), ["open", "open"]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("monotone receipts: a read receipt never regresses to plugged or woken when triage settles late on the same snapshot", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-monotone-"));
	try {
		const old = Date.now() - 7 * HOUR;
		// Plug path: the letter's row is read (e.g. surfaced passively) while the classifier runs; the mailbox is unchanged.
		post(704, { text: "report p", at: old, data: { from: 2, kind: "report", text: "report p" } }, home);
		const plugBb = mailbox(704, home)[0].bbId as number;
		await sweepMail({ home, now: Date.now(), deliver: async () => assert.fail("must not deliver"), localClassify: slowClassifier(0.01, () => void markRead([plugBb], home)) });
		assert.equal(mailbox(704, home).at(-1).plugged, 1, "same snapshot: the plug marker applies");
		assert.equal(bbStatus(home, plugBb), "read", "read never regresses to plugged");

		// Wake path: same, with a 0.99 score; delivery proceeds for the unchanged snapshot, the receipt stays read.
		post(705, { text: "report w", at: old, data: { from: 2, kind: "report", text: "report w" } }, home);
		const wakeBb = mailbox(705, home)[0].bbId as number;
		const delivered: string[] = [];
		await sweepMail({ home, now: Date.now(), deliver: async (_c: unknown, t: string) => void delivered.push(t), localClassify: slowClassifier(0.99, () => void markRead([wakeBb], home)) });
		assert.equal(delivered.length, 1);
		assert.equal(bbStatus(home, wakeBb), "read", "read never regresses to woken or submitted");

		// A stale gate write against later terminal states is a no-op too.
		for (const s of ["submitted", "read", "incorporated"]) {
			post(706, { text: `r ${s}`, at: old, data: { from: 2, kind: "report", text: `r ${s}` } }, home);
			const id = mailbox(706, home).at(-1).bbId as number;
			stateDb(home).prepare("UPDATE blackboard SET status = ? WHERE id = ?").run(s, id);
			await sweepMail({ home, now: Date.now(), deliver: async () => {}, localClassify: slowClassifier(0.01, () => {}) });
			assert.equal(bbStatus(home, id), s, `${s} stays ${s}`);
			setState("mail", "706", [], home);
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

// ---- Empty flushes never queue behind a writer (finding #7) ----

test("empty flush answers from a read without waiting on a competing write lock; a non-empty flush rechecks in tx and keeps its sticky batchId", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-lock-"));
	try {
		const cid = 707;
		stateDb(home); // create log.sqlite and log_state
		const other = new DatabaseSync(join(home, "log.sqlite"));
		const hold = (ms: number) => {
			other.exec("BEGIN IMMEDIATE");
			other.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES ('lock-test', 'k', '1', 0)").run();
			return new Promise<void>((r) => setTimeout(() => (other.exec("COMMIT"), r()), ms));
		};
		try {
			// Empty mailbox under a 100 ms writer: returns at once, well before the lock is released.
			let released = hold(100);
			let t0 = performance.now();
			assert.equal(await flushMailbox({ cid, home, deliver: async () => assert.fail("nothing to deliver") }), 0);
			const emptyMs = performance.now() - t0;
			await released;
			assert.ok(emptyMs < 50, `empty flush took ${emptyMs.toFixed(1)} ms behind a 100 ms writer`);

			// Non-empty: a first attempt stamps a sticky batchId and fails; the retry waits for the lock, re-reads in tx,
			// and sends the identical requestId even though a new letter arrived meanwhile.
			post(cid, { text: "one", data: { kind: "report", text: "one" } }, home);
			const ids: string[] = [];
			await assert.rejects(() => flushMailbox({ cid, home, deliver: async (_c, _t, _b, rid) => { ids.push(rid); throw new Error("down"); } }));
			post(cid, { text: "two", data: { kind: "report", text: "two" } }, home);
			released = hold(100);
			t0 = performance.now();
			const sent: string[][] = [];
			const n = await flushMailbox({ cid, home, deliver: async (_c, _t, box, rid) => { ids.push(rid); sent.push(box.map((l) => l.text)); } });
			const busyMs = performance.now() - t0;
			await released;
			assert.ok(busyMs >= 80, `non-empty flush must wait for the write lock (took ${busyMs.toFixed(1)} ms)`);
			assert.equal(n, 2);
			assert.equal(ids[0], ids[1], "sticky batchId: the retry reuses the failed attempt's requestId");
			assert.deepEqual(sent, [["one"], ["two"]]);
			assert.equal(mailbox(cid, home).length, 0);

			// A mailbox emptied between the preflight and the tx reads as empty inside the tx too (no phantom claim).
			assert.equal(await flushMailbox({ cid, home, deliver: async () => assert.fail("nothing to deliver") }), 0);
		} finally {
			other.close();
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

// ---- W1: a duplicate that lands between post()'s early check and its tx leaves no orphaned blackboard row ----

const bbRows = (home: string, cid: number) =>
	stateDb(home).prepare("SELECT id, status FROM blackboard WHERE to_thread = ? ORDER BY id").all(cid) as { id: number; status: string }[];

test("post race: a concurrent same-id post after the early check yields 1 letter, 1 blackboard row, and 0 open rows after delivery", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-post-race-"));
	try {
		const cid = 801;
		const letter = { id: "tell:1:call-race", text: "hello", data: { from: 2, kind: "report", text: "hello" } };
		let raced = 0;
		__mailTestHooks.afterEarlyCheck = () => {
			if (raced++) return;
			// The concurrent post (e.g. a retried tell on another path) lands after our early check, before our tx.
			assert.deepEqual(post(cid, letter, home), { posted: true, id: letter.id });
		};
		let result;
		try {
			result = post(cid, letter, home);
		} finally {
			__mailTestHooks.afterEarlyCheck = undefined;
		}
		assert.equal(raced, 2, "the hook ran for both posts");
		assert.deepEqual(result, { posted: false, id: letter.id, reason: "same_id" });
		assert.equal(mailbox(cid, home).length, 1);
		const rows = bbRows(home, cid);
		assert.equal(rows.length, 1, "the suppressed post published no blackboard row");
		assert.equal(mailbox(cid, home)[0].bbId, rows[0].id);

		await flushMailbox({ cid, home, deliver: async () => {} });
		assert.equal(mailbox(cid, home).length, 0);
		assert.deepEqual(bbRows(home, cid).filter((r) => r.status === "open"), [], "no open row outlives delivery");
	} finally {
		__mailTestHooks.afterEarlyCheck = undefined;
		rmSync(home, { recursive: true, force: true });
	}
});

test("post race: a same-dedupKey letter committed by another connection after the early check suppresses ours without a blackboard row", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-post-race-conn-"));
	try {
		const cid = 802;
		// Seed the blackboard table and the other process's letter + row on a second connection.
		post(999, { text: "seed", data: { kind: "fyi" } }, home);
		const other = new DatabaseSync(join(home, "log.sqlite"));
		try {
			__mailTestHooks.afterEarlyCheck = () => {
				other.exec("BEGIN IMMEDIATE");
				const row = other
					.prepare("INSERT INTO blackboard (topic, from_thread, to_thread, kind, text, status, created_at) VALUES ('mail', 3, ?, 'report', 'daily round', 'open', ?) RETURNING id")
					.get(cid, Date.now()) as { id: number };
				other
					.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES ('mail', ?, ?, ?)")
					.run(String(cid), JSON.stringify([{ id: "other", at: Date.now(), dedupKey: "daily", bbId: row.id, text: "daily round", data: { kind: "report" } }]), Date.now());
				other.exec("COMMIT");
			};
			const r = post(cid, { text: "daily round", dedupKey: "daily", data: { from: 3, kind: "report", text: "daily round" } }, home);
			assert.deepEqual(r, { posted: false, id: "other", reason: "dedup_pending" });
		} finally {
			__mailTestHooks.afterEarlyCheck = undefined;
			other.close();
		}
		assert.equal(mailbox(cid, home).length, 1);
		assert.equal(bbRows(home, cid).length, 1);
		await flushMailbox({ cid, home, deliver: async () => {} });
		assert.deepEqual(bbRows(home, cid).filter((r) => r.status === "open"), []);
	} finally {
		__mailTestHooks.afterEarlyCheck = undefined;
		rmSync(home, { recursive: true, force: true });
	}
});

// ---- W1: a malformed entry with no timestamp never makes a fresh ask due ----

test("sweep: an old malformed {} entry beside a fresh ask does not make the ask due; a timestamp-less-only mailbox still is", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-sweep-malformed-"));
	try {
		const now = Date.now();
		setState("mail", "803", [{}, { id: "fresh", at: now - 5_000, text: "fresh ask", data: { kind: "ask", text: "fresh ask" } }], home);
		const delivered: string[] = [];
		const deliver = async (cid: number | string, text: string) => void delivered.push(`${cid}:${text}`);
		await sweepMail({ home, deliver, now });
		assert.equal(delivered.length, 0, "the fresh ask is not due: {} has no send time to age it");
		assert.equal(mailbox(803, home).length, 2);
		assert.equal(mailbox(803, home)[1].plugged, undefined);

		// Also with data.at junk and a non-finite at on the malformed entry.
		setState("mail", "804", [{ at: "yesterday", data: { at: Number.NaN } }, { id: "f2", at: now - 1_000, text: "ask 2", data: { kind: "ask" } }], home);
		await sweepMail({ home, deliver, now });
		assert.equal(delivered.length, 0);

		// When the fresh ask itself ages past maxAge, the mailbox is due (the malformed entry rides along, not stranded).
		await sweepMail({ home, deliver, now: now + 6 * HOUR });
		assert.equal(delivered.length, 2);
		assert.ok(delivered.some((d) => d.startsWith("803:") && /fresh ask/.test(d)));

		// A mailbox whose letters all lack a finite time is still delivered on the bounded schedule.
		setState("mail", "805", [{ text: "legacy ask", data: { kind: "ask" } }], home);
		await sweepMail({ home, deliver, now: Date.now() });
		assert.ok(delivered.some((d) => d.startsWith("805:")));
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

// ---- W2: exact-id admission evidence is committed with the letter, kept across drain, and pruned only after TTL ----

test("admission evidence: written with the letter, kept (with the delivery requestId) after drain, refuses re-posts, pruned after 14 days", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-admit-"));
	try {
		const cid = 901;
		// A suppressed concurrent post writes no admission of its own, and the winner's evidence is intact.
		assert.equal(post(cid, { id: "tell:1:a", text: "a", data: { kind: "report" } }, home).posted, true);
		const a0 = mailAdmission(cid, "tell:1:a", home);
		assert.equal(a0?.id, "tell:1:a");
		assert.equal(a0?.bbId, mailbox(cid, home)[0].bbId);
		assert.equal(a0?.deliveredAt, undefined);
		// Letters without an exact id (UUID-stamped) keep no evidence.
		post(cid, { text: "anon", data: { kind: "fyi" } }, home);
		assert.equal(mailAdmission(cid, mailbox(cid, home)[1].id, home), undefined);

		const ids: string[] = [];
		await flushMailbox({ cid, home, deliver: async (_c, _t, _b, rid) => void ids.push(rid) });
		assert.equal(mailbox(cid, home).length, 0);
		const a1 = mailAdmission(cid, "tell:1:a", home);
		assert.ok(a1?.deliveredAt);
		assert.equal(a1?.deliveryRequestId, ids[0]);
		assert.deepEqual(post(cid, { id: "tell:1:a", text: "a", data: { kind: "report" } }, home), { posted: false, id: "tell:1:a", reason: "same_id" });
		assert.equal(mailbox(cid, home).length, 0, "a drained exact-id letter is never re-posted");
		assert.equal(mailAdmission(902, "tell:1:a", home), undefined, "evidence is per receiver");

		// Aged past the TTL, the evidence is pruned by the next exact-id post.
		stateDb(home).prepare("UPDATE log_state SET at = ? WHERE store = 'mail-admit'").run(Date.now() - 15 * 24 * HOUR);
		post(cid, { id: "tell:1:b", text: "b", data: { kind: "report" } }, home);
		assert.equal(mailAdmission(cid, "tell:1:a", home), undefined);
		assert.ok(mailAdmission(cid, "tell:1:b", home));
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("flushMailbox alreadyIn: letters Pi already holds are acknowledged without delivery; an all-present batch submits nothing", async () => {
	const home = mkdtempSync(join(tmpdir(), "mail-already-"));
	try {
		const cid = 903;
		post(cid, { id: "tell:1:x", text: "x", data: { kind: "report" } }, home);
		post(cid, { id: "tell:1:y", text: "y", data: { kind: "report" } }, home);
		const sent: string[][] = [];
		const n = await flushMailbox({ cid, home, deliver: async (_c, _t, box) => void sent.push(box.map((l) => l.text)), alreadyIn: async () => ["tell:1:x"] });
		assert.equal(n, 2);
		assert.deepEqual(sent, [["y"]]);
		assert.equal(mailbox(cid, home).length, 0);

		post(cid, { id: "tell:1:z", text: "z", data: { kind: "report" } }, home);
		await flushMailbox({ cid, home, deliver: async () => assert.fail("nothing to deliver"), alreadyIn: () => ["tell:1:z"] });
		assert.equal(mailbox(cid, home).length, 0);
		assert.ok(mailAdmission(cid, "tell:1:z", home)?.deliveredAt, "acknowledged as delivered");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
