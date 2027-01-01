import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { readReceipt } from "../server/mcp-jobs.ts";
import { jobKey, type JobReceipt } from "../workers/job-submit.ts";
import { listRuns, readRun } from "../server/runs.ts";
import { set } from "../server/state.ts";
import { secretEnvName } from "../server/secrets.ts";
import { Todos, sharedList, type TodosDoc } from "../todos/todos.ts";
import { AP_KEY_ITEM, startRun } from "../workers/runner.ts";
import { coreTools } from "./core-tools.ts";
import type { workerTool } from "./worker.ts";

const ask = { nonce: "fix-1", todo: "ship", base: 5, task: "Fix a flaky test", model: "sonnet", account: "ap" };

function rig(t: TestContext) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "native-worker-")));
	const repo = join(home, "repo");
	execFileSync("git", ["init", "-q", repo]);
	const key = secretEnvName(AP_KEY_ITEM);
	const before = new Map(["LOG_REPO", key].map(k => [k, process.env[k]]));
	const root = sharedList.root;
	t.after(() => {
		sharedList.root = root;
		for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
		rmSync(home, { recursive: true, force: true });
	});
	sharedList.root = 1 as NonNullable<typeof root>;
	process.env.LOG_REPO = repo;
	process.env[key] = "synthetic";
	const doc: TodosDoc = { rev: 5, revs: { ship: 5 }, items: [
		{ id: "ship", text: "Ship", owner: 2, status: "active" },
		{ id: "main", text: "Main", owner: "main", status: "active" },
		{ id: "gate", text: "Wait", owner: 2, status: "active", gate: "OK?" },
		{ id: "done", text: "Done", owner: 2, status: "done" },
	] };
	let live = true, kicks = 0;
	const deny = (): never => assert.fail("admission must not use a different harness");
	const tools = coreTools({
		home, dbPath: join(home, "log.sqlite"), harness: deny, keysDb: {} as never, memDb: {} as never,
		listenerTool: { name: "listener" },
		worker: {
			live: id => live && [1, 2].includes(id),
			start: opts => {
				assert.equal(opts.defer, true);
				assert.equal(opts.kind, "agent");
				assert.ok(!opts.uncontained && !opts.cmd);
				return startRun(opts);
			},
			kick: () => { kicks++; }, // exercise registration, never launch
		},
	});
	const found = tools.filter(tool => tool.name === "job_submit");
	assert.equal(found.length, 1);
	const tool: ReturnType<typeof workerTool> = found[0];
	const submit = async (changes: object = {}, thread = 2, enabled = ["todo", "bash", "job_submit"], onRead: () => void | Promise<void> = () => {}) => {
		const api = {
			conversationId: thread,
			agent: async () => ({ callable: enabled.map(name => ({ name })) }),
			snapshot: async (def: unknown, id: number) => {
				assert.equal(def, Todos);
				assert.equal(id, 1);
				await onRead();
				return doc;
			},
		};
		const result = await tool.execute({ ...ask, ...changes } as never, api as never, BACKGROUND_CONTEXT);
		assert.ok(result.structuredOutput);
		return result.structuredOutput as JobReceipt;
	};
	return { submit, home, doc, kicks: () => kicks, revoke: () => { live = false; } };
}

test("native job_submit binds caller, contains work and recovers one receipt per thread and nonce", async t => {
	const r = rig(t);
	const [a, b] = await Promise.all([r.submit(), r.submit()]);
	assert.equal(a.id, b.id);
	assert.notEqual(a.replayed, b.replayed);
	assert.equal(r.kicks(), 1);
	assert.equal(a.thread, 2);
	assert.equal(a.by, "thread:2");
	assert.equal(a.notify, "wake");
	assert.equal(a.contained, true);
	assert.deepEqual(a.requested, { model: "sonnet", account: "ap" });
	const job = readRun(a.id, r.home)?.record;
	assert.match(job.prompt, /^\[Task from Log, not the user\. Todo: ship\. Thread: 2\.\]/);
	assert.equal(job.outcome, "waiting");
	assert.notEqual(job.requestKey, jobKey("2", ask.nonce));
	const byId = readReceipt(r.home, "owner", { id: a.id });
	assert.equal(byId.by, "thread:2");
	assert.equal(byId.id, a.id);
	assert.equal(byId.nonce, undefined);
	assert.throws(() => readReceipt(r.home, "2", { nonce: ask.nonce }), /unknown_job/);
	assert.doesNotMatch(JSON.stringify(a), /synthetic|Fix a flaky|\/tmp\//);
	await assert.rejects(r.submit({ nonce: "another" }), /already has job/);
	await assert.rejects(r.submit({ task: "different" }), /conflict/);
	await assert.rejects(r.submit({ notify: "passive" }), /conflict/);
	const main = await r.submit({ todo: "main", notify: "passive" }, 1);
	assert.notEqual(main.id, a.id);
	assert.equal(main.notify, "passive");
	r.doc.items.length = 0;
	assert.equal((await r.submit()).id, a.id);
	assert.equal(listRuns(r.home).length, 2);
	assert.equal(r.kicks(), 2);
});

test("native admission accepts an explicit empty observation and returns the intervening ID", async t => {
	const r = rig(t);
	const a = await r.submit({ ifLatestJob: null });
	await assert.rejects(r.submit({ nonce: "second", ifLatestJob: null }), { message: `conflict: latest job changed (latestJob=${a.id})` });
	await assert.rejects(r.submit({ nonce: "second", ifLatestJob: a.id }), /already has job/);
	assert.equal((await r.submit({ ifLatestJob: null })).id, a.id);
	assert.equal(r.kicks(), 1);
});

test("native job_submit refuses escalation, stale ownership and revocation without admission", async t => {
	const r = rig(t);
	for (const arg of [{ thread: 1 }, { workspace: "other" }, { host: "elsewhere" }, { cmd: "x" }, { parallel: true },
		{ uncontained: true }, { todo: undefined }, { nonce: undefined }, { base: undefined }])
		await assert.rejects(r.submit(arg), /invalid_worker_request/);
	for (const args of [{ account: "personal" }, { model: "opus" }]) await assert.rejects(r.submit(args), /selection_changed/);
	await assert.rejects(r.submit({ base: 4 }), /stale base/);
	await assert.rejects(r.submit({ todo: "gate" }), /decision/);
	await assert.rejects(r.submit({ todo: "done" }), /todo_done/);
	await assert.rejects(r.submit({}, 1), /not_owned/);
	await assert.rejects(r.submit({}, 3), /unknown_thread/);
	for (const tools of [["todo", "job_submit"], ["bash", "job_submit"], ["bash", "todo"]]) await assert.rejects(r.submit({}, 2, tools), /worker_unavailable/);
	await assert.rejects(r.submit({ task: "open /Users/example/x" }), /host_path/);
	await assert.rejects(r.submit({ task: "token=" + "x".repeat(16) }), /has_a_secret/);
	await assert.rejects(r.submit({}, 2, undefined, r.revoke), /unknown_thread/);
	assert.equal(listRuns(r.home).length, 0);
	assert.equal(r.kicks(), 0);
});

test("explicit fail and waiter survive native admission", async t => {
	const r = rig(t);
	assert.equal((await r.submit({ notify: "fail" })).notify, "fail");
	assert.equal((await r.submit({ todo: "main", notify: "waiter" }, 1)).notify, "waiter");
});

test("changing the configured payer during the Todo read cannot redirect a job", async t => {
	const r = rig(t);
	await assert.rejects(r.submit({}, 2, undefined, () => {
		set("generation", "1", { set: { "workers.account": "personal" } }, r.home);
	}), /selection_changed/);
	assert.equal(listRuns(r.home).length, 0);
	assert.equal(r.kicks(), 0);
});

test("native receipt replay survives worker changes while live access and request identity still apply", async t => {
	const r = rig(t);
	const first = await r.submit();
	set("generation", "1", { set: { "workers.account": "personal", "workers.model": "opus" } }, r.home);
	assert.deepEqual(await r.submit(), { ...first, replayed: true });
	await assert.rejects(r.submit({ task: "different" }), /conflict/);
	await assert.rejects(r.submit({ nonce: "new" }), /selection_changed/);
	await assert.rejects(r.submit({}, 2, ["bash", "job_submit"]), /worker_unavailable/);
	r.revoke();
	await assert.rejects(r.submit(), /unknown_thread/);
	assert.equal(r.kicks(), 1);
	assert.equal(listRuns(r.home).length, 1);
});

test("an identical admission won during the Todo read replays before the new selection is checked", async t => {
	const r = rig(t);
	let winner: JobReceipt | undefined;
	const retry = await r.submit({}, 2, undefined, async () => {
		winner = await r.submit();
		set("generation", "1", { set: { "workers.model": "opus" } }, r.home);
	});
	assert.equal(retry.id, winner?.id);
	assert.equal(retry.replayed, true);
	assert.equal(r.kicks(), 1);
	assert.equal(listRuns(r.home).length, 1);
});
