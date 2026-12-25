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
import { flushMailbox, mailbox, mailer, post } from "./mail.ts";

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
		const { artifactTool } = await import("../artifacts/tool.ts");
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

test("retry backoff, admission receipt and fresh-ID loop brake survive mailer recreation", async () => {
	const home = mkdtempSync(join(tmpdir(), "ask-restart-"));
	const { get } = await import("../server/state.ts");
	try {
		const ids: string[] = [];
		const ask = () => post(1, { at: 1, text: "ask", data: { kind: "ask" } }, home);
		const tick = (minutes: number) => mailer({ home, askMode: "canary", askOwners: "1",
			conversation: () => ({ submit: ({ requestId }: any) => {
				ids.push(requestId);
				if (ids.length < 3) throw new Error("transient");
			} }) }).sweep(minutes * 60000);
		ask();
		await tick(1);
		await tick(2);
		await tick(3);
		assert.equal(ids.length, 2);
		assert.equal(get("mail-wake", "1", null, home).receipt, undefined);
		await tick(4);
		assert.equal(ids.length, 3);
		assert.equal(new Set(ids).size, 1);
		assert.equal(get("mail-wake", "1", null, home).receipt.requestId, ids[0]);
		ask();
		await tick(5);
		assert.equal(mailbox(1, home).length, 1);
		await tick(16);
		assert.equal(mailbox(1, home).length, 0);
		assert.notEqual(ids[3], ids[0]);
		assert.equal(get("mail-wake", "1", null, home).receipt.requestId, ids[3]);
	} finally { rmSync(home, { recursive: true, force: true }); }
});
