import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseIdentity, REQUIRED_DB_TABLES } from "./release.ts";

test("health detects a locked database promptly and recovers after release", () => {
	const dir = mkdtempSync(join(tmpdir(), "health-lock-"));
	const db = new DatabaseSync(join(dir, "log.sqlite"));
	try {
		db.exec("PRAGMA journal_mode=DELETE");
		for (const table of REQUIRED_DB_TABLES) db.exec(`CREATE TABLE ${table}(version INTEGER, store TEXT, key TEXT, value TEXT, at INTEGER)`);
		db.exec("INSERT INTO durable_schema(version) VALUES(3)");
		assert.equal(releaseIdentity(dir, dir).schemaVersion, 3);
		db.exec("BEGIN EXCLUSIVE");
		const start = performance.now();
		const locked = releaseIdentity(dir, dir);
		assert.equal(locked.metadataUnavailable, true);
		assert.ok(performance.now() - start < 500);
		db.exec("ROLLBACK");
		assert.equal(releaseIdentity(dir, dir).metadataUnavailable, undefined);
	} finally {
		db.close();
		rmSync(dir, {recursive:true, force:true});
	}
});
