import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { listener } from "./scoped-mcp.ts";

test("loopback MCP authenticates, scopes and rechecks after asynchronous reads", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-");
	const db = new DatabaseSync(":memory:");
	db.exec(`
		CREATE TABLE entries(id,conversation_id);
		INSERT INTO entries VALUES(4,2),(5,3),(6,7);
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
	const rpc = async (method: string, params: object) => {
		const res = await fetch(url, { method: "POST", headers: { ...(method === "server/discover" ? { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method } : {}), authorization: "Bearer " + key,
			accept: "application/json, text/event-stream", "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
		const raw = await res.text();
		assert.doesNotMatch(raw, /hidden/);
		const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
		assert.ok(data.result, raw);
		return data.result;
	};
	assert.ok((await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } })).serverInfo);
	assert.deepEqual((await rpc("server/discover", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } })).supportedVersions, ["2026-07-28"]);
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
