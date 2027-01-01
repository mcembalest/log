import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { PERSONAL_CLAUDE_DIR } from "../harness/drivers.ts";
import { append, stateDb } from "../server/state.ts";
import { readRun, unsettledRuns } from "../server/runs.ts";
import { openStore } from "./jobs-store.ts";
import { isJobWakeEvent, watchJobEvents, type JobEventsSpawn } from "./rex-events.ts";
import { adoptConfigInstance, forgetActiveConfigInstance } from "../server/instance-config.ts";
import { AP_KEY_ITEM, apKeyItem, assertPinnedHost, claudeOpenCommand, CLAUDE_OPEN_SCRIPT, currentHostId, detachedBlockRequest, execRun, formatOsc7501, kickDependents, launchCommand, openRun, replyRun, schedulerMetrics, startSweep, waitingReason, depState, extractVerdict, parseStreamLine, startRun, stopRun, sweepRuns, waitRun, workerKeyItems, workerReadiness } from "./runner.ts";
import { detectWorkerOrphans, pgidAlive } from "./process-tree.ts";
import { endRunners, runnersOf } from "./test-runners.ts";

test("parseStreamLine: init, assistant tools/usage, result, and ignores non-JSON", () => {
	assert.equal(parseStreamLine("plain stdout line"), undefined);
	assert.equal(parseStreamLine("{not json"), undefined);

	const init = parseStreamLine(JSON.stringify({ type: "system", subtype: "init", session_id: "s-1", model: "claude-haiku-4-5" }));
	assert.deepEqual(init, { kind: "init", sessionId: "s-1", model: "claude-haiku-4-5" });
	assert.deepEqual(parseStreamLine(JSON.stringify({ type: "rate_limit_event" })), { kind: "ignore" });
	assert.deepEqual(parseStreamLine(JSON.stringify({ type: "system", subtype: "hook_started" })), { kind: "ignore" });
	assert.deepEqual(
		parseStreamLine(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "ok output", is_error: false }] } })),
		{ kind: "tool_result", isError: false, preview: "ok output" },
	);

	const asst = parseStreamLine(
		JSON.stringify({
			type: "assistant",
			message: {
				content: [
					{ type: "tool_use", name: "Bash", input: { command: "ls" } },
					{ type: "text", text: "Checking files" },
				],
				usage: { input_tokens: 100, output_tokens: 25, cache_read_input_tokens: 500, cache_creation_input_tokens: 50 },
			},
		}),
	);
	assert.deepEqual(asst, { kind: "assistant", tools: ["Bash"], text: "Checking files", tokens: 675 });

	const res = parseStreamLine(
		JSON.stringify({
			type: "result",
			subtype: "success",
			is_error: false,
			result: "All green.\nDONE: fixed 1234567",
			total_cost_usd: 0.0123,
			num_turns: 3,
			duration_ms: 4200,
			session_id: "s-1",
			usage: { input_tokens: 200, output_tokens: 80, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 },
		}),
	);
	assert.deepEqual(res, {
		kind: "result",
		subtype: "success",
		isError: false,
		text: "All green.\nDONE: fixed 1234567",
		cost: 0.0123,
		tokens: 1280,
		input: 200,
		output: 80,
		cacheRead: 1000,
		cacheWrite: 0,
		turns: 3,
		durationMs: 4200,
		sessionId: "s-1",
	});

	// pi --mode json NDJSON events (Gemini Helium/Neon workers)
	assert.deepEqual(parseStreamLine(JSON.stringify({ type: "session", version: 3, id: "pi-sess-1" })), { kind: "init", sessionId: "pi-sess-1" });
	assert.deepEqual(parseStreamLine(JSON.stringify({ type: "turn_start" })), { kind: "ignore" });
	assert.deepEqual(parseStreamLine(JSON.stringify({ type: "message_end", message: { role: "user", content: [] } })), { kind: "ignore" });
	assert.deepEqual(
		parseStreamLine(JSON.stringify({ type: "tool_execution_end", toolName: "bash", isError: false, result: "hello" })),
		{ kind: "tool_result", isError: false, preview: "hello" },
	);
	assert.deepEqual(
		parseStreamLine(
			JSON.stringify({
				type: "message_end",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", name: "bash" }, { type: "text", text: "Running check" }],
					usage: { input: 1000, output: 50, cacheRead: 200, cacheWrite: 0, totalTokens: 1250 },
				},
			}),
		),
		{ kind: "assistant", tools: ["bash"], text: "Running check", tokens: 1250 },
	);
	assert.deepEqual(
		parseStreamLine(
			JSON.stringify({
				type: "agent_end",
				messages: [
					{ role: "user", content: [{ type: "text", text: "hi" }] },
					{
						role: "assistant",
						content: [{ type: "toolCall", name: "bash" }],
						stopReason: "toolUse",
						durationMs: 1200,
						usage: { input: 1000, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 1040, cost: { total: 0.001 } },
					},
					{
						role: "assistant",
						content: [{ type: "text", text: "DONE: verified" }],
						stopReason: "stop",
						durationMs: 800,
						usage: { input: 1200, output: 20, cacheRead: 500, cacheWrite: 0, totalTokens: 1720, cost: { total: 0.002 } },
					},
				],
			}),
		),
		{
			kind: "result",
			subtype: "success",
			isError: false,
			text: "DONE: verified",
			cost: 0.003,
			tokens: 2760,
			input: 2200,
			output: 60,
			cacheRead: 500,
			cacheWrite: 0,
			turns: 2,
			durationMs: 2000,
			cumulativeCost: false,
		},
	);
});

test("extractVerdict: prefers explicit markers, fails closed on errors and empty agent results", () => {
	assert.deepEqual(extractVerdict("work...\nDONE: abc1234 landed", false, 0), { outcome: "DONE", result: "abc1234 landed" });
	assert.deepEqual(extractVerdict("FAILED: test broke", false, 0), { outcome: "FAILED", result: "test broke" });
	assert.deepEqual(extractVerdict("ASK: which one?", false, 0), { outcome: "asking", result: "which one?" });
	assert.deepEqual(extractVerdict("DONE: claimed ok", true, 1), { outcome: "FAILED", result: "DONE: claimed ok" });
	assert.deepEqual(extractVerdict("just finished cleanly", false, 0), { outcome: "DONE", result: "just finished cleanly" });
	assert.deepEqual(extractVerdict("", false, 2), { outcome: "FAILED", result: "exited 2" });
	assert.deepEqual(extractVerdict("", false, 0), { outcome: "FAILED", result: "empty agent result" });
	assert.deepEqual(extractVerdict("   \n\t ", false, 0), { outcome: "FAILED", result: "empty agent result" });
	assert.deepEqual(extractVerdict("", false, 0, { allowEmpty: true }), { outcome: "DONE", result: "DONE" });
});

test("depState: ready, wait, and fail-closed on upstream failure", () => {
	const map: Record<string, { outcome: string }> = {
		a: { outcome: "DONE" },
		b: { outcome: "running" },
		c: { outcome: "FAILED" },
		d: { outcome: "VERIFIED" },
	};
	const lookup = (id: string) => map[id];
	assert.deepEqual(depState(undefined, lookup), { state: "ready" });
	assert.deepEqual(depState(["a", "d"], lookup), { state: "ready" });
	assert.deepEqual(depState(["a", "b"], lookup), { state: "wait", waitingOn: "b" });
	assert.deepEqual(depState(["a", "b", "c"], lookup), { state: "failed", failedId: "c", outcome: "FAILED" });
});

process.env.LOG_RUN_LAUNCH = "direct"; // each job is its own process here too, only without a Rex window
process.env.LOG_RUN_RECORD_CHECK_MS = "200";
const running = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
const inHome = (name: string, body: (home: string) => Promise<void>) =>
	test(name, async () => {
		const home = mkdtempSync(join(tmpdir(), "runner-"));
		stateDb(home);
		try {
			await body(home);
		} finally {
			await endRunners(home);
			rmSync(home, { recursive: true, force: true });
		}
	});
const until = async (ok: () => boolean) => {
	for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
	assert.ok(ok());
};

for (const [how, cmd, stopIt] of [["while its program runs", "sleep 0.5; echo late", false], ["right after a stop", "sleep 30", true]] as const) {
	inHome(`a runner whose home is deleted ${how} exits, and so does its program`, async (home) => {
		const store = openStore(home);
		const job = startRun({ home, cwd: home, name: "homeless", cmd });
		await until(() => Boolean(store.read(job.id)?.child));
		const { pid, child } = store.read(job.id)!;
		if (stopIt) stopRun(job.id, home);
		rmSync(home, { recursive: true, force: true });
		try {
			await until(() => !running(pid!) && !running(child!));
		} finally {
			for (const p of [pid!, child!]) if (running(p)) process.kill(p, "SIGKILL");
		}
	});
}

// A silent program writes nothing, so only looking for the record can notice that it went.
for (const what of ["home", "record"] as const) {
	inHome(`a runner whose ${what} is deleted under a silent program stops it and exits`, async (home) => {
		const store = openStore(home);
		const job = startRun({ home, cwd: home, name: "silent", cmd: "sleep 60" });
		await until(() => Boolean(store.read(job.id)?.child));
		const { pid, child } = store.read(job.id)!;
		rmSync(what === "home" ? home : join(store.dir, `${job.id}.json`), { recursive: true });
		try {
			await until(() => !running(pid!) && !running(child!));
		} finally {
			for (const p of [pid!, child!]) if (running(p)) process.kill(p, "SIGKILL");
		}
	});
}

inHome("a runner whose home is deleted just before its program starts leaves nothing running", async (home) => {
	const cwd = mkdtempSync(join(tmpdir(), "runner-cwd-"));
	const pidFile = join(cwd, "pid");
	const prevDelay = process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS;
	process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS = "2000";
	let pid: number | undefined;
	const program = () => existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) || 0 : 0;
	try {
		const job = startRun({ home, cwd, name: "early", cmd: `echo $$ > "${pidFile}"; exec sleep 60` });
		// The JSON rename precedes the SQLite progress transaction's commit. Observing its pid alone can
		// race journal removal during recursive deletion, especially in Bun on Linux.
		await until(() => Boolean(readRun(job.id, home)?.record?.pid));
		const observed = readRun(job.id, home)!.record;
		pid = observed.pid;
		assert.equal(observed.child, undefined, "runner has not yet spawned its program");
		assert.equal(program(), 0, "program has not run");
		// Removing the home is an idempotent fixture action, not the behavior being tested. Assert the
		// whole path really disappeared instead of failing on a transient ENOENT from a vanished entry.
		rmSync(home, { recursive: true, force: true, maxRetries: 3 });
		assert.equal(existsSync(home), false, "test deleted the runner home");
		await until(() => !running(pid!));
		assert.equal(program() ? running(program()) : false, false);
		assert.equal(existsSync(home), false, "runner did not recreate its deleted home");
	} finally {
		if (prevDelay === undefined) delete process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS;
		else process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS = prevDelay;
		for (const p of [pid, program()]) if (p && running(p)) process.kill(p, "SIGKILL");
		rmSync(cwd, { recursive: true, force: true });
	}
});

inHome("endRunners stops a job it just launched and one already running", async (home) => {
	const store = openStore(home);
	const first = startRun({ home, cwd: home, name: "going", cmd: "sleep 60" });
	await until(() => Boolean(store.read(first.id)?.child));
	const { child } = store.read(first.id)!;
	startRun({ home, cwd: home, name: "just launched", cmd: "sleep 60" }); // no pid on record yet
	assert.equal(runnersOf(home).length, 2);
	await endRunners(home);
	assert.deepEqual(runnersOf(home), []);
	assert.equal(running(child!), false);
});

inHome("dependents start when their upstream is done, and fail when it failed", async (home) => {
	const order = join(home, "order.txt");
	const sh = (name: string, cmd: string, dependsOn?: string[]) => startRun({ home, cwd: home, name, cmd, dependsOn });
	const a = sh("a", `sleep 0.2; echo A >> ${order}; echo "DONE: step A"`);
	const b = sh("b", `echo B >> ${order}`, [a.id]);
	const bad = sh("bad", "exit 1");
	const blocked = sh("blocked", `echo NEVER >> ${order}`, [bad.id]);
	assert.equal(b.outcome, "waiting");
	const [ra, rb, rbad, rblocked] = await Promise.all([a, b, bad, blocked].map((j) => waitRun(j.id, home)));
	assert.deepEqual([ra.outcome, rb.outcome, rbad.outcome, rblocked.outcome], ["DONE", "DONE", "FAILED", "FAILED"]);
	assert.match(rblocked.result ?? "", /blocked by upstream/);
	assert.deepEqual(readFileSync(order, "utf8").trim().split("\n"), ["A", "B"]);
	assert.deepEqual(readRun(rb.id, home)?.dependsOn, [a.id]);
});

inHome("a dependent of two jobs that end together starts once", async (home) => {
	const ran = join(home, "ran.txt");
	const ups = [1, 2, 3].map((n) => startRun({ home, cwd: home, name: `up${n}`, cmd: "sleep 0.3" }));
	const down = startRun({ home, cwd: home, name: "down", cmd: `echo x >> ${ran}`, dependsOn: ups.map((u) => u.id) });
	await waitRun(down.id, home);
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(readFileSync(ran, "utf8"), "x\n");
});

inHome("stopping a job ends its program and fails what waits on it", async (home) => {
	const up = startRun({ home, cwd: home, name: "up", cmd: `sleep 30; echo LATE > ${join(home, "late")}` });
	const down = startRun({ home, cwd: home, name: "down", cmd: "true", dependsOn: [up.id] });
	await until(() => readRun(up.id, home)?.status === "running");
	stopRun(up.id, home);
	assert.equal((await waitRun(up.id, home)).outcome, "stopped");
	assert.match((await waitRun(down.id, home)).result ?? "", /\(stopped\)/);
});

inHome("the sweep tells each result once, tells it again if telling failed, and closes a job whose process died", async (home) => {
	const store = openStore(home);
	const a = startRun({ home, cwd: home, name: "a", cmd: "echo hi" });
	await waitRun(a.id, home);
	await sweepRuns(async () => Promise.reject(new Error("server restarting")), home).catch(() => {});
	const told: string[] = [];
	const tell = async (j: { name: string; outcome: string }) => told.push(`${j.name} ${j.outcome}`);
	await sweepRuns(tell, home);
	await sweepRuns(tell, home);
	assert.deepEqual(told, ["a DONE"]);
	const b = startRun({ home, cwd: home, name: "b", cmd: "sleep 30" });
	await until(() => store.read(b.id)?.outcome === "running");
	process.kill(store.read(b.id)!.pid!, "SIGKILL");
	await new Promise((r) => setTimeout(r, 200));
	await sweepRuns(tell, home);
	assert.deepEqual(told, ["a DONE", "b FAILED"]);
	const { child } = store.read(b.id)!;
	await until(() => { try { return !process.kill(child!, 0); } catch { return true; } }); // its program went with it
});

inHome("deterministic cancellation at running/pre-spawn boundary settles stopped without spawning child, and waitRun bounds hangs", async (home) => {
	const store = openStore(home);
	const marker = join(home, "should-not-run");
	const prevDelay = process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS;
	process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS = "400";
	try {
		const b = startRun({ home, cwd: home, name: "early-stop", cmd: `echo RAN > ${marker}; sleep 10` });
		await until(() => store.read(b.id)?.outcome === "running");
		// Deterministically inside the window after running+pid is persisted and before child is spawned.
		assert.equal(store.read(b.id)?.child, undefined);
		stopRun(b.id, home);
		const settled = await waitRun(b.id, home, { timeoutMs: 3000 });
		assert.equal(settled.outcome, "stopped");
		assert.equal(settled.child, undefined);
		assert.ok(settled.end);
		await new Promise((r) => setTimeout(r, 150));
		assert.equal(existsSync(marker), false);
	} finally {
		if (prevDelay === undefined) delete process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS;
		else process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS = prevDelay;
	}

	// waitRun honors timeoutMs on an active job and fails closed if a runner dies without settling (e.g. SIGKILL).
	const c = startRun({ home, cwd: home, name: "bounded-wait", cmd: "sleep 30" });
	await until(() => store.read(c.id)?.outcome === "running");
	await assert.rejects(() => waitRun(c.id, home, { timeoutMs: 200 }), /waitRun timed out/);
	process.kill(store.read(c.id)!.pid!, "SIGKILL");
	await assert.rejects(() => waitRun(c.id, home, { timeoutMs: 3000 }), /died without settling/);
	await sweepRuns(async () => {}, home); // reaps child + settles FAILED
});

inHome("sweepRuns retries after acknowledgement loss and stops once told is persisted", async (home) => {
	const store = openStore(home);
	const j = startRun({ home, cwd: home, name: "ack-loss", cmd: `sleep 30` });
	await until(() => store.read(j.id)?.outcome === "running");
	stopRun(j.id, home);
	const settled = await waitRun(j.id, home, { timeoutMs: 3000 });
	assert.equal(settled.outcome, "stopped");

	// First attempt delivers to receiver but loses the acknowledgement (throws before sweepRuns persists told).
	const attempts: string[] = [];
	await assert.rejects(
		() =>
			sweepRuns(async (rec) => {
				attempts.push(`attempt1:${rec.id}:${rec.outcome}`);
				throw new Error("ack lost after delivery");
			}, home),
		/ack lost/,
	);
	assert.equal(store.read(j.id)?.told, undefined);

	// Retry delivers and persists told === end; third sweep is a no-op.
	await sweepRuns(async (rec) => {
		attempts.push(`attempt2:${rec.id}:${rec.outcome}`);
	}, home);
	assert.equal(store.read(j.id)?.told, settled.end);
	await sweepRuns(async (rec) => {
		attempts.push(`attempt3:${rec.id}:${rec.outcome}`);
	}, home);
	assert.deepEqual(attempts, [`attempt1:${j.id}:stopped`, `attempt2:${j.id}:stopped`]);
});

inHome("sweepRuns self-heals stale SQLite runs rows when jobs/<id>.json already recorded told", async (home) => {
	const store = openStore(home);
	const now = Date.now();
	const rec = { id: "run-self-heal-1", runner: "structured", kind: "shell", name: "healed", from: "1", outcome: "DONE", set: now - 5000, start: now - 4000, end: now - 1000, closed: now - 1000, events: [] };
	// Simulate transient putJobRun miss: SQLite row stays without told while authoritative JSON file has told === end.
	store.write(rec);
	writeFileSync(join(home, "jobs", `${rec.id}.json`), JSON.stringify({ ...rec, told: rec.end, deliveryAttempts: 1 }));
	assert.ok(unsettledRuns(home).includes(rec.id));

	let delivered = 0;
	await sweepRuns(async () => {
		delivered++;
	}, home);
	assert.equal(delivered, 0);
	assert.equal(unsettledRuns(home).includes(rec.id), false);
});

inHome("a busy CPU slot leaves quick work free, skips blocked work and releases on failure", async home => {
	const run = (cmd: string, from: string, heavy = true, dependsOn?: string[]) => startRun({ home, cwd: home, cmd, from, heavy, dependsOn });
	const first = run("echo start >> order; for i in 1 2 3 4 5 6 7 8 9 10; do test -f release && break; sleep .3; done; echo end >> order; exit 1", "1");
	await until(() => existsSync(join(home, "order")));
	const blocked = run("echo blocked >> order", "2", true, ["unavailable"]);
	const second = run("echo next >> order", "3");
	assert.equal(second.outcome, "waiting");
	assert.match(waitingReason(second, home)!, /CPU/);
	assert.match(waitingReason(blocked, home)!, /unavailable/);
	stopRun(blocked.id, home);
	const quick = run("echo quick >> order; touch release", "4", false);
	const results = await Promise.all([first, second, quick].map(j => waitRun(j.id, home, {timeoutMs: 6000})));
	assert.deepEqual(results.map(j => j.outcome), ["FAILED", "DONE", "DONE"]);
	assert.equal(readFileSync(join(home, "order"), "utf8"), "start\nquick\nend\nnext\n");
});

inHome("concurrent CLI submissions inherit the thread and reuse a single attempt even after completion", async home => {
	const { execFile } = await import("node:child_process");
	const { promisify } = await import("node:util");
	const cmd = "echo once >> count";
	const submit = async () => (await promisify(execFile)(process.execPath, [join(import.meta.dirname, "runner.ts"), "run", cmd, "--cwd", home, "--home", home, "--key", "build-v1", "--heavy"], {env: {...process.env, REXCEL_THREAD: "42"}})).stdout.trim().split(/\s/)[0];
	const [a,b] = await Promise.all([submit(), submit()]);
	assert.equal(a,b);
	assert.equal((await waitRun(a, home, {timeoutMs: 5000})).from, "42");
	assert.equal(await submit(), a);
	assert.equal(readFileSync(join(home, "count"), "utf8"), "once\n");
	const opts = {home, cwd:home, cmd, heavy:true, requestKey:"build-v1"};
	assert.throws(() => startRun({...opts, from:"42", cmd:"echo changed"}), /different work/);
	const other = startRun({...opts, from:"43"});
	assert.notEqual(other.id,a);
	await waitRun(other.id, home, {timeoutMs: 5000});
});

inHome("one unreachable owner does not delay another owner's result", async home => {
	const a = startRun({home, cwd:home, cmd:"echo a"});
	await waitRun(a.id,home);
	const b = startRun({home, cwd:home, cmd:"echo b"});
	await waitRun(b.id,home);
	const seen: string[] = [];
	await assert.rejects(sweepRuns(async j => { seen.push(j.id); if (j.id === a.id) throw Error("offline"); },home), /offline/);
	await sweepRuns(async j => {seen.push(j.id)},home);
	assert.deepEqual(seen,[a.id,b.id,a.id]);
});

inHome("wrapped heavy encodes share one CPU slot automatically and receive advisory LOG_JOB_THREADS", async (home) => {
	const binDir = join(home, "bin");
	mkdirSync(binDir, { recursive: true });
	const fakeFfmpeg = join(binDir, "ffmpeg");
	writeFileSync(
		fakeFfmpeg,
		`#!/bin/sh
echo "start:$1:$LOG_JOB_THREADS" >> "${join(home, "enc.log")}"
if [ "$1" = "first" ]; then
  i=0; until test -f "${join(home, "release")}"; do i=$((i+1)); test "$i" -le 100 || exit 1; sleep 0.05; done
fi
echo "end:$1" >> "${join(home, "enc.log")}"
`,
	);
	chmodSync(fakeFfmpeg, 0o755);

	const prevPath = process.env.PATH;
	process.env.PATH = `${binDir}:${prevPath ?? ""}`;
	try {
		// Neither job sets heavy:true explicitly — both are wrapped commands auto-detected as heavy.
		const e1 = startRun({ home, cwd: home, from: "1", cmd: `env FOO=1 nice -n 5 sh -c 'ffmpeg first -i in.mov out1.mp4'` });
		assert.equal(e1.heavy, true);
		await until(() => existsSync(join(home, "enc.log")));

		const e2 = startRun({ home, cwd: home, from: "2", cmd: `cd "${home}" && nice -n 5 ffmpeg second -i in.mov out2.mp4` });
		assert.equal(e2.heavy, true);
		assert.equal(e2.outcome, "waiting");
		assert.match(waitingReason(e2, home)!, /CPU/);

		// Light shell job runs immediately even while the heavy slot is busy.
		const light = startRun({ home, cwd: home, from: "3", cmd: `echo quick >> "${join(home, "enc.log")}"; touch "${join(home, "release")}"` });
		const [r1, r2, rl] = await Promise.all([e1, e2, light].map((j) => waitRun(j.id, home, { timeoutMs: 8000 })));
		assert.deepEqual([r1.outcome, r2.outcome, rl.outcome], ["DONE", "DONE", "DONE"]);
		const lines = readFileSync(join(home, "enc.log"), "utf8").trim().split("\n");
		assert.match(lines[0], /^start:first:\d+$/);
		assert.equal(lines[1], "quick");
		assert.equal(lines[2], "end:first");
		assert.match(lines[3], /^start:second:\d+$/);
		assert.equal(lines[4], "end:second");
		assert.ok((r2.queueMs ?? 0) > 0, `expected second heavy job to accrue queueMs, got ${r2.queueMs}`);
	} finally {
		process.env.PATH = prevPath;
	}
});

inHome("pressure from memory, disk and model quotas holds affected jobs until cleared without blocking unrelated work", async (home) => {
	const binDir = join(home, "bin");
	mkdirSync(binDir, { recursive: true });
	const fakeClaude = join(binDir, "claude");
	writeFileSync(
		fakeClaude,
		`#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"syn-1","model":"claude-sonnet-5-6"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"DONE: synthetic agent ok","num_turns":1,"total_cost_usd":0,"session_id":"syn-1"}'
`,
	);
	chmodSync(fakeClaude, 0o755);

	const prevPath = process.env.PATH;
	const prevMem = process.env.LOG_MIN_FREE_MEM_MIB;
	const prevDisk = process.env.LOG_MIN_FREE_DISK_MIB;
	process.env.PATH = `${binDir}:${prevPath ?? ""}`;
	try {
		// 1. Memory pressure holds heavy shell job, light shell job runs freely
		process.env.LOG_MIN_FREE_MEM_MIB = "99999999";
		const memJob = startRun({ home, cwd: home, from: "1", heavy: true, cmd: "echo mem-ok" });
		assert.equal(memJob.outcome, "waiting");
		assert.match(waitingReason(memJob, home)!, /memory/i);
		const light1 = startRun({ home, cwd: home, from: "1", cmd: "echo light-1" });
		assert.equal((await waitRun(light1.id, home, { timeoutMs: 4000 })).outcome, "DONE");
		delete process.env.LOG_MIN_FREE_MEM_MIB;
		kickDependents(home);
		const rMem = await waitRun(memJob.id, home, { timeoutMs: 5000 });
		assert.equal(rMem.outcome, "DONE");
		assert.ok((rMem.queueMs ?? 0) > 0);

		// 2. Disk pressure holds heavy/checkpointed job, light shell job runs freely
		process.env.LOG_MIN_FREE_DISK_MIB = "999999999";
		const diskJob = startRun({ home, cwd: home, from: "2", heavy: true, cmd: "echo disk-ok" });
		assert.equal(diskJob.outcome, "waiting");
		assert.match(waitingReason(diskJob, home)!, /disk/i);
		const light2 = startRun({ home, cwd: home, from: "2", cmd: "echo light-2" });
		assert.equal((await waitRun(light2.id, home, { timeoutMs: 4000 })).outcome, "DONE");
		delete process.env.LOG_MIN_FREE_DISK_MIB;
		kickDependents(home);
		assert.equal((await waitRun(diskJob.id, home, { timeoutMs: 5000 })).outcome, "DONE");

		// 3. Model quota pressure holds Claude agent job while shell jobs run freely, then releases on clear
		const now = Date.now();
		append("quota", { kind: "exhausted", provider: "anthropic", reason: "5h cap", resetsAt: now + 60_000, at: now }, home, now);
		const agentJob = startRun({
			home,
			cwd: home,
			from: "3",
			kind: "agent",
			prompt: "say ok",
			model: "claude-sonnet-5-6",
			account: "personal",
			uncontained: true,
		});
		assert.equal(agentJob.outcome, "waiting");
		assert.match(waitingReason(agentJob, home)!, /anthropic model quota/i);
		const shellDuringQuota = startRun({ home, cwd: home, from: "3", cmd: "echo shell-free" });
		assert.equal((await waitRun(shellDuringQuota.id, home, { timeoutMs: 4000 })).outcome, "DONE");

		append("quota", { kind: "cleared", provider: "anthropic", at: now + 10 }, home, now + 10);
		kickDependents(home);
		const rAgent = await waitRun(agentJob.id, home, { timeoutMs: 5000 });
		assert.equal(rAgent.outcome, "DONE");
		assert.match(rAgent.result ?? "", /synthetic agent ok/);
	} finally {
		process.env.PATH = prevPath;
		if (prevMem === undefined) delete process.env.LOG_MIN_FREE_MEM_MIB;
		else process.env.LOG_MIN_FREE_MEM_MIB = prevMem;
		if (prevDisk === undefined) delete process.env.LOG_MIN_FREE_DISK_MIB;
		else process.env.LOG_MIN_FREE_DISK_MIB = prevDisk;
	}
});

inHome("reuse validated checkpoints, bypass busy CPU slots, and invalidate on corruption or input drift", async (home) => {
	const inputFile = join(home, "input.dat");
	const ckFile = join(home, "stage1.bin");
	const execCount = join(home, "exec-count.log");
	writeFileSync(inputFile, "input-v1\n");

	// Stage 1 produces and validates the checkpoint
	const s1 = startRun({
		home,
		cwd: home,
		from: "10",
		heavy: true,
		checkpoint: { path: ckFile, inputs: [inputFile] },
		cmd: `sleep 0.15; echo run >> "${execCount}"; cat "${inputFile}" > "${ckFile}"; echo "DONE: built"`,
	});
	const r1 = await waitRun(s1.id, home, { timeoutMs: 5000 });
	assert.equal(r1.outcome, "DONE");
	assert.equal(r1.checkpoint?.valid, true);
	assert.ok(r1.checkpoint?.sha256);
	assert.ok(r1.checkpoint?.inputsHash);

	// Hold the CPU slot with an unrelated heavy job; Stage 2 still reuses the validated checkpoint immediately without running!
	const blocker = startRun({
		home,
		cwd: home,
		from: "11",
		heavy: true,
		cmd: `touch "${join(home, "blocker-on")}"; sleep 30`,
	});
	await until(() => existsSync(join(home, "blocker-on")));

	const s2 = startRun({
		home,
		cwd: home,
		from: "10",
		heavy: true,
		checkpoint: { path: ckFile, inputs: [inputFile] },
		cmd: `echo SHOULD_NOT_RUN >> "${execCount}"; exit 1`,
	});
	assert.equal(s2.outcome, "DONE");
	assert.equal(s2.reusedFrom, r1.id);
	assert.equal(s2.queueMs, 0);
	assert.ok((s2.savedMs ?? 0) >= 100);
	// Downstream --after job runs immediately off the reused checkpoint
	const down = startRun({ home, cwd: home, from: "10", dependsOn: [s2.id], cmd: `echo down-ok` });
	assert.equal((await waitRun(down.id, home, { timeoutMs: 4000 })).outcome, "DONE");
	stopRun(blocker.id, home);
	await waitRun(blocker.id, home, { timeoutMs: 4000 });
	assert.deepEqual(readFileSync(execCount, "utf8").trim().split("\n"), ["run"]);

	// Corrupt checkpoint on disk -> must detect invalid digest and re-run
	writeFileSync(ckFile, "CORRUPTED\n");
	const s3 = startRun({
		home,
		cwd: home,
		from: "10",
		checkpoint: { path: ckFile, inputs: [inputFile] },
		cmd: `echo run-corrupt >> "${execCount}"; cat "${inputFile}" > "${ckFile}"; echo "DONE: rebuilt"`,
	});
	const r3 = await waitRun(s3.id, home, { timeoutMs: 5000 });
	assert.equal(r3.outcome, "DONE");
	assert.equal(r3.reusedFrom, undefined);
	assert.ok(r3.events.some((e) => e.kind === "checkpoint-invalid"));

	// Change input -> must detect input drift and re-run
	writeFileSync(inputFile, "input-v2\n");
	const s4 = startRun({
		home,
		cwd: home,
		from: "10",
		checkpoint: { path: ckFile, inputs: [inputFile] },
		cmd: `echo run-drift >> "${execCount}"; cat "${inputFile}" > "${ckFile}"; echo "DONE: refreshed"`,
	});
	const r4 = await waitRun(s4.id, home, { timeoutMs: 5000 });
	assert.equal(r4.outcome, "DONE");
	assert.equal(r4.reusedFrom, undefined);
	assert.equal(readFileSync(ckFile, "utf8"), "input-v2\n");
	assert.deepEqual(readFileSync(execCount, "utf8").trim().split("\n"), ["run", "run-corrupt", "run-drift"]);
});

inHome("stop stale work deterministically before it publishes when superseded at the publish boundary", async (home) => {
	const stage1 = join(home, "b1.stage");
	const stage2 = join(home, "b2.stage");
	const target = join(home, "published.txt");
	const prevPubDelay = process.env.LOG_RUN_BEFORE_PUBLISH_SLEEP_MS;
	process.env.LOG_RUN_BEFORE_PUBLISH_SLEEP_MS = "350";
	try {
		const b1 = startRun({
			home,
			cwd: home,
			from: "thread-B",
			lane: "goal-B",
			publish: { from: stage1, to: target },
			cmd: `printf "STALE_V1\\n" > "${stage1}"; echo "DONE: v1 staged"`,
		});
		// Wait until b1 has finished writing its staging file and is paused right before claimPublish
		await until(() => existsSync(stage1));
		// Supersede b1 with b2 in the same lane BEFORE b1 publishes
		process.env.LOG_RUN_BEFORE_PUBLISH_SLEEP_MS = "0";
		const b2 = startRun({
			home,
			cwd: home,
			from: "thread-B",
			lane: "goal-B",
			publish: { from: stage2, to: target },
			cmd: `printf "FRESH_V2\\n" > "${stage2}"; echo "DONE: v2 published"`,
		});
		const [rb1, rb2] = await Promise.all([waitRun(b1.id, home, { timeoutMs: 5000 }), waitRun(b2.id, home, { timeoutMs: 5000 })]);
		assert.equal(rb1.outcome, "replaced");
		assert.equal(rb1.publish?.blocked, true);
		assert.equal(rb1.publish?.publishedAt, undefined);
		assert.ok(rb1.events.some((e) => e.kind === "stale-blocked"));
		assert.equal(existsSync(stage1), false);
		assert.equal(rb2.outcome, "DONE");
		assert.ok(rb2.publish?.publishedAt);
		assert.equal(readFileSync(target, "utf8"), "FRESH_V2\n");
	} finally {
		if (prevPubDelay === undefined) delete process.env.LOG_RUN_BEFORE_PUBLISH_SLEEP_MS;
		else process.env.LOG_RUN_BEFORE_PUBLISH_SLEEP_MS = prevPubDelay;
	}
});

inHome("replay concurrent A and B, change only B, ask for A, cancel B, restart: A finishes once in its own thread with metrics", async (home) => {
	const store = openStore(home);
	const aIn = join(home, "a-input.txt");
	const aStage = join(home, "a.stage");
	const aOut = join(home, "a-final.txt");
	const aRuns = join(home, "a-runs.log");
	const b1Stage = join(home, "b1.stage");
	const b2Stage = join(home, "b2.stage");
	const bOut = join(home, "b-final.txt");
	writeFileSync(aIn, "source-A\n");

	// 1. Start concurrent A (thread-A) and B v1 (thread-B)
	const a = startRun({
		home,
		cwd: home,
		name: "goal-A",
		from: "thread-A",
		lane: "goal-A",
		requestKey: "goal-A-v1",
		publish: { from: aStage, to: aOut },
		checkpoint: { path: aOut, inputs: [aIn] },
		cmd: `echo start >> "${aRuns}"; i=0; until test -f "${join(home, "let-a-finish")}"; do i=$((i+1)); test "$i" -le 120 || exit 1; sleep 0.05; done; printf "A_DELIVERABLE\\n" > "${aStage}"; echo "DONE: A ready"`,
	});
	const b1 = startRun({
		home,
		cwd: home,
		name: "goal-B-v1",
		from: "thread-B",
		lane: "goal-B",
		publish: { from: b1Stage, to: bOut },
		cmd: `touch "${join(home, "b1-running")}"; sleep 30; printf "B_V1\\n" > "${b1Stage}"`,
	});
	await until(() => store.read(a.id)?.outcome === "running" && existsSync(join(home, "b1-running")));

	// 2. "Change only B": supersede B v1 with B v2 in thread-B's lane; A stays untouched
	const b2 = startRun({
		home,
		cwd: home,
		name: "goal-B-v2",
		from: "thread-B",
		lane: "goal-B",
		publish: { from: b2Stage, to: bOut },
		cmd: `touch "${join(home, "b2-running")}"; sleep 30; printf "B_V2\\n" > "${b2Stage}"`,
	});
	const rb1 = await waitRun(b1.id, home, { timeoutMs: 5000 });
	assert.equal(rb1.outcome, "replaced");
	assert.equal(rb1.replacedBy?.job, b2.id);
	assert.equal(rb1.publish?.blocked, true);
	await until(() => existsSync(join(home, "b2-running")));

	// 3. "Ask for A": observational status read does not disturb A or B v2
	const snapA = readRun(a.id, home);
	assert.equal(snapA?.status, "running");
	assert.equal(snapA?.thread, "thread-A");
	assert.equal(waitingReason(store.read(a.id)!, home), undefined);

	// 4. "Cancel B": stop only B v2; A finishes cleanly
	stopRun(b2.id, home);
	const rb2 = await waitRun(b2.id, home, { timeoutMs: 5000 });
	assert.equal(rb2.outcome, "stopped");
	assert.equal(rb2.publish?.blocked, true);
	assert.equal(existsSync(bOut), false);

	// Let A finish and publish once
	writeFileSync(join(home, "let-a-finish"), "go\n");
	const ra = await waitRun(a.id, home, { timeoutMs: 6000 });
	assert.equal(ra.outcome, "DONE");
	assert.equal(ra.from, "thread-A");
	assert.equal(ra.checkpoint?.valid, true);
	assert.equal(readFileSync(aOut, "utf8"), "A_DELIVERABLE\n");
	assert.equal(existsSync(bOut), false);

	// 5. "Restart": first sweep loses acknowledgement mid-restart; replaying A's key deduplicates; checkpoint follow-up reuses without re-running
	await assert.rejects(
		() =>
			sweepRuns(async () => {
				throw new Error("server restarting");
			}, home),
		/server restarting/,
	);

	// Replaying A's submission with the same key in thread-A returns A without re-executing
	const aReplay = startRun({
		home,
		cwd: home,
		name: "goal-A",
		from: "thread-A",
		lane: "goal-A",
		requestKey: "goal-A-v1",
		publish: { from: aStage, to: aOut },
		checkpoint: { path: aOut, inputs: [aIn] },
		cmd: `echo start >> "${aRuns}"; i=0; until test -f "${join(home, "let-a-finish")}"; do i=$((i+1)); test "$i" -le 120 || exit 1; sleep 0.05; done; printf "A_DELIVERABLE\\n" > "${aStage}"; echo "DONE: A ready"`,
	});
	assert.equal(aReplay.id, a.id);

	// A follow-up request with a new key referencing A's validated checkpoint reuses it with 0 re-execution
	const aReuse = startRun({
		home,
		cwd: home,
		name: "goal-A-recheck",
		from: "thread-A",
		checkpoint: { path: aOut, inputs: [aIn] },
		cmd: `echo SHOULD_NOT_RERUN >> "${aRuns}"; exit 1`,
	});
	assert.equal(aReuse.outcome, "DONE");
	assert.equal(aReuse.reusedFrom, a.id);

	// Restarted server runs sweep twice; A is delivered exactly once to thread-A, B only as replaced/stopped to thread-B
	const deliveredByThread: Record<string, string[]> = {};
	const tell = async (j: { from?: string; name: string; outcome: string }) => {
		const t = j.from ?? "none";
		(deliveredByThread[t] ??= []).push(`${j.name}:${j.outcome}`);
	};
	await sweepRuns(tell, home);
	await sweepRuns(tell, home);

	assert.deepEqual(readFileSync(aRuns, "utf8").trim().split("\n"), ["start"]);
	assert.deepEqual(deliveredByThread["thread-A"], ["goal-A:DONE", "goal-A-recheck:DONE"]);
	assert.deepEqual(deliveredByThread["thread-B"]?.sort(), ["goal-B-v1:replaced", "goal-B-v2:stopped"]);

	// 6. Queue time, wasted work, checkpoint savings, and recovery metrics
	const metrics = schedulerMetrics(home);
	assert.equal(metrics.counts.done, 2);
	assert.equal(metrics.counts.reused, 1);
	assert.equal(metrics.counts.replaced, 1);
	assert.equal(metrics.counts.stopped, 1);
	assert.ok(metrics.queueMs.total >= 0);
	assert.ok(metrics.wastedMs.total > 0);
	assert.ok(metrics.wastedMs.replaced > 0);
	assert.ok(metrics.wastedMs.stopped > 0);
	assert.ok(metrics.savedMs > 0);
	assert.ok(metrics.recovery.recoveredRuns >= 3);
	assert.ok(metrics.recovery.staleBlockedPublishes >= 1);
	assert.ok(metrics.recovery.deliveryRetries >= 3);
});

test("launchCommand and shell runs propagate LOG_HOME and REXCEL_HOME into worker windows", async () => {
	const home = mkdtempSync(join(tmpdir(), "log-runner-home-"));
	const cmd = launchCommand("run-test-1", home, { LOG_INSTANCE: "/tmp/custom-instance" });
	assert.equal(cmd[0], "env");
	assert.ok(cmd.includes(`LOG_HOME=${home}`));
	assert.ok(cmd.includes(`REXCEL_HOME=${home}`));
	assert.ok(cmd.includes("LOG_INSTANCE=/tmp/custom-instance"));
	assert.deepEqual(cmd.slice(-4), ["exec", "run-test-1", "--home", home]);

	const prevLaunch = process.env.LOG_RUN_LAUNCH;
	const prevHome = process.env.LOG_HOME;
	const prevRexcel = process.env.REXCEL_HOME;
	process.env.LOG_RUN_LAUNCH = "direct";
	delete process.env.LOG_HOME;
	delete process.env.REXCEL_HOME;
	try {
		const out = join(home, "env.txt");
		const job = startRun({
			home,
			cwd: home,
			name: "check-log-home",
			cmd: `printf "%s\\n%s\\n" "$LOG_HOME" "$REXCEL_HOME" > "${out}"`,
		});
		const done = await waitRun(job.id, home, { timeoutMs: 10_000 });
		assert.equal(done.outcome, "DONE");
		assert.deepEqual(readFileSync(out, "utf8").trim().split("\n"), [home, home]);
	} finally {
		if (prevLaunch === undefined) delete process.env.LOG_RUN_LAUNCH;
		else process.env.LOG_RUN_LAUNCH = prevLaunch;
		if (prevHome === undefined) delete process.env.LOG_HOME;
		else process.env.LOG_HOME = prevHome;
		if (prevRexcel === undefined) delete process.env.REXCEL_HOME;
		else process.env.REXCEL_HOME = prevRexcel;
		await endRunners(home);
		rmSync(home, { recursive: true, force: true });
	}
});

test("formatOsc7501 encodes valid Program Status Protocol sequences and strips control characters", () => {
	const seq = formatOsc7501({
		state: "working",
		progress: 42.6,
		title: "vet-code\n\tjob",
		msg: "turn 3\u0007 · bash\r\nchecking files",
	});
	assert.ok(seq.startsWith("\x1b]7501;"));
	assert.ok(seq.endsWith("\x1b\\"));
	const body = seq.slice("\x1b]7501;".length, -2);
	const pairs = Object.fromEntries(body.split(":").map((p) => p.split("=")));
	assert.equal(pairs.state, "working");
	assert.equal(pairs.progress, "43");
	assert.equal(pairs.app, "rexcel");
	assert.equal(Buffer.from(pairs.title, "base64").toString("utf8"), "vet-code job");
	assert.equal(Buffer.from(pairs.msg, "base64").toString("utf8"), "turn 3 · bash checking files");

	const blocked = formatOsc7501({ state: "blocked", kind: "question", title: "deploy", msg: "Proceed?" });
	assert.match(blocked, /state=blocked:kind=question:app=rexcel:/);

	assert.equal(formatOsc7501({ state: "clear" }), "\x1b]7501;state=clear\x1b\\");
});

const pidAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

inHome("uncontained worker reaps its entire child process group on stop and on normal exit", async (home) => {
	const prevGrace = process.env.LOG_REAP_GRACE_MS;
	process.env.LOG_REAP_GRACE_MS = "150";
	try {
		// 1. Stop with multi-level subtree where a child traps SIGTERM -> SIGKILL escalation reaps whole PGID.
		const parentPidFile = join(home, "stop-parent.pid");
		const childPidFile = join(home, "stop-child.pid");
		const grandPidFile = join(home, "stop-grand.pid");
		const stopJob = startRun({
			home,
			cwd: home,
			name: "subtree-stop",
			cmd: `echo $$ > "${parentPidFile}"; sh -c 'trap "" TERM; echo $$ > "${childPidFile}"; sleep 60 & echo $! > "${grandPidFile}"; wait'`,
		});
		await until(() => existsSync(parentPidFile) && existsSync(childPidFile) && existsSync(grandPidFile));
		const stopPids = [parentPidFile, childPidFile, grandPidFile].map((f) => Number(readFileSync(f, "utf8").trim()));
		assert.ok(stopPids.every((p) => p > 1 && pidAlive(p)), `expected subtree alive: ${stopPids.join(",")}`);

		stopRun(stopJob.id, home);
		const stopped = await waitRun(stopJob.id, home, { timeoutMs: 5_000 });
		assert.equal(stopped.outcome, "stopped");
		assert.equal(stopped.pgid, stopped.child);
		assert.ok(stopped.events.some((e) => e.kind === "reaped"));
		assert.equal(pgidAlive(stopped.pgid), false);
		for (const p of stopPids) assert.equal(pidAlive(p), false, `pid ${p} should be reaped on stop`);

		// 2. Normal exit that spawns a detached-stdio background grandchild -> reaped before DONE settles.
		const bgRedirectPidFile = join(home, "exit-redirect.pid");
		const exitRedirect = startRun({
			home,
			cwd: home,
			name: "subtree-exit-redirect",
			cmd: `sleep 60 </dev/null >/dev/null 2>&1 & echo $! > "${bgRedirectPidFile}"; echo "DONE: parent done"`,
		});
		const rRedirect = await waitRun(exitRedirect.id, home, { timeoutMs: 5_000 });
		assert.equal(rRedirect.outcome, "DONE");
		assert.ok(rRedirect.events.some((e) => e.kind === "reaped"));
		const bgRedirectPid = Number(readFileSync(bgRedirectPidFile, "utf8").trim());
		assert.ok(bgRedirectPid > 1);
		assert.equal(pidAlive(bgRedirectPid), false, `redirected background child ${bgRedirectPid} should not survive exit`);
		assert.equal(pgidAlive(rRedirect.pgid), false);

		// 3. Normal exit whose background child inherits stdout/stderr -> reaped promptly without hanging 60s.
		const bgInheritPidFile = join(home, "exit-inherit.pid");
		const exitInherit = startRun({
			home,
			cwd: home,
			name: "subtree-exit-inherit",
			cmd: `sleep 60 & echo $! > "${bgInheritPidFile}"; echo "DONE: fast parent"`,
		});
		const rInherit = await waitRun(exitInherit.id, home, { timeoutMs: 5_000 });
		assert.equal(rInherit.outcome, "DONE");
		const bgInheritPid = Number(readFileSync(bgInheritPidFile, "utf8").trim());
		assert.ok(bgInheritPid > 1);
		assert.equal(pidAlive(bgInheritPid), false, `inherited-stdio background child ${bgInheritPid} should be reaped`);
		assert.equal(pgidAlive(rInherit.pgid), false);
	} finally {
		if (prevGrace === undefined) delete process.env.LOG_REAP_GRACE_MS;
		else process.env.LOG_REAP_GRACE_MS = prevGrace;
	}
});

inHome("stopping a worker and scanning for orphans isolates unrelated jobs and processes without killing", async (home) => {
	const { spawn } = await import("node:child_process");
	const workersRoot = mkdtempSync(join(tmpdir(), "workers-root-"));
	const outsideDir = mkdtempSync(join(tmpdir(), "outside-root-"));
	const activeDir = join(workersRoot, "proj-active");
	const stoppedDir = join(workersRoot, "proj-stopped");
	const orphanDir = join(workersRoot, "proj-orphan");
	for (const d of [activeDir, stoppedDir, orphanDir]) mkdirSync(d, { recursive: true });

	const cleanupPids: number[] = [];
	try {
		// 1. Unrelated active rexcel job running under workersRoot/proj-active
		const activePidFile = join(activeDir, "active.pid");
		const activeJob = startRun({
			home,
			cwd: activeDir,
			name: "unrelated-active",
			cmd: `echo $$ > "${activePidFile}"; sleep 30`,
		});
		await until(() => existsSync(activePidFile));
		const activeChildPid = Number(readFileSync(activePidFile, "utf8").trim());

		// 2. Unrelated external process running outside workersRoot
		const outsideProc = spawn("sleep", ["30"], { cwd: outsideDir, detached: true, stdio: "ignore" });
		outsideProc.unref();
		assert.ok(outsideProc.pid);
		cleanupPids.push(outsideProc.pid);

		// 3. Target job under workersRoot/proj-stopped that spawns a child and gets stopped
		const targetChildFile = join(stoppedDir, "target-child.pid");
		const targetJob = startRun({
			home,
			cwd: stoppedDir,
			name: "target-stop",
			cmd: `sleep 60 & echo $! > "${targetChildFile}"; wait`,
		});
		await until(() => existsSync(targetChildFile));
		const targetChildPid = Number(readFileSync(targetChildFile, "utf8").trim());

		stopRun(targetJob.id, home);
		const stoppedTarget = await waitRun(targetJob.id, home, { timeoutMs: 5_000 });
		assert.equal(stoppedTarget.outcome, "stopped");
		assert.equal(pidAlive(targetChildPid), false);

		// Unrelated active job and unrelated external process remain completely untouched.
		assert.equal(pidAlive(activeChildPid), true);
		assert.equal(pidAlive(outsideProc.pid), true);

		// Read-only orphan scan flags neither the active rexcel job nor the unrelated outside process.
		const cleanScan = detectWorkerOrphans(home, { workersRoot, minAgeMs: 0, skipCache: true });
		assert.equal(cleanScan.count, 0, `expected no false positives, got ${JSON.stringify(cleanScan)}`);

		// 4. Spawn a genuine PPID-1 orphan under workersRoot/proj-orphan via double-fork wrapper.
		const orphanPidFile = join(orphanDir, "orphan.pid");
		const launcher = spawn("sh", ["-c", `sleep 60 </dev/null >/dev/null 2>&1 & echo $! > "${orphanPidFile}"`], {
			cwd: orphanDir,
			stdio: "ignore",
		});
		await new Promise<void>((r) => launcher.on("exit", () => r()));
		await until(() => existsSync(orphanPidFile));
		const orphanPid = Number(readFileSync(orphanPidFile, "utf8").trim());
		cleanupPids.push(orphanPid);
		await until(() => pidAlive(orphanPid));

		// Check if the host reparented it to PPID 1 (true on macOS and standard Linux; skip live PPID-1 check only if a subreaper adopted it).
		const { execFileSync } = await import("node:child_process");
		const ppid = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(orphanPid)], { encoding: "utf8" }).trim());
		if (ppid === 1) {
			const scan = detectWorkerOrphans(home, { workersRoot, minAgeMs: 0, skipCache: true });
			assert.equal(scan.count, 1, `expected only the synthetic orphan, got ${JSON.stringify(scan)}`);
			assert.equal(scan.orphans[0].pid, orphanPid);
			assert.equal(scan.orphans[0].ppid, 1);
			assert.equal(scan.orphans[0].subdir, "proj-orphan");
			assert.equal(scan.orphans[0].command, "sleep");
			// Strictly read-only: orphan AND unrelated processes are still alive after detection.
			assert.equal(pidAlive(orphanPid), true);
			assert.equal(pidAlive(activeChildPid), true);
			assert.equal(pidAlive(outsideProc.pid), true);
		}

		// Cleanly stop the unrelated active job at test end.
		stopRun(activeJob.id, home);
		await waitRun(activeJob.id, home, { timeoutMs: 5_000 });
	} finally {
		for (const p of cleanupPids) {
			try { process.kill(-p, "SIGKILL"); } catch {}
			try { process.kill(p, "SIGKILL"); } catch {}
		}
		rmSync(workersRoot, { recursive: true, force: true });
		rmSync(outsideDir, { recursive: true, force: true });
	}
});

inHome("mid-flight replyRun steers a running agent job in place via --resume without failing dependents or touching sibling jobs", async (home) => {
	const binDir = join(home, "bin");
	mkdirSync(binDir, { recursive: true });
	const fakeClaude = join(binDir, "claude");
	const attempt1Marker = join(home, "attempt1-started");
	const attempt1ChildPid = join(home, "attempt1-child.pid");
	const resumedPromptFile = join(home, "resumed-prompt.txt");
	const resumedSessionFile = join(home, "resumed-session.txt");

	writeFileSync(
		fakeClaude,
		`#!/bin/sh
resume=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--resume" ]; then resume="$2"; shift 2; else shift; fi
done
prompt="$(cat)"
if [ -z "$resume" ]; then
  echo '{"type":"system","subtype":"init","session_id":"sess-steer-1","model":"claude-sonnet-5-6"}'
  sleep 60 </dev/null >/dev/null 2>&1 &
  echo $! > "${attempt1ChildPid}"
  touch "${attempt1Marker}"
  sleep 30
  echo '{"type":"result","subtype":"success","is_error":false,"result":"DONE: unsteered","num_turns":1,"total_cost_usd":0,"session_id":"sess-steer-1"}'
else
  printf "%s" "$resume" > "${resumedSessionFile}"
  printf "%s" "$prompt" > "${resumedPromptFile}"
  echo '{"type":"system","subtype":"init","session_id":"sess-steer-1","model":"claude-sonnet-5-6"}'
  echo '{"type":"result","subtype":"success","is_error":false,"result":"DONE: applied mid-flight steer","num_turns":2,"total_cost_usd":0,"session_id":"sess-steer-1"}'
fi
`,
	);
	chmodSync(fakeClaude, 0o755);

	const prevPath = process.env.PATH;
	process.env.PATH = `${binDir}:${prevPath ?? ""}`;
	try {
		const store = openStore(home);
		const target = startRun({
			home,
			cwd: home,
			name: "steerable-agent",
			kind: "agent",
			prompt: "initial plan v1",
			model: "claude-sonnet-5-6",
			account: "personal",
			uncontained: true,
		});
		const dep = startRun({
			home,
			cwd: home,
			name: "after-steer",
			cmd: `echo "DONE: downstream ok"`,
			dependsOn: [target.id],
		});
		const sibling = startRun({
			home,
			cwd: home,
			name: "unrelated-sibling",
			cmd: `sleep 0.4; echo "DONE: sibling ok"`,
		});

		await until(() => existsSync(attempt1Marker) && store.read(target.id)?.progress?.sessionId === "sess-steer-1");
		const oldBgPid = Number(readFileSync(attempt1ChildPid, "utf8").trim());
		assert.equal(pidAlive(oldBgPid), true);

		// Steer target mid-flight while it is still running.
		replyRun(target.id, "switch to plan v2", home, { attempt: 1 });

		const [rTarget, rDep, rSibling] = await Promise.all([
			waitRun(target.id, home, { timeoutMs: 8_000 }),
			waitRun(dep.id, home, { timeoutMs: 8_000 }),
			waitRun(sibling.id, home, { timeoutMs: 8_000 }),
		]);

		assert.equal(rTarget.outcome, "DONE");
		assert.match(rTarget.result ?? "", /applied mid-flight steer/);
		assert.equal(readFileSync(resumedSessionFile, "utf8"), "sess-steer-1");
		assert.equal(readFileSync(resumedPromptFile, "utf8").trim(), "switch to plan v2");
		assert.ok(rTarget.events.some((e) => e.kind === "steered"));
		assert.equal(rTarget.runs.some((r) => r.outcome === "steered"), true);
		assert.equal(pidAlive(oldBgPid), false, "interrupted attempt child subtree must be reaped on steer");
		assert.equal(rDep.outcome, "DONE");
		assert.equal(rSibling.outcome, "DONE");
	} finally {
		process.env.PATH = prevPath;
	}
});

inHome("pinned host check records host on start and fails closed on host mismatch for start, reply, and open", async (home) => {
	const binDir = join(home, "bin");
	mkdirSync(binDir, { recursive: true });
	const fakeClaude = join(binDir, "claude");
	const promptLog = join(home, "queued-steer-prompt.txt");
	writeFileSync(
		fakeClaude,
		`#!/bin/sh
cat > "${promptLog}"
echo '{"type":"system","subtype":"init","session_id":"sess-host-1","model":"claude-sonnet-5-6"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"DONE: host ok","num_turns":1,"total_cost_usd":0,"session_id":"sess-host-1"}'
`,
	);
	chmodSync(fakeClaude, 0o755);

	const prevPath = process.env.PATH;
	const prevHost = process.env.LOG_HOST_ID;
	process.env.PATH = `${binDir}:${prevPath ?? ""}`;
	process.env.LOG_HOST_ID = "host-alpha";
	try {
		assert.equal(currentHostId(), "host-alpha");

		// Explicit host mismatch at startRun fails closed immediately.
		assert.throws(
			() => startRun({ home, cwd: home, cmd: "echo no", host: "host-beta" }),
			/requested host host-beta, but current host is host-alpha/,
		);

		// Pre-start steer while waiting on upstream folds into initial prompt when admitted.
		const gate = startRun({ home, cwd: home, cmd: "sleep 0.25" });
		const queuedAgent = startRun({
			home,
			cwd: home,
			kind: "agent",
			prompt: "base task",
			model: "claude-sonnet-5-6",
			account: "personal",
			uncontained: true,
			dependsOn: [gate.id],
		});
		assert.equal(queuedAgent.host, "host-alpha");
		assert.equal(queuedAgent.outcome, "waiting");

		// Mismatched host cannot steer or open a pinned job.
		assert.throws(() => replyRun(queuedAgent.id, "wrong host steer", home, { host: "host-beta" }), /pinned to host host-alpha/);

		// Matching host queues pre-start steer cleanly.
		replyRun(queuedAgent.id, "include check B", home, { host: "host-alpha", attempt: 1 });
		const done = await waitRun(queuedAgent.id, home, { timeoutMs: 8_000 });
		assert.equal(done.outcome, "DONE");
		const sawPrompt = readFileSync(promptLog, "utf8");
		assert.match(sawPrompt, /base task/);
		assert.match(sawPrompt, /include check B/);

		// After completion, pinned host mismatch still fails closed for replyRun, openRun, and assertPinnedHost.
		assert.throws(() => assertPinnedHost(done, "host-beta"), /pinned to host host-alpha/);
		assert.throws(() => replyRun(done.id, "follow up", home, { host: "host-beta" }), /pinned to host host-alpha/);
		assert.throws(() => openRun(done.id, home, { host: "host-beta" }), /pinned to host host-alpha/);
	} finally {
		process.env.PATH = prevPath;
		if (prevHost === undefined) delete process.env.LOG_HOST_ID;
		else process.env.LOG_HOST_ID = prevHost;
	}
});

inHome("shell jobs resolve ~/.bun/bin tools even when launched with a stripped PATH", async (home) => {
	const fakeHome = join(home, "fake-home");
	const bunBin = join(fakeHome, ".bun", "bin");
	mkdirSync(bunBin, { recursive: true });
	const fakeTool = join(bunBin, "fake-worker-bun");
	writeFileSync(fakeTool, "#!/bin/sh\necho 'DONE: found-fake-bun'\n");
	chmodSync(fakeTool, 0o755);

	const prevPath = process.env.PATH;
	const prevHome = process.env.HOME;
	process.env.PATH = "/usr/bin:/bin";
	process.env.HOME = fakeHome;
	try {
		const job = startRun({ home, cwd: home, cmd: "fake-worker-bun" });
		const done = await waitRun(job.id, home, { timeoutMs: 8_000 });
		assert.equal(done.outcome, "DONE");
		assert.equal(done.result, "found-fake-bun");
	} finally {
		process.env.PATH = prevPath;
		if (prevHome === undefined) delete process.env.HOME;
		else process.env.HOME = prevHome;
	}
});

inHome("shell jobs export REXCEL_JOB and serialize # heavy: fkit calls on the single heavy slot", async (home) => {
	const fakeHome = join(home, "fake-home");
	const fkitRoot = join(fakeHome, "Code", "fkit");
	const fkitBin = join(fkitRoot, "bin");
	const fkitFns = join(fkitRoot, "functions");
	mkdirSync(fkitBin, { recursive: true });
	mkdirSync(fkitFns, { recursive: true });
	writeFileSync(join(fkitFns, "bs-render.sh"), "#!/usr/bin/env bash\n# desc: render\n# heavy: true\n");
	const fakeRender = join(fkitBin, "bs-render");
	writeFileSync(
		fakeRender,
		`#!/bin/sh
echo "start:$1:$REXCEL_THREAD:$REXCEL_JOB" >> "${join(home, "fkit.log")}"
if [ "$1" = "a" ]; then
  i=0; until test -f "${join(home, "go")}"; do i=$((i+1)); test "$i" -le 100 || exit 1; sleep 0.05; done
fi
echo "end:$1" >> "${join(home, "fkit.log")}"
`,
	);
	chmodSync(fakeRender, 0o755);

	const prevPath = process.env.PATH;
	const prevHome = process.env.HOME;
	const prevFkFns = process.env.FK_FUNCTIONS;
	process.env.PATH = "/usr/bin:/bin";
	process.env.HOME = fakeHome;
	delete process.env.FK_FUNCTIONS;
	try {
		const j1 = startRun({ home, cwd: home, from: "128950", cmd: "bs-render a" });
		assert.equal(j1.heavy, true);
		await until(() => existsSync(join(home, "fkit.log")));

		const j2 = startRun({ home, cwd: home, from: "128950", cmd: "bs-render b" });
		assert.equal(j2.heavy, true);
		assert.equal(j2.outcome, "waiting");
		assert.match(waitingReason(j2, home)!, /CPU/);

		writeFileSync(join(home, "go"), "1");
		const [r1, r2] = await Promise.all([waitRun(j1.id, home, { timeoutMs: 8_000 }), waitRun(j2.id, home, { timeoutMs: 8_000 })]);
		assert.deepEqual([r1.outcome, r2.outcome], ["DONE", "DONE"]);
		const lines = readFileSync(join(home, "fkit.log"), "utf8").trim().split("\n");
		assert.deepEqual(lines, [`start:a:128950:${j1.id}`, "end:a", `start:b:128950:${j2.id}`, "end:b"]);
	} finally {
		process.env.PATH = prevPath;
		if (prevHome === undefined) delete process.env.HOME;
		else process.env.HOME = prevHome;
		if (prevFkFns === undefined) delete process.env.FK_FUNCTIONS;
		else process.env.FK_FUNCTIONS = prevFkFns;
	}
});



// rexcel open of an AP job: the window's shell reads the job's Keychain token into CLAUDE_CODE_OAUTH_TOKEN itself, so
// the resumed conversation bills AP (not whoever ~/.claude is signed in as) and the secret never reaches argv.
test("claudeOpenCommand: personal resumes in its own config dir; AP reads its Keychain token inside sh -c", () => {
	const personal = claudeOpenCommand("personal", "sess-p");
	assert.deepEqual(personal.slice(-3), [PERSONAL_CLAUDE_DIR, "claude", "sess-p"]);
	assert.match(personal[2], /unset .*CLAUDE_CODE_OAUTH_TOKEN/);
	const ap = claudeOpenCommand("ap", "sess-a");
	assert.deepEqual(ap, ["sh", "-c", CLAUDE_OPEN_SCRIPT, "_", AP_KEY_ITEM, "claude", "sess-a"]);
	assert.throws(() => claudeOpenCommand(undefined, "sess-u"), /account/);
	assert.ok(!ap.includes(PERSONAL_CLAUDE_DIR));
	assert.match(CLAUDE_OPEN_SCRIPT, /security find-generic-password -s "\$1" -w/);
	assert.match(CLAUDE_OPEN_SCRIPT, /exec "\$2" --no-chrome --resume "\$3"/);
});

const runOpenScript = (token: string | null) => {
	const dir = mkdtempSync(join(tmpdir(), "open-claude-"));
	try {
		const bin = join(dir, "bin");
		mkdirSync(bin);
		const out = join(dir, "out");
		// A fake Keychain that knows only AP_KEY_ITEM, and a fake claude that records its env token and argv.
		writeFileSync(join(bin, "security"), token === null ? "#!/bin/sh\nexit 44\n" : `#!/bin/sh\n[ "$1 $2 $3 $4" = "find-generic-password -s ${AP_KEY_ITEM} -w" ] && printf '%s\\n' '${token}'\n`);
		writeFileSync(join(bin, "fake-claude"), `#!/bin/sh\n[ -z "$ANTHROPIC_OAUTH_TOKEN$ANTHROPIC_FEDERATION_RULE_ID" ] || exit 2\nprintf 'token=%s\\nset=%s\\nargs=%s\\n' "$CLAUDE_CODE_OAUTH_TOKEN" "\${CLAUDE_CODE_OAUTH_TOKEN+yes}" "$*" > "${out}"\n`);
		chmodSync(join(bin, "security"), 0o755);
		chmodSync(join(bin, "fake-claude"), 0o755);
		const [cmd, ...args] = claudeOpenCommand("ap", "sess-42", join(bin, "fake-claude"));
		const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:/usr/bin:/bin` };
		env.CLAUDE_CODE_OAUTH_TOKEN = env.ANTHROPIC_OAUTH_TOKEN = env.ANTHROPIC_FEDERATION_RULE_ID = "unrelated-fixture";
		const r = spawnSync(cmd, args, { env, encoding: "utf8" });
		assert.equal(r.status, token ? 0 : 1, r.stderr);
		return { argv: [cmd, ...args], out: existsSync(out) ? readFileSync(out, "utf8") : "", stdout: r.stdout + r.stderr };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

test("claudeOpenCommand AP: token reaches claude's env only, never argv or output", () => {
	const r = runOpenScript("sk-ant-oat-fixture-secret");
	assert.match(r.out, /^token=sk-ant-oat-fixture-secret$/m);
	assert.match(r.out, /^args=--no-chrome --resume sess-42$/m);
	assert.ok(!r.argv.join(" ").includes("fixture-secret"));
	assert.ok(!r.stdout.includes("fixture-secret"));
});

test("claudeOpenCommand AP: missing selected credential never launches plain Claude", () => {
	for (const token of [null, ""]) {
		const r = runOpenScript(token);
		assert.equal(r.out, "");
		assert.match(r.stdout, /Missing selected worker credential/);
	}
});

inHome("startRun rejects unknown account instead of routing it to AP", async (home) => {
	assert.throws(() => startRun({ home, cwd: home, kind: "agent", account: "other" as any, uncontained: true, prompt: "fixture" }), /account/);
});

test("isJobWakeEvent: matches Rex 1.1.0 terminal/exit/close envelopes and ignores noisy events", () => {
	const wrap = (event: unknown) => JSON.stringify({ type: "session_event", payload: { session_id: "session:test", event } });
	assert.equal(isJobWakeEvent(wrap({ type: "block_event", payload: { block_id: "block:1", name: "child_exited", payload: { exit_code: 0 } } })), true);
	assert.equal(isJobWakeEvent(wrap({ type: "block_closed", payload: { block_id: "block:1", reason: "exit" } })), true);
	assert.equal(isJobWakeEvent(wrap({ type: "window_closed", payload: { window_id: "window:1" } })), true);
	for (const state of ["done", "error", "blocked"]) {
		assert.equal(
			isJobWakeEvent(wrap({ type: "block_event", payload: { block_id: "block:1", name: "program_status_changed", payload: { id: "", record: { state }, reason: "report" } } })),
			true,
			`state=${state} should wake`,
		);
	}
	assert.equal(
		isJobWakeEvent(wrap({ type: "block_event", payload: { block_id: "block:1", name: "program_status_changed", payload: { id: "", record: { state: "working" }, reason: "report" } } })),
		false,
	);
	assert.equal(isJobWakeEvent(wrap({ type: "block_event", payload: { block_id: "block:1", name: "process_changed", payload: {} } })), false);
	assert.equal(isJobWakeEvent(wrap({ type: "client_connected", payload: {} })), false);
	assert.equal(isJobWakeEvent(JSON.stringify({ type: "client_joined", payload: {} })), false);
	assert.equal(isJobWakeEvent("not json"), false);
	assert.equal(isJobWakeEvent(""), false);
});

test("watchJobEvents: buffers split chunks, reconnects on exit, and kills child on close", async () => {
	type FakeProc = EventEmitter & { stdout: PassThrough; killed: boolean; kill: () => boolean; unref: () => void };
	const procs: FakeProc[] = [];
	const calls: { cmd: string; args: string[] }[] = [];
	const spawnFn: JobEventsSpawn = (cmd, args) => {
		calls.push({ cmd, args });
		const proc = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			killed: false,
			kill() {
				proc.killed = true;
				proc.emit("exit", null, "SIGTERM");
				return true;
			},
			unref() {},
		});
		procs.push(proc);
		return proc as any;
	};

	let wakes = 0;
	const watcher = watchJobEvents(() => { wakes++; }, {
		session: "jobs",
		spawnFn,
		initialBackoffMs: 25,
		maxBackoffMs: 80,
		connectedGraceMs: 500,
	});
	try {
		assert.equal(procs.length, 1);
		assert.deepEqual(calls[0], { cmd: "rex", args: ["events", "-s", "jobs", "--json", "--autostart=false"] });
		assert.equal(watcher.connected(), false);

		const noisy = JSON.stringify({ type: "session_event", payload: { event: { type: "client_connected" } } });
		const exitEv = JSON.stringify({ type: "session_event", payload: { event: { type: "block_event", payload: { name: "child_exited", payload: { exit_code: 0 } } } } });
		procs[0].stdout.write(`${noisy}\n${exitEv.slice(0, 20)}`);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(watcher.connected(), true);
		assert.equal(wakes, 0);

		procs[0].stdout.write(`${exitEv.slice(20)}\n`);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(wakes, 1);

		// Simulate disconnect -> reconnects after backoff.
		procs[0].emit("exit", 1, null);
		assert.equal(watcher.connected(), false);
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(procs.length, 2);

		watcher.close();
		assert.equal(procs[1].killed, true);
		assert.equal(watcher.connected(), false);
		await new Promise((r) => setTimeout(r, 60));
		assert.equal(procs.length, 2, "no reconnect after close");
	} finally {
		watcher.close();
	}
});

test("startSweep: coalesces concurrent wake events without overlap and closes watcher on stop", async () => {
	let triggerWake: (() => void) | undefined;
	let closed = false;
	let active = 0;
	let maxActive = 0;
	let sweeps = 0;
	let resolveFirstStarted!: () => void;
	let releaseFirst!: () => void;
	const firstStarted = new Promise<void>((resolve) => { resolveFirstStarted = resolve; });
	const handle = startSweep(
		async () => {},
		"/tmp/unused-home",
		{
			events: true,
			fallbackTickMs: 60_000,
			connectedTickMs: 60_000,
			watchEvents: (onWake) => {
				triggerWake = onWake;
				return { close: () => { closed = true; }, connected: () => true };
			},
			sweep: async () => {
				sweeps++;
				active++;
				maxActive = Math.max(maxActive, active);
				if (sweeps === 1) {
					resolveFirstStarted();
					await new Promise<void>((r) => { releaseFirst = r; });
				}
				active--;
			},
		},
	);

	try {
		triggerWake!();
		await firstStarted;
		// Fire 3 wakes while sweep #1 is still in flight -> must coalesce into exactly 1 follow-up sweep (#2).
		triggerWake!();
		triggerWake!();
		triggerWake!();
		releaseFirst();
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(sweeps, 2);
		assert.equal(maxActive, 1);

		handle.stop();
		assert.equal(closed, true);
		triggerWake!();
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(sweeps, 2, "wakes after stop are ignored");
	} finally {
		handle.stop();
	}
});

test("detachedBlockRequest: configures shell=none, login=false, zero quick-exit linger, and bounded idempotency key", () => {
	const req = detachedBlockRequest("deploy: build/verify!", "/tmp/repo", ["env", "A=1", "bun", "run"], {
		idempotencyKey: "run-20261229-000001-abcdef:run-0",
	});
	assert.deepEqual(req, {
		flavor: "com.superlogical.terminal.shell",
		label: "deploy  build verify",
		idempotency_key: "run-20261229-000001-abcdef:run-0",
		options: {
			shell: "none",
			login: false,
			cwd: "/tmp/repo",
			exit: { on_completion: true, quick_exit_threshold_ms: 0 },
			command: ["env", "A=1", "bun", "run"],
		},
	});

	const noKey = detachedBlockRequest("!!!", "/tmp", ["/usr/bin/true"]);
	assert.equal(noKey.label, "job");
	assert.equal("idempotency_key" in noKey, false);

	const longKey = detachedBlockRequest("x", "/tmp", ["/usr/bin/true"], { idempotencyKey: "k".repeat(200) });
	assert.equal(longKey.idempotency_key?.length, 128);
});

test("execRun: preserves initial queueMs on resumed runs instead of counting inter-turn idle time", async () => {
	const home = mkdtempSync(join(tmpdir(), "runner-queuems-"));
	try {
		const store = openStore(home);
		const oldSet = Date.now() - 3_600_000; // 1 hour earlier
		store.write({
			id: "run-20261229-000001-qms001",
			runner: "structured",
			kind: "shell",
			name: "resumed-queuems",
			cwd: home,
			cmd: 'echo "DONE: resumed ok"',
			formula: 'echo "DONE: resumed ok"',
			outcome: "queued",
			set: oldSet,
			queueMs: 142,
			logFile: join(home, "jobs", "run-20261229-000001-qms001.log"),
			runs: [{ start: oldSet + 142, end: oldSet + 5_000, outcome: "DONE", result: "first run" }],
			events: [],
		});
		const settled = await execRun("run-20261229-000001-qms001", home, 2);
		assert.equal(settled.outcome, "DONE");
		assert.equal(settled.queueMs, 142, "must preserve initial queueMs rather than recomputing start - set");
		const metrics = schedulerMetrics(home);
		assert.equal(metrics.queueMs.byId["run-20261229-000001-qms001"], 142);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

inHome("execRun settles an unbound agent or a shared Pi auth override without spawning", async (home) => {
	const store = openStore(home);
	mkdirSync(join(home, "pi-worker"));
	writeFileSync(join(home, "pi-worker", "auth.json"), JSON.stringify({ google: { type: "api_key", key: "synthetic" } }));
	for (const account of [undefined, "personal"]) {
		const id = account ? "run-shared-override" : "run-no-account";
		store.write({
			id, runner: "structured", kind: "agent", prompt: "fixture", model: "helium", account,
			name: id, cwd: home, outcome: "queued", set: Date.now(), logFile: join(home, id + ".log"),
			events: [], runs: [], progress: { turns: 0 },
		});
		const result = await execRun(id, home);
		assert.equal(result.outcome, "FAILED");
		assert.equal(result.child, undefined);
		assert.match(result.result ?? "", account ? /Shared Pi worker auth/ : /account/);
	}
});

// Worker key items, readiness and the commands that name a Keychain item follow the home's *active* installation
// profile at use time: a live profile adoption stays pending here, the next startup adoption switches every path.
// Synthetic home and profile names; presence is checked through a fake or an empty environment, never the Keychain.
test("runner readiness and command key items follow the active profile across the restart boundary", (t) => {
	const home = mkdtempSync(join(tmpdir(), "runner-profile-"));
	t.after(() => (forgetActiveConfigInstance(home), rmSync(home, { recursive: true, force: true })));
	stateDb(home);
	const cwd = join(home, "cwd");
	mkdirSync(cwd);
	const profile = (x: string) => ({ claudeWork: `${x}-claude-work`, claudePersonal: `${x}-claude-personal`, geminiWork: `${x}-gemini-work`, geminiPersonal: `${x}-gemini-personal` });
	const A = profile("a"), B = profile("b");
	const on = (p: typeof A, what: string) => {
		assert.deepEqual(workerKeyItems(home), { ap: p.claudeWork, personal: p.claudePersonal, apGemini: p.geminiWork, personalGemini: p.geminiPersonal }, what);
		const asked: string[] = [];
		const r = workerReadiness(home, (item) => (asked.push(item), item === p.claudeWork));
		assert.deepEqual(r, { workerReady: { ap: true, personal: false }, geminiReady: { ap: false, personal: false } }, what);
		assert.deepEqual(asked, [p.claudeWork, p.claudePersonal, p.geminiWork, p.geminiPersonal], what);
		assert.equal(apKeyItem(home), p.claudeWork);
		assert.deepEqual(claudeOpenCommand("ap", "sess", "claude", home).slice(3), ["_", p.claudeWork, "claude", "sess"], what);
		// A contained AP job's readiness check names the active AP item (no LOG_SECRET_* for it is set, so it is missing).
		assert.throws(() => startRun({ home, cwd, prompt: "hi", account: "ap" }), new RegExp(`no Keychain item ${p.claudeWork}\\b`), what);
	};
	adoptConfigInstance(home, { profile: A }, { startup: true });
	on(A, "boot on A");
	adoptConfigInstance(home, { profile: B, ui: { focusRooms: ["1"] } }); // live edit: pending restart
	on(A, "live edit to B is pending");
	forgetActiveConfigInstance(home); // a fresh worker process
	on(A, "fresh process while B is pending");
	adoptConfigInstance(home, { profile: B, ui: { focusRooms: ["1"] } }, { startup: true }); // restart
	on(B, "after restart");
	forgetActiveConfigInstance(home);
	on(B, "fresh process after restart");
});

inHome("idle sweeps and deferred replays skip quota scans until admission is possible", async (home) => {
	const db = stateDb(home);
	const prepare = db.prepare.bind(db);
	let scans = 0;
	db.prepare = (sql: string) => {
		const stmt = prepare(sql);
		const all = stmt.all.bind(stmt);
		stmt.all = (...args: unknown[]) => {
			if (args[0] === "quota") scans++;
			return all(...args);
		};
		return stmt;
	};
	try {
		await sweepRuns(async () => assert.fail("unexpected delivery"), home);
		assert.equal(scans, 0);
		const request = { home, cwd: home, cmd: "true", requestKey: "deferred", defer: true, heavy: true };
		const job = startRun(request);
		assert.equal(startRun(request).id, job.id);
		assert.equal(scans, 0);
		const prev = process.env.LOG_MIN_FREE_MEM_MIB;
		process.env.LOG_MIN_FREE_MEM_MIB = "999999999";
		try {
			kickDependents(home);
			assert.equal(scans, 1);
			assert.equal(readRun(job.id, home)?.status, "waiting");
		} finally {
			if (prev === undefined) delete process.env.LOG_MIN_FREE_MEM_MIB;
			else process.env.LOG_MIN_FREE_MEM_MIB = prev;
		}
	} finally { db.prepare = prepare; }
});
