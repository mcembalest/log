import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atlas } from "./atlas.ts";

test("Explorer attributes both Worker formats to the requesting thread in the selected window", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-atlas-"));
	const dbPath = join(dir, "fixture.sqlite");
	const db = new DatabaseSync(dbPath);
	try {
		db.exec(`
			CREATE TABLE entries(id, conversation_id, record);
			CREATE TABLE standing(cid, key, state);
			CREATE TABLE keys(conversation_id, name, retired);
			CREATE TABLE pins(path);
			CREATE TABLE memory(id, topic, text, at, cites, deleted);
			CREATE TABLE runs(thread TEXT, kind, cost, started, id INTEGER PRIMARY KEY, status DEFAULT 'DONE', record DEFAULT '{"name":"check"}');
		`);
		const put = db.prepare("INSERT INTO runs(thread,kind,cost,started) VALUES (?,?,?,?)");
		put.run("2", "job", 1, Date.now());
		put.run("2", "run", 2, Date.now());
		put.run("2", "run", 4, 0);
		put.run("2", "turn", 8, Date.now());
		put.run(null, "run", 16, Date.now());
		const { threads } = atlas({ dbPath, rooms: [{ id: 2 }], items: [], todos: [] });
		assert.deepEqual(threads.map(t => ({ n: t.jobs.n, usd: t.jobs.usd })), [{ n: 0, usd: 0 }, { n: 2, usd: 3 }]);
		assert.equal(JSON.stringify(threads[1].jobs).includes('"name":"check"'), true);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
