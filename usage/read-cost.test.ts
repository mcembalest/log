import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCostReader } from "./read-cost.ts";
import { readAll, costHistory } from "./costhistory.ts";
import { readJobs, jobCosts } from "./cost-items.ts";

test("shared cost reader agrees with direct accounting, retries errors and refreshes brief references", async () => {
	const home = mkdtempSync(join(tmpdir(), "cost-test-"));
	try {
		const jobsDir = join(home, "jobs"), claudeRoot = join(home, "projects");
		mkdirSync(jobsDir);
		mkdirSync(claudeRoot);
		const paths = { dbPath: join(home, "log.sqlite"), telemetryPath: join(home, "telemetry.sqlite"), jobsDir, claudeRoot };
		const read = createCostReader(paths);
		await assert.rejects(read());
		const db = new DatabaseSync(paths.dbPath);
		db.exec(`CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
			CREATE TABLE documents(id INTEGER, kind TEXT, retired_at INTEGER, owner_id INTEGER, scope_kind TEXT);
			CREATE TABLE document_revisions(document_id INTEGER, kind TEXT, seq INTEGER, content TEXT);
			INSERT INTO documents VALUES (17, 'rexcel.artifacts', NULL, 1, 'conversation');
			INSERT INTO document_revisions VALUES(17,'base',1,'{"items":[{"id":123},{"id":456}],"rooms":[],"root":1}');`);
		const now = Date.now();
		db.prepare("INSERT INTO entries VALUES(1,123,?)").run(JSON.stringify({kind:"pi.assistant",model:[{timestamp:now,model:"fixture",usage:{cost:{total:2}}}]}));
		db.close();
		const brief = join(home, "brief");
		writeFileSync(brief, "artifact 123");
		writeFileSync(join(jobsDir, "demo.json"), JSON.stringify({ id:"demo", name:"job", brief, todo:"test", outcome:"DONE", start:now, usage:{cost:3} }));
		const [a,b] = await Promise.all([read(),read()]);
		assert.equal(a,b);
		assert.deepEqual(a.history, readAll(paths));
		assert.deepEqual(a.jobCost, jobCosts(readJobs(jobsDir),paths));
		assert.deepEqual(a.briefRefs.get(brief), [123]);
		writeFileSync(brief, "change to artifact 456");
		assert.deepEqual((await read()).briefRefs.get(brief), [456]);
		const view = costHistory({home,claude:claudeRoot,tell:async()=>{}});
		const items = await view.refresh();
		assert.equal(items.todos.test,3);
		assert.equal(items.artifacts[456].lifetime,3);
		assert.equal(items.artifacts[123].lifetime,2);
		assert.equal((await view.get()).total,2);
	} finally {
		rmSync(home,{recursive:true,force:true});
	}
});
