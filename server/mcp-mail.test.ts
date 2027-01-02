import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { mailbox, message, messageWithAttachments, visibleMessage } from "./mcp-mail.ts";
import { scopedRequestId } from "./nonce.ts";

async function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "passive-mail-"));
	const open = async () => Harness.open(await openNodeSqliteStorage(join(dir, "log.sqlite")),
		{ models: createModels({}), registry: createRegistry() }, ctx);
	let h = await open();
	t.after(async () => { await h.close(ctx); rmSync(dir, { recursive: true, force: true }); });
	const root = await h.root(ctx);
	const input = { thread: root.id, nonce: "one", kind: "send" as const, text: "note", wake: false };
	return { h, root, input, reopen: async () => { await h.close(ctx); h = await open(); return h.root(ctx); } };
}

const allow = () => {};

test("passive send, request and reply are visible Pi writes with durable, scoped receipts", async t => {
	const { h, root, input, reopen } = await fixture(t);
	const send = () => mailbox(root, ctx, "a", input, allow);
	const pair = await Promise.all([send(), send()]);
	assert.deepEqual(pair.map(r => r.acceptance).sort(), ["duplicate", "submitted"]);
	const first = pair[0];
	assert.equal(first.submissionId, pair[1].submissionId);
	assert.ok(first.entry);
	await mailbox(root, ctx, "a", { ...input, nonce: "two", kind: "request" }, allow);
	await mailbox(root, ctx, "b", { ...input, nonce: "three", kind: "reply", replyTo: first.entry }, allow);
	const rows = (await root.entries({ order: "ascending" }, 10, undefined, ctx)).items;
	assert.equal(rows.length, 3);
	assert.ok(rows.every(e => !e.model && visibleMessage(e)?.text === input.text));
	assert.equal(visibleMessage(rows[2])?.by, "MCP app b / reply to entry " + first.entry);
	assert.equal((await h.snapshot(LiveDoc, root.id, ctx))?.run, undefined);
	assert.deepEqual((await h.snapshot(InboxDoc, root.id, ctx))?.items ?? [], []);
	const again = await reopen();
	const status = { thread: root.id, nonce: input.nonce };
	await assert.rejects(mailbox(again, ctx, "b", status, allow));
	await assert.rejects(mailbox(again, ctx, "a", status, () => { throw Error("revoked"); }));
	const current = await mailbox(again, ctx, "a", status, allow);
	assert.deepEqual(current, { ...first, acceptance: "accepted" });
	assert.equal(current.wake, false);
	assert.equal(current.delivery, "done");
	assert.equal(current.answer, undefined);
	assert.equal(current.review, "unknown");
	assert.equal(current.completion, "unknown");
	assert.equal((await mailbox(again, ctx, "a", input, allow)).acceptance, "duplicate");
	assert.equal((await mailbox(again, ctx, "a", { ...input, wake: true }, allow)).acceptance, "conflict");
});

test("wake policy is strict, keeps legacy input retries and never drains a queued reset", async t => {
	const { root, input } = await fixture(t);
	for (const schema of [message, messageWithAttachments]) {
		assert.ok(schema.safeParse(input).success);
		for (const wake of [null, 0, "false"]) assert.ok(!schema.safeParse({ ...input, wake }).success);
	}
	await assert.rejects(mailbox(root, ctx, "a", input, allow, undefined, { whenBusy: "steer" }));
	const { wake, ...legacy } = input;
	const first = await mailbox(root, ctx, "a", legacy, allow);
	const retry = await mailbox(root, ctx, "a", { ...legacy, wake: true }, allow);
	assert.equal(retry.acceptance, "duplicate");
	assert.equal(first.submissionId, retry.submissionId);
	assert.equal((await mailbox(root, ctx, "a", input, allow)).acceptance, "conflict");
	// Simulate a failed run that left a reset and a follow-up behind in an idle inbox.
	const reset = await root.commit(async tx => {
		const inbox = await tx.doc(InboxDoc, root.id);
		const write = await tx.createSubmission({ conversationId: root.id, type: "write", status: "queued" });
		const user = await tx.createSubmission({ conversationId: root.id, type: "input", status: "queued" });
		inbox.items.push({ id: write.id, mode: "write", entry: { kind: "log.reset", head: "self" } },
			{ id: user.id, mode: "followUp", content: "waiting" });
		return write.id;
	}, ctx);
	const blocked = { ...input, nonce: "blocked" };
	await assert.rejects(mailbox(root, ctx, "a", blocked, allow), /reset/);
	await root.commit(async tx => {
		assert.equal(await tx.submissionByRequest(root.id, scopedRequestId("mcp", "a", blocked.nonce)), undefined);
		assert.ok((await tx.doc(InboxDoc, root.id)).items.some(i => i.id === reset));
	}, ctx);
});

test("passive mail respects the existing cross-app loop limit and deduplicates before it", async t => {
	const { root, input } = await fixture(t);
	const send = (i: number) => mailbox(root, ctx, i % 2 ? "a" : "b", { ...input, nonce: String(i) }, allow);
	for (let i = 0; i < 6; i++) await send(i);
	await assert.rejects(send(6), /loop limit/);
	assert.equal((await send(0)).acceptance, "duplicate");
});

test("a revoked passive write leaves no entry or nonce, and a lost response replays once", async t => {
	const { root, input } = await fixture(t);
	let checks = 0;
	await assert.rejects(mailbox(root, ctx, "a", input, () => { if (++checks === 4) throw Error("revoked"); }), /revoked/);
	assert.equal((await root.entries({}, 10, undefined, ctx)).items.length, 0);
	checks = 0;
	await assert.rejects(mailbox(root, ctx, "a", input, () => { if (++checks === 5) throw Error("lost"); }), /lost/);
	assert.equal((await mailbox(root, ctx, "a", input, allow)).acceptance, "duplicate");
	assert.equal((await root.entries({}, 10, undefined, ctx)).items.length, 1);
});
