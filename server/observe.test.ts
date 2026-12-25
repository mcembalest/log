import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createCodemodeTool } from "@earendil-works/pi-durable/codemode";
import { observeTool, replaySafe } from "../harness/codemode.ts";
import { readCongestion } from "../usage/congestion.ts";
import { putJobRun } from "./runs.ts";
import { stateDb, set } from "./state.ts";
import { observe } from "./observe.ts";

const now = 2_000_000_000_000;
const secret = "PRIVATE_TEST_CONTENT";
const fixture = () => {
	const home = mkdtempSync(join(tmpdir(), "observe-"));
	const db = stateDb(home);
	db.exec(`CREATE TABLE conversations(id INTEGER PRIMARY KEY);
		CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id, record);
		CREATE INDEX entry_cid ON entries(conversation_id,id);
		CREATE TABLE submissions(id INTEGER PRIMARY KEY, conversation_id, status);
		CREATE TABLE documents(id INTEGER PRIMARY KEY, scope_kind, owner_id, kind);
		CREATE TABLE document_revisions(document_id, seq, kind, content);
		INSERT INTO conversations VALUES (1),(2),(3);
		INSERT INTO documents VALUES (1,'conversation',2,'rexcel.room');
		INSERT INTO document_revisions VALUES (1,1,'base','{"title":"Engineering"}');
		INSERT INTO submissions VALUES (1,2,'placed');`);
	const add = db.prepare("INSERT INTO entries(conversation_id, record) VALUES (?,?)");
	add.run(2, JSON.stringify({ kind: "log.third", data: { at: now - 5000, text: secret } }));
	add.run(2, JSON.stringify({ kind: "pi.tool-result", data: { at: now, text: secret } }));
	set("mail", "2", [{ data: { kind: "ask" }, text: secret, at: now - 400000 }, { data: { kind: "report" }, at: 1 }], home);
	mkdirSync(join(home, "jobs"));
	const job = { id: "sample", runner: "structured", from: 2, model: "test", account: "ap", outcome: "running", set: now - 3000,
		prompt: secret, cmd: secret, result: secret, usage: { cost: 0.12 }, worktree: join(home, "worktrees", "example"), commits: ["1234567"] };
	putJobRun(job, home);
	writeFileSync(join(home, "jobs/sample.json"), JSON.stringify(job));
	return { home, repo: home, now, db, cleanup: () => rmSync(home, { force: true, recursive: true }) };
};

test("bounded snapshot agrees with congestion, job metadata and last visible activity", () => {
	const f = fixture();
	try {
		const out = observe({ threads: [2], workers: ["sample"], congestion: true }, f);
		const canonical = readCongestion(f).summary;
		for (const [k, v] of Object.entries(out.congestion)) assert.equal(v, (canonical as any)[k]);
		assert.deepEqual(out.threads, [{ id: 2, title: "Engineering", state: "placed", mail: 2, oldestAskMs: 400000,
			lastVisibleAt: new Date(now - 5000).toISOString() }]);
		assert.deepEqual(out.workers[0], { id: "sample", owner: 2, model: "test", account: "ap", outcome: "running", ageMs: 3000,
			commit: "1234567", source: "jobs", worktreeExists: false, cost: 0.12 });
		assert.equal(out.congestion.review, "unknown");
		assert.deepEqual(out.partial, []);
		assert.doesNotMatch(JSON.stringify(out), new RegExp(secret));
		assert.throws(() => observe({ workers: ["../sample"] }, f));
		assert.throws(() => observe({ sql: "select 1" }, f));
		assert.throws(() => observe({ threads: [1,2,3,4,5] }, f));
	} finally { f.cleanup(); }
});

test("missing, oversized, malformed and archived inputs are bounded and marked partial", () => {
	const empty = mkdtempSync(join(tmpdir(), "observe-empty-"));
	try {
		assert.equal(observe({ congestion: true }, { home: empty }).congestion, null);
		assert.deepEqual(readdirSync(empty), []);
	} finally { rmSync(empty, { recursive: true, force: true }); }
	const f = fixture();
	try {
		f.db.exec("UPDATE log_state SET value='{' WHERE store='mail'");
		f.db.exec("UPDATE runs SET record='{'");
		assert.ok(observe({ congestion: true }, f).partial.includes("congestion"));
		set("mail", "2", [{ text: secret.repeat(10000) }], f.home);
		const insert = f.db.prepare("INSERT INTO runs(id,kind,status,record,at) VALUES (?, 'run','DONE',?,?)");
		f.db.exec("BEGIN");
		for (let i = 0; i < 1500; i++) insert.run("job"+i, JSON.stringify({ id:"job"+i, model:"x".repeat(100), outcome:"DONE", prompt:secret.repeat(50) }), now);
		f.db.exec("COMMIT");
		const out = observe({ threads: [1,2,3,4], workers: ["job1","job2","job3","job4"], release: true, congestion: true }, f);
		assert.ok(out.partial.includes("mail"));
		assert.ok(out.partial.includes("congestion"));
		assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 1800);
		assert.doesNotMatch(JSON.stringify(out), new RegExp(secret));
	} finally { f.cleanup(); }
});

test("source, origin tracking, deploy lock and live manifest are distinct", () => {
	const f = fixture();
	try {
		const git = (...a: string[]) => execFileSync("git", a, { cwd: f.home, encoding: "utf8" }).trim();
		git("init", "-q");
		git("-c", "user.name=Test", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
		const head = git("rev-parse", "HEAD");
		assert.equal(observe({ release: true }, f).release.publishedKnown, null);
		git("update-ref", "refs/remotes/origin/main", head);
		const releaseId = "20250101-000000-000-abcdef1";
		for (const dir of ["deploy.lock", "live", "releases/" + releaseId]) mkdirSync(join(f.home, dir), { recursive: true });
		const lock = (startedAt: number) => writeFileSync(join(f.home, "deploy.lock/owner.json"), JSON.stringify({ releaseId, sha:"abcdef1", startedAt }));
		lock(now);
		writeFileSync(join(f.home, "releases", releaseId, "release.json"), JSON.stringify({ releaseId, sha:"abcdef1" }));
		writeFileSync(join(f.home, "live/release.json"), JSON.stringify({ sha:"1111111", instanceSha:"2222222" }));
		const r = observe({ release: true }, f).release;
		assert.deepEqual([r.head, r.publishedKnown, r.dirty, r.staged, r.live, r.instance], [head, head, true, "abcdef1", "1111111", "2222222"]);
		assert.deepEqual(r.restartCandidates, { submissions:1, running:1, verified:false });
		lock(now - 3600000);
		assert.equal(observe({ release: true }, f).release.staged, null);
	} finally { f.cleanup(); }
});

test("native Code Mode routes tools.observe through the registered access boundary", async () => {
	const f = fixture();
	const before = process.env.LOG_HOME;
	process.env.LOG_HOME = f.home;
	try {
		assert.ok(replaySafe.tools?.includes(observeTool));
		assert.deepEqual(observeTool.callers, ["tools"]);
		const docs = new Map();
		const api: any = {
			taskId: 1, conversationId: 2, callId: "test", now: () => now,
			agent: async () => ({ callable: [observeTool], extensions: [] }),
			commit: async (fn: any) => fn({ doc: async (t: any, id: number) => {
				const key = (t.kind ?? t.definition?.kind ?? t.name ?? String(t)) + ":" + id;
				if (!docs.has(key)) docs.set(key, t.initial?.() ?? t.definition?.initial?.() ?? { entries: [] });
				return docs.get(key);
			} }),
			snapshot: async () => undefined,
			watchDoc: async () => ({ value: { nestedTools: [] }, start() {}, stop: async () => {} }),
			executeTool: async (name: string, args: any) => {
				assert.equal(name, "observe");
				const result = await (observeTool as any).execute(args, api, {});
				return { taskId: 2, result: async () => ({ ...result, structured:true, diagnostics:[], durationMs:1, isError:false }) };
			},
		};
		await assert.rejects((observeTool as any).execute({}, api, {}), /requires local/);
		api.agent = async () => ({ callable: [observeTool, ...["sql","bash"].map(name => ({ ...observeTool, name }))], extensions: [] });
		const tool = createCodemodeTool({ sandbox: new CodemodeSandbox({ memoryLimitBytes: 64 << 20 }) });
		const result = await tool.execute({ code: "return (await tools.observe({threads:[2]})).threads[0].title" }, api, {} as any);
		assert.equal(result.isError, false, JSON.stringify(result));
		assert.match(JSON.stringify(result.output), /Engineering/);
	} finally {
		if (before === undefined) delete process.env.LOG_HOME;
		else process.env.LOG_HOME = before;
		f.cleanup();
	}
});

test("observe exposes bounded read-only worker orphan detection without creating files or leaking secrets", () => {
	const empty = mkdtempSync(join(tmpdir(), "observe-orphans-empty-"));
	try {
		const res = observe({ orphans: true }, {
			home: empty,
			orphans: { workersRoot: join(empty, "no-workers"), skipCache: true },
		});
		assert.deepEqual(res.orphans, { count: 0, minAgeMs: 600_000, orphans: [] });
		assert.deepEqual(res.partial, ["database"]);
		assert.deepEqual(readdirSync(empty), []);
	} finally {
		rmSync(empty, { recursive: true, force: true });
	}

	const f = fixture();
	try {
		const workersRoot = "/tmp/observe-workers";
		const processes = Array.from({ length: 6 }, (_, i) => ({
			pid: 9000 + i,
			ppid: 1,
			pgid: 9000 + i,
			uid: 501,
			ageMs: (i + 1) * 700_000,
			command: `/usr/bin/python3 ${workersRoot}/proj-${i}/run.py --secret=${secret}`,
			cwd: `${workersRoot}/proj-${i}`,
		}));
		const out = observe({ orphans: true }, {
			...f,
			orphans: { workersRoot, minAgeMs: 600_000, uid: 501, processes, launchdPids: new Set(), skipCache: true },
		});
		assert.equal(out.orphans.count, 6);
		assert.equal(out.orphans.orphans.length, 4);
		assert.ok(out.partial.includes("orphans"));
		assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 1800);
		assert.doesNotMatch(JSON.stringify(out), new RegExp(secret));

		const allOut = observe({}, {
			...f,
			orphans: { workersRoot, minAgeMs: 600_000, uid: 501, processes, launchdPids: new Set(), skipCache: true },
		});
		assert.equal(allOut.orphans.count, 6);
		assert.ok(Buffer.byteLength(JSON.stringify(allOut)) <= 1800);
		assert.doesNotMatch(JSON.stringify(allOut), new RegExp(secret));
	} finally {
		f.cleanup();
	}
});
