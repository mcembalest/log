import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stateDb } from "../server/state.ts";
import { readRun } from "../server/runs.ts";
import { openStore } from "./jobs-store.ts";
import { waitingReason, depState, extractVerdict, parseStreamLine, startRun, stopRun, sweepRuns, waitRun } from "./runner.ts";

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
const inHome = (name: string, body: (home: string) => Promise<void>) =>
	test(name, async () => {
		const home = mkdtempSync(join(tmpdir(), "runner-"));
		stateDb(home);
		try {
			await body(home);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
const until = async (ok: () => boolean) => {
	for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
	assert.ok(ok());
};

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
