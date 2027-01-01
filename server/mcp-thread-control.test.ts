import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { threadControl, threadState } from "./mcp-thread-control.ts";
import { listener } from "./scoped-mcp.ts";
import { thirdInput } from "../files/docs.ts";
import { promoteAged } from "./steer.ts";
import { userInput } from "./inputs.ts";

const allow = () => {};
const model = {
	id: "control-test", name: "control-test", api: "anthropic-messages", provider: "mock",
	baseUrl: "https://unused.invalid", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 512,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const agent = { model: { provider: model.provider, modelId: model.id } };

async function until(condition: () => Promise<boolean> | boolean) {
	for (let i = 0; i < 400; i++) {
		if (await condition()) return;
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	assert.fail("mock Pi turn timed out");
}

async function fixture(t: TestContext) {
	const home = mkdtempSync(join(tmpdir(), "log-control-"));
	const models = createModels({});
	let calls = 0;
	const finish: (() => void)[] = [];
	// Only an in-process model. Each invocation waits for explicit release or its own Pi abort.
	Object.assign(models, {
		getModel: () => model,
		streamSimple: (_model: unknown, _context: unknown, options: { signal: AbortSignal }) => {
			calls++;
			const done = new Promise(resolve => {
				const end = (stopReason: string) => resolve({
					role: "assistant", content: [{ type: "text", text: "private output" }],
					api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
					usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { ...model.cost, total: 0 } },
				});
				finish.push(() => end("stop"));
				if (options.signal.aborted) end("aborted");
				else options.signal.addEventListener("abort", () => end("aborted"), { once: true });
			});
			return { result: () => done, async *[Symbol.asyncIterator]() { yield { type: "done", reason: "stop", message: await done }; } };
		},
	});
	const open = async () => Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")), { models, registry: createRegistry() }, ctx);
	const stopped: number[] = [];
	const host = { harness: await open(), ctx, onThreadStopped: (thread: number) => stopped.push(thread) };
	t.after(async () => { await host.harness.close(ctx); rmSync(home, { recursive: true, force: true }); });
	const root = await host.harness.root(ctx);
	await root.configure(agent, ctx);
	const folder = await host.harness.createConversation({ ownership: { kind: "ownerless" }, agent }, ctx);
	const file = await host.harness.createConversation({ ownership: { kind: "ownerless" }, agent }, ctx);
	const read = (thread: number) => threadState(host, { thread, offset: 0 }, allow);
	const write = (args: Parameters<typeof threadControl>[1]) => threadControl(host, args, "owner", allow);
	return { host, home, root, folder, file, read, write, finish, stopped, calls: () => calls,
		reopen: async () => { await host.harness.close(ctx); host.harness = await open(); } };
}

test("owner queue edits preserve Pi identity, payload and placement order without launching a turn", async t => {
	const { root, file, read, write, host, calls, finish } = await fixture(t);
	const thread = root.id;
	const initialQueue = await host.harness.snapshot(InboxDoc, root.id, ctx);
	const initial = await read(thread);
	assert.equal(initial.active, null);
	assert.equal(initial.retryable, false);
	assert.deepEqual(await host.harness.snapshot(InboxDoc, root.id, ctx), initialQueue);
	await root.submit(userInput("private first"), ctx);
	await until(() => calls() === 1);
	const image = { src: "/media/test.png", content: { type: "image" as const, data: "AQID", mimeType: "image/png" } };
	const a = await root.submit({ ...userInput("private queued", undefined, 123, undefined, [image]), requestId: "kept", whenBusy: "followUp" }, ctx);
	const b = await root.submit(userInput("second"), ctx);
	const before = await read(thread);
	assert.equal(before.queueCount, 2);
	assert.equal(before.queue[0].source, "user");
	assert.deepEqual(before.queue.map(q => q.submissionId), [a.id, b.id]);
	assert.doesNotMatch(JSON.stringify(before), /private|second|kept/);
	const mode = { thread, revision: before.revision, nonce: "mode", command: { action: "mode", submissionId: a.id, mode: "steer" } } as const;
	await assert.rejects(write({ ...mode, thread: file.id }), /stale/);
	await assert.rejects(write({ ...mode, command: { action: "retry", taskId: before.active!.taskId } }), /stale/);
	const original = (await host.harness.snapshot(InboxDoc, root.id, ctx))!.items[0];
	const receipt = await write(mode);
	assert.equal(receipt.status, "changed");
	assert.equal(receipt.by, "mcp:owner");
	assert.deepEqual(await write(mode), { ...receipt, duplicate: true });
	assert.deepEqual((await host.harness.snapshot(InboxDoc, root.id, ctx))!.items[0], { ...original, mode: "steer" });
	assert.equal((await a.status(ctx)).requestId, "kept");
	await assert.rejects(write({ ...mode, command: { ...mode.command, mode: "followUp" } }), /nonce/);
	const cancel = { ...mode, nonce: "cancel", command: { action: "cancel", submissionId: b.id } } as const;
	await assert.rejects(write(cancel), /stale/);
	const changed = await read(thread);
	await write({ ...mode, nonce: "back", revision: changed.revision, command: { ...mode.command, mode: "followUp" } });
	await assert.rejects(write(cancel), /stale/); // A -> B -> A
	const latest = await read(thread);
	const revoke = () => { throw Error("Unauthorized"); };
	await assert.rejects(threadControl(host, { ...cancel, revision: latest.revision }, "owner", revoke), /Unauthorized/);
	const competing = await Promise.allSettled(["first", "other"].map(nonce => write({ ...cancel, nonce, revision: latest.revision })));
	assert.equal(competing.filter(x => x.status === "fulfilled").length, 1);
	assert.equal((await b.status(ctx)).status, "unanswered");
	assert.equal((await a.status(ctx)).status, "queued");
	assert.equal(calls(), 1);
	const stale = await read(thread);
	finish[0]();
	await until(() => calls() === 2);
	await assert.rejects(write({ ...mode, nonce: "placed", revision: stale.revision }), /stale/);
	assert.equal((await a.status(ctx)).status, "placed");
	finish[1]();
	await until(async () => !(await read(thread)).active);
	assert.equal(calls(), 2);
});

test("targeted stop and explicit retry fence successors, including lost replies across reopen", async t => {
	const { root, file, read, write, finish, stopped, calls, reopen, host } = await fixture(t);
	await root.submit(userInput("keep running"), ctx);
	await until(() => calls() === 1);
	await file.submit(userInput("private file"), ctx);
	await until(() => calls() === 2);
	const thread = file.id;
	const state = await read(thread);
	const stop = { thread, revision: state.revision, nonce: "cut", command: { action: "stop", taskId: state.active!.taskId } } as const;
	await assert.rejects(write({ ...stop, command: { ...stop.command, taskId: (await read(root.id)).active!.taskId } }), /stale/);
	const first = await write(stop);
	assert.equal(first.status, "stop_marked");
	await until(async () => (await read(thread)).retryable);
	assert.deepEqual(stopped, [thread]);
	assert.ok((await read(root.id)).active);
	assert.equal(calls(), 2);
	const failed = await read(thread);
	const retry = { thread, revision: failed.revision, nonce: "again", command: { action: "retry", taskId: failed.failed!.taskId } } as const;
	const results = await Promise.all([write(retry), write(retry)]);
	const receipt = results.find(x => !x.duplicate)!;
	assert.equal(receipt.status, "admitted");
	assert.equal(results.filter(x => x.duplicate).length, 1);
	await until(() => calls() === 3);
	assert.deepEqual(await write(stop), { ...first, duplicate: true });
	await assert.rejects(write({ ...stop, nonce: "old" }), /stale/);
	await assert.rejects(write({ ...retry, nonce: "late" }), /stale/);
	assert.notEqual((await read(thread)).active?.taskId, state.active!.taskId);
	assert.deepEqual(stopped, [thread]);
	finish[0](); finish[2]();
	await until(async () => !(await read(thread)).active && !(await read(root.id)).active);
	await reopen();
	assert.deepEqual(await write(retry), { ...receipt, duplicate: true });
	assert.equal((await host.harness.snapshot(LiveDoc, file.id, ctx))?.run, undefined);
	assert.equal(calls(), 3);
});

test("private owner discovery, nested authorization and revocation through the real listener", async t => {
	const { home, host, root, folder, file, calls, read, finish } = await fixture(t);
	const db = new DatabaseSync(":memory:");
	const token = () => randomBytes(24).toString("hex");
	const owner = token(), scoped = token();
	const hash = (tok: string) => createHash("sha256").update(tok).digest("hex");
	const grants = (admin: boolean) => writeFileSync(join(home, "mcp-grants.json"), JSON.stringify([
		{ app: "owner", sha256: hash(owner), tier: admin ? "principal-admin" : "scoped", threads: "*" },
		{ app: "reader", sha256: hash(scoped), tier: "scoped", threads: "*", send: "*", control: true },
	]), { mode: 0o600 });
	grants(true);
	const tree = () => ({ root: root.id, rooms: [{ id: folder.id, home: root.id }], artifacts: [{ id: file.id, home: folder.id }] });
	const srv = listener({ ...host, home, dir: home, port: 0, token: "", thirdInput: () => ({}),
		submitUser: async () => assert.fail(), note: async () => assert.fail() }, tree, db);
	t.after(() => { srv.close(); db.close(); });
	srv.listen(0, "127.0.0.1");
	await once(srv, "listening");
	const url = "http://127.0.0.1:" + (srv.address() as { port: number }).port + "/mcp";
	async function rpc(tok: string, name?: string, args?: object) {
		const res = await fetch(url, {
			method: "POST", headers: { authorization: "Bearer " + tok, "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: name ? "tools/call" : "tools/list", params: name ? { name, arguments: args } : {} }),
		});
		assert.equal(res.status, 200);
		const raw = await res.text();
		const line = raw.split("\n").find(l => l.startsWith("data:"))?.slice(5).trim() ?? raw;
		const message = JSON.parse(line);
		return message.result ?? { isError: true };
	}
	const names = async (tok: string) => (await rpc(tok)).tools.map((x: { name: string }) => x.name);
	for (const name of ["thread_state", "thread_control"]) {
		assert.ok((await names(owner)).includes(name));
		assert.ok(!(await names(scoped)).includes(name));
	}
	for (const thread of [root.id, folder.id, file.id]) {
		const state = (await rpc(owner, "thread_state", { thread })).structuredContent;
		assert.equal(state.thread, thread);
		assert.equal(state.active, null);
	}
	assert.ok((await rpc(owner, "thread_state", { thread: file.id + 1000 })).isError);
	await folder.submit(userInput("folder"), ctx);
	await until(() => calls() === 1);
	const held = await folder.submit(userInput("private held"), ctx);
	const thread = folder.id;
	const state = (await rpc(owner, "thread_state", { thread })).structuredContent;
	const command = { thread, nonce: "claim", revision: state.revision, command: { action: "cancel", submissionId: held.id } };
	assert.ok((await rpc(scoped, "thread_state", { thread })).isError);
	assert.ok((await rpc(scoped, "thread_control", command)).isError);
	assert.ok((await rpc(owner, "thread_control", { ...command, command: { action: "stop" } })).isError);
	assert.equal((await held.status(ctx)).status, "queued");
	const result = (await rpc(owner, "thread_control", command)).structuredContent;
	assert.equal(result.status, "cancelled");
	assert.equal((await rpc(owner, "thread_control", command)).structuredContent.duplicate, true);
	grants(false);
	assert.ok((await rpc(owner, "thread_control", command)).isError);
	assert.equal((await read(thread)).queueCount, 0);
	assert.equal(calls(), 1);
	finish[0]();
});

test("stop leaves retained items queued, revocation rolls back, and a retry never consumes a queue", async t => {
	const { host, file, read, write, calls } = await fixture(t);
	const thread = file.id;
	await file.submit(userInput("file in progress"), ctx);
	await until(() => calls() === 1);
	const held = await file.submit({ ...userInput("do not run"), whenBusy: "followUp" }, ctx);
	const state = await read(thread);
	const cancel = { thread, nonce: "cancel", revision: state.revision, command: { action: "cancel", submissionId: held.id } } as const;
	// Revoke between the initial check and the final mutation-line check.
	let checks = 0;
	await assert.rejects(threadControl(host, cancel, "owner", () => {
		if (++checks === 4) throw Error("revoked");
	}), /revoked/);
	assert.equal((await read(thread)).revision, state.revision);
	assert.equal((await held.status(ctx)).status, "queued");
	await write({ thread, revision: state.revision, nonce: "stop", command: { action: "stop", taskId: state.active!.taskId } });
	await until(async () => !(await read(thread)).active);
	const failed = await read(thread);
	assert.equal(failed.retryable, false);
	assert.equal(failed.queue[0].submissionId, held.id);
	await assert.rejects(write({ thread, revision: failed.revision, nonce: "retry",
		command: { action: "retry", taskId: failed.failed!.taskId } }), /stale/);
	assert.equal((await held.status(ctx)).status, "queued");
	await write({ ...cancel, revision: failed.revision });
	assert.equal((await read(thread)).retryable, true);
	assert.equal(calls(), 1);
});

test("queue pages are bounded and cannot advance past an intervening edit", async t => {
	const { host, root, read, write, calls } = await fixture(t);
	const thread = root.id;
	await root.submit(userInput("busy"), ctx);
	await until(() => calls() === 1);
	for (let i = 0; i < 51; i++) await root.submit(userInput("secret " + i), ctx);
	const first = await read(thread);
	assert.equal(first.queue.length, 50);
	assert.equal(first.nextOffset, 50);
	const next = { thread, offset: 50, revision: first.revision };
	const last = await threadState(host, next, allow);
	assert.equal(last.queue.length, 1);
	assert.equal(last.nextOffset, null);
	await write({ thread, nonce: "remove", revision: first.revision,
		command: { action: "cancel", submissionId: last.queue[0].submissionId } });
	await assert.rejects(threadState(host, next, allow), /stale/);
	await assert.rejects(threadState(host, { thread, offset: 50 }, allow), /stale/);
	assert.equal(calls(), 1);
});

test("explicit MCP followUp holds aged third-party mail even when its mode is unchanged", async t => {
	const { host, file, read, write, calls } = await fixture(t);
	const thread = file.id;
	await file.submit(userInput("busy"), ctx);
	await until(() => calls() === 1);
	const now = Date.now();
	const mail = (text: string, whenBusy: "followUp" | "steer") => file.submit({
		...thirdInput(text, "MCP app sender / send", now - 600_000), type: "input", whenBusy,
	}, ctx);
	const switched = await mail("switch", "steer");
	const same = await mail("hold", "followUp");
	const routine = await mail("ordinary", "followUp");
	const hold = (submissionId: number, revision: string, nonce: string) => write({
		thread, revision, nonce, command: { action: "mode", submissionId, mode: "followUp" },
	});
	await hold(switched.id, (await read(thread)).revision, "switch");
	const before = await read(thread);
	const first = await hold(same.id, before.revision, "hold");
	const held = await read(thread);
	const promoted = await promoteAged({ ...host, conversations: [thread], now, afterMs: 120_000 });
	assert.deepEqual(promoted.map(p => p.id), [routine.id]);
	assert.equal(first.status, "changed");
	assert.notEqual(held.revision, before.revision);
	assert.deepEqual(await hold(same.id, before.revision, "hold"), { ...first, duplicate: true });
	const after = await read(thread);
	assert.deepEqual(after.queue.map(q => [q.submissionId, q.mode, q.held]), [
		[switched.id, "followUp", true], [same.id, "followUp", true], [routine.id, "steer", false],
	]);
	assert.equal((await hold(same.id, after.revision, "already-held")).status, "unchanged");
	assert.equal((await read(thread)).revision, after.revision);
	assert.equal(calls(), 1);
});

test("thread_state and thread_control accept exact canonical addresses, keep numeric identity, and reject fuzzy/aliases/unauthorized", async t => {
	const { home, host, root, folder, file, calls, finish } = await fixture(t);
	const db = new DatabaseSync(":memory:");
	const token = () => randomBytes(24).toString("hex");
	const owner = token(), scoped = token();
	const hash = (tok: string) => createHash("sha256").update(tok).digest("hex");
	writeFileSync(join(home, "mcp-grants.json"), JSON.stringify([
		{ app: "owner", sha256: hash(owner), tier: "principal-admin", threads: "*" },
		{ app: "reader", sha256: hash(scoped), tier: "scoped", threads: "*", send: "*", control: true },
	]), { mode: 0o600 });
	const state = {
		root: root.id,
		rooms: [{ id: folder.id, title: "Log Room", home: root.id }],
		artifacts: [{ id: file.id, title: "UI Spec", home: folder.id }],
	};
	const srv = listener({ ...host, home, dir: home, port: 0, token: "", thirdInput: () => ({}),
		submitUser: async () => assert.fail(), note: async () => assert.fail() }, () => state, db);
	t.after(() => { srv.close(); db.close(); });
	srv.listen(0, "127.0.0.1");
	await once(srv, "listening");
	const url = "http://127.0.0.1:" + (srv.address() as { port: number }).port + "/mcp";
	async function rpc(tok: string, name: string, args: object) {
		const res = await fetch(url, {
			method: "POST", headers: { authorization: "Bearer " + tok, "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
		});
		const raw = await res.text();
		const line = raw.split("\n").find(l => l.startsWith("data:"))?.slice(5).trim() ?? raw;
		const message = JSON.parse(line);
		return message.result ?? { isError: true };
	}

	// Exact canonical addresses resolve to immutable numeric thread IDs.
	assert.equal((await rpc(owner, "thread_state", { thread: "main" })).structuredContent.thread, root.id);
	assert.equal((await rpc(owner, "thread_state", { thread: "log-room" })).structuredContent.thread, folder.id);
	assert.equal((await rpc(owner, "thread_state", { thread: "log-room/ui-spec" })).structuredContent.thread, file.id);

	// Fuzzy names, organ aliases, and unknown addresses fail closed identically.
	const missing = await rpc(owner, "thread_state", { thread: "log-room/missing" });
	assert.equal(missing.isError, true);
	for (const bad of ["UI Spec", "core", "library", "0"]) {
		assert.deepEqual(await rpc(owner, "thread_state", { thread: bad }), missing);
	}

	// thread_control by canonical address cancels queued work and shares idempotency with numeric ID.
	await file.submit(userInput("file busy"), ctx);
	await until(() => calls() === 1);
	const held = await file.submit(userInput("queued item"), ctx);
	const readBySlug = (await rpc(owner, "thread_state", { thread: "log-room/ui-spec" })).structuredContent;
	const ctrl = { thread: "log-room/ui-spec", nonce: "slug-cancel", revision: readBySlug.revision, command: { action: "cancel", submissionId: held.id } };
	assert.equal((await rpc(scoped, "thread_control", ctrl)).isError, true);
	const cancelled = (await rpc(owner, "thread_control", ctrl)).structuredContent;
	assert.equal(cancelled.status, "cancelled");
	assert.equal(cancelled.thread, file.id);
	// Same nonce with numeric thread ID replays as duplicate.
	const replay = (await rpc(owner, "thread_control", { ...ctrl, thread: file.id })).structuredContent;
	assert.equal(replay.duplicate, true);
	assert.equal(replay.thread, file.id);

	// Rename updates canonical address; old address fails closed, numeric ID stays stable.
	state.artifacts[0].title = "UI Final";
	assert.equal((await rpc(owner, "thread_state", { thread: "log-room/ui-spec" })).isError, true);
	assert.equal((await rpc(owner, "thread_state", { thread: "log-room/ui-final" })).structuredContent.thread, file.id);
	assert.equal((await rpc(owner, "thread_state", { thread: file.id })).structuredContent.thread, file.id);
	finish[0]();
});
