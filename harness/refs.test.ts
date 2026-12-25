import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { checkRefs, refsLine } from "./refs.ts";

test("checkRefs verifies artifact:<id> across active items, rooms, moves, and deleted durable docs", () => {
	const dir = mkdtempSync(join(tmpdir(), "refs-test-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		const db = new DatabaseSync(dbPath);
		db.exec(`
			CREATE TABLE entries (id INTEGER PRIMARY KEY, record TEXT NOT NULL);
			CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, owner_id INTEGER NOT NULL);
			INSERT INTO entries (id, record) VALUES (42, '{"kind":"log.user"}');
			INSERT INTO documents (id, kind, owner_id) VALUES (1, 'rexcel.artifact', 9999);
		`);
		db.close();

		const artifactIndex = {
			root: 1,
			rooms: [
				{ id: 1, title: "Main chat", home: null },
				{ id: 16670, title: "Log room", home: 1 },
				{ id: 272128, title: "Explorer Lab", home: 16670 },
			],
			items: [{ id: 16703, title: "Artifacts", version: 36, home: 16670 }],
		};

		const checked = checkRefs(
			["artifact:16703", "artifact:a16703", "artifact:272128", "artifact:9999", "artifact:88888", "artifact:bad", "entry:42", "todo:fix-log"],
			{ todoIds: new Set(["fix-log"]), db: dbPath, artifactIndex },
		);

		assert.deepEqual(checked[0], { ref: "artifact:16703", ok: true, why: 'artifact v36 "Artifacts" in room 16670 "Log room"' });
		assert.deepEqual(checked[1], { ref: "artifact:a16703", ok: true, why: 'artifact v36 "Artifacts" in room 16670 "Log room"' });
		assert.deepEqual(checked[2], { ref: "artifact:272128", ok: true, why: 'room "Explorer Lab" in room 16670 "Log room"' });
		assert.deepEqual(checked[3], { ref: "artifact:9999", ok: false, why: "deleted (history kept in log)" });
		assert.deepEqual(checked[4], { ref: "artifact:88888", ok: false, why: "no such artifact" });
		assert.deepEqual(checked[5], { ref: "artifact:bad", ok: false, why: "not an artifact id" });
		assert.deepEqual(checked[6], { ref: "entry:42", ok: true, why: "log.user" });
		assert.deepEqual(checked[7], { ref: "todo:fix-log", ok: true, why: "on the list" });

		// Canonical ID survives room move
		artifactIndex.items[0].home = 272128;
		const moved = checkRefs(["artifact:16703"], { db: dbPath, artifactIndex });
		assert.deepEqual(moved[0], { ref: "artifact:16703", ok: true, why: 'artifact v36 "Artifacts" in room 272128 "Explorer Lab"' });
		assert.ok(refsLine(moved).includes("✓ artifact:16703"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
