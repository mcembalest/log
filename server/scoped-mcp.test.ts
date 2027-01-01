import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { listener, mcpToolReference } from "./scoped-mcp.ts";

test("loopback MCP authenticates, scopes and rechecks after asynchronous reads", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-");
	const db = new DatabaseSync(":memory:");
	db.exec(`
		CREATE TABLE entries(id,conversation_id,commit_seq,record);
		INSERT INTO entries VALUES(4,2,1,'{"kind":"log.user"}'),(5,3,1,'{"kind":"log.user"}'),(6,7,2,'{}');
		CREATE TABLE standing(id,cid,key,state,history);
		INSERT INTO standing VALUES(1,2,'a','live',0),(2,2,'a','replaced',0);
		CREATE TABLE tasks(id,status,conversation_id);
		INSERT INTO tasks VALUES(1,'waiting',2),(2,'hidden',3);
		CREATE TABLE runs(id,kind,status,started,thread TEXT);
		INSERT INTO runs VALUES(1,'job','done',5,'2'),(2,'job','hidden',6,'3');
	`);
	const key = randomBytes(32).toString("hex");
	const file = home + "/mcp-grants.json";
	writeFileSync(file, JSON.stringify([{ app: "test", sha256: createHash("sha256").update(key).digest("hex"), threads: [2, 7, 8], archived: true }]));
	let revoke = false;
	const entries = async () => {
		if (revoke) writeFileSync(file, "[]");
		return { items: [{ id: 4, kind: "pi.assistant", model: [{ role: "assistant", content: [
			{ type: "text", text: "visible" }, { type: "toolCall", arguments: "hidden" },
		] }] }] };
	};
	let onTreeRead = () => {};
	const http = listener({ home, harness: { conversation: () => ({ entries }), snapshot: () => ({ versions: [{ n: 1, at: 10, source: "hidden" }] }) } } as any,
		() => {
			onTreeRead();
			return { root: 1, rooms: [{ id: 2 }, { id: 3, title: "hidden" }], artifacts: [{ id: 8 }] };
		}, db);
	t.after(() => { http.close(); db.close(); rmSync(home, { recursive: true }); });
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	assert.equal((await fetch(url, { method: "POST" })).status, 401);
	const oldEvents = process.env.LOG_MCP_EVENTS;
	process.env.LOG_MCP_EVENTS = "1";
	t.after(() => {
		if (oldEvents === undefined) delete process.env.LOG_MCP_EVENTS;
		else process.env.LOG_MCP_EVENTS = oldEvents;
	});
	const rpc = async (method: string, params: object, denied = false) => {
		const res = await fetch(url, { method: "POST", headers: { ...(method === "server/discover" || method.startsWith("events/") ? { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(method === "events/poll" ? { "Mcp-Name": "message.created" } : {}) } : {}), authorization: "Bearer " + key,
			accept: "application/json, text/event-stream", "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
		const raw = await res.text();
		assert.doesNotMatch(raw, /hidden/);
		const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
		if (denied) {
			assert.ok(data.error, raw);
			return;
		}
		assert.ok(data.result, raw);
		return data.result;
	};
	assert.ok((await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } })).serverInfo);
	assert.deepEqual((await rpc("server/discover", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } })).supportedVersions, ["2026-07-28"]);
	const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28",
		"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } } };
	assert.equal((await rpc("events/list", { _meta })).events.length, 2);
	const poll = await rpc("events/poll", { _meta, name: "message.created", arguments: { thread: 2 }, cursor: "message.created/2/0/0" });
	assert.equal(poll.events[0].data.entityId, 4);
	await rpc("events/poll", { _meta, name: "message.created", arguments: { thread: 3 } }, true);
	await rpc("events/poll", { _meta: { ..._meta, "io.modelcontextprotocol/clientCapabilities": {} },
		name: "message.created", arguments: { thread: 2 } }, true);
	const baselineTools = (await rpc("tools/list", {})).tools;
	assert.equal(baselineTools.length, 6);
	const documented = (await mcpToolReference()).find(p => p.id === "scoped-read")!.tools;
	assert.deepEqual(baselineTools.sort((a: any,b: any) => a.name.localeCompare(b.name, "en")), documented);
	const call = (name: string, args: object) => rpc("tools/call", { name, arguments: args });
	assert.deepEqual((await call("thread_tree", {})).structuredContent.threads, [{ id: 2, title: "", kind: "room", address: "untitled" }, { id: 8, title: "", kind: "artifact", address: "untitled-8" }]);
	assert.equal((await call("thread_tree", { archived: true })).structuredContent.threads.at(-1).id, 7);
	const names = (await rpc("tools/list", {})).tools.map((tool: any) => tool.name);
	assert.ok(names.includes("thread_activity") && !names.includes("atlas"));
	const activity = await call("thread_activity", { thread: 2 });
	assert.equal(activity.structuredContent.standing.asks, 0);
	assert.deepEqual(await call("atlas", { thread: 2 }), activity);
	assert.equal((await call("atlas", { thread: 3 })).isError, true);
	// No Main grant. The Usage subset covers a room and an artifact, plus a separate archive opt-in.
	const setUsage = (usage: number[]) => writeFileSync(file, JSON.stringify([{
		app: "test", sha256: createHash("sha256").update(key).digest("hex"), threads: [2, 7, 8], usage, archived: true,
	}]));
	setUsage([2, 7, 8]);
	assert.ok((await rpc("tools/list", {})).tools.some((tool: any) => tool.name === "usage_summary"));
	const insert = db.prepare("INSERT INTO entries VALUES(?,?,1,?)");
	insert.run(7, 8, JSON.stringify({ kind: "log.third", data: { by: "MCP app test / send", at: 101, text: "hidden" } }));
	insert.run(8, 2, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: 102, usage: {
		input: 8, output: 4, cacheRead: 7, cacheWrite: 0, cost: { total: 0.125 },
	} }] }));
	insert.run(9, 8, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: 103 }] }));
	insert.run(10, 8, JSON.stringify({ kind: "log.third", data: { by: "mail" } }));
	const usage = async (args = {}) => (await call("usage_summary", args)).structuredContent;
	const page = await usage();
	assert.ok(!("atlas" in page));
	assert.equal(page.threads[0].thread, 2);
	assert.deepEqual(page.total, { userMessages: 1, mcpMessages: 1, otherThirdPartyMessages: 1, assistantCalls: 2,
		tokenReports: 1, input: 8, output: 4, cacheRead: 7, cacheWrite: 0, costReports: 1, recordedUsd: 0.125 });
	assert.deepEqual([page.entries, page.earliestMs, page.latestMs, page.before], [5, 101, 103, undefined]);
	assert.deepEqual(page.threads.map((r: any) => r.thread), [2, 8]);
	assert.equal((await usage({ thread: 8 })).total.recordedUsd, null);
	assert.equal((await usage({ archived: true })).entries, 6);
	const window = { fromMs: 102, toMs: 103 };
	const timed = await usage({ window });
	assert.deepEqual([timed.scanned, timed.entries, timed.undated, timed.total.recordedUsd], [5, 1, 2, 0.125]);
	assert.equal((await call("usage_summary", { window: { fromMs: 1, toMs: 1 } })).isError, true);
	for (const thread of [1, 3, 7]) assert.equal((await call("usage_summary", { thread })).isError, true);
	for (let i = 11; i <= 520; i++) insert.run(i, 3, '{"kind":"log.user","data":{"at":999999}}');
	assert.deepEqual(await usage(), page);
	for (let i = 521; i <= 1020; i++) insert.run(i, 8, '{"kind":"pi.user"}');
	const recent = await usage();
	assert.deepEqual([recent.entries, recent.total.userMessages, recent.before], [500, 500, 521]);
	assert.deepEqual(await usage({ before: recent.before }), page);
	const empty = await usage({ window });
	assert.equal(empty.entries, 0);
	assert.deepEqual(await usage({ window, before: empty.before }), timed);
	// Revoke between initial authorization and the final read check.
	onTreeRead = () => setUsage([2]);
	const changed = await call("usage_summary", {});
	assert.equal(changed.isError, true);
	assert.equal(changed.structuredContent, undefined);
	onTreeRead = () => {};
	setUsage([2]);
	assert.equal((await call("usage_summary", { thread: 8 })).isError, true);
	assert.equal((await usage({ before: recent.before })).entries, 2);
	setUsage([]);
	assert.equal((await rpc("tools/list", {})).tools.length, 6);

	const state = (await call("job_status", { thread: 2 })).structuredContent;
	assert.equal(state.tasks[0].status, "waiting");
	assert.equal(state.jobs[0].status, "done");
	assert.equal((await call("artifact_versions", { thread: 8 })).structuredContent.versions[0].n, 1);
	assert.equal((await call("history_search", { thread: 2, query: "vis" })).structuredContent.matches[0].id, 4);
	assert.equal((await call("entry_read", { thread: 3, id: 4 })).isError, true);
	assert.equal((await call("entry_read", { thread: 2, id: 4 })).structuredContent.text, "visible");
	revoke = true;
	assert.equal((await call("entry_read", { thread: 2, id: 4 })).isError, true);
});

test("explicit write grants admit one native follow-up and expose only its receipt", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mail-");
	const ctx = BACKGROUND_CONTEXT;
	const harness = await Harness.open(await openNodeSqliteStorage(home + "/log.sqlite"),
		{ models: createModels({}), registry: createRegistry() }, ctx);
	const root = await harness.root(ctx);
	const db = new DatabaseSync(home + "/log.sqlite", { readOnly: true });
	const http = listener({ home, harness, ctx } as any, () => ({ root: root.id, rooms: [{ id: 9 }], artifacts: [] }), db);
	const old = process.env.LOG_MCP_FOLLOW_UP;
	process.env.LOG_MCP_FOLLOW_UP = "1";
	t.after(async () => {
		if (old === undefined) delete process.env.LOG_MCP_FOLLOW_UP;
		else process.env.LOG_MCP_FOLLOW_UP = old;
		http.close(); db.close(); await harness.close(ctx); rmSync(home, { recursive: true });
	});
	const key = randomBytes(32).toString("hex");
	writeFileSync(home + "/mcp-grants.json", JSON.stringify([{ app: "test", sha256: createHash("sha256").update(key).digest("hex"),
		threads: [root.id, 9], send: [root.id] }]));
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const call = async (name: string, args: object) => {
		const r = await fetch("http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp", {
			method: "POST", headers: { authorization: "Bearer " + key, accept: "application/json, text/event-stream", "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
		const raw = await r.text();
		return JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw).result;
	};
	const receipt = { thread: root.id, nonce: "http-1" };
	const args = { ...receipt, kind: "send", text: "hello" };
	assert.equal((await call("message_submit", { ...args, thread: 9 })).isError, true);
	const first = (await call("message_submit", args)).structuredContent;
	assert.equal(first.acceptance, "submitted");
	assert.equal((await call("message_submit", args)).structuredContent.acceptance, "duplicate");
	assert.equal((await call("message_status", receipt)).structuredContent.submissionId, first.submissionId);
});

test("log.third flows end-to-end across events, entry_read, history_search, multi-app grants, revocation and native receipts", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-e2e-");
	const ctx = BACKGROUND_CONTEXT;
	const harness = await Harness.open(await openNodeSqliteStorage(home + "/log.sqlite"),
		{ models: createModels({}), registry: createRegistry() }, ctx);
	const root = await harness.root(ctx);
	const shared = await harness.createConversation({ ownership: { kind: "ownerless" } }, ctx);
	const db = new DatabaseSync(home + "/log.sqlite", { readOnly: true });
	const http = listener({ home, harness, ctx } as any,
		() => ({ root: root.id, rooms: [{ id: shared.id, title: "Shared" }], artifacts: [] }), db);
	const oldFollow = process.env.LOG_MCP_FOLLOW_UP;
	const oldEvents = process.env.LOG_MCP_EVENTS;
	delete process.env.LOG_MCP_FOLLOW_UP;
	delete process.env.LOG_MCP_EVENTS;
	t.after(async () => {
		if (oldFollow === undefined) delete process.env.LOG_MCP_FOLLOW_UP;
		else process.env.LOG_MCP_FOLLOW_UP = oldFollow;
		if (oldEvents === undefined) delete process.env.LOG_MCP_EVENTS;
		else process.env.LOG_MCP_EVENTS = oldEvents;
		http.close(); db.close(); await harness.close(ctx); rmSync(home, { recursive: true });
	});
	const keyA = randomBytes(32).toString("hex");
	const keyB = randomBytes(32).toString("hex");
	const hash = (k: string) => createHash("sha256").update(k).digest("hex");
	const grantsFile = home + "/mcp-grants.json";
	const writeGrants = (grants: object[]) => writeFileSync(grantsFile, JSON.stringify(grants));
	writeGrants([
		{ app: "alpha", sha256: hash(keyA), threads: [root.id, shared.id], send: [root.id, shared.id] },
		{ app: "beta", sha256: hash(keyB), threads: [shared.id], send: [] },
	]);
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const base = "http://127.0.0.1:" + (http.address() as { port: number }).port;
	const url = base + "/mcp";
	const eventsMeta = {
		"io.modelcontextprotocol/protocolVersion": "2026-07-28",
		"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
	};
	const rpc = async (key: string, method: string, params: object, expectError = false) => {
		const isEvents = method.startsWith("events/");
		const res = await fetch(url, {
			method: "POST",
			headers: {
				...(isEvents ? { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
					...(method === "events/poll" ? { "Mcp-Name": (params as { name?: string }).name ?? "message.created" } : {}) } : {}),
				authorization: "Bearer " + key,
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		const raw = await res.text();
		const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
		if (expectError) {
			assert.ok(data.error, raw);
			return data.error;
		}
		assert.ok(data.result, raw);
		return data.result;
	};
	const call = (key: string, name: string, args: object) => rpc(key, "tools/call", { name, arguments: args });

	// Opt-in defaults: follow-up tools and events are disabled until explicitly enabled.
	assert.equal((await rpc(keyA, "tools/list", {})).tools.length, 6);
	await rpc(keyA, "events/list", { _meta: eventsMeta }, true);

	process.env.LOG_MCP_FOLLOW_UP = "1";
	process.env.LOG_MCP_EVENTS = "1";

	// App alpha gets write tools; read-only app beta still gets only the 6 read tools.
	assert.equal((await rpc(keyA, "tools/list", {})).tools.length, 8);
	assert.equal((await rpc(keyB, "tools/list", {})).tools.length, 6);

	// Seed cursors and commit a real user message + a hidden tool-call-only assistant entry in shared.
	const sharedCursorA = (await rpc(keyA, "events/poll", { _meta: eventsMeta, name: "message.created", arguments: { thread: shared.id } })).cursor;
	const sharedCursorB = (await rpc(keyB, "events/poll", { _meta: eventsMeta, name: "message.created", arguments: { thread: shared.id } })).cursor;
	await rpc(keyB, "events/poll", { _meta: eventsMeta, name: "message.created", arguments: { thread: root.id } }, true);

	let hiddenAssistantId = 0;
	await shared.commit(async tx => {
		const u = await tx.appendEntry(shared.id, {
			kind: "log.user",
			data: { text: "human hello", at: Date.now() },
			model: [{ role: "user", content: "human hello", timestamp: Date.now() }],
		});
		assert.ok(u.id);
		const a = await tx.appendEntry(shared.id, {
			kind: "pi.assistant",
			model: [{
				role: "assistant",
				content: [{ type: "text", text: "" }, { type: "toolCall", id: "c1", name: "bash", arguments: {} }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "test",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.now(),
			}],
		});
		hiddenAssistantId = a.id;
	}, ctx);

	// Alpha submits attributed follow-ups to both shared and root.
	const subShared = (await call(keyA, "message_submit", { thread: shared.id, nonce: "n-shared", kind: "send", text: "alpha note on shared" })).structuredContent;
	assert.equal(subShared.acceptance, "submitted");
	assert.equal(subShared.delivery, "placed");
	assert.ok(subShared.entry);
	assert.equal(subShared.review, "unknown");
	assert.equal(subShared.completion, "unknown");

	const subRoot = (await call(keyA, "message_submit", { thread: root.id, nonce: "n-root", kind: "send", text: "alpha secret on root" })).structuredContent;
	assert.equal(subRoot.acceptance, "submitted");
	assert.ok(subRoot.entry);

	// Native receipt check by alpha.
	const receiptA = (await call(keyA, "message_status", { thread: shared.id, nonce: "n-shared" })).structuredContent;
	assert.equal(receiptA.submissionId, subShared.submissionId);
	assert.equal(receiptA.entry, subShared.entry);

	// Events poll on shared suppresses alpha's own log.third (anti-self-trigger) while beta receives human + alpha log.third (skipping empty-text toolCall assistant).
	const pollA = await rpc(keyA, "events/poll", { _meta: eventsMeta, name: "message.created", arguments: { thread: shared.id }, cursor: sharedCursorA });
	const pollB = await rpc(keyB, "events/poll", { _meta: eventsMeta, name: "message.created", arguments: { thread: shared.id }, cursor: sharedCursorB });
	assert.equal(pollA.events.length, 1);
	assert.equal(pollB.events.length, 2);
	assert.equal(pollB.events[0].data.entityId, pollA.events[0].data.entityId);
	assert.ok(!pollA.events.some((e: any) => e.data.entityId === subShared.entry));
	assert.ok(!pollB.events.some((e: any) => e.data.entityId === hiddenAssistantId));
	const thirdEventId = pollB.events.at(-1).data.entityId;
	assert.equal(thirdEventId, subShared.entry);

	// Follow event -> entry_read & history_search for BOTH alpha and beta with explicit third-person provenance.
	for (const key of [keyA, keyB]) {
		const readThird = (await call(key, "entry_read", { thread: shared.id, id: thirdEventId })).structuredContent;
		assert.equal(readThird.role, "third_person");
		assert.equal(readThird.source, "log.third");
		assert.equal(readThird.thirdPerson, true);
		assert.equal(readThird.by, "MCP app alpha / send");
		assert.match(readThird.text, /alpha note on shared/);

		// Hidden empty-text assistant entry is not readable.
		assert.equal((await call(key, "entry_read", { thread: shared.id, id: hiddenAssistantId })).isError, true);

		// history_search distinguishes role=third_person from role=user.
		const thirdHits = (await call(key, "history_search", { thread: shared.id, query: "alpha note", role: "third_person" })).structuredContent.matches;
		assert.equal(thirdHits.length, 1);
		assert.equal(thirdHits[0].id, thirdEventId);
		assert.equal(thirdHits[0].role, "third_person");
		assert.equal(thirdHits[0].thirdPerson, true);
		assert.equal(thirdHits[0].by, "MCP app alpha / send");

		const userHits = (await call(key, "history_search", { thread: shared.id, query: "alpha note", role: "user" })).structuredContent.matches;
		assert.equal(userHits.length, 0);
		const humanHits = (await call(key, "history_search", { thread: shared.id, query: "human hello", role: "user" })).structuredContent.matches;
		assert.equal(humanHits.length, 1);
		assert.equal(humanHits[0].role, "user");
		assert.equal(humanHits[0].thirdPerson, undefined);
	}

	// Beta cannot read or search root's log.third entry.
	assert.equal((await call(keyB, "entry_read", { thread: root.id, id: subRoot.entry })).isError, true);
	assert.equal((await call(keyB, "history_search", { thread: root.id, query: "alpha secret" })).isError, true);

	// replyTo accepts visible log.third and rejects hidden toolCall-only assistant entry.
	const replyOk = (await call(keyA, "message_submit", { thread: shared.id, nonce: "n-reply-ok", kind: "reply", replyTo: thirdEventId, text: "follow up" })).structuredContent;
	assert.equal(replyOk.acceptance, "submitted");
	assert.equal((await call(keyA, "message_submit", { thread: shared.id, nonce: "n-reply-bad", kind: "reply", replyTo: hiddenAssistantId, text: "nope" })).isError, true);

	// Grant beta send on shared: beta still cannot see alpha's native receipt for the same nonce.
	writeGrants([
		{ app: "alpha", sha256: hash(keyA), threads: [root.id, shared.id], send: [root.id, shared.id] },
		{ app: "beta", sha256: hash(keyB), threads: [shared.id], send: [shared.id] },
	]);
	assert.equal((await call(keyB, "message_status", { thread: shared.id, nonce: "n-shared" })).isError, true);

	// Revoke beta completely and revoke alpha's send on shared while preserving alpha's read grant.
	writeGrants([
		{ app: "alpha", sha256: hash(keyA), threads: [root.id, shared.id], send: [root.id] },
	]);
	const revokedRes = await fetch(url, {
		method: "POST",
		headers: { authorization: "Bearer " + keyB, accept: "application/json, text/event-stream", "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "entry_read", arguments: { thread: shared.id, id: thirdEventId } } }),
	});
	assert.equal(revokedRes.status, 401);
	assert.match(revokedRes.headers.get("www-authenticate") ?? "", /^Bearer\b/);
	assert.equal((await call(keyA, "entry_read", { thread: shared.id, id: thirdEventId })).structuredContent.id, thirdEventId);
	assert.equal((await call(keyA, "message_submit", { thread: shared.id, nonce: "n-after-revoke", kind: "send", text: "blocked" })).isError, true);
	assert.equal((await call(keyA, "message_status", { thread: shared.id, nonce: "n-shared" })).isError, true);
});

test("HTTP status conformance, maxAgeMs filtering, and history_search before=1", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-conf-");
	const db = new DatabaseSync(":memory:");
	const now = Date.now();
	const old = now - 600_000;
	db.exec(`
		CREATE TABLE entries(id,conversation_id,commit_seq,record);
		INSERT INTO entries VALUES
			(1,2,1,'{"kind":"log.third","data":{"text":"stale","at":${old},"by":"mail"}}'),
			(2,2,2,'{"kind":"log.third","data":{"text":"fresh","at":${now},"by":"mail"}}');
	`);
	const key = randomBytes(32).toString("hex");
	writeFileSync(home + "/mcp-grants.json", JSON.stringify([{
		app: "conf", sha256: createHash("sha256").update(key).digest("hex"), threads: [2],
	}]));
	const http = listener({ home, harness: { conversation: () => ({ entries: async () => ({ items: [] }) }) } } as any,
		() => ({ root: 1, rooms: [{ id: 2 }], artifacts: [] }), db);
	const oldEvents = process.env.LOG_MCP_EVENTS;
	process.env.LOG_MCP_EVENTS = "1";
	t.after(() => {
		if (oldEvents === undefined) delete process.env.LOG_MCP_EVENTS;
		else process.env.LOG_MCP_EVENTS = oldEvents;
		http.close(); db.close(); rmSync(home, { recursive: true });
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const base = "http://127.0.0.1:" + (http.address() as { port: number }).port;

	const getRes = await fetch(base + "/mcp", { method: "GET" });
	assert.equal(getRes.status, 405);
	assert.equal(getRes.headers.get("allow"), "POST");
	const delRes = await fetch(base + "/mcp", { method: "DELETE" });
	assert.equal(delRes.status, 405);
	assert.equal(delRes.headers.get("allow"), "POST");
	assert.equal((await fetch(base + "/other", { method: "POST" })).status, 404);
	assert.equal((await fetch(base + "/mcp", { method: "POST", headers: { origin: "http://evil.example" } })).status, 403);
	const unauth = await fetch(base + "/mcp", { method: "POST" });
	assert.equal(unauth.status, 401);
	assert.match(unauth.headers.get("www-authenticate") ?? "", /^Bearer\b/);

	const _meta = {
		"io.modelcontextprotocol/protocolVersion": "2026-07-28",
		"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
	};
	const pollRes = await fetch(base + "/mcp", {
		method: "POST",
		headers: {
			"MCP-Protocol-Version": "2026-07-28",
			"Mcp-Method": "events/poll",
			"Mcp-Name": "message.created",
			authorization: "Bearer " + key,
			accept: "application/json, text/event-stream",
			"content-type": "application/json",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/poll",
			params: { _meta, name: "message.created", arguments: { thread: 2 }, cursor: "message.created/2/0/0", maxAgeMs: 60_000 } }),
	});
	const pollRaw = await pollRes.text();
	const poll = JSON.parse(pollRaw.match(/^data: (.*)$/m)?.[1] ?? pollRaw).result;
	assert.equal(poll.truncated, true);
	assert.deepEqual(poll.events.map((e: any) => e.data.entityId), [2]);
	assert.equal(poll.events[0].timestamp, new Date(now).toISOString());

	const searchRes = await fetch(base + "/mcp", {
		method: "POST",
		headers: { authorization: "Bearer " + key, accept: "application/json, text/event-stream", "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call",
			params: { name: "history_search", arguments: { thread: 2, query: "x", before: 1 } } }),
	});
	const searchRaw = await searchRes.text();
	const search = JSON.parse(searchRaw.match(/^data: (.*)$/m)?.[1] ?? searchRaw).result;
	assert.deepEqual(search.structuredContent.matches, []);
});


test("reference discovery records the actual conditional owner and scoped contracts, without installation state", async () => {
	const profiles = await mcpToolReference();
	assert.deepEqual(profiles, await mcpToolReference());
	const tool = (profile: string, name: string) => profiles.find(p => p.id === profile)!.tools.find(t => t.name === name);
	assert.equal(tool("scoped-read", "job_submit"), undefined);
	assert.equal(tool("scoped-attach", "job_submit"), undefined);
	assert.equal(tool("scoped-read", "message_submit"), undefined);
	const job = tool("owner","job_submit")!;
	assert.ok((job.inputSchema.required as string[]).includes("account"));
	assert.equal((job.inputSchema.properties as any).notify.default, "passive");
	assert.equal((tool("owner","message_submit")!.inputSchema.properties as any).attachments, undefined);
	assert.ok((tool("owner-attach","message_submit")!.inputSchema.properties as any).attachments);
	assert.equal((tool("scoped-send","message_submit")!.inputSchema.properties as any).steer, undefined);
	assert.ok((tool("owner","message_submit")!.inputSchema.properties as any).steer);
});

test("exact canonical address lookup on scoped MCP read tools: numeric fallback, rename/move, no fuzzy/aliases, and no unauthorized leakage", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-addr-");
	const db = new DatabaseSync(":memory:");
	db.exec(`
		CREATE TABLE entries(id,conversation_id,commit_seq,record);
		INSERT INTO entries VALUES(4,20,1,'{"kind":"log.user"}'),(5,30,1,'{"kind":"log.user"}');
		CREATE TABLE standing(id,cid,key,state,history);
		CREATE TABLE tasks(id,status,conversation_id);
		CREATE TABLE runs(id,kind,status,started,thread TEXT);
	`);
	const key = randomBytes(32).toString("hex");
	writeFileSync(home + "/mcp-grants.json", JSON.stringify([{
		app: "addr", sha256: createHash("sha256").update(key).digest("hex"), threads: [10, 20], usage: [10, 20],
	}]));
	const state = {
		root: 1,
		rooms: [
			{ id: 10, title: "Log Room", home: 1 },
			{ id: 11, title: "Secret Room", home: 1 },
		],
		artifacts: [
			{ id: 20, title: "Paper Draft", home: 10 },
			{ id: 30, title: "Private Note", home: 11 },
		],
	};
	const entries = async () => ({ items: [{ id: 4, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "hello" }] }] }] });
	const http = listener({ home, harness: { conversation: () => ({ entries }), snapshot: () => ({ versions: [{ n: 1, at: 10 }] }) } } as any, () => state, db);
	t.after(() => { http.close(); db.close(); rmSync(home, { recursive: true, force: true }); });
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	const call = async (name: string, args: object) => {
		const res = await fetch(url, {
			method: "POST",
			headers: { authorization: "Bearer " + key, accept: "application/json, text/event-stream", "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
		});
		const raw = await res.text();
		return JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw).result;
	};

	// thread_tree includes canonical addresses only for granted threads (never unauthorized siblings).
	const tree = (await call("thread_tree", {})).structuredContent.threads;
	assert.deepEqual(tree, [
		{ id: 10, title: "Log Room", kind: "room", address: "log-room" },
		{ id: 20, title: "Paper Draft", kind: "artifact", parent: 10, address: "log-room/paper-draft" },
	]);

	// Exact canonical address lookup works on read tools and matches numeric ID lookup.
	assert.deepEqual((await call("thread_activity", { thread: "log-room/paper-draft" })).structuredContent,
		(await call("thread_activity", { thread: 20 })).structuredContent);
	assert.equal((await call("artifact_versions", { thread: "/Log Room/Paper Draft" })).structuredContent.thread, 20);
	assert.equal((await call("entry_read", { thread: "log-room/paper-draft", id: 4 })).structuredContent.thread, 20);
	assert.equal((await call("history_search", { thread: "log-room/paper-draft", query: "hello" })).structuredContent.thread, 20);
	assert.deepEqual((await call("usage_summary", { thread: "log-room/paper-draft" })).structuredContent,
		(await call("usage_summary", { thread: 20 })).structuredContent);

	// Fuzzy names and unscoped organ aliases are rejected (exact canonical path only).
	for (const bad of ["Paper", "paper-draft", "core", "library", "0"]) {
		assert.equal((await call("thread_activity", { thread: bad })).isError, true, bad);
	}

	// Unauthorized slug target returns the exact same safe error as nonexistent target (no existence leak).
	const unauth = await call("thread_activity", { thread: "secret-room/private-note" });
	const missing = await call("thread_activity", { thread: "secret-room/does-not-exist" });
	assert.equal(unauth.isError, true);
	assert.deepEqual(unauth, missing);

	// Rename/move updates address immediately; old address fails closed, numeric ID stays stable.
	state.artifacts[0].title = "Final Paper";
	assert.equal((await call("thread_activity", { thread: "log-room/paper-draft" })).isError, true);
	assert.equal((await call("thread_activity", { thread: "log-room/final-paper" })).structuredContent.thread, 20);
	assert.equal((await call("thread_activity", { thread: 20 })).structuredContent.thread, 20);
});

test("scoped address lookup is no oracle for a hidden ancestor: granted thread under an ungranted room is numeric-only", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-hidden-");
	const db = new DatabaseSync(":memory:");
	db.exec(`
		CREATE TABLE entries(id,conversation_id,commit_seq,record);
		INSERT INTO entries VALUES(4,20,1,'{"kind":"log.user"}');
		CREATE TABLE standing(id,cid,key,state,history);
		CREATE TABLE tasks(id,status,conversation_id);
		CREATE TABLE runs(id,kind,status,started,thread TEXT);
	`);
	const key = randomBytes(32).toString("hex");
	writeFileSync(home + "/mcp-grants.json", JSON.stringify([{
		app: "hidden", sha256: createHash("sha256").update(key).digest("hex"), threads: [10, 20], observe: true,
	}]));
	const state = {
		root: 1,
		rooms: [{ id: 10, title: "Log Room", home: 1 }, { id: 11, title: "Secret Room", home: 1 }],
		artifacts: [{ id: 20, title: "Final Paper", home: 10 }],
	};
	const harness = { conversation: () => ({ entries: async () => ({ items: [] }) }), snapshot: () => ({ versions: [], items: [] }) };
	const http = listener({ home, harness, ctx: BACKGROUND_CONTEXT } as any, () => state, db);
	t.after(() => { http.close(); db.close(); rmSync(home, { recursive: true, force: true }); });
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	const call = async (name: string, args: object) => {
		const res = await fetch(url, {
			method: "POST",
			headers: { authorization: "Bearer " + key, accept: "application/json, text/event-stream", "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
		});
		const raw = await res.text();
		return JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw).result;
	};

	// Move granted 20 under ungranted 11: no address, no parent.
	state.artifacts[0].home = 11;
	assert.deepEqual((await call("thread_tree", {})).structuredContent.threads, [
		{ id: 10, title: "Log Room", kind: "room", address: "log-room" },
		{ id: 20, title: "Final Paper", kind: "artifact" },
	]);

	// The true hidden path fails exactly like a wrong or nonexistent one.
	const hidden = await call("thread_activity", { thread: "secret-room/final-paper" });
	assert.equal(hidden.isError, true);
	assert.deepEqual(hidden, await call("thread_activity", { thread: "wrong-room/final-paper" }));
	assert.deepEqual(hidden, await call("thread_activity", { thread: "does-not-exist" }));
	assert.deepEqual(hidden, await call("thread_activity", { thread: "Secret Room/Final Paper" }));
	const hiddenState = await call("thread_tree", { projection: "state", threads: ["secret-room/final-paper"] });
	assert.equal(hiddenState.isError, true);
	assert.deepEqual(hiddenState, await call("thread_tree", { projection: "state", threads: ["wrong-room/final-paper"] }));
	// Ungranted ids fail the same way, numeric or string.
	assert.deepEqual(hiddenState, await call("thread_tree", { projection: "state", threads: [11] }));
	assert.deepEqual(hiddenState, await call("thread_tree", { projection: "state", threads: ["11"] }));
	assert.deepEqual(hidden, await call("thread_activity", { thread: 11 }));
	assert.deepEqual(hidden, await call("thread_activity", { thread: "11" }));

	// Numeric ids (and numeric strings) still reach the granted thread.
	assert.equal((await call("thread_activity", { thread: 20 })).structuredContent.thread, 20);
	assert.equal((await call("thread_activity", { thread: "20" })).structuredContent.thread, 20);
	for (const ref of [20, "20"]) {
		const res = (await call("thread_tree", { projection: "state", threads: [ref] })).structuredContent;
		assert.deepEqual(res.threads.map((x: any) => ({ id: x.id, address: x.address, parent: x.parent })), [{ id: 20, address: undefined, parent: undefined }]);
	}

	// Back under granted 10: the address returns.
	state.artifacts[0].home = 10;
	assert.equal((await call("thread_activity", { thread: "log-room/final-paper" })).structuredContent.thread, 20);
	assert.equal((await call("thread_activity", { thread: "secret-room/final-paper" })).isError, true);
	assert.deepEqual((await call("thread_tree", {})).structuredContent.threads[1],
		{ id: 20, title: "Final Paper", kind: "artifact", parent: 10, address: "log-room/final-paper" });
	assert.equal((await call("thread_tree", { projection: "state", threads: ["log-room/final-paper"] })).structuredContent.threads[0].id, 20);
});
