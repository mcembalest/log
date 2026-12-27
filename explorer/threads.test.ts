import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explorerThreads } from "./threads.ts";

test("Explorer attributes both Worker formats to the requesting thread in the selected window", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-threads-"));
	const dbPath = join(dir, "fixture.sqlite");
	const db = new DatabaseSync(dbPath);
	try {
		db.exec(`
			CREATE TABLE entries(id, conversation_id, record);
			CREATE TABLE standing(cid, key, state, history, id INTEGER PRIMARY KEY);
			CREATE TABLE keys(conversation_id, name, retired);
			CREATE TABLE pins(path);
			CREATE TABLE memory(id, topic, text, at, cites, deleted);
			CREATE TABLE runs(thread TEXT, kind, cost, started, id INTEGER PRIMARY KEY, status DEFAULT 'DONE', record DEFAULT '{"name":"check"}');
		`);
		db.exec("INSERT INTO standing VALUES (2,'old','live',0,1),(2,'old','replaced',0,2),(2,'past','live',1,3),(2,'now','live',0,4)");
		const put = db.prepare("INSERT INTO runs(thread,kind,cost,started) VALUES (?,?,?,?)");
		put.run("2", "job", 1, Date.now());
		put.run("2", "run", 2, Date.now());
		put.run("2", "run", 4, 0);
		put.run("2", "turn", 8, Date.now());
		put.run(null, "run", 16, Date.now());
		const { threads } = explorerThreads({ dbPath, rooms: [{ id: 2 }], items: [], todos: [] });
		assert.equal(threads[1].asks, 1);
		assert.deepEqual(threads.map(t => ({ n: t.jobs.n, usd: t.jobs.usd })), [{ n: 0, usd: 0 }, { n: 2, usd: 3 }]);
		assert.equal(JSON.stringify(threads[1].jobs).includes('"name":"check"'), true);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Explorer keeps live wait keys, ignores retired keys, and preserves gate text and file paths", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-threads-waits-"));
	const dbPath = join(dir, "fixture.sqlite");
	const db = new DatabaseSync(dbPath);
	try {
		db.exec(`
			CREATE TABLE entries(id, conversation_id, record);
			CREATE TABLE standing(cid, key, state, history, id INTEGER PRIMARY KEY);
			CREATE TABLE keys(conversation_id, name, kind, retired);
			CREATE TABLE pins(path);
			CREATE TABLE memory(id, topic, text, at, cites, deleted);
			CREATE TABLE runs(thread TEXT, kind, cost, started, id INTEGER PRIMARY KEY, status DEFAULT 'DONE', record DEFAULT '{}');
		`);
		const putKey = db.prepare("INSERT INTO keys(conversation_id, name, kind, retired) VALUES (?,?,?,?)");
		putKey.run(2, "old-wait", "wait", 0);
		putKey.run(2, "old-wait", "wait", 1);
		putKey.run(2, "active-wait", "wait", 0);
		putKey.run(2, "rule-note", "constraint", 0);
		const { threads } = explorerThreads({
			dbPath,
			rooms: [{ id: 2, title: "Writing", home: 1 }],
			items: [{ id: 3, title: "Draft.md", home: 2, type: "markdown", path: "/Users/example/Artifacts/Writing/Draft.md" }],
			todos: [
				{ id: "review-draft", text: "Review draft", status: "pending", owner: 3, gate: "Waiting for reader check" },
				{ id: "done-item", text: "Finished", status: "done", owner: 3 },
			],
		});
		const room = threads.find((t) => t.id === 2)!;
		const doc = threads.find((t) => t.id === 3)!;
		assert.equal(room.keys, 2);
		assert.deepEqual(room.waits, ["active-wait"]);
		assert.equal(doc.path, "/Users/example/Artifacts/Writing/Draft.md");
		assert.deepEqual(doc.todos, [{ id: "review-draft", text: "Review draft", status: "pending", gate: "Waiting for reader check" }]);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
