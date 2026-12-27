import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { explorerThreads } from "../explorer/threads.ts";
import { usageSummary } from "./mcp-usage.ts";

test("Usage projects Explorer traffic without hidden endpoints or message content", t => {
	const dir = mkdtempSync(join(tmpdir(), "usage-traffic-"));
	const dbPath = join(dir, "test.sqlite");
	const db = new DatabaseSync(dbPath);
	t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
	db.exec("CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT)");
	const add = db.prepare("INSERT INTO entries(conversation_id,record) VALUES(?,?)");
	const at = Date.now() - 1000;
	const root = 9;
	const rooms = [{ id: 2 }];
	const items = [{ id: 8, home: 2 }];
	add.run(root, JSON.stringify({ kind: "log.user", data: { at, text: "private question" } }));
	add.run(2, JSON.stringify({ kind: "pi.assistant", model: [{ role: "assistant", timestamp: at,
		content: "private response", usage: { cost: { total: 0 } } }] }));
	for (const by of ["log (main chat)", "room 2", "room 2", "artifact 8", "artifact 77"]) {
		add.run(8, JSON.stringify({ kind: "log.third", data: { by, at, text: "private mail" } }));
	}
	const full = explorerThreads({ dbPath, root, rooms, items, todos: [] });
	const summary = usageSummary(db, root, [root, 2, 8], {});
	assert.deepEqual(summary.threads.map(({ thread: id, said, turns, lastAt }) => ({ id, said, turns, lastAt })), full.threads.map(({ id, said, turns, lastAt }) => ({ id, said, turns, lastAt })));
	assert.deepEqual(summary.edges.sort((a, b) => a.from - b.from), full.edges.sort((a, b) => a.from - b.from));
	assert.equal(summary.total.costReports, 1);
	assert.equal(summary.total.recordedUsd, 0);
	assert.doesNotMatch(JSON.stringify(summary), /private|artifact 77/);
	assert.deepEqual(usageSummary(db, root, [2, 8], {}).edges, [{ from: 2, to: 8, n: 2 }]);
	assert.deepEqual(usageSummary(db, root, [8], {}).edges, []);
});
