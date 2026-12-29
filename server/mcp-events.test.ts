import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { replay, replayJobs } from "./mcp-events.ts";
import { claimWaiting, enableJobHistory, putJobRun, registerWaiting } from "./runs.ts";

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

test("job receipts follow committed run changes across writers, retries, rollback, restart and restore", () => {
	const home = mkdtempSync(tmpdir() + "/log-job-receipts-");
	const file = home + "/log.sqlite";
	let reader = new DatabaseSync(file);
	const writer = new DatabaseSync(file);
	try {
		const job = { id: "sample", from: "2", runner: "structured", outcome: "waiting", requestKey: "nonce", result: "private" };
		const save = (j: typeof job) => putJobRun(j, home);
		save({ ...job, id: "before", requestKey: "older" });
		assert.equal(reader.prepare("SELECT 1 FROM sqlite_master WHERE name='run_status_changes'").get(), undefined);
		enableJobHistory(home);
		const poll = (cursor: string | null, limit = 2) => replayJobs(reader, 2, cursor, limit);
		const start = poll(null).cursor;
		assert.equal(start, "job.status_changed/2/0/0");
		assert.throws(() => registerWaiting(job, j => { save(j); throw Error("abort"); }, home), /abort/);
		assert.equal(poll(start).events.length, 0);
		registerWaiting(job, save, home);
		assert.equal(registerWaiting({ ...job, id: "retry" }, save, home).id, job.id);
		assert.ok(claimWaiting(job.id, false, home));
		assert.equal(claimWaiting(job.id, false, home), false);
		save({ ...job, id: "other", from: "3", outcome: "FAILED" });
		putJobRun({ id: "unowned", runner: "structured", outcome: "DONE" }, home);
		assert.equal(writer.prepare("SELECT 1 FROM run_status_changes WHERE job_id='unowned'").get(), undefined);
		writer.exec("BEGIN; UPDATE runs SET status='running',at=10 WHERE id='sample'");
		const first = poll(start);
		assert.equal(first.hasMore, false);
		assert.deepEqual(first.events.map(e => e.data), [
			{ thread: 2, changeSeq: 1, jobId: "sample", status: "waiting" },
			{ thread: 2, changeSeq: 2, jobId: "sample", status: "queued" },
		]);
		writer.exec("COMMIT; UPDATE runs SET status='running',result='private' WHERE id='sample'");
		writer.exec("UPDATE runs SET status='asking',at=1 WHERE id='sample'");
		save({ ...job, outcome: "running" });
		save({ ...job, outcome: "DONE" });
		save({ ...job, outcome: "DONE", result: "retry" });
		const second = poll(first.cursor);
		assert.equal(second.hasMore, true);
		assert.deepEqual(second.events.map(e => e.data.status), ["running", "asking"]);
		assert.ok(second.events[0].timestamp! > second.events[1].timestamp!);
		// A separate writer exits with its last update uncommitted. A fresh reader
		// must recover the exact same page and never see that rolled-back edge.
		const crash = spawnSync(process.execPath, ["--input-type=module", "-e", `
			import { DatabaseSync } from "node:sqlite";
			const db = new DatabaseSync(process.argv[1]);
			db.exec("BEGIN IMMEDIATE; UPDATE runs SET status='crashed' WHERE id='sample'");
			process.exit(17);
		`, file]);
		assert.equal(crash.status, 17, crash.stderr.toString());
		reader.close();
		reader = new DatabaseSync(file, { readOnly: true });
		enableJobHistory(home);
		assert.deepEqual(poll(first.cursor), second);
		const last = poll(second.cursor);
		assert.deepEqual(last.events.map(e => e.data.status), ["running", "DONE"]);
		assert.equal(last.hasMore, false);
		assert.equal(last.cursor, poll(null).cursor);
		assert.deepEqual(poll(last.cursor), { cursor: last.cursor, events: [], hasMore: false, truncated: false });
		const all = poll(start, 100);
		assert.equal(new Set(all.events.map(e => e.eventId)).size, 6);
		assert.doesNotMatch(JSON.stringify(all), /private|retry|nonce|other|FAILED/);
		assert.throws(() => replayJobs(reader, 3, last.cursor, 1));
		assert.throws(() => poll("message.created/2/0/0"));
		// A restored backup can reuse a previously observed sequence number.
		writer.exec("DELETE FROM run_status_changes WHERE thread='2' AND seq>=6");
		const gap = poll(last.cursor);
		assert.equal(gap.truncated, true);
		assert.equal(gap.cursor, last.events[0].eventId);
		save({ ...job, outcome: "FAILED" });
		const restored = poll(last.cursor);
		assert.equal(restored.truncated, true);
		assert.equal(restored.events[0].data.status, "FAILED");
		assert.notEqual(restored.cursor, last.cursor);
		assert.deepEqual(poll(gap.cursor).events, restored.events);
		writer.exec("BEGIN");
		const update = writer.prepare("UPDATE runs SET status=? WHERE id='sample'");
		for (let i = 0; i < 101; i++) update.run(i % 2 ? "asking" : "running");
		writer.exec("COMMIT");
		const bounded = poll(restored.cursor, 999);
		assert.equal(bounded.events.length, 100);
		assert.equal(bounded.hasMore, true);
		assert.equal(poll(bounded.cursor).events.length, 1);
	} finally {
		reader.close();
		writer.close();
		rmSync(home, { recursive: true, force: true });
	}
});

test("adding owner order preserves old thread cursors and replays interleaved receipts after restart", () => {
	const home = mkdtempSync(tmpdir() + "/log-job-order-");
	const file = home + "/log.sqlite";
	const db = new DatabaseSync(file);
	try {
		const job = { id: "a", from: "2", outcome: "waiting", runner: "structured", kind: "agent", via: "mcp:one" };
		putJobRun(job, home);
		db.exec(`CREATE TABLE run_status_changes (
			thread TEXT NOT NULL, seq INTEGER NOT NULL, marker INTEGER NOT NULL,
			job_id TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL,
			PRIMARY KEY(thread,seq)) WITHOUT ROWID;
			INSERT INTO run_status_changes VALUES('2',1,99,'a','waiting',100);
			CREATE TRIGGER run_status_insert AFTER INSERT ON runs BEGIN SELECT RAISE(ABORT,'old insert'); END;
			CREATE TRIGGER run_status_update AFTER UPDATE ON runs BEGIN SELECT RAISE(ABORT,'old update'); END;`);
		const local = "job.status_changed/2/1/99";
		enableJobHistory(home);
		assert.equal(replayJobs(db, 2, null, 1).cursor, local);
		const poll = (cursor: string | null) => replayJobs(db, undefined, cursor, 10);
		const start = poll(null).cursor;
		assert.equal(start, "job.status_changed/all/0/0");
		const free = { ...job, id: "b", from: undefined, via: "mcp:two" };
		putJobRun({ ...free, id: "shell", kind: "shell" }, home);
		putJobRun({ ...free, id: "local", via: "other" }, home);
		putJobRun({ ...free, id: "legacy", runner: "legacy" }, home);
		assert.deepEqual(poll(start).events, []);
		db.exec("BEGIN; UPDATE runs SET status='failed' WHERE id='a'; ROLLBACK");
		putJobRun(free, home);
		db.exec("UPDATE runs SET status='running',at=40 WHERE id='a'");
		db.exec("UPDATE runs SET status='queued',at=30 WHERE id='b'");
		putJobRun({ ...job, from: "3", id: "c", outcome: "asking" }, home);
		putJobRun({ ...free, outcome: "DONE" }, home);
		putJobRun({ ...free, outcome: "DONE", result: "retry" }, home);
		const page = poll(start);
		assert.deepEqual(page.events.map(e => [e.data.changeSeq, e.data.thread, e.data.jobId, e.data.status]), [
			[1, null, "b", "waiting"], [2, 2, "a", "running"], [3, null, "b", "queued"],
			[4, 3, "c", "asking"], [5, null, "b", "DONE"],
		]);
		const next = replayJobs(db, 2, local, 1);
		assert.equal(next.truncated, false);
		assert.deepEqual(next.events.map(e => e.data), [{ thread: 2, changeSeq: 2, jobId: "a", status: "running" }]);
		assert.equal(poll(null).cursor, page.cursor);
		const restart = spawnSync(process.execPath, ["--input-type=module", "-e", `
			import { DatabaseSync } from "node:sqlite";
			import { replayJobs } from ${JSON.stringify(new URL("./mcp-events.ts", import.meta.url).href)};
			const db = new DatabaseSync(process.argv[1], { readOnly: true });
			console.log(JSON.stringify(replayJobs(db, undefined, process.argv[2], 10)));
		`, file, start]);
		assert.equal(restart.status, 0, restart.stderr.toString());
		assert.deepEqual(JSON.parse(restart.stdout.toString()), page);
		db.exec("DELETE FROM run_status_changes WHERE owner_seq=5");
		assert.equal(poll(page.cursor).truncated, true);
		putJobRun({ ...job, outcome: "DONE" }, home);
		const replaced = poll(page.cursor);
		assert.equal(replaced.truncated, true);
		assert.equal(replaced.events[0].data.jobId, "a");
		assert.notEqual(replaced.cursor, page.cursor);
	} finally {
		db.close();
		rmSync(home, { recursive: true, force: true });
	}
});
