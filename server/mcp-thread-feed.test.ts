import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Artifact, ArtifactIndex } from "../files/docs.ts";
import { version } from "../files/folders.ts";
import { indexThreadChanges, replayThreads } from "./mcp-events.ts";
import { listener } from "./scoped-mcp.ts";

const name = "thread.changed";
const protocol = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": protocol,
	"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } } };

test("one owner poll over Pi Durable commits, new threads, checkpoint history and tied entry IDs", async t => {
	const home = mkdtempSync(tmpdir() + "/log-thread-feed-");
	const ctx = BACKGROUND_CONTEXT;
	const harness = await Harness.open(await openNodeSqliteStorage(home + "/log.sqlite"),
		{ models: createModels({}), registry: createRegistry() }, ctx);
	const root = await harness.root(ctx);
	const writer = new DatabaseSync(home + "/log.sqlite");
	indexThreadChanges(writer);
	writer.close();
	const db = new DatabaseSync(home + "/log.sqlite", { readOnly: true });
	const env = process.env.LOG_MCP_EVENTS;
	process.env.LOG_MCP_EVENTS = "1";
	const tokens = ["owner", "read", "send", "wild"].map(() => randomBytes(24).toString("hex"));
	const grants = (owner = true) => writeFileSync(home + "/mcp-grants.json", JSON.stringify(tokens.map((token, i) => ({
		app: "fixture" + i, sha256: createHash("sha256").update(token).digest("hex"),
		...(i === 0 && owner ? { tier: "principal-admin" } : { threads: i === 3 ? "*" : [root.id], send: i === 2 ? [root.id] : [] }),
	}))));
	grants();
	let revoke = false, reads = 0;
	const artifacts: { id: number }[] = [];
	const http = listener({ home, harness, ctx } as any, () => {
		reads++;
		if (revoke) grants(false);
		return { root: root.id, rooms: [], artifacts };
	}, db);
	t.after(async () => {
		http.close(); db.close(); await harness.close(ctx);
		if (env === undefined) delete process.env.LOG_MCP_EVENTS; else process.env.LOG_MCP_EVENTS = env;
		rmSync(home, { recursive: true });
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	async function rpc(i: number, event?: string, cursor?: string, args = {}, maxEvents = 100, _meta: object = meta) {
		const method = event ? "events/poll" : "events/list";
		const res = await fetch(url, { method: "POST", headers: {
			authorization: "Bearer " + (tokens[i] ?? "a".repeat(48)), accept: "application/json, text/event-stream", "content-type": "application/json",
			"MCP-Protocol-Version": protocol, "Mcp-Method": method, ...(event && { "Mcp-Name": event }),
		}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method,
			params: { _meta, ...(event && { name: event, arguments: args, cursor, maxEvents }) } }) });
		if (res.status === 401) return { unauthorized: true };
		const raw = await res.text();
		assert.doesNotMatch(raw, /private fixture|MCP app|mcp:fixture/);
		return JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
	}
	const poll = async (cursor?: string, max = 100) => {
		const response = await rpc(0, name, cursor, {}, max);
		assert.ok(response.result, JSON.stringify(response.error));
		return response.result;
	};
	const list = (await rpc(0)).result.events;
	assert.deepEqual(list.find((e: any) => e.name === name).delivery, ["poll"]);
	for (const i of [1, 2, 3]) {
		assert.equal((await rpc(i)).result.events.some((e: any) => e.name === name), false);
		const unknown = (await rpc(i, "absent.event")).error;
		assert.ok(unknown);
		const hidden = (await rpc(i, name, "bad", { thread: root.id })).error;
		assert.equal(hidden.code, unknown.code);
		assert.equal(hidden.message.replace(name, ""), unknown.message.replace("absent.event", ""));
		assert.ok((await rpc(i, name)).error);
	}
	assert.ok((await rpc(0, name, undefined, {}, 1, { ...meta, "io.modelcontextprotocol/clientCapabilities": {} })).error);
	assert.ok((await rpc(0, name, undefined, { thread: root.id })).error);
	assert.equal((await rpc(4, name)).unauthorized, true);
	const start = (await poll()).cursor;
	assert.deepEqual((await poll(start)).events, []);
	assert.equal(reads, 0);
	const gap = await poll("thread.changed/999999/0/1");
	assert.equal(gap.truncated, true);
	assert.equal(gap.hasMore, true);
	assert.deepEqual(gap.events, []);
	await root.commit(async tx => {
		await tx.appendEntry(root.id, { kind: "pi.assistant", model: [{ role: "assistant",
			content: [{ type: "text", text: "private fixture" }], timestamp: 7 }] } as any);
	}, ctx);
	const early = await poll(start);
	assert.deepEqual(early.events.map((e: any) => e.data.thread), [root.id]);
	const beforeFile = early.cursor;
	const file = await harness.createConversation({ ownership: { kind: "ownerless" } }, ctx);
	await file.commit(async tx => {
		for (const at of [42, 7]) await tx.appendEntry(file.id, { kind: "log.user", data: { text: "private fixture", at },
			model: [{ role: "user", content: "private fixture", timestamp: at }] });
		version(await tx.doc(Artifact, file.id), "private fixture", "v1");
		(await tx.doc(ArtifactIndex)).items.push({ id: file.id, title: "new", type: "text", version: 1, at: 42, updatedAt: 42 });
	}, ctx);
	const page = await poll(beforeFile);
	const events = page.events;
	assert.deepEqual(events.map((e: any) => e.data.change), ["message.created", "message.created", "artifact.version_created"]);
	assert.equal(new Set(events.map((e: any) => e.data.commitSeq)).size, 1);
	assert.equal(new Set(events.map((e: any) => e.eventId)).size, 3);
	for (const e of events) assert.equal(e.data.thread, file.id);
	let cursor = beforeFile;
	for (const expected of events) {
		const next = await poll(cursor, 1);
		assert.deepEqual(next.events, [expected]);
		cursor = next.cursor;
	}
	assert.deepEqual((await poll(beforeFile)).events, events);
	artifacts.push({ id: file.id }); // Only now does the UI watcher catch up.
	const old = (await rpc(0, "message.created", "message.created/" + file.id + "/0/0", { thread: file.id })).result;
	assert.deepEqual(old.events.map((e: any) => e.eventId), events.slice(0, 2).map((e: any) => e.eventId));
	assert.equal(old.cursor, events[1].eventId);
	await root.commit(async tx => {
		for (const app of ["fixture0", "fixture1"]) await tx.appendEntry(root.id, { kind: "log.third",
			data: { text: "private fixture", by: "MCP app " + app + " / send", at: 9 } });
	}, ctx);
	for (let n = 2; n <= 25; n++) await file.commit(async tx => {
		version(await tx.doc(Artifact, file.id), "private fixture " + n, "edit", n === 2 ? "mcp:fixture0" : "mcp:fixture1");
	}, ctx);
	// Force a metadata-only checkpoint and a write attributed solely by writer.via.
	for (let i = 0; i < 21; i++) await file.commit(async tx => {
		(await tx.doc(Artifact, file.id)).title = "title " + i;
	}, ctx);
	await file.commit(async tx => {
		version(await tx.doc(Artifact, file.id), "self", "edit", undefined, { kind: "unknown", via: "mcp:fixture0" });
	}, ctx);
	const changes = (await poll(cursor)).events;
	assert.deepEqual(changes.map((e: any) => e.data.version), [0, ...Array.from({ length: 23 }, (_, i) => i + 3)]);
	assert.equal(changes[0].data.thread, root.id);
	await root.commit(async tx => { (await tx.doc(ArtifactIndex)).items.length = 0; }, ctx);
	assert.deepEqual((await poll(cursor)).events, [changes[0]]);
	const beforeBulk = (await poll()).cursor;
	await root.commit(async tx => {
		for (let i = 0; i < 101; i++) await tx.appendEntry(root.id, { kind: "log.user",
			data: { text: "private fixture", at: i }, model: [{ role: "user", content: "private fixture", timestamp: i }] });
	}, ctx);
	const bulk = await poll(beforeBulk);
	assert.equal(bulk.events.length, 100);
	assert.equal(bulk.hasMore, true);
	const tail = await poll(bulk.cursor);
	assert.equal(tail.events.length, 1);
	assert.equal(new Set([...bulk.events, ...tail.events].map(e => e.eventId)).size, 101);
	assert.deepEqual((await poll(tail.cursor)).events, []);
	assert.ok((await rpc(0, name, old.cursor)).error);
	revoke = true;
	const denied = await rpc(0, name, cursor);
	assert.ok(denied.error && !denied.result);
	assert.equal((await rpc(0)).result.events.some((e: any) => e.name === name), false);
});


test("bounded scans advance over invisible rows, resume ties after restart and report a lost anchor", t => {
	const home = mkdtempSync(tmpdir() + "/log-replay-");
	const path = home + "/test.sqlite";
	const db = new DatabaseSync(path);
	t.after(() => { db.close(); rmSync(home, { recursive: true }); });
	db.exec(`CREATE TABLE entries(id INTEGER PRIMARY KEY, commit_seq INTEGER, conversation_id INTEGER, record TEXT);
		CREATE TABLE documents(id INTEGER PRIMARY KEY, kind TEXT, owner_id INTEGER, scope_kind TEXT);
		CREATE TABLE document_revisions(document_id INTEGER, seq INTEGER, kind TEXT, content TEXT, PRIMARY KEY(document_id,seq));
		CREATE TABLE durable_metadata(singleton INTEGER, next_seq INTEGER);
		INSERT INTO durable_metadata VALUES(1,5);
		INSERT INTO documents VALUES(1,'rexcel.artifact',2,'conversation'),(2,'other',1,'conversation')`);
	indexThreadChanges(db);
	const read = (cursor: string | null, source = db) => replayThreads(source, cursor, 101, "fixture");
	const start = read(null).cursor;
	const insert = db.prepare("INSERT INTO entries VALUES(?,?,?,?)");
	const text = JSON.stringify({ kind: "log.user", data: { text: "hello", at: 1 }, model: [{ role: "user", content: "hello", timestamp: 1 }] });
	db.exec("BEGIN");
	for (let i = 1; i <= 300; i++) insert.run(i, 1, 1, '{"kind":"pi.tool-result"}');
	for (let i = 301; i <= 505; i++) insert.run(i, 1, 1 + i % 2, text);
	db.exec(`INSERT INTO document_revisions VALUES(1,1,'base','{"version":1}'),(1,2,'base','{"version":1}'),
		(2,3,'base','{}'); COMMIT`);
	const hidden = read(start);
	assert.equal(hidden.hasMore, true);
	assert.notEqual(hidden.cursor, start);
	assert.deepEqual(hidden.events, []);
	const first = read(hidden.cursor);
	assert.equal(first.events.length, 100);
	const second = read(first.cursor);
	assert.equal(second.events.length, 100);
	const reopened = new DatabaseSync(path, { readOnly: true });
	try { assert.deepEqual(read(first.cursor, reopened), second); } finally { reopened.close(); }
	const last = read(second.cursor);
	assert.equal(last.events.length, 6);
	assert.equal(last.events.at(-1)?.data.change, "artifact.version_created");
	assert.equal(last.hasMore, false);
	const all = [...first.events, ...second.events, ...last.events];
	assert.equal(new Set(all.map(e => e.eventId)).size, 206);
	assert.deepEqual(all.map(e => e.data.entityId), [...Array.from({ length: 205 }, (_, i) => 301 + i), 1]);
	db.exec("DELETE FROM document_revisions WHERE document_id=2");
	assert.deepEqual(read(last.cursor), { cursor: last.cursor, hasMore: false, events: [] });
	const gap = { cursor: start, events: [], hasMore: true, truncated: true };
	db.exec("DELETE FROM entries WHERE id=400");
	assert.deepEqual(read(first.cursor), gap);
	db.exec("UPDATE durable_metadata SET next_seq=2");
	assert.deepEqual(read(last.cursor), gap);
	assert.throws(() => read("thread.changed/1/0/1/2"));
});
