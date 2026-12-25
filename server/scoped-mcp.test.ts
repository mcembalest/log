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
import { listener } from "./scoped-mcp.ts";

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
	const http = listener({ home, harness: { conversation: () => ({ entries }), snapshot: () => ({ versions: [{ n: 1, at: 10, source: "hidden" }] }) } } as any,
		() => ({ root: 1, rooms: [{ id: 2 }, { id: 3, title: "hidden" }], artifacts: [{ id: 8 }] }), db);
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
	assert.equal((await rpc("tools/list", {})).tools.length, 6);
	const call = (name: string, args: object) => rpc("tools/call", { name, arguments: args });
	assert.deepEqual((await call("thread_tree", {})).structuredContent.threads, [{ id: 2, title: "", kind: "room" }, { id: 8, title: "", kind: "artifact" }]);
	assert.equal((await call("thread_tree", { archived: true })).structuredContent.threads.at(-1).id, 7);
	assert.equal((await call("atlas", { thread: 2 })).structuredContent.standing.asks, 0);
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
