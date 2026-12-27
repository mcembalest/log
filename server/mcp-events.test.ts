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
