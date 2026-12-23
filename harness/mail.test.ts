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
