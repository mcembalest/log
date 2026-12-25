import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { replay } from "./mcp-events.ts";

test("events skip private records and replay across restart with ties, gaps and regressing clocks", () => {
	const dir = mkdtempSync(tmpdir() + "/log-events-");
	let db = new DatabaseSync(dir + "/test.sqlite");
	try {
		db.exec(`CREATE TABLE entries(id,conversation_id,commit_seq,record);
			CREATE TABLE documents(id,owner_id,scope_kind,kind);
			CREATE TABLE document_revisions(document_id,seq,kind,content,version);
			INSERT INTO documents VALUES(5,2,'conversation','rexcel.artifact');
			INSERT INTO document_revisions VALUES(5,4,'base','{"version":1}',1),
			(5,6,'delta','[["s",["version"],2]]',1),(5,7,'delta','[["s",["title"],"private"]]',1);`);
		const read = (cursor: string | null) => replay(db, "message.created", 2, cursor, 1);
		const start = read(null).cursor;
		db.exec(`INSERT INTO entries VALUES(1,2,1,'{"kind":"log.user","at":10}'),(2,2,1,'{"kind":"log.user","at":2}'),
			(3,3,2,'{"kind":"log.user"}'),(4,2,3,'{"kind":"pi.tool-result"}');`);
		const first = read(start);
		assert.ok(first.hasMore);
		assert.equal(first.events[0].data.entityId, 1);
		db.close();
		db = new DatabaseSync(dir + "/test.sqlite");
		assert.deepEqual(read(start), first);
		const second = read(first.cursor);
		assert.equal(second.events[0].data.entityId, 2);
		assert.equal(read(second.cursor).events.length, 0);
		db.exec("DELETE FROM entries WHERE id=1");
		assert.equal(read(first.cursor).truncated, true);
		assert.throws(() => read("message.created/3/1/1"));
		const versions = replay(db, "artifact.version_created", 2, "artifact.version_created/2/0/0", 10);
		assert.deepEqual(versions.events.map(e => e.data.version), [1,2]);
	} finally {
		db.close();
		rmSync(dir, { recursive: true });
	}
});
