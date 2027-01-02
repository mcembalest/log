import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { workerTool } from "../harness/worker.ts";
import { Todos, sharedList, type TodosDoc } from "../todos/todos.ts";
import { AP_KEY_ITEM, kickDependents, startRun, stopRun, sweepRuns, waitRun, replyRun, resumeRun, answerRun, type RunRecord, type StartRunOptions } from "../workers/runner.ts";
import { createSignalBroker } from "../harness/signals.ts";
import { openStore } from "../workers/jobs-store.ts";
import { noticeJob } from "../workers/job-notify.ts";
import { endRunners } from "../workers/test-runners.ts";
import { query } from "./blackboard.ts";
import { jobKey, jobSubmit, redact, type JobReceipt } from "../workers/job-submit.ts";
import { claimWaiting, listRuns, putJobRun, readRun } from "./runs.ts";
import { listener } from "./scoped-mcp.ts";
import { secretEnvName } from "./secrets.ts";
import { set, stateDb } from "./state.ts";

// Every job here is synthetic: a fake `claude` on PATH, run through the real runner. No container, model or network.
process.env.LOG_RUN_LAUNCH = "direct";
process.env[secretEnvName(AP_KEY_ITEM)] = "synthetic";
process.env.LOG_MIN_FREE_MEM_MIB = "0";
process.env.LOG_MIN_FREE_DISK_MIB = "0";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function rig(t: { after: (fn: () => void | Promise<void>) => void }, jobs: Record<string, unknown> | null = {}, opts: { kick?: boolean; registerOnly?: boolean } = {}) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-jobs-")));
	const repo = join(home, "repo");
	const bin = join(home, "bin");
	mkdirSync(repo);
	mkdirSync(bin);
	execFileSync("git", ["init", "-q", repo]);
	writeFileSync(join(bin, "claude"), `#!/bin/sh
cat > "$LOG_HOME/prompt.txt"
echo x >> "$LOG_HOME/starts"
echo "$@" > "$LOG_HOME/argv"
i=0; while [ -f "$LOG_HOME/hold" ] && [ $i -lt 200 ]; do i=$((i+1)); sleep 0.05; done
echo '{"type":"system","subtype":"init","session_id":"s-1"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"'"$(cat "$LOG_HOME/say" 2>/dev/null || echo "DONE: synthetic result")"'","num_turns":1,"total_cost_usd":0,"session_id":"s-1"}'
`);
	chmodSync(join(bin, "claude"), 0o755);
	const path = process.env.PATH;
	const oldRepo = process.env.LOG_REPO;
	process.env.LOG_REPO = repo;
	process.env.PATH = `${bin}:${path}`;
	stateDb(home).exec("CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT)");

	const [admin, plain, scoped] = [0, 1, 2].map(() => randomBytes(24).toString("hex"));
	const file = join(home, "mcp-grants.json");
	const grant = (jobsGrant: unknown) => writeFileSync(file, JSON.stringify([
		{ app: "direct", sha256: sha(admin), tier: "principal-admin", ...(jobsGrant ? { jobs: jobsGrant } : {}) },
		{ app: "plain", sha256: sha(plain), tier: "principal-admin" },
		{ app: "scoped", sha256: sha(scoped), threads: "*", jobs: { workspaces: { log: repo }, accounts: ["ap"] } },
	]), { mode: 0o600 });
	const full = { workspaces: { log: repo, gone: join(home, "gone"), sub: bin }, accounts: ["ap"], ...jobs };
	grant(jobs && full);

	const todos: TodosDoc = {
		rev: 5,
		revs: { ship: 3, moved: 5 },
		items: [
			{ id: "ship", text: "Ship it", status: "active", owner: 2 },
			{ id: "two", text: "Second", status: "active", owner: 2 },
			{ id: "three", text: "Third", status: "active", owner: 2 },
			{ id: "moved", text: "Moved", status: "active", owner: 2 },
			{ id: "mine", text: "Main's", status: "active", owner: "main" },
			{ id: "nobody", text: "Unowned", status: "active" },
			{ id: "gated", text: "Gated", status: "active", owner: 2, gate: "Merge?" },
			{ id: "finished", text: "Finished", status: "done", owner: 2 },
		],
	};
	let turns = 0;
	let onTodos = () => {};
	const db = new DatabaseSync(join(home, "log.sqlite"), { readOnly: true });
	const started: StartRunOptions[] = [];
	const srv = listener(
		{
			home,
			harness: {
				snapshot: async (def: unknown) => (assert.equal(def, Todos), onTodos(), todos),
				conversation: async () => (turns++, assert.fail("a direct job must not open a thread")),
			},
			mcpJobStart: {
				// Registration-only tests preserve containment. Other fixtures run a fake CLI.
				start: (o: StartRunOptions) => (started.push(o), startRun(opts.registerOnly ? o : { ...o, uncontained: true })),
				...((opts.registerOnly || opts.kick === false) && { kick: () => {} }),
			},
		} as never,
		() => ({ root: 1, rooms: [{ id: 2, title: "Room" }], artifacts: [] }),
		db,
	);
	srv.listen(0, "127.0.0.1");
	await once(srv, "listening");
	t.after(async () => {
		for (const r of listRuns(home)) if (!r.ended) try { stopRun(r.id, home); } catch {}
		await endRunners(home);
		srv.close();
		db.close();
		process.env.PATH = path;
		if (oldRepo === undefined) delete process.env.LOG_REPO; else process.env.LOG_REPO = oldRepo;
		rmSync(home, { recursive: true, force: true });
	});
	const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;
	const rpc = async (tok: string, method: string, params: object) => {
		const res = await fetch(url, {
			method: "POST",
			headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		const raw = await res.text();
		return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? raw);
	};
	const call = async (name: string, args: object, tok = admin) => {
		const r = await rpc(tok, "tools/call", { name, arguments: args });
		const text = r.result?.content?.[0]?.text ?? r.error?.message;
		return r.result && !r.result.isError ? { ok: true as const, ...r.result.structuredContent } : { ok: false as const, error: String(text) };
	};
	const tools = async (tok: string) => (await rpc(tok, "tools/list", {})).result.tools.map((x: { name: string }) => x.name) as string[];
	return { home, repo, url, admin, plain, scoped, rpc, call, tools, grant, full, todos, started, turns: () => turns, setOnTodos: (f: () => void) => { onTodos = f; }, file };
}
const ask = (more: object = {}) => ({ nonce: "n1", thread: 2, todo: "ship", base: 5, workspace: "log", task: "Fix the flaky test in server/foo.test.ts", model: "opus", account: "ap", ...more });
/** What the server does with settled jobs: the sweep, the real signal broker and noticeJob. Only the harness is fake. */
const settle = (home: string) => {
	const wakes: { id: string; requestId: string }[] = [];
	const signalled: string[] = [];
	const broker = createSignalBroker({ home, ctx: {}, harness: () => ({ signal: async (task) => (signalled.push(String(task)), "delivered" as const) }) });
	const tell = (job: RunRecord) => noticeJob(job, { home, quiet: false, deliverJob: (id, p) => broker.deliverJob(id, p, true), clearJobDeliveries: broker.clearJobDeliveries, wake: async (_t, requestId) => void wakes.push({ id: job.id, requestId }) });
	const park = (id: string, conversationId: number, taskId = "t1") =>
		set("signal_waiters", `job:${id}:${taskId}`, { taskId, conversationId, kind: "job", id, key: `job:${id}`, createdAt: 1 }, home, 1);
	return { wakes, signalled, park, sweep: () => sweepRuns(tell, home), receipts: () => query({ topic: "job" }, home) };
};
const starts = (home: string) => (existsSync(join(home, "starts")) ? readFileSync(join(home, "starts"), "utf8").trim().split("\n").length : 0);

test("native and MCP job.submit share admission, attempt and receipt semantics but isolate nonces", async t => {
	const r = await rig(t, {}, { registerOnly: true });
	const root = sharedList.root;
	t.after(() => { sharedList.root = root; });
	sharedList.root = 1 as NonNullable<typeof root>;
	const tool = workerTool(r.home, { live: id => id === 2, kick: () => {} });
	assert.equal(jobSubmit.id, "job.submit");
	assert.equal(tool.name, "job_submit");
	const { thread, workspace, ...fields } = ask({ model: "sonnet" });
	const native = async (patch: object = {}) => {
		const result = await tool.execute({ ...fields, notify: "passive", ...patch } as never, {
			conversationId: thread,
			agent: async () => ({ callable: ["todo", "bash", tool.name].map(name => ({ name })) }),
			snapshot: async (def: unknown) => (assert.equal(def, Todos), r.todos),
		} as never, BACKGROUND_CONTEXT);
		return result.structuredOutput as JobReceipt;
	};
	const mcp = (patch: object = {}) => r.call("job_submit", { ...fields, thread, workspace, ...patch });

	await assert.rejects(native({ base: 2 }), /stale base/);
	assert.match((await mcp({ base: 2 })).error, /stale base/);
	await assert.rejects(native({ account: "personal" }), /worker_selection_changed/);
	assert.match((await mcp({ account: "personal" })).error, /account_not_allowed/);
	assert.equal(listRuns(r.home).length, 0);

	const a = await native({ ifLatestJob: null });
	assert.equal(a.by, "thread:2");
	assert.equal((await r.call("job_receipt", { nonce: fields.nonce })).ok, false);
	assert.equal((await r.call("job_receipt", { id: a.id })).by, a.by);
	assert.match((await mcp({ ifLatestJob: null })).error, /latest job changed/);
	assert.match((await mcp({ ifLatestJob: a.id })).error, /already has job/);

	// Finish the fixture without launching a process. The same nonce can now name
	// the same work in the app namespace, with the native run as its predecessor.
	const store = openStore(r.home);
	const end = Date.now();
	store.write({ ...store.read(a.id)!, outcome: "DONE", end, closed: end });
	const b = await mcp({ ifLatestJob: a.id });
	assert.equal(b.ok, true, b.error);
	assert.equal(b.by, "mcp:direct");
	assert.notEqual(b.id, a.id);
	const attemptsBeforeReplay = r.started.length;
	const first = readRun(a.id, r.home)!.record;
	const second = readRun(b.id, r.home)!.record;
	assert.notEqual(first.requestKey, second.requestKey);
	assert.equal(first.requestDigest, second.requestDigest);
	assert.equal(a.attempt, 1);
	assert.equal(a.contained, true);
	assert.equal(a.notify, "passive");
	for (const key of ["attempt", "state", "requested", "thread", "todo", "workspace", "contained", "notify", "credential"] as const)
		assert.deepEqual(b[key], a[key], key);
	await assert.rejects(native({ nonce: "next", ifLatestJob: a.id }), /latest job changed/);
	assert.equal((await native()).id, a.id);
	assert.equal((await mcp()).id, b.id);
	assert.equal((await r.call("job_receipt", { nonce: fields.nonce })).id, b.id);
	await assert.rejects(native({ task: "different" }), /different work/);
	assert.match((await mcp({ task: "different" })).error, /different work/);
	assert.equal(listRuns(r.home).length, 2);
	assert.equal(r.started.length, attemptsBeforeReplay);
	assert.equal(starts(r.home), 0);
	assert.equal(r.turns(), 0);
});

test("a direct job runs from admission to a result with no thread turn, and reports its times", async (t) => {
	const r = await rig(t);
	const t0 = performance.now();
	const first = await r.call("job_submit", ask());
	const receiptMs = Math.round(performance.now() - t0);
	assert.equal(first.ok, true, first.error);
	assert.equal(first.state, "admitted");
	assert.equal(first.replayed, false);
	assert.deepEqual([first.thread, first.todo, first.workspace, first.requested, first.credential, first.notify, first.by], [2, "ship", "log", { model: "opus", account: "ap" }, "Claude sign-in", "passive", "mcp:direct"]);

	await waitRun(first.id, r.home, { timeoutMs: 10_000 });
	const end = await r.call("job_receipt", { nonce: "n1" });
	assert.deepEqual([end.id, end.state, end.outcome, end.reported], [first.id, "completed", "DONE", "synthetic result"]);
	assert.deepEqual(Object.keys(end.times), ["admitted", "queued", "started", "ended"]);
	assert.deepEqual((await r.call("job_receipt", { id: first.id })).reported, "synthetic result");
	assert.equal(r.turns(), 0);
	t.diagnostic(`synthetic latency: request to receipt ${receiptMs}ms, admitted to started ${end.admittedToStartedMs}ms, started to ended ${end.startedToEndedMs}ms`);

	// The agent got attributed instructions; nobody gets the prompt, paths or environment back.
	assert.match(readFileSync(join(r.home, "prompt.txt"), "utf8"), /^\[Task from MCP app direct, not the user\. Todo: ship\. Thread: 2\.\]\nFix the flaky test/);
	assert.match(readFileSync(join(r.home, "argv"), "utf8"), /--model opus/);
	for (const x of [first, end]) assert.ok(!JSON.stringify(x).includes(r.home) && !JSON.stringify(x).includes("flaky"));
	// What production would run: contained, with no extra hosts.
	assert.ok(!("uncontained" in r.started[0]) && !("allow" in r.started[0]) && !("cmd" in r.started[0]));

	// Its end wakes nobody, and leaves one receipt however often the sweep runs.
	const n = settle(r.home);
	await n.sweep();
	await n.sweep();
	assert.deepEqual(n.wakes, []);
	const rows = n.receipts();
	assert.deepEqual(rows.map((x) => [x.key, x.fromThread, x.toThread, x.status, x.payload]), [[`${first.id}:${readRun(first.id, r.home)!.record.end}`, 2, null, "plugged", { outcome: "DONE", notify: "passive", needsAttention: false }]]);
});

test("exact receipts follow a published result while the SQLite mirror is blocked, even across writer death", async t => {
	const r = await rig(t, { maxActive: 1 }, { kick: false });
	const { id } = await r.call("job_submit", ask());
	const store = openStore(r.home);
	const start = Date.now();
	const running = { ...store.read(id)!, outcome: "running", start, runs: [{ start }] };
	store.write(running);
	// A second process reaches the real rename, then blocks in putJobRun. waitRun is the publication barrier.
	const lock = new DatabaseSync(join(r.home, "log.sqlite"));
	lock.exec("BEGIN IMMEDIATE");
	const writer = spawn(process.execPath, ["--input-type=module", "-e", `
		import { openStore } from ${JSON.stringify(join(import.meta.dirname, "../workers/jobs-store.ts"))};
		import { stateDb } from ${JSON.stringify(join(import.meta.dirname, "state.ts"))};
		const [home, id] = process.argv.slice(1);
		const store = openStore(home);
		stateDb(home).exec("PRAGMA busy_timeout=30000");
		const end = Date.now();
		store.write({ ...store.read(id), end, closed: end, outcome: "DONE", result: "published" });
	`, r.home, id]);
	const exit = once(writer, "exit");
	try {
		const terminal = await waitRun(id, r.home, { timeoutMs: 10000 });
		assert.equal(terminal.outcome, "DONE");
		assert.equal(readRun(id, r.home)?.status, "running");
		const byId = await r.call("job_receipt", { id });
		const byNonce = await r.call("job_receipt", { nonce: "n1" });
		const replay = await r.call("job_submit", ask());
		t.diagnostic(`waitRun=${terminal.outcome} SQLite=${readRun(id, r.home)?.status} id=${byId.state} nonce=${byNonce.state} replay=${replay.state}`);
		for (const x of [byId, byNonce, replay])
			assert.deepEqual([x.id, x.state, x.outcome, x.reported], [id, "completed", "DONE", "published"]);
		assert.equal(replay.replayed, true);
		assert.equal(readRun(id, r.home)?.status, "running", "reads did not repair or release the reservation");
	} finally {
		writer.kill("SIGKILL");
		try { await exit; } finally { lock.close(); }
	}
	assert.deepEqual(await exit, [null, "SIGKILL"]);
	assert.equal((await r.call("job_receipt", { id })).state, "completed");
	assert.equal(readRun(id, r.home)?.status, "running");
	assert.match((await r.call("job_submit", ask({ todo: "two", nonce: "other" }))).error, /^conflict: .*in flight/);
	const n = settle(r.home);
	await n.sweep();
	await n.sweep();
	assert.equal(readRun(id, r.home)?.status, "DONE");
	assert.equal(n.receipts().length, 1);
	assert.deepEqual(n.wakes, []);
	assert.equal(starts(r.home), 0);
	assert.equal(r.turns(), 0);
});

test("a resumed attempt hides the previous result without changing admission or trusting a different job", async t => {
	const r = await rig(t, {}, { kick: false });
	const { id } = await r.call("job_submit", ask());
	const store = openStore(r.home);
	const receipt = () => r.call("job_receipt", { id });
	assert.ok(claimWaiting(id, false, r.home));
	assert.equal((await receipt()).state, "queued", "SQLite owns the launch reservation");
	const job = store.read(id)!;
	const start = job.set + 1, end = start + 1;
	const done = { ...job, start, end, outcome: "DONE", result: "first", runs: [{ start, end }],
		events: [...job.events, { kind: "closed", at: end }] };
	store.write(done);
	const resumed = { ...done, end: undefined, result: undefined, outcome: "queued",
		events: [...done.events, { kind: "reply", at: end + 1 }] };
	store.write(resumed);
	putJobRun(done, r.home); // Old mirror finishes late, after the next attempt's rename.
	const current = await receipt();
	assert.deepEqual([current.state, current.outcome, current.reported, current.times.ended], ["queued", undefined, undefined, undefined]);
	assert.equal((await r.call("job_submit", ask())).state, "queued");
	assert.equal(readRun(id, r.home)?.status, "DONE", "the receipt cannot rewrite a concurrent admission");

	putJobRun(resumed, r.home);
	const path = join(store.dir, id + ".json");
	for (const invalid of [done,
		{ ...done, events: [...done.events, { kind: "retried-delivery", at: end + 1 }] },
		{ ...done, events: resumed.events, via: "mcp:other" },
		{ ...done, events: resumed.events, requestDigest: sha("different") }]) {
		writeFileSync(path, JSON.stringify(invalid));
		assert.equal((await receipt()).state, "queued");
	}
	rmSync(path);
	assert.equal((await receipt()).state, "queued");
	assert.equal(r.started.length, 1);
	assert.equal(r.turns(), 0);
});

test("a retry never starts a second job, at once or later, and other arguments conflict", async (t) => {
	const r = await rig(t);
	const all = await Promise.all(Array.from({ length: 12 }, () => r.call("job_submit", ask())));
	assert.equal(new Set(all.map((x) => x.id)).size, 1, JSON.stringify(all.find((x) => !x.ok)));
	assert.equal(all.filter((x) => x.replayed === false).length, 1);
	const { id } = all[0];
	await waitRun(id, r.home, { timeoutMs: 10_000 });
	// Launching rewrites a job's folder and prompt, and the todo moves on. The retry still matches.
	r.todos.items[0].status = "done";
	r.todos.rev = 400;
	const late = await r.call("job_submit", ask());
	assert.deepEqual([late.id, late.replayed, late.state], [id, true, "completed"]);
	assert.equal((await r.call("job_submit", ask({ notify: "passive" }))).id, id, "the default and the word are one request");
	assert.equal(starts(r.home), 1);
	for (const other of [{ task: "Something else" }, { model: "sonnet" }, { thread: 1 }, { todo: "two" }, { after: [id] }, { account: "personal" }, { notify: "wake" }, { notify: "waiter" }, { notify: "fail" }])
		assert.match((await r.call("job_submit", ask(other))).error, /^conflict: nonce already names different work/, JSON.stringify(other));
	assert.equal(listRuns(r.home).length, 1);
});

test("job_submit compares the observed Todo run atomically, even if it settles during the second caller's read", async t => {
	const r = await rig(t, {}, { kick: false });
	const store = openStore(r.home);
	const a = await r.call("job_submit", ask({ ifLatestJob: null }));
	assert.equal(a.ok, true, a.error);
	const start = Date.now();
	const running = { ...store.read(a.id)!, outcome: "running", start, runs: [{ start }] };
	store.write(running);
	// Both apps saw no prior job. A finishes before B registers. No PR or landing yet.
	r.setOnTodos(() => {
		r.setOnTodos(() => {});
		const end = Date.now();
		store.write({ ...running, end, closed: end, outcome: "DONE", result: "unlanded", commits: ["a".repeat(40)] });
	});
	const stale = ask({ nonce: "b", ifLatestJob: null });
	const conflict = await r.rpc(r.plain, "tools/call", { name: "job_submit", arguments: stale });
	assert.equal(conflict.result.isError, true);
	assert.deepEqual(conflict.result.structuredContent, { error: "latest_job_changed", latestJob: a.id });
	assert.equal(conflict.result.content[0].text, `conflict: latest job changed (latestJob=${a.id})`);
	assert.equal((await r.call("job_receipt", { id: a.id }, r.plain)).outcome, "DONE");
	assert.equal(listRuns(r.home).length, 1);
	assert.equal((await r.call("job_submit", ask({ ifLatestJob: null }))).id, a.id);
	assert.equal((await r.call("job_submit", ask({ ifLatestJob: a.id }))).id, a.id);
	// Explicitly acknowledge A for follow-up. A failed comparison reserved no nonce.
	const b = await r.call("job_submit", { ...stale, ifLatestJob: a.id }, r.plain);
	assert.equal(b.ok, true, b.error);
	assert.notEqual(b.id, a.id);
	assert.equal((await r.call("job_submit", stale, r.plain)).id, b.id);
	assert.equal(r.turns(), 0);
	assert.equal(starts(r.home), 0);
});

test("observed runs use registration order and thread scope, independently of concurrency and dependencies", async t => {
	const r = await rig(t, {}, { kick: false });
	const submit = (nonce: string, more: object) => r.call("job_submit", ask({ nonce, ...more }));
	const a = await submit("a", { ifLatestJob: null });
	assert.match((await submit("b", { ifLatestJob: a.id })).error, /already has job/);
	assert.match((await submit("b", { parallel: true, ifLatestJob: null })).error, /latest job changed/);
	const b = await submit("b", { parallel: true, ifLatestJob: a.id });
	assert.equal(b.ok, true, b.error);
	const store = openStore(r.home);
	const end = Date.now();
	store.write({ ...store.read(b.id)!, outcome: "FAILED", end, closed: end });
	// A late update to A must not mask B.
	store.write({ ...store.read(a.id)!, outcome: "DONE", end, closed: end });
	const stale = await submit("c", { after: [a.id], ifLatestJob: a.id });
	assert.equal(stale.error, `conflict: latest job changed (latestJob=${b.id})`);
	r.todos.items[0].status = "done";
	assert.match((await submit("c", { ifLatestJob: b.id })).error, /todo_done/);
	r.todos.items[0].status = "active";
	r.todos.items[0].text = "Revised";
	r.todos.rev = 6;
	r.todos.revs!.ship = 6;
	assert.match((await submit("c", { ifLatestJob: b.id })).error, /stale base/);
	const c = await submit("c", { ifLatestJob: b.id, base: 6 });
	assert.equal(c.ok, true, c.error);
	const d = await submit("d", { ifLatestJob: c.id, base: 6, after: [c.id] });
	assert.deepEqual(d.after, [c.id]);
	assert.equal((await submit("e", { todo: "two", ifLatestJob: a.id })).error, "conflict: latest job changed (latestJob=null)");
	store.write({ ...store.read(a.id)!, id: "run-20250101-000000-123456", todo: "two", from: "3", requestKey: undefined });
	assert.equal((await submit("e", { todo: "two", ifLatestJob: null })).ok, true);
	assert.equal((await submit("free", { todo: undefined, base: undefined, ifLatestJob: null })).ok, false);
	assert.equal((await submit("invalid", { todo: "three", ifLatestJob: "" })).ok, false);
	assert.equal(starts(r.home), 0);
});

test("separate processes with one key register one job", async (t) => {
	const r = await rig(t);
	const script = `import { startRun } from ${JSON.stringify(join(import.meta.dirname, "../workers/runner.ts"))};
const [home, cwd, key, todo, conditional] = process.argv.slice(1);
try { console.log(startRun({ home, cwd, kind: "agent", prompt: "x", model: "opus", account: "ap", uncontained: true, from: "2", todo, requestKey: key, requestDigest: "d", via: "mcp:direct", admit: { ...(conditional ? { observed: { thread: "2", todo, id: null } } : { todo }), except: [], via: "mcp:direct", maxActive: 8 }, defer: true }).id); } catch (e) { console.log(e.message); }`;
	const { execFile } = await import("node:child_process");
	const { promisify } = await import("node:util");
	const run = async (key: string, todo: string, conditional = false) => (await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, r.home, r.repo, key, todo, conditional ? 'yes' : ''])).stdout.trim().split("\n").at(-1)!;
	const [a, b, c] = await Promise.all([run("k1", "ship"), run("k1", "ship"), run("k1", "ship")]);
	assert.match(a, /^run-/);
	assert.deepEqual([b, c], [a, a]);
	// Different keys racing for one todo: one wins, the other names it.
	const race = await Promise.all([run("k2", "two"), run("k3", "two")]);
	const won = race.find((x) => x.startsWith("run-"))!;
	assert.deepEqual(race.filter((x) => x !== won), [`conflict: todo two already has job ${won}`]);
	// Parallel disables the busy check. Only the transaction's comparison can stop the second process.
	const pair = await Promise.all([run("k4", "three", true), run("k5", "three", true)]);
	const first = pair.find((x) => x.startsWith("run-"))!;
	assert.match(first, /^run-/);
	assert.deepEqual(pair.filter((x) => x !== first), [`conflict: latest job changed (latestJob=${first})`]);
});

test("one job per todo and a host-set cap per app, with a follow-on job allowed to wait", async (t) => {
	const r = await rig(t, { maxActive: 2 });
	writeFileSync(join(r.home, "hold"), "");
	const a = await r.call("job_submit", ask());
	assert.equal(a.ok, true, a.error);
	assert.equal((await r.call("job_submit", ask({ nonce: "n2" }))).error, `conflict: todo ship already has job ${a.id}`);
	const next = await r.call("job_submit", ask({ nonce: "n3", after: [a.id] }));
	assert.equal(next.state, "admitted");
	assert.equal(next.reason, `Waiting for ${a.id}`);
	assert.match((await r.call("job_submit", ask({ nonce: "n4", todo: "two" }))).error, /^conflict: 2 of this app's jobs are in flight \(limit 2\)/);
	rmSync(join(r.home, "hold"));
	await waitRun(next.id, r.home, { timeoutMs: 15_000 });
	assert.equal((await r.call("job_receipt", { id: next.id })).outcome, "DONE");
	assert.equal(starts(r.home), 2);

	// A thread's own job for the todo counts too: nobody repeats work already under way.
	const theirs = startRun({ home: r.home, cwd: r.home, cmd: "sleep 5", from: "2", todo: "three" });
	assert.equal((await r.call("job_submit", ask({ nonce: "n5", todo: "three" }))).error, `conflict: todo three already has job ${theirs.id}`);
});

test("one owner cursor covers direct jobs across apps, including passive jobs with no thread", async t => {
	for (const key of ["LOG_MCP_EVENTS", "LOG_MCP_JOB_EVENTS"]) {
		const old = process.env[key];
		process.env[key] = "1";
		t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
	}
	const r = await rig(t);
	const poll = async (key: string, cursor?: string, thread?: number, maxEvents = 100) => {
		const name = "job.status_changed", version = "2026-07-28", method = "events/poll";
		const _meta = { "io.modelcontextprotocol/protocolVersion": version,
			"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } } };
		const res = await fetch(r.url, { method: "POST", headers: {
			authorization: "Bearer " + key, "content-type": "application/json", accept: "application/json, text/event-stream",
			"Mcp-Method": method, "Mcp-Name": name, "MCP-Protocol-Version": version,
		}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { _meta, name, arguments: { thread }, cursor, maxEvents } }) });
		const text = await res.text();
		assert.doesNotMatch(text, /Independent work|synthetic result|requestKey|nonce|mcp:plain/);
		return JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text);
	};
	const start = (await poll(r.admin)).result.cursor;
	assert.equal(start, "job.status_changed/all/0/0");
	const local = (await poll(r.scoped, undefined, 2)).result.cursor;
	assert.ok((await poll(r.scoped)).error, "wildcard thread access is not owner access");
	const free = { nonce: "free", workspace: "log", task: "Independent work", model: "opus", account: "ap" };
	const first = await r.call("job_submit", free, r.plain);
	assert.equal(first.ok, true, first.error);
	await waitRun(first.id, r.home, { timeoutMs: 10_000 });
	assert.equal((await r.call("job_submit", free, r.plain)).id, first.id);
	assert.equal((await r.call("job_receipt", { id: first.id }, r.admin)).outcome, "DONE");
	assert.equal((await r.call("job_receipt", { nonce: free.nonce }, r.admin)).ok, false);
	const second = await r.call("job_submit", ask());
	await waitRun(second.id, r.home, { timeoutMs: 10_000 });
	const all = (await poll(r.admin, start)).result;
	assert.deepEqual((await poll(r.plain, start)).result, all);
	const data = all.events.map((e: any) => e.data);
	assert.deepEqual([...new Set(data.map((d: any) => d.jobId))], [first.id, second.id]);
	assert.deepEqual(data.map((d: any) => d.changeSeq), data.map((_: unknown, i: number) => i+1));
	assert.deepEqual(data.filter((d: any) => d.status === "DONE").map((d: any) => d.thread), [null, 2]);
	assert.equal(data.filter((d: any) => d.jobId === first.id && d.status === "waiting").length, 1);
	const page = (await poll(r.admin, start, undefined, 2)).result;
	assert.equal(page.hasMore, true);
	assert.deepEqual([...page.events, ...(await poll(r.admin, page.cursor)).result.events], all.events);
	assert.deepEqual((await poll(r.admin, all.cursor)).result.events, []);
	const filtered = (await poll(r.scoped, local, 2)).result;
	assert.deepEqual((await poll(r.admin, local, 2)).result, filtered);
	assert.equal(filtered.events[0].data.changeSeq, 1);
	assert.ok(filtered.events.every((e: any) => e.data.thread === 2 && e.data.jobId === second.id));
	assert.ok((await poll(r.scoped, start)).error);
	assert.ok((await poll(r.scoped, all.cursor, 2)).error);
	assert.ok((await poll(r.admin, local)).error);
	const grants = JSON.parse(readFileSync(r.file, "utf8"));
	writeFileSync(r.file, JSON.stringify(grants.map((g: any) => g.app === "direct" ? { ...g, tier: "scoped", threads: "*" } : g)));
	assert.ok((await poll(r.admin, start)).error);
	assert.deepEqual((await poll(r.admin, local, 2)).result, filtered);
	const n = settle(r.home);
	await n.sweep();
	assert.deepEqual(n.wakes, []);
	assert.equal(r.turns(), 0);
});

test("an owner has no cap, and needs no thread or todo", async (t) => {
	const r = await rig(t);
	writeFileSync(join(r.home, "hold"), "");
	const free = { nonce: "f0", workspace: "log", task: "Independent work", model: "opus", account: "ap" };
	const jobs = await Promise.all(Array.from({ length: 12 }, (_, i) => r.call("job_submit", { ...free, nonce: `f${i}` }, r.plain)));
	assert.deepEqual(jobs.filter((x) => !x.ok), []);
	assert.equal(new Set(jobs.map((x) => x.id)).size, 12);
	assert.deepEqual([jobs[0].thread, jobs[0].todo], [undefined, undefined]);
	assert.equal(r.started[0].prompt, "[Task from MCP app plain, not the user.]\nIndependent work");
	assert.equal((await r.call("job_submit", free, r.plain)).id, jobs[0].id, "a retry is still one job");

	// Two arms on one todo, when asked for.
	const one = await r.call("job_submit", ask({ nonce: "p1" }), r.plain);
	assert.match((await r.call("job_submit", ask({ nonce: "p2" }), r.plain)).error, /^conflict: todo ship already has job/);
	const two = await r.call("job_submit", ask({ nonce: "p2", parallel: true }), r.plain);
	assert.equal(two.ok, true, two.error);
	assert.notEqual(two.id, one.id);

	// Half a todo, or a wake with nobody to wake, is refused.
	for (const bad of [{ todo: "two" }, { todo: "two", thread: 2 }, { notify: "wake" }, { notify: "fail" }])
		assert.equal((await r.call("job_submit", { ...free, nonce: "bad", ...bad }, r.plain)).ok, false, JSON.stringify(bad));
	assert.equal(r.turns(), 0);
});

test("refusals start nothing and say why", async (t) => {
	const r = await rig(t);
	const cases: [object, RegExp][] = [
		[{ workspace: "other" }, /^denied: workspace_not_allowed$/],
		[{ workspace: "constructor" }, /^denied: workspace_not_allowed$/],
		[{ workspace: "gone" }, /^denied: workspace_unavailable$/],
		[{ workspace: "sub" }, /^denied: workspace_unavailable$/],
		[{ thread: 99 }, /^denied: unknown_thread$/],
		[{ thread: 1 }, /^denied: todo_not_owned_by_thread$/],
		[{ todo: "mine" }, /^denied: todo_not_owned_by_thread$/],
		[{ todo: "nobody" }, /^denied: todo_not_owned_by_thread$/],
		[{ todo: "nope" }, /^denied: unknown_todo$/],
		[{ todo: "finished" }, /^denied: todo_done$/],
		[{ todo: "gated" }, /^denied: todo_waits_on_a_decision$/],
		[{ todo: "moved", base: 4 }, /^conflict: stale base 4/],
		[{ base: 6 }, /^conflict: stale base 6/],
		[{ account: "personal" }, /^denied: account_not_allowed$/],
		[{ host: "elsewhere.local" }, /^denied: host_mismatch$/],
		[{ after: ["run-20260101-000000-abcdef"] }, /^denied: unknown_upstream_job$/],
		[{ task: `Use ${"ghp_"}${"a".repeat(36)} to push` }, /^denied: task_has_a_secret$/],
		[{ task: "password: hunter2hunter2" }, /^denied: task_has_a_secret$/],
		[{ task: "Read ~/.ssh/config" }, /^denied: task_has_a_host_path$/],
		[{ task: "Edit /Users/someone/file" }, /^denied: task_has_a_host_path$/],
		// Not in the schema at all.
		[{ cmd: "rm -rf /" }, /./],
		[{ cwd: "/tmp" }, /./],
		[{ uncontained: true }, /./],
		[{ allow: ["example.com"] }, /./],
		[{ workspace: "../repo" }, /./],
		[{ model: "gpt" }, /./],
		[{ model: undefined }, /./],
		[{ account: undefined }, /./],
		[{ nonce: "a b" }, /./],
		[{ notify: "mute" }, /./],
		[{ task: "x".repeat(8001) }, /./],
		[{ task: "  " }, /./],
	];
	for (const [more, why] of cases) {
		const got = await r.call("job_submit", ask(more));
		assert.equal(got.ok, false, JSON.stringify(more));
		assert.match(got.error, why, JSON.stringify(more).slice(0, 80));
		assert.ok(!got.error.includes(r.home), "no host path in a refusal");
	}
	// Relative paths and routes are ordinary task text.
	assert.equal((await r.call("job_submit", ask({ task: "Fix GET /api/home and import ../lib/x.ts" }))).ok, true);
	assert.equal(listRuns(r.home).length, 1);
	assert.equal(r.turns(), 0);

	// No key for the account named: refused, never moved to another payer.
	const key = secretEnvName(AP_KEY_ITEM);
	r.grant({ ...r.full, accounts: ["ap", "personal"] });
	const { PERSONAL_KEY_ITEM } = await import("../workers/runner.ts");
	assert.equal(process.env[secretEnvName(PERSONAL_KEY_ITEM)], undefined);
	delete process.env[key];
	try {
		if (process.platform !== "darwin") assert.equal((await r.call("job_submit", ask({ nonce: "nk", todo: "two" }))).error, "denied: account_not_signed_in");
	} finally {
		process.env[key] = "synthetic";
	}
});

test("all owner apps get direct workers by default, scoped apps cannot submit, and revocation wins mid-request", async (t) => {
	const r = await rig(t);
	assert.ok((await r.tools(r.admin)).includes("job_submit"));
	assert.ok((await r.tools(r.plain)).includes("job_receipt"));
	assert.ok((await r.tools(r.plain)).includes("job_submit"));
	for (const tok of [r.scoped]) {
		assert.ok(!(await r.tools(tok)).includes("job_receipt"));
		assert.ok(!(await r.tools(tok)).includes("job_submit"));
		assert.equal((await r.call("job_submit", ask(), tok)).ok, false);
	}
	assert.equal((await r.call("job_receipt", { id: "run-20260101-000000-abcdef" }, r.scoped)).ok, false);
	// No app can modify the host-specific workspace policy.
	assert.equal((await r.call("grants_set", { app: "plain", jobs: { workspaces: { log: r.repo } } })).ok, false);
	// Another app's nonce names nothing of this one's.
	const mine = await r.call("job_submit", ask());
	assert.equal((await r.call("job_receipt", { id: mine.id }, r.plain)).id, mine.id);
	assert.equal((await r.call("job_receipt", { nonce: "n1" }, r.plain)).ok, false);
	assert.notEqual(jobKey("direct", "n1"), jobKey("plain", "n1"));
	await waitRun(mine.id, r.home, { timeoutMs: 10_000 });

	r.setOnTodos(() => {
		const gs = JSON.parse(readFileSync(r.file, "utf8"));
		gs[0].tier = "scoped";
		writeFileSync(r.file, JSON.stringify(gs), { mode: 0o600 });
	});
	assert.equal((await r.call("job_submit", ask({ nonce: "n2", todo: "two" }))).ok, false);
	assert.equal(listRuns(r.home).length, 1);
	r.setOnTodos(() => {});

	r.grant(r.full);
	const listed = await r.call("grants_list", {});
	assert.deepEqual(listed.grants[0].jobWorkspaces, ["log", "gone", "sub"]);
	assert.ok(!JSON.stringify(listed).includes(r.repo));
	await r.call("grants_set", { app: "direct", revoke: true }, r.plain);
	assert.ok(!(await r.tools(r.admin)).includes("job_submit"), "a revoked owner cannot submit");
	await r.call("grants_set", { app: "direct", tier: "principal-admin" }, r.plain);
	assert.ok((await r.tools(r.admin)).includes("job_submit"), "explicit owner reauthorization restores defaults");
	assert.equal(JSON.parse(readFileSync(r.file, "utf8"))[0].jobs, undefined);
	const defaultJob = await r.call("job_submit", ask({ nonce: "default", todo: "two" }), r.plain);
	assert.equal(defaultJob.ok, true);
	assert.equal(defaultJob.notify, "passive");
	assert.equal(r.started.at(-1)?.cwd, r.repo);
	assert.equal(r.turns(), 0);
	await waitRun(defaultJob.id, r.home, { timeoutMs: 10000 });
});

test("an admitted job survives a crash before launch, and quota holds it without changing the model or payer", async (t) => {
	const r = await rig(t, {}, { kick: false });
	const { append } = await import("./state.ts");
	const now = Date.now();
	append("quota", { kind: "exhausted", provider: "anthropic", reason: "5h cap", resetsAt: now + 60_000, at: now }, r.home, now);
	const job = await r.call("job_submit", ask());
	assert.equal(job.state, "admitted");
	assert.match(job.reason, /quota/);
	kickDependents(r.home);
	const held = await r.call("job_receipt", { nonce: "n1" });
	assert.deepEqual([held.state, held.requested], ["admitted", { model: "opus", account: "ap" }]);
	assert.equal(starts(r.home), 0);
	append("quota", { kind: "cleared", provider: "anthropic", at: now + 1 }, r.home, now + 1);
	// Nothing kicked it: the server's next sweep does.
	await sweepRuns(async () => {}, r.home);
	await waitRun(job.id, r.home, { timeoutMs: 10_000 });
	assert.equal((await r.call("job_receipt", { nonce: "n1" })).outcome, "DONE");
});

test("a passive job never wakes anyone, through asking, a reply, a stop and a resume", async (t) => {
	const r = await rig(t);
	const n = settle(r.home);
	const receipt = () => r.call("job_receipt", { nonce: "n1" });
	writeFileSync(join(r.home, "say"), "ASK: Which branch?");
	const { id } = await r.call("job_submit", ask());
	await waitRun(id, r.home, { timeoutMs: 10_000 });
	await n.sweep();
	const asking = await receipt();
	assert.deepEqual([asking.state, asking.outcome, asking.reported], ["asking", undefined, "Which branch?"]);
	// Still in flight, so nobody starts the todo again.
	assert.equal((await r.call("job_submit", ask({ nonce: "n2" }))).error, `conflict: todo ship already has job ${id}`);

	// Answered: the same job goes on, and a retried submit is still that job.
	writeFileSync(join(r.home, "say"), "DONE: used main");
	answerRun(id, "main", r.home, { attempt: 1 });
	assert.equal((await r.call("job_submit", ask())).id, id);
	await waitRun(id, r.home, { timeoutMs: 10_000 });
	await n.sweep();
	assert.deepEqual([(await receipt()).state, (await receipt()).reported], ["completed", "used main"]);

	// A plain reply to a job that ended is refused and starts nothing; an explicit resume goes on, then is stopped.
	writeFileSync(join(r.home, "hold"), "");
	assert.throws(() => replyRun(id, "one more thing", r.home), /reply refused: .*"reason":"terminal"/);
	assert.equal(starts(r.home), 2);
	resumeRun(id, "one more thing", r.home, { attempt: 2 });
	for (let i = 0; i < 100 && starts(r.home) < 3; i++) await new Promise((ok) => setTimeout(ok, 50));
	assert.equal((await receipt()).state, "running");
	stopRun(id, r.home);
	await waitRun(id, r.home, { timeoutMs: 10_000 });
	await n.sweep();
	const stopped = await receipt();
	assert.deepEqual([stopped.id, stopped.state, stopped.outcome], [id, "completed", "stopped"]);

	assert.deepEqual(n.wakes, []);
	assert.deepEqual(n.receipts().map((x) => x.payload).reverse(), [
		{ outcome: "asking", notify: "passive", needsAttention: true },
		{ outcome: "DONE", notify: "passive", needsAttention: false },
		{ outcome: "stopped", notify: "passive", needsAttention: true },
	]);
	assert.equal(r.turns(), 0);
	assert.equal(listRuns(r.home).length, 1);
});

test("a fail job wakes its thread when it asks, and only leaves a receipt when it is done", async (t) => {
	const r = await rig(t);
	const n = settle(r.home);
	writeFileSync(join(r.home, "say"), "ASK: Which branch?");
	const { id, notify } = await r.call("job_submit", ask({ notify: "fail" }));
	assert.equal(notify, "fail");
	await waitRun(id, r.home, { timeoutMs: 10_000 });
	await n.sweep();
	await n.sweep();
	assert.equal(n.wakes.filter((w) => w.id === id).length, 1, "asking needs attention");
	assert.equal(n.receipts().length, 0);

	writeFileSync(join(r.home, "say"), "DONE: used main");
	answerRun(id, "main", r.home, { attempt: 1 });
	await waitRun(id, r.home, { timeoutMs: 10_000 });
	n.wakes.length = 0;
	await n.sweep();
	await n.sweep();
	assert.deepEqual(n.wakes, []);
	assert.deepEqual(n.receipts().map((x) => x.payload), [{ outcome: "DONE", notify: "fail", needsAttention: false }]);
});

test("wake wakes once, and a script parked in the thread takes the place of the turn", async (t) => {
	const r = await rig(t);
	const n = settle(r.home);
	const run = async (nonce: string, todo: string, notify: string, waiterIn?: number) => {
		const { id, notify: got } = await r.call("job_submit", ask({ nonce, todo, notify }));
		assert.equal(got, notify);
		if (waiterIn) n.park(id, waiterIn);
		await waitRun(id, r.home, { timeoutMs: 10_000 });
		n.wakes.length = n.signalled.length = 0;
		await n.sweep();
		await n.sweep();
		return { wakes: n.wakes.filter((w) => w.id === id).length, signals: n.signalled.length, receipts: n.receipts().filter((x) => x.key!.startsWith(id)).length };
	};
	assert.deepEqual(await run("w1", "ship", "wake"), { wakes: 1, signals: 0, receipts: 0 });
	assert.deepEqual(await run("w2", "ship", "wake", 2), { wakes: 0, signals: 1, receipts: 1 });
	assert.deepEqual(await run("w3", "ship", "wake", 9), { wakes: 1, signals: 1, receipts: 0 });
	assert.deepEqual(await run("w4", "ship", "waiter", 2), { wakes: 0, signals: 1, receipts: 1 });
	assert.deepEqual(await run("w5", "ship", "waiter"), { wakes: 1, signals: 0, receipts: 0 });
	assert.deepEqual(await run("w6", "ship", "passive", 9), { wakes: 0, signals: 1, receipts: 1 });
	// fail: a DONE job leaves only its receipt, even with no script parked.
	assert.deepEqual(await run("w7", "ship", "fail"), { wakes: 0, signals: 0, receipts: 1 });
	assert.deepEqual(await run("w8", "ship", "fail", 9), { wakes: 0, signals: 1, receipts: 1 });
});

test("owner receipts work across apps by ID but nonces and shell jobs retain their boundaries", async (t) => {
	const r = await rig(t);
	const other = randomBytes(24).toString("hex");
	const grants = JSON.parse(readFileSync(r.file, "utf8"));
	writeFileSync(r.file, JSON.stringify([...grants, { app: "other", sha256: sha(other), tier: "principal-admin", jobs: r.full }]), { mode: 0o600 });
	const mine = await r.call("job_submit", ask());
	const theirs = startRun({ home: r.home, cwd: r.home, cmd: "true", from: "1" });
	const never = "run-20260101-000000-abcdef";
	for (const [args, tok] of [[{ nonce: "n1" }, other], [{ id: theirs.id }, r.admin], [{ id: never }, r.admin]] as const)
		assert.equal((await r.call("job_receipt", args, tok)).error, "denied: unknown_job");
	assert.equal((await r.call("job_receipt", { id: mine.id })).id, mine.id);
	assert.equal((await r.call("job_receipt", { id: mine.id }, other)).id, mine.id);
	// The same nonce from another app is other work. Owner jobs can depend across threads.
	assert.match((await r.call("job_submit", ask(), other)).error, /^conflict: todo ship already has job/);
	assert.equal((await r.call("job_submit", ask({ nonce: "n2", todo: "two", after: [theirs.id] }))).ok, true);
	assert.equal((await r.call("job_receipt", { nonce: "n1", id: mine.id })).ok, false);
	// A shell job that borrows the key isn't a receipt either.
	startRun({ home: r.home, cwd: r.home, cmd: "true", from: "1", requestKey: jobKey("direct", "forged") });
	assert.equal((await r.call("job_receipt", { nonce: "forged" })).error, "denied: unknown_job");
});

test("a receipt drops credentials and host paths from what the agent said", async (t) => {
	const r = await rig(t);
	const token = `${"ghp_"}${"a".repeat(36)}`;
	writeFileSync(join(r.home, "say"), `DONE: pushed with ${token} from /Users/someone/repo/x.ts, see https://github.com/a/b/pull/7`);
	const { id } = await r.call("job_submit", ask());
	await waitRun(id, r.home, { timeoutMs: 10_000 });
	assert.equal((await r.call("job_receipt", { id })).reported, "pushed with [redacted] from [host path], see https://github.com/a/b/pull/7");
	assert.equal(redact(`k -----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- z`), "k [redacted] z");
	assert.equal(redact("(~/.ssh/config) file:///etc/hosts `/private/tmp/x`"), "([host path]) [host path] `[host path]`");
	assert.equal(redact("GET /api/home, ../lib/x.ts, src/tmp/a.ts, DONE"), "GET /api/home, ../lib/x.ts, src/tmp/a.ts, DONE");
});
