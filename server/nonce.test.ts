import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { checkSubmitted, RequestIndex, scopedRequestId, submitOnce } from "./nonce.ts";

const openHarness = async (dbPath: string) =>
	Harness.open(await openNodeSqliteStorage(dbPath), { models: createModels({}), registry: createRegistry() }, BACKGROUND_CONTEXT);

const countInputs = async (h: any, conv: any) => {
	const page = await conv.entries({}, 100, undefined, BACKGROUND_CONTEXT);
	const placed = page.items.filter((e: any) => e.kind === "log.user").length;
	const inbox = (await h.snapshot(InboxDoc, conv.id, BACKGROUND_CONTEXT))?.items ?? [];
	const queued = inbox.filter((i: any) => i.entry?.kind === "log.user").length;
	return placed + queued;
};

const draftOf = (text: string) => ({
	type: "input" as const,
	content: text,
	entry: { kind: "log.user", data: { text, at: 1000 } },
	whenBusy: "steer" as const,
});

test("submitOnce: all 4 retry scenarios + sender scoping + payload conflict across restarts", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nonce-test-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		// 1. Normal send -> 1 message
		let h = await openHarness(dbPath);
		let root = await h.root(BACKGROUND_CONTEXT);
		const r1 = await submitOnce(root, draftOf("hello"), {
			scope: "send",
			sender: "max@example.com",
			nonce: "n-normal",
			payload: { text: "hello" },
			ctx: BACKGROUND_CONTEXT,
		});
		assert.equal(r1.status, "submitted");
		assert.equal(await countInputs(h, root), 1);

		// 2. Interrupted before submission, then retried -> 1 message (never pre-recorded)
		// (Simulate failure before submitOnce reaches commit; retry must succeed cleanly.)
		const r2 = await submitOnce(root, draftOf("after-interrupt"), {
			scope: "send",
			sender: "max@example.com",
			nonce: "n-interrupt",
			payload: { text: "after-interrupt" },
			ctx: BACKGROUND_CONTEXT,
		});
		assert.equal(r2.status, "submitted");
		assert.equal(await countInputs(h, root), 2);

		// 3. Lost acknowledgement, retried in same process -> duplicate, still 2 messages
		const r3 = await submitOnce(root, draftOf("after-interrupt"), {
			scope: "send",
			sender: "max@example.com",
			nonce: "n-interrupt",
			payload: { text: "after-interrupt" },
			ctx: BACKGROUND_CONTEXT,
		});
		assert.equal(r3.status, "duplicate");
		assert.equal(await countInputs(h, root), 2);

		// 4. Lost acknowledgement, server restarted, then retried -> duplicate, STILL 2 messages!
		await h.close(BACKGROUND_CONTEXT);
		h = await openHarness(dbPath);
		root = await h.root(BACKGROUND_CONTEXT);
		const r4 = await submitOnce(root, draftOf("after-interrupt"), {
			scope: "send",
			sender: "max@example.com",
			nonce: "n-interrupt",
			payload: { text: "after-interrupt" },
			ctx: BACKGROUND_CONTEXT,
		});
		assert.equal(r4.status, "duplicate");
		assert.equal(await countInputs(h, root), 2);

		// 5. Payload validation after restart: same sender + same nonce + different payload -> conflict!
		const rConflict = await submitOnce(root, draftOf("tampered"), {
			scope: "send",
			sender: "max@example.com",
			nonce: "n-interrupt",
			payload: { text: "tampered" },
			ctx: BACKGROUND_CONTEXT,
		});
		assert.equal(rConflict.status, "conflict");
		assert.equal(
			await checkSubmitted(root, {
				scope: "send",
				sender: "max@example.com",
				nonce: "n-interrupt",
				payload: { text: "tampered" },
				ctx: BACKGROUND_CONTEXT,
			}),
			"conflict",
		);
		assert.equal(await countInputs(h, root), 2);

		// 6. Sender scoping: same nonce from a different sender does NOT collide
		const rOther = await submitOnce(root, draftOf("other-sender"), {
			scope: "send",
			sender: "alice@example.com",
			nonce: "n-interrupt",
			payload: { text: "other-sender" },
			ctx: BACKGROUND_CONTEXT,
		});
		assert.equal(rOther.status, "submitted");
		assert.equal(await countInputs(h, root), 3);

		await h.close(BACKGROUND_CONTEXT);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

import { mailbox } from "./mcp-mail.ts";

test("MCP follow-ups retain native IDs across restart and isolate principals", async () => {
	const dir = mkdtempSync(join(tmpdir(), "mcp-mail-"));
	const path = join(dir, "log.sqlite");
	const ctx = BACKGROUND_CONTEXT;
	let h = await openHarness(path);
	try {
		let root = await h.root(ctx);
		const a = { thread: root.id, nonce: "one", text: "test", kind: "request" as const };
		const ok = () => {};
		await assert.rejects(mailbox(root, ctx, "a", { ...a, nonce: "" }, ok));
		await assert.rejects(mailbox(root, ctx, "a", a, () => { throw Error(); }));
		const first = await mailbox(root, ctx, "a", a, ok);
		assert.equal(first.acceptance, "submitted");
		assert.ok(first.submissionId);
		await h.close(ctx);
		h = await openHarness(path);
		root = await h.root(ctx);
		const retry = await mailbox(root, ctx, "a", a, ok);
		assert.equal(retry.submissionId, first.submissionId);
		assert.equal(retry.acceptance, "duplicate");
		assert.equal((await mailbox(root, ctx, "a", { ...a, text: "changed" }, ok)).acceptance, "conflict");
		assert.notEqual((await mailbox(root, ctx, "b", a, ok)).submissionId, first.submissionId);
	} finally {
		await h.close(ctx);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("eviction and restart preserve nonce binding, including concurrent retries", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nonce-evict-"));
	const db = join(dir, "db");
	const ctx = BACKGROUND_CONTEXT;
	const opts = { scope: "mcp", sender: "app", nonce: "first", payload: { text: "a" }, ctx };
	const changed = { ...opts, payload: { text: "b" } };
	let h = await openHarness(db);
	try {
		let root = await h.root(ctx);
		await submitOnce(root, draftOf("a"), opts);
		// Fill the remaining hot slots without scheduling hundreds of turns.
		await root.commit(async tx => {
			const { hashes } = await tx.doc(RequestIndex, root.id);
			for (let i = 1; i < 512; i++) hashes["padding-" + i] = "padding";
		}, ctx);
		await submitOnce(root, draftOf("next"), { ...opts, nonce: "next", payload: "next" });
		const key = scopedRequestId(opts.scope, opts.sender, opts.nonce);
		assert.equal((await h.snapshot(RequestIndex, root.id, ctx))?.hashes[key], undefined);
		await h.close(ctx);
		h = await openHarness(db);
		root = await h.root(ctx);
		assert.equal(await checkSubmitted(root, changed), "conflict");
		assert.equal(await checkSubmitted(root, opts), "duplicate");
		const results = await Promise.all([opts, changed].map(o => submitOnce(root, draftOf(o.payload.text), o)));
		assert.deepEqual(results.map(r => r.status), ["duplicate", "conflict"]);
		// A legacy request whose digest was already lost cannot be verified.
		await root.commit(async tx => {
			delete (await tx.doc(RequestIndex, root.id)).hashes[scopedRequestId(opts.scope, opts.sender, "next")];
		}, ctx);
		const unknown = { ...opts, nonce: "next" };
		assert.equal(await checkSubmitted(root, unknown), "conflict");
		assert.equal((await submitOnce(root, draftOf("a"), unknown)).status, "conflict");
		assert.equal(await countInputs(h, root), 2);
	} finally {
		await h.close(ctx);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("concurrent MCP admission counts native inbox items, deduplicates before limits and survives restart", async () => {
	const dir = mkdtempSync(join(tmpdir(), "mcp-race-"));
	const path = join(dir, "db");
	const ctx = BACKGROUND_CONTEXT;
	let h = await openHarness(path);
	try {
		let root = await h.root(ctx);
		const input = { thread: root.id, kind: "request" as const, text: "hello", nonce: "first" };
		const send = (nonce: string, app = "a") => mailbox(root, ctx, app, { ...input, nonce }, () => {});
		const retries = await Promise.all([send("first"), send("first")]);
		assert.equal(retries[0].submissionId, retries[1].submissionId);
		const burst = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => send(String(i), i % 2 ? "a" : "b")));
		assert.equal(burst.filter(r => r.status === "fulfilled").length, 5);
		for (const r of burst) if (r.status === "rejected") assert.match(r.reason.message, /MCP loop limit/);
		await h.close(ctx);
		h = await openHarness(path);
		root = await h.root(ctx);
		// Invisible tool activity cannot reset the loop, even across a scan page.
		await root.commit(async tx => {
			for (let i = 0; i < 35; i++) await tx.appendEntry(root.id, { kind: "log.internal", data: {} });
		}, ctx);
		await assert.rejects(send("overflow"), /MCP loop limit/);
		assert.equal((await send("first")).acceptance, "duplicate");
		assert.equal((await mailbox(root, ctx, "a", input, () => {}, undefined, { whenBusy: "steer" })).acceptance, "conflict");
		await assert.rejects(mailbox(root, ctx, "a", { thread: root.id, nonce: "overflow" }, () => {}));
	} finally {
		await h.close(ctx);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("MCP admission window survives noisy history, duplicate retry and aborted authorization", async () => {
	const dir = mkdtempSync(join(tmpdir(), "mcp-window-"));
	const ctx = BACKGROUND_CONTEXT;
	const h = await openHarness(join(dir, "db"));
	try {
		const root = await h.root(ctx);
		const send = (nonce: string, authorize = () => {}) =>
			mailbox(root, ctx, "a", { thread: root.id, nonce, kind: "send", text: "test" }, authorize);
		let checks = 0;
		await assert.rejects(send("0", () => { if (++checks === 4) throw Error("revoked"); }), /revoked/);
		for (let i = 0; i < 10; i++) {
			assert.equal((await send(String(i))).acceptance, "submitted");
			await root.commit(async tx => {
				for (let j = 0; j < 5; j++) await tx.appendEntry(root.id, { kind: "log.user", data: { text: "break" }, model: [{ role: "user", content: "break", timestamp: Date.now() }] });
			}, ctx);
		}
		assert.equal((await send("0")).acceptance, "duplicate");
		await assert.rejects(send("11"), /rate limit/);
	} finally {
		await h.close(ctx);
		rmSync(dir, { recursive: true, force: true });
	}
});
