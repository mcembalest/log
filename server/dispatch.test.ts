import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import test from "node:test";
import assert from "node:assert/strict";
import { type Conversation, createRegistry, Harness, InboxDoc } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { dispatchFeedback } from "./dispatch.ts";

function fixture() {
	const messages: { id: number; text: string; kind: string; mode: string }[] = [];
	const conversation = (id: number) => ({
		id, submit: async (draft: { entry: { data: { text: string }; kind: string }; whenBusy: string }) => {
			messages.push({ id, text: draft.entry.data.text, kind: draft.entry.kind, mode: draft.whenBusy });
		},
	}) as unknown as Conversation;
	const routing = {
		root: conversation(1), room: 2, ctx: BACKGROUND_CONTEXT,
		title: (id: number) => id === 2 ? "Log" : id === 3 ? "Usage" : undefined,
		find: async (id: number) => conversation(id),
	};
	const send = (to: number, text = "a\nb") => dispatchFeedback({ to, text, screen: "an artifact" }, routing);
	return { messages, send };
}

test("owner gets full third-person feedback and coordinator gets one bounded copy", async () => {
	const { send, messages } = fixture();
	const text = "a\nb" + "c".repeat(200);
	await send(3, text);
	assert.deepEqual(messages.map(m => [m.id, m.kind, m.mode]), [[3, "log.third", "followUp"], [2, "log.third", "followUp"]]);
	assert.ok(messages[0].text.includes(text));
	assert.ok(messages[1].text.endsWith("a b" + "c".repeat(157)));
});

test("Main and Log receive no extra copy, and invalid feedback goes nowhere", async () => {
	const { send, messages } = fixture();
	await send(1);
	await send(2);
	assert.equal((await send(3, " ")).status, 400);
	assert.equal((await send(4)).status, 400);
	assert.deepEqual(messages.map(m => m.id), [1, 2]);
});

test("retry fills a missing coordinator copy without resubmitting the owner message", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-dispatch-"));
	const ctx = BACKGROUND_CONTEXT;
	try {
		const h = await Harness.open(await openNodeSqliteStorage(join(dir, "log.sqlite")),
			{ models: createModels({}), registry: createRegistry() }, ctx);
		try {
			const root = await h.root(ctx);
			const record = await root.commit(tx => tx.createConversation({ ownership: { kind: "ownerless" } }), ctx);
			const owner = await h.conversation(record.id, ctx); assert.ok(owner);
			const request = { to: owner.id, text: "one", screen: "Usage", nonce: "feedback-retry" };
			let available = false;
			const routing = {
				root, room: root.id, ctx, title: () => "Usage",
				find: async (id: number) => id === owner.id ? owner : available ? root : undefined,
			};
			assert.equal((await dispatchFeedback(request, routing)).status, 200);
			available = true;
			assert.equal((await dispatchFeedback(request, routing)).status, 200);
			assert.equal((await dispatchFeedback({ ...request, text: "two" }, routing)).status, 409);
			for (const conv of [owner, root]) {
				const page = await conv.entries({}, 50, undefined, ctx);
				const inbox = (await h.snapshot(InboxDoc, conv.id, ctx))?.items ?? [];
				assert.equal(page.items.filter(e => e.kind === "log.third").length +
					inbox.filter(i => i.entry?.kind === "log.third").length, 1);
			}
		} finally { await h.close(ctx); }
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
