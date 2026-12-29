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

test("passive dispatch repairs a missing pointer without relaying or replaying feedback", async () => {
	const home = mkdtempSync(join(tmpdir(), "passive-"));
	const ctx = BACKGROUND_CONTEXT;
	const { entries, del } = await import("./state.ts");
	const { change, conf } = await import("./config.ts");
	try {
		assert.equal(conf("threads.feedbackIndex", home), "copy");
		assert.throws(() => change({ set: { "threads.feedbackIndex": "invalid" } }, "test", home));
		change({ set: { "threads.feedbackIndex": "passive" } }, "test", home);
		const h = await Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")),
			{ models: createModels({}), registry: createRegistry() }, ctx);
		try {
			const root = await h.root(ctx);
			const record = await root.commit(tx => tx.createConversation({ ownership: { kind: "ownerless" } }), ctx);
			const owner = await h.conversation(record.id, ctx); assert.ok(owner);
			const send = (text = "private body", sender = "a") => dispatchFeedback(
				{ to: owner.id, text, screen: "Usage", nonce: "repair", at: 1 },
				{ home, indexMode: conf("threads.feedbackIndex", home) === "passive" ? "passive" : "copy", root, room: root.id, ctx, sender,
					title: () => "Usage", find: async id => { assert.equal(id, owner.id); return owner; } });
			const pointers = () => entries("feedback-index", home);
			const saved = await send();
			assert.equal(saved.status, 200);
			assert.ok(saved.value.ownerReceipt?.submissionId);
			assert.ok("indexed" in saved.value && saved.value.indexed === root.id);
			const original = pointers();
			assert.deepEqual(original.map(([, v]) => v), [{ room: root.id, to: owner.id, at: 1 }]);
			del("feedback-index", original[0][0], home);
			assert.equal((await send("different")).status, 409);
			assert.equal(pointers().length, 0);
			await send();
			await send();
			assert.deepEqual(pointers(), original);
			await send(undefined, "b");
			assert.equal(pointers().length, 2);
			for (const conv of [owner, root]) {
				const page = await conv.entries({}, 50, undefined, ctx);
				const inbox = (await h.snapshot(InboxDoc, conv.id, ctx))?.items ?? [];
				const texts = [...page.items, ...inbox.map(i => i.entry)].filter(e => e?.kind === "log.third");
				assert.equal(texts.length, conv === owner ? 2 : 0);
				assert.doesNotMatch(JSON.stringify(texts), /pass it to the Log room/);
			}
			change({ set: { "threads.feedbackIndex": "copy" } }, "test", home);
			assert.equal(conf("threads.feedbackIndex", home), "copy");
		} finally { await h.close(ctx); }
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("lost coordinator acknowledgement reconciles both native receipts after restart without re-admission", async () => {
	const dir = mkdtempSync(join(tmpdir(), "feedback-restart-"));
	const ctx = BACKGROUND_CONTEXT;
	const open = async () => Harness.open(await openNodeSqliteStorage(join(dir, "log.sqlite")),
		{ models: createModels({}), registry: createRegistry() }, ctx);
	let h = await open();
	try {
		let root = await h.root(ctx);
		const { id } = await root.commit(tx => tx.createConversation({ ownership: { kind: "ownerless" } }), ctx);
		const request = { to: id, screen: "Usage", text: "private note", nonce: "lost" };
		let available = false;
		const dispatch = () => dispatchFeedback(request, { root, room: root.id, ctx, title: () => "Usage",
			find: async dest => dest === id ? h.conversation(id, ctx) : available ? root : undefined });
		const first = await dispatch();
		assert.equal(first.status, 200);
		assert.ok("copyStatus" in first.value && first.value.copyStatus === "unavailable");
		assert.ok(first.value.ownerReceipt?.submissionId);
		available = true;
		const lost = await dispatch();
		assert.equal(lost.status, 200);
		assert.ok("copyReceipt" in lost.value && lost.value.copyReceipt?.submissionId);
		await h.close(ctx);
		h = await open();
		root = await h.root(ctx);
		const retry = await dispatch();
		assert.equal(retry.status, 200);
		assert.equal(retry.value.ownerReceipt?.submissionId, first.value.ownerReceipt.submissionId);
		assert.ok("copyReceipt" in retry.value);
		assert.equal(retry.value.copyReceipt?.submissionId, lost.value.copyReceipt.submissionId);
		assert.equal(retry.value.copyStatus, "duplicate");
		assert.equal(retry.value.ownerReceipt?.review, "unknown");
		assert.doesNotMatch(JSON.stringify(retry), /private note|nonce|lost/);
		for (const conv of [root, (await h.conversation(id, ctx))!]) {
			const placed = (await conv.entries({}, 50, undefined, ctx)).items.filter(e => e.kind === "log.third");
			const queued = (await h.snapshot(InboxDoc, conv.id, ctx))?.items.filter(i => i.entry?.kind === "log.third") ?? [];
			assert.equal(placed.length + queued.length, 1);
		}
	} finally { await h.close(ctx); rmSync(dir, { recursive: true, force: true }); }
});

test("organ-screen feedback goes to Main tagged with the passive organ and leaves a plugged receipt, never waking the organ", async () => {
	const home = mkdtempSync(join(tmpdir(), "organ-feedback-"));
	const { query } = await import("./blackboard.ts");
	try {
		const messages: { id: number; text: string }[] = [];
		const found: number[] = [];
		const conversation = (id: number) => ({
			id, submit: async (draft: { entry: { data: { text: string } } }) => { messages.push({ id, text: draft.entry.data.text }); },
		}) as unknown as Conversation;
		const routing = {
			home, root: conversation(1), room: 16670, ctx: BACKGROUND_CONTEXT, organs: new Set([16670, 25243, 16694, 16103]),
			title: (id: number) => ({ 16670: "Log room", 25243: "UI", 16694: "Todos", 16103: "Usage", 500: "AP memo" } as Record<number, string>)[id],
			find: async (id: number) => { found.push(id); return conversation(id); },
		};
		// Topos (UI) and the System screen (Log room): Main gets it, the organ is never looked up or woken.
		const ui = await dispatchFeedback({ to: 25243, text: "diagram broken", screen: "Topos", tab: "timeweave", url: "/#topos" }, routing);
		assert.equal(ui.status, 200);
		assert.ok("organ" in ui.value && ui.value.organ === 25243 && ui.value.to === 1);
		const sys = await dispatchFeedback({ to: 16670, text: "settings odd", screen: "System" }, routing);
		assert.equal(sys.status, 200);
		assert.deepEqual(found, []);
		assert.deepEqual(messages.map(m => m.id), [1, 1]);
		assert.match(messages[0].text, /on Topos, tab timeweave: diagram broken/);
		assert.match(messages[0].text, /Related organ: UI \(25243\) — passive view; do not wake it to coordinate/);
		assert.match(messages[0].text, /delegate directly to a worker/);
		assert.match(messages[1].text, /Related organ: the Log room \(16670\)/);
		const receipts = query({ topic: "feedback", toThread: 25243 }, home);
		assert.equal(receipts.length, 1);
		assert.equal(receipts[0].status, "plugged");
		assert.equal(receipts[0].fromThread, 1);
		assert.match(receipts[0].text, /diagram broken/);
		assert.ok("receipt" in ui.value && ui.value.receipt === receipts[0].id);

		// Inside an artifact's own chat (even an organ's) and on a non-organ artifact: direct delivery as before.
		messages.length = 0;
		await dispatchFeedback({ to: 500, text: "memo typo", screen: "an artifact" }, routing);
		await dispatchFeedback({ to: 16103, text: "in the Usage chat", screen: "an artifact" }, routing);
		assert.deepEqual(messages.map(m => m.id), [500, 16670, 16103, 16670]);
		assert.doesNotMatch(messages[0].text, /Related organ/);

		// Reversible: "direct" wakes the organ again, with no receipt.
		messages.length = 0;
		await dispatchFeedback({ to: 16694, text: "list wrong", screen: "Todos" }, { ...routing, organMode: "direct" as const });
		assert.deepEqual(messages.map(m => m.id), [16694, 16670]);
		assert.equal(query({ topic: "feedback", toThread: 16694 }, home).length, 0);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("organ-screen retry with the same nonce adds no second Main input or receipt", async () => {
	const home = mkdtempSync(join(tmpdir(), "organ-retry-"));
	const ctx = BACKGROUND_CONTEXT;
	const { query } = await import("./blackboard.ts");
	try {
		const h = await Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")),
			{ models: createModels({}), registry: createRegistry() }, ctx);
		try {
			const root = await h.root(ctx);
			const routing = { home, root, room: 9, ctx, organs: new Set([7]), title: () => "Usage",
				find: async () => { throw new Error("organ must not be looked up"); } };
			const request = { to: 7, text: "cost spike", screen: "Usage", nonce: "organ-retry" };
			const first = await dispatchFeedback(request, routing);
			assert.equal(first.status, 200);
			assert.ok(first.value.ownerReceipt?.submissionId);
			const again = await dispatchFeedback(request, routing);
			assert.equal(again.status, 200);
			assert.ok("receipt" in first.value && "receipt" in again.value && again.value.receipt === first.value.receipt);
			assert.equal((await dispatchFeedback({ ...request, text: "other" }, routing)).status, 409);
			assert.equal(query({ topic: "feedback", toThread: 7 }, home).length, 1);
			const page = await root.entries({}, 50, undefined, ctx);
			const inbox = (await h.snapshot(InboxDoc, root.id, ctx))?.items ?? [];
			assert.equal(page.items.filter(e => e.kind === "log.third").length + inbox.filter(i => i.entry?.kind === "log.third").length, 1);
		} finally { await h.close(ctx); }
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("a feedback nonce keeps its first route across policy changes, restart and concurrent retries", async t => {
	const home = mkdtempSync(join(tmpdir(), "feedback-route-"));
	const ctx = BACKGROUND_CONTEXT;
	const { query } = await import("./blackboard.ts");
	const { entries, del, stateDb } = await import("./state.ts");
	const open = async () => Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")),
		{ models: createModels({}), registry: createRegistry() }, ctx);
	let h = await open();
	t.after(async () => { await h.close(ctx); rmSync(home, { recursive: true, force: true }); });
	let root = await h.root(ctx);
	const create = () => root.commit(tx => tx.createConversation({ ownership: { kind: "ownerless" } }), ctx);
	const { id: to } = await create();
	const { id: room } = await create();
	const send = (nonce: string, organMode: "main" | "direct", indexMode: "copy" | "passive" = "passive",
		at = 10, text = "note", sender = "a") => dispatchFeedback({ to, screen: "Usage", text, nonce, at }, {
		home, root, room, ctx, sender, organMode, indexMode, organs: new Set([to]), title: () => "Usage",
		find: async id => h.conversation(id as typeof to, ctx),
	});
	const counts = async () => Promise.all([root.id, to, room].map(async id => {
		const conv = await h.conversation(id, ctx); assert.ok(conv);
		const page = await conv.entries({}, 100, undefined, ctx);
		const inbox = (await h.snapshot(InboxDoc, id, ctx))?.items ?? [];
		return page.items.filter(e => e.kind === "log.third").length + inbox.filter(i => i.entry?.kind === "log.third").length;
	}));
	const boards = () => query({ topic: "feedback", toThread: to }, home);
	const pointers = () => entries("feedback-index", home);
	const direct = await send("d", "direct");
	const main = await send("m", "main");
	assert.equal(direct.status, 200);
	assert.equal(main.status, 200);
	const original = pointers();
	assert.equal(original.length, 1);
	assert.equal(boards().length, 1);
	del("feedback-index", original[0][0], home);
	stateDb(home).prepare("DELETE FROM blackboard WHERE topic = 'feedback'").run();
	await h.close(ctx);
	h = await open();
	root = await h.root(ctx);
	const recoveredDirect = await send("d", "main", "copy", 20);
	const recoveredMain = await send("m", "direct", "copy", 20);
	const race = await Promise.all(Array.from({ length: 12 }, (_, i) => send("race", i % 2 ? "main" : "direct", "passive", 30)));
	const totals = await counts();
	t.diagnostic(JSON.stringify({ mainDirectRoom: totals, board: boards().length, pointers: pointers().length,
		raceReceipts: new Set(race.map(r => r.value?.ownerReceipt?.submissionId)).size }));
	assert.equal(recoveredDirect.status, 200);
	assert.equal(recoveredMain.status, 200);
	assert.equal(recoveredDirect.value.to, to);
	assert.equal(recoveredMain.value.to, root.id);
	assert.ok("indexed" in recoveredDirect.value && recoveredDirect.value.indexed === room);
	assert.ok("receipt" in recoveredMain.value && recoveredMain.value.receipt);
	assert.equal(recoveredDirect.value.ownerReceipt?.submissionId, direct.value.ownerReceipt?.submissionId);
	assert.equal(recoveredMain.value.ownerReceipt?.submissionId, main.value.ownerReceipt?.submissionId);
	assert.deepEqual(pointers().find(([k]) => k === original[0][0]), original[0]);
	assert.ok(boards().some(({ payload }) => payload && typeof payload === "object" && "at" in payload && payload.at === 10));
	assert.ok(race.every(r => r.status === 200 && r.value.ownerReceipt?.submissionId === race[0].value?.ownerReceipt?.submissionId));
	assert.equal(totals[0] + totals[1], 3);
	assert.equal(totals[2], 0);
	assert.equal(boards().length + pointers().length, 3);
	assert.equal((await send("d", "main", "copy", 10, "other")).status, 409);
	assert.equal((await send("m", "direct", "copy", 10, "other")).status, 409);
	assert.deepEqual(await counts(), totals);
	assert.equal((await send("d", "main", "copy", 10, "note", "b")).status, 200);
	assert.deepEqual(await counts(), [totals[0] + 1, totals[1], 0]);

	// Direct copy remains a single independent delivery, even if the retry now proposes Main.
	const copied = await send("copy", "direct", "copy");
	const again = await send("copy", "main", "copy");
	assert.equal(copied.status, 200);
	assert.equal(again.status, 200);
	assert.ok("copyReceipt" in copied.value && "copyReceipt" in again.value);
	assert.equal(again.value.copyReceipt?.submissionId, copied.value.copyReceipt?.submissionId);
	assert.equal(again.value.copyStatus, "duplicate");
	assert.deepEqual(await counts(), [totals[0] + 1, totals[1] + 1, 1]);

	// Concurrent conflicting payloads must not leave two owners or two projections.
	const conflict = await Promise.all([send("conflict", "direct"), send("conflict", "main", "passive", 10, "changed")]);
	assert.deepEqual(conflict.map(r => r.status).sort(), [200, 409]);
	const final = await counts();
	assert.equal(final[0] + final[1], 6);
	assert.equal(final[2], 1);
	assert.equal(boards().length + pointers().length, 5);
});

test("a pre-upgrade feedback pointer still blocks replay to the room", async () => {
	const home = mkdtempSync(join(tmpdir(), "dispatch-legacy-"));
	const ctx = BACKGROUND_CONTEXT;
	const { set } = await import("./state.ts");
	const { payloadHash, scopedRequestId, submitOnce } = await import("./nonce.ts");
	const { thirdInput } = await import("../artifacts/docs.ts");
	const h = await Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")),
		{ models: createModels({}), registry: createRegistry() }, ctx);
	try {
		const root = await h.root(ctx);
		const { id } = await root.commit(tx => tx.createConversation({ ownership: { kind: "ownerless" } }), ctx);
		const owner = await h.conversation(id, ctx); assert.ok(owner);
		const request = { to: id, text: "old note", screen: "Usage", nonce: "old" };
		const payload = { to: id, text: request.text, screen: request.screen, title: null, item: null, tab: null, url: null };
		await submitOnce(owner, { ...thirdInput(request.text, "Something's wrong", 1), whenBusy: "followUp" },
			{ scope: "feedback", nonce: request.nonce, payload, ctx });
		const key = payloadHash([root.id, id, scopedRequestId("feedback", undefined, request.nonce)]);
		set("feedback-index", key, { room: root.id, to: id, at: 1 }, home);
		const retry = await dispatchFeedback(request, { home, root, room: root.id, ctx, title: () => "Usage",
			find: async dest => { assert.equal(dest, id); return owner; } });
		assert.equal(retry.status, 200);
		assert.ok("indexed" in retry.value && retry.value.indexed === root.id);

		// Historical double admission: the earlier direct input wins from either route.
		await submitOnce(root, { ...thirdInput(request.text, "Something's wrong", 2), whenBusy: "followUp" },
			{ scope: "feedback", nonce: request.nonce, payload, ctx });
		const older = await dispatchFeedback(request, { home, root, room: root.id, ctx, organs: new Set([id]),
			title: () => "Usage", find: async () => assert.fail("no new destination lookup") });
		assert.equal(older.status, 200);
		assert.equal(older.value.ownerReceipt?.submissionId, retry.value.ownerReceipt?.submissionId);
		assert.equal(older.value.to, id);
	} finally { await h.close(ctx); rmSync(home, { recursive: true, force: true }); }
});
