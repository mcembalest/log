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
		assert.throws(() => read("message.created/2/0/1"));
	} finally {
		db.close();
		rmSync(dir, { recursive: true });
	}
});

test("events align with visible messages: include log.third, skip empty-text turns, and emit stored timestamps", () => {
	const dir = mkdtempSync(tmpdir() + "/log-events-vis-");
	const db = new DatabaseSync(dir + "/test.sqlite");
	try {
		const t1 = Date.UTC(2026, 11, 25, 12, 0, 0);
		const t2 = Date.UTC(2026, 11, 25, 12, 1, 0);
		const t3 = Date.UTC(2026, 11, 25, 12, 2, 0);
		db.exec(`CREATE TABLE entries(id,conversation_id,commit_seq,record);
			CREATE TABLE documents(id,owner_id,scope_kind,kind);
			CREATE TABLE document_revisions(document_id,seq,kind,content,version);
			INSERT INTO entries VALUES
				(1,2,1,'{"kind":"log.user","data":{"text":"","at":${t1}}}'),
				(2,2,2,'{"kind":"pi.assistant","model":[{"role":"assistant","content":[{"type":"text","text":""},{"type":"toolCall","name":"bash"}],"timestamp":${t1}}]}'),
				(3,2,3,'{"kind":"log.third","data":{"text":"note","at":${t2},"by":"MCP app alpha / send"}}'),
				(4,2,4,'{"kind":"pi.assistant","model":[{"role":"assistant","content":[{"type":"text","text":"answer"}],"timestamp":${t3}}]}');
			INSERT INTO documents VALUES(9,2,'conversation','rexcel.artifact');
			INSERT INTO document_revisions VALUES
				(9,5,'base','{"version":1,"versions":[{"n":1,"at":${t1}}]}',1),
				(9,6,'delta','[["s",["version"],2],["p",["versions"],1,0,[{"n":2,"at":${t2}}]]]',1);`);
		const msgs = replay(db, "message.created", 2, "message.created/2/0/0", 10);
		assert.deepEqual(msgs.events.map(e => e.data.entityId), [3, 4]);
		assert.equal(msgs.events[0].timestamp, new Date(t2).toISOString());
		assert.equal(msgs.events[1].timestamp, new Date(t3).toISOString());
		const arts = replay(db, "artifact.version_created", 2, "artifact.version_created/2/0/0", 10);
		assert.deepEqual(arts.events.map(e => e.data.version), [1, 2]);
		assert.equal(arts.events[0].timestamp, new Date(t1).toISOString());
		assert.equal(arts.events[1].timestamp, new Date(t2).toISOString());
	} finally {
		db.close();
		rmSync(dir, { recursive: true });
	}
});

test("artifact.version_created base checkpoint emits latest version timestamp instead of v1", () => {
	const dir = mkdtempSync(tmpdir() + "/log-events-ckpt-");
	const db = new DatabaseSync(dir + "/test.sqlite");
	try {
		const t1 = Date.UTC(2026, 11, 25, 12, 0, 0);
		const t2 = Date.UTC(2026, 11, 25, 12, 1, 0);
		const t21 = Date.UTC(2026, 11, 25, 12, 21, 0);
		db.exec(`CREATE TABLE entries(id,conversation_id,commit_seq,record);
			CREATE TABLE documents(id,owner_id,scope_kind,kind);
			CREATE TABLE document_revisions(document_id,seq,kind,content,version);
			INSERT INTO documents VALUES(9,2,'conversation','rexcel.artifact');
			INSERT INTO document_revisions VALUES
				(9,5,'base','{"version":1,"versions":[{"n":1,"at":${t1}}]}',1),
				(9,6,'delta','[["s",["version"],2],["p",["versions"],1,0,[{"n":2,"at":${t2}}]]]',1),
				(9,25,'base','{"version":21,"versions":[{"n":1,"at":${t1}},{"n":2,"at":${t2}},{"n":21,"at":${t21}}]}',1);`);
		const arts = replay(db, "artifact.version_created", 2, "artifact.version_created/2/0/0", 10);
		assert.deepEqual(arts.events.map(e => e.data.version), [1, 2, 21]);
		assert.equal(arts.events[0].timestamp, new Date(t1).toISOString());
		assert.equal(arts.events[1].timestamp, new Date(t2).toISOString());
		assert.equal(arts.events[2].timestamp, new Date(t21).toISOString());
	} finally {
		db.close();
		rmSync(dir, { recursive: true });
	}
});

test("artifact.version_created deduplicates metadata-only base checkpoints while preserving real checkpoints and tail cursors", () => {
	const dir = mkdtempSync(tmpdir() + "/log-events-dedup-");
	const db = new DatabaseSync(dir + "/test.sqlite");
	try {
		const t1 = Date.UTC(2026, 11, 25, 12, 0, 0);
		const t2 = Date.UTC(2026, 11, 25, 12, 1, 0);
		const t3 = Date.UTC(2026, 11, 25, 12, 2, 0);
		const t4 = Date.UTC(2026, 11, 25, 12, 3, 0);
		db.exec(`CREATE TABLE entries(id,conversation_id,commit_seq,record);
			CREATE TABLE documents(id,owner_id,scope_kind,kind);
			CREATE TABLE document_revisions(document_id,seq,kind,content,version);
			INSERT INTO documents VALUES(9,2,'conversation','rexcel.artifact');
			INSERT INTO document_revisions VALUES
				(9,5,'base','{"version":1,"versions":[{"n":1,"at":${t1}}]}',1),
				(9,6,'base','{"version":1,"title":"Renamed v1","versions":[{"n":1,"at":${t1}}]}',1),
				(9,7,'delta','[["s",["version"],2],["p",["versions"],1,0,[{"n":2,"at":${t2}}]]]',1),
				(9,25,'base','{"version":2,"title":"Renamed v2","versions":[{"n":1,"at":${t1}},{"n":2,"at":${t2}}]}',1);`);

		// Metadata-only base checkpoints at seq 6 (v1) and seq 25 (v2) must not emit duplicates.
		const beforeV3 = replay(db, "artifact.version_created", 2, "artifact.version_created/2/0/0", 10);
		assert.deepEqual(beforeV3.events.map(e => [e.data.commitSeq, e.data.version]), [[5, 1], [7, 2]]);

		// Tail cursor when the newest revision is a metadata-only base checkpoint anchors to seq 7 (v2).
		const tail = replay(db, "artifact.version_created", 2, null, 10);
		assert.equal(tail.cursor, "artifact.version_created/2/7/9");

		// A subsequent real version (delta v3) and a version-creating base checkpoint (v4) both emit cleanly,
		// while a trailing metadata-only base checkpoint at v4 is skipped.
		db.exec(`INSERT INTO document_revisions VALUES
			(9,26,'delta','[["s",["version"],3],["p",["versions"],2,0,[{"n":3,"at":${t3}}]]]',1),
			(9,45,'base','{"version":4,"versions":[{"n":1,"at":${t1}},{"n":2,"at":${t2}},{"n":3,"at":${t3}},{"n":4,"at":${t4}}]}',1),
			(9,46,'base','{"version":4,"title":"Renamed v4","versions":[{"n":1,"at":${t1}},{"n":2,"at":${t2}},{"n":3,"at":${t3}},{"n":4,"at":${t4}}]}',1);`);
		const afterTail = replay(db, "artifact.version_created", 2, tail.cursor, 10);
		assert.equal(afterTail.truncated, false);
		assert.deepEqual(afterTail.events.map(e => [e.data.commitSeq, e.data.version]), [[26, 3], [45, 4]]);
		assert.equal(afterTail.events[0].timestamp, new Date(t3).toISOString());
		assert.equal(afterTail.events[1].timestamp, new Date(t4).toISOString());

		// If earlier revisions are pruned so a base checkpoint becomes the first surviving revision,
		// replay marks truncated=true for stale cursors and emits the earliest surviving snapshot.
		db.exec("DELETE FROM document_revisions WHERE seq < 45");
		const afterPrune = replay(db, "artifact.version_created", 2, tail.cursor, 10);
		assert.equal(afterPrune.truncated, true);
		assert.deepEqual(afterPrune.events.map(e => [e.data.commitSeq, e.data.version]), [[45, 4]]);
	} finally {
		db.close();
		rmSync(dir, { recursive: true });
	}
});

test("a missing tail cursor cannot wedge future polling after restore", () => {
	const db = new DatabaseSync(":memory:");
	try {
		db.exec(`CREATE TABLE entries(id,conversation_id,commit_seq,record);
			INSERT INTO entries VALUES(1,2,1,'{"kind":"log.user"}')`);
		const read = (cursor: string) => replay(db, "message.created", 2, cursor, 1);
		const reset = read("message.created/2/999/999");
		assert.equal(reset.truncated, true);
		assert.equal(reset.cursor, "message.created/2/1/1");
		db.exec(`INSERT INTO entries VALUES(2,2,2,'{"kind":"log.user"}')`);
		assert.equal(read(reset.cursor).events[0]?.data.entityId, 2);
		db.exec("DELETE FROM entries");
		assert.equal(read(reset.cursor).cursor, "message.created/2/0/0");
	} finally { db.close(); }
});
