import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Todos } from "../todos/todos.ts";
import { listener } from "./scoped-mcp.ts";
import { stateBytes, treeOutput } from "./mcp-thread-state.ts";

const workers = `CREATE TABLE runs(id TEXT PRIMARY KEY, kind TEXT, thread TEXT, status TEXT, at INTEGER, ended INTEGER,
	stale_by TEXT, cost REAL, record TEXT)`;
const homeFor = (t: TestContext) => {
	const dir = mkdtempSync(join(tmpdir(), "log-tree-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};
async function fixture(t: TestContext, home: string, db: DatabaseSync, harness: unknown, tree: Parameters<typeof listener>[1]) {
	const key = randomBytes(32).toString("hex");
	const grant = (props?: object) => writeFileSync(join(home, "mcp-grants.json"),
		JSON.stringify(props ? [{ app: "synthetic", sha256: createHash("sha256").update(key).digest("hex"), ...props }] : []),
		{ mode: 0o600 });
	const http = listener({ home, harness, ctx } as any, tree, db);
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	t.after(() => { http.close(); db.close(); });
	const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	async function call(args?: object) {
		const rpc = args ? { method: "tools/call", params: { name: "thread_tree", arguments: args } } : { method: "tools/list" };
		const r = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + key, accept: "application/json, text/event-stream",
			"content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...rpc }) });
		const raw = await r.text();
		const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
		if (!args) return data.result.tools.find((v: { name: string }) => v.name === "thread_tree");
		assert.doesNotMatch(raw, /SECRET|12345\.67|stale_by|modelPrice/);
		if (data.result?.structuredContent) {
			assert.deepEqual(JSON.parse(data.result.content[0].text), data.result.structuredContent);
			if ("projection" in args) assert.ok(Buffer.byteLength(data.result.content[0].text) <= stateBytes);
		}
		return data.result;
	}
	return { call, grant };
}

test("thread_tree gates state before I/O and rechecks access, including explicit Todos and wildcard grants", async t => {
	const db = new DatabaseSync(":memory:");
	db.exec(`${workers};
		CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT);
		INSERT INTO entries VALUES(3,2,5,'{"data":{"at":1000,"text":"SECRET"}}'),(4,3,7,'{"text":"SECRET"}');
		INSERT INTO runs VALUES
			('job-2','run','2','running',100,NULL,NULL,12345.67,'SECRET'),
			('job-3','run','3','asking',120,NULL,NULL,12345.67,'SECRET'),
			('SECRET','run','4','running',120,NULL,NULL,12345.67,'SECRET'),
			('job-root','job','main','DONE',99,90,NULL,12345.67,'SECRET'),
			('prior','run','2','FAILED',170,160,'SECRET',0,'SECRET'),
			('old','run','2','DONE',90,89,NULL,0,'SECRET')`);
	db.exec(`WITH RECURSIVE ids(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM ids WHERE x < 4097)
		INSERT INTO runs SELECT 'other-'||x,'job','4','running',x,NULL,NULL,12345.67,'SECRET' FROM ids`);
	let treeReads = 0, revoke = false, broken = false, todoReads = 0;
	const seen: number[] = [];
	const harness = { snapshot(doc: unknown, cid: number) {
		if (revoke) grant();
		if (doc === Todos) {
			todoReads++;
			return { rev: 17, items: [
				{ id: "hold", text: "SECRET", owner: 2, gate: "SECRET", status: "active" },
				{ id: "hidden", text: "SECRET", owner: 2, parent: "hold", status: "pending" },
				{ id: "main", text: "SECRET", status: "pending" },
				{ id: "closed", text: "SECRET", owner: 2, status: "done" },
			] };
		}
		seen.push(cid);
		if (broken) throw Error("SECRET");
		if (doc === LiveDoc) return cid === 2 ? { run: { taskId: 51 }, generation: { message: "SECRET" } } : {};
		if (doc === InboxDoc) return { items: cid === 2 || cid === 3 ? [{ mode: "write" }, { mode: "followUp", content: "SECRET" }] : [] };
		throw Error();
	} };
	const { call, grant } = await fixture(t, homeFor(t), db, harness, () => {
		treeReads++;
		return { root: 7, rooms: [{ id: 3 }, { id: 4, title: "other" }], artifacts: [{ id: 2, home: 4 }] };
	});
	const query = { projection: "state" };
	grant({ threads: [2] });
	assert.equal((await call(query)).isError, true);
	grant({ threads: [2], observe: true });
	for (const args of [{ threads: [2, 4] }, { archived: true }, { todos: true }]) {
		assert.equal((await call({ ...query, ...args })).isError, true);
	}
	assert.equal(treeReads, 0);
	assert.deepEqual(seen, []);
	assert.equal((await call()).outputSchema.properties.threads.type, "array");
	assert.deepEqual((await call({})).structuredContent, { threads: [{ id: 2, kind: "artifact", title: "" }] });
	const data = (await call({ ...query, threads: [2, 2] })).structuredContent;
	treeOutput.parse(data);
	assert.equal(data.sample.runsTruncated, undefined);
	assert.deepEqual(seen, [2, 2]);
	assert.deepEqual(data.threads, [{ id: 2, kind: "artifact", title: "", state: "active", taskId: 51, queued: 1,
		latest: { entryId: 3, commitSeq: 5, atMs: 1000 }, moreRuns: true,
		runs: [{ id: "job-2", kind: "run", status: "running", updatedMs: 100, stale: false },
			{ id: "prior", kind: "run", status: "FAILED", updatedMs: 170, stale: true }] }]);
	grant({ threads: "*" });
	assert.equal((await call({ ...query, todos: true })).isError, true);
	assert.equal(todoReads, 0);
	const one = (await call({ ...query, limit: 1 })).structuredContent;
	assert.equal(one.sample.nextAfter, 2);
	const two = (await call({ ...query, after: 2, threads: [2, 3, 7] })).structuredContent;
	assert.deepEqual(two.threads.map((v: any) => v.state), ["queued", "idle"]);
	assert.equal(two.threads[0].latest.atMs, undefined);
	assert.equal(two.threads[1].runs[0].id, "job-root");
	assert.equal(two.sample.nextAfter, undefined);
	assert.equal((await call({ ...query, threads: [4] })).structuredContent.sample.runsTruncated, true);
	grant({ tier: "principal-admin" });
	const owner = (await call({ ...query, threads: [2, 7], todos: true })).structuredContent;
	assert.equal(owner.sample.todosRevision, 17);
	assert.equal(todoReads, 1);
	assert.deepEqual(owner.threads[0].obligations, { open: 1, someday: 0, gates: 1, top: [{ id: "hold", status: "active", gated: true }] });
	assert.equal(owner.threads[1].obligations.top[0].id, "main");
	db.prepare("INSERT INTO entries VALUES(5,2,12,?)").run(JSON.stringify({ data: { at: 42, text: "SECRET".repeat(12000) } }));
	assert.deepEqual((await call({ ...query, threads: [2] })).structuredContent.threads[0].latest, { entryId: 5, commitSeq: 12 });
	broken = true;
	db.exec("DROP TABLE runs; DROP TABLE entries");
	const partial = (await call({ ...query, threads: [2] })).structuredContent.threads[0];
	assert.equal(partial.state, "unknown");
	assert.equal(partial.queued, null);
	assert.deepEqual(partial.unavailable, ["live", "inbox", "latest", "runs"]);
	revoke = true;
	assert.equal((await call({ ...query, threads: [2] })).isError, true);
});

test("only an unfiltered first owner state page includes direct unthreaded MCP agents", async t => {
	const db = new DatabaseSync(":memory:");
	db.exec(workers + "; CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT)");
	const { call, grant } = await fixture(t, homeFor(t), db, { snapshot: (doc: unknown) => doc === LiveDoc ? {} : { items: [] } },
		() => ({ root: 7, rooms: [], artifacts: [] }));
	const query = { projection: "state" };
	const agent = (n: number, props = {}) => {
		const id = "run-20260101-120000-" + n.toString(16).padStart(6, "0");
		const record = { id, runner: "structured", kind: "agent", via: "mcp:other", set: 80, prompt: "SECRET",
			name: "SECRET", account: "SECRET", usage: { cost: 12345.67 }, ...props };
		db.prepare("INSERT INTO runs VALUES(?, 'run', NULL, ?, ?, ?, NULL, 12345.67, ?)").run(
			id, n === 1 ? "queued" : "DONE", 100 + n, n === 1 ? null : 99, JSON.stringify(record));
		return id;
	};
	const active = agent(1);
	agent(2, { kind: "shell" });
	agent(3, { via: "local" });
	agent(4, { from: "7" });
	agent(5, { runner: "other" });
	agent(6, { id: "mismatch" });
	grant({ threads: "*" });
	assert.equal((await call(query)).structuredContent.directJobs, undefined);
	grant({ tier: "principal-admin" });
	for (const args of [{}, { ...query, after: 1 }, { ...query, threads: [7] }]) {
		assert.equal((await call(args)).structuredContent.directJobs, undefined);
	}
	const state = (await call(query)).structuredContent;
	assert.equal(state.threads.length, 1);
	assert.equal(state.threads[0].runs, undefined);
	assert.deepEqual(state.directJobs, { items: [{ id: active, status: "queued", stale: false,
		updatedMs: 101, admittedMs: 80, closedMs: null }], truncated: false });
	for (let n = 7; n <= 15; n++) agent(n);
	const recent = (await call(query)).structuredContent.directJobs;
	assert.equal(recent.items.length, 8);
	assert.equal(recent.truncated, true);
	assert.equal(recent.items[0].id, active);
	assert.equal(recent.items[1].closedMs, 99);
	db.exec("DROP TABLE runs");
	assert.equal((await call(query)).structuredContent.directJobs, null);
});

test("state fits 200 ordinary Pi threads, pages pathological titles, reads no histories and schedules no work", async t => {
	const home = mkdtempSync(join(tmpdir(), "log-tree-"));
	const file = join(home, "log.sqlite");
	const h = await Harness.open(await openNodeSqliteStorage(file), { models: createModels({}), registry: createRegistry() }, ctx);
	t.after(async () => {
		try { await h.close(ctx); } finally { rmSync(home, { recursive: true, force: true }); }
	});
	const root = await h.root(ctx);
	const rooms: { id: number; title: string }[] = [];
	for (let i = 0; i < 199; i++) {
		const conv = await h.createConversation({ ownership: { kind: "ownerless" } }, ctx);
		rooms.push({ id: conv.id, title: "Room " + i });
		await conv.commit(async tx => {
			await tx.appendEntry(conv.id, { kind: "log.user", data: { text: "SECRET", at: 1700000000000 + i } });
		}, ctx);
	}
	const seed = new DatabaseSync(file);
	seed.exec(`${workers}; BEGIN`);
	const insert = seed.prepare("INSERT INTO runs VALUES(?, 'run', ?, ?, ?, NULL,NULL,12345.67,'SECRET')");
	for (let i = 0; i < 1000; i++) insert.run("job-" + i, String(rooms[i % 40].id), i < 20 ? "running" : "DONE", 1700000000000 + i);
	seed.exec("COMMIT");
	seed.close();
	const db = new DatabaseSync(file, { readOnly: true });
	const snapshotOnly = { snapshot: h.snapshot.bind(h) };
	const { grant, call } = await fixture(t, home, db, snapshotOnly, () => ({ root: root.id, rooms: [...rooms].reverse(), artifacts: [] }));
	grant({ threads: "*" });
	const before = () => db.prepare("SELECT (SELECT count(*) FROM tasks) tasks, (SELECT count(*) FROM submissions) submissions, (SELECT max(id) FROM entries) latest").get();
	const baseline = before();
	const samples: number[] = [];
	let bytes = 0;
	for (let i = 0; i < 21; i++) {
		const start = performance.now();
		const result = (await call({ projection: "state" })).structuredContent;
		samples.push(performance.now() - start);
		assert.equal(result.threads.length, 200);
		assert.equal(result.sample.nextAfter, undefined);
		assert.ok(result.threads.every((r: any) => r.state === "idle" && !r.unavailable && (r.id === root.id || r.latest.atMs)));
		bytes = Buffer.byteLength(JSON.stringify(result));
	}
	const [first, ...times] = samples;
	times.sort((a,b) => a - b);
	t.diagnostic(`200 threads / 1000 run rows, ${bytes} structured bytes, first ${first.toFixed(1)}ms, warm p50 ${times[9].toFixed(1)}ms p95 ${times[18].toFixed(1)}ms`);
	for (const r of rooms) r.title = "\u0001".repeat(160);
	const ids: number[] = [];
	let after: number | undefined;
	do {
		const result = (await call({ projection: "state", after })).structuredContent;
		ids.push(...result.threads.map((r: any) => r.id));
		after = result.sample.nextAfter;
	} while (after);
	assert.deepEqual(ids, [root.id, ...rooms.map(r => r.id)]);
	assert.deepEqual(before(), baseline);
});

test("thread_tree accepts exact canonical addresses in threads filter, populates address without leaking unauthorized ancestors, and blocks unauthorized slugs", async t => {
	const db = new DatabaseSync(":memory:");
	db.exec(`${workers}; CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT)`);
	const harness = { snapshot: (doc: unknown) => doc === LiveDoc ? {} : { items: [] } };
	const state = {
		root: 1,
		rooms: [
			{ id: 10, title: "Log Room", home: 1 },
			{ id: 11, title: "Secret Room", home: 1 },
		],
		artifacts: [
			{ id: 20, title: "UI Spec", home: 10 },
			{ id: 30, title: "Private", home: 11 },
		],
	};
	const { call, grant } = await fixture(t, homeFor(t), db, harness, () => state);
	grant({ threads: [10, 20], observe: true });

	// Exact canonical addresses and numeric IDs work together in projection=state threads filter.
	const res = (await call({ projection: "state", threads: ["log-room/ui-spec", 10] })).structuredContent;
	treeOutput.parse(res);
	assert.deepEqual(res.threads.map((x: any) => ({ id: x.id, address: x.address })), [
		{ id: 10, address: "log-room" },
		{ id: 20, address: "log-room/ui-spec" },
	]);

	// Unauthorized slug and missing slug fail identically without leaking existence.
	const unauth = await call({ projection: "state", threads: ["secret-room/private"] });
	const missing = await call({ projection: "state", threads: ["secret-room/nope"] });
	assert.equal(unauth.isError, true);
	assert.deepEqual(unauth, missing);
	// Fuzzy name and organ alias are rejected.
	assert.equal((await call({ projection: "state", threads: ["UI Spec"] })).isError, true);
	assert.equal((await call({ projection: "state", threads: ["core"] })).isError, true);

	// Rename updates address immediately; old slug fails closed, numeric ID still works.
	state.artifacts[0].title = "UI v2";
	assert.equal((await call({ projection: "state", threads: ["log-room/ui-spec"] })).isError, true);
	const renamed = (await call({ projection: "state", threads: ["log-room/ui-v2"] })).structuredContent;
	assert.equal(renamed.threads[0].id, 20);
	assert.equal(renamed.threads[0].address, "log-room/ui-v2");
});

test("thread_tree state filter never resolves a path through an ungranted ancestor, while numeric ids keep working", async t => {
	const db = new DatabaseSync(":memory:");
	db.exec(`${workers}; CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT)`);
	const harness = { snapshot: (doc: unknown) => doc === LiveDoc ? {} : { items: [] } };
	const state = {
		root: 1,
		rooms: [{ id: 10, title: "Log Room", home: 1 }, { id: 11, title: "Secret Room", home: 1 }],
		artifacts: [{ id: 20, title: "Final Paper", home: 11 }],
	};
	const { call, grant } = await fixture(t, homeFor(t), db, harness, () => state);
	grant({ threads: [10, 20], observe: true });

	const plain = (await call({})).structuredContent.threads;
	assert.deepEqual(plain.find((x: any) => x.id === 20), { id: 20, title: "Final Paper", kind: "artifact" });

	const hidden = await call({ projection: "state", threads: ["secret-room/final-paper"] });
	assert.equal(hidden.isError, true);
	assert.deepEqual(hidden, await call({ projection: "state", threads: ["wrong-room/final-paper"] }));
	assert.deepEqual(hidden, await call({ projection: "state", threads: ["does-not-exist"] }));
	assert.deepEqual(hidden, await call({ projection: "state", threads: ["/Main/Secret Room/Final Paper", 10] }));
	assert.deepEqual(hidden, await call({ projection: "state", threads: [11] }));

	for (const ref of [20, "20", " 20 "]) {
		const res = (await call({ projection: "state", threads: [ref] })).structuredContent;
		treeOutput.parse(res);
		assert.deepEqual(res.threads.map((x: any) => ({ id: x.id, parent: x.parent, address: x.address })), [{ id: 20, parent: undefined, address: undefined }]);
	}

	state.artifacts[0].home = 10;
	const back = (await call({ projection: "state", threads: ["log-room/final-paper"] })).structuredContent;
	assert.deepEqual(back.threads.map((x: any) => ({ id: x.id, parent: x.parent, address: x.address })), [{ id: 20, parent: 10, address: "log-room/final-paper" }]);
	assert.equal((await call({ projection: "state", threads: ["secret-room/final-paper"] })).isError, true);
	assert.deepEqual((await call({})).structuredContent.threads.find((x: any) => x.id === 20),
		{ id: 20, title: "Final Paper", kind: "artifact", parent: 10, address: "log-room/final-paper" });
});
