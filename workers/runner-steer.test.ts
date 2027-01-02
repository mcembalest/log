// Steer vs. finish races at the attempt gate (server/runs.ts), through the real worker entry point (`runner.ts exec`,
// LOG_RUN_LAUNCH=direct) with a stub `claude` on PATH that never calls a model. Each attempt of the stub blocks on a
// release file, so every interleaving below is forced, not timed:
//   finish-before-enqueue, finish after enqueue but before the signal, a stale attempt of the same job ID, a valid
//   steer, an explicit resume, replays of refused steers and resumes, a runner that is gone (ESRCH), and failure.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { stateDb } from "../server/state.ts";
import { admitRunSteer, beginRunResume, closeRunAttempt, commitRunContinuation, finishRunSettlement, openRunAttempt, peekRunSteers, readRunAttemptGate, retireUnlaunchedResumes, writeRunDelivery, readRun } from "../server/runs.ts";
import { adminJobControl } from "../server/mcp-admin.ts";
import { openStore } from "./jobs-store.ts";
import { ReplyRefused, replyRun, resumeRun, answerRun, startRun, sweepRuns, waitRun, type RunRecord } from "./runner.ts";
import { endRunners, runnersOf } from "./test-runners.ts";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "runner.ts");
process.env.LOG_RUN_LAUNCH = "direct";

// The stub: attempt N appends its argv/prompt to calls, prints init, touches started-N, waits for release-N, then
// prints the verdict in release-N (default "DONE: attempt N") and exits with the code in exit-N (default 0).
const stub = (home: string) => {
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "claude"),
		`#!/bin/sh
H="${home}"
resume=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--resume" ]; then resume="$2"; shift 2; else shift; fi
done
prompt="$(cat)"
n=$(( $(cat "$H/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "$H/count"
printf '%s\\t%s\\n' "$resume" "$(printf %s "$prompt" | tr '\\n' ' ')" >> "$H/calls"
echo '{"type":"system","subtype":"init","session_id":"sess-gate","model":"claude-sonnet-5-5"}'
touch "$H/started-$n"
while [ ! -e "$H/release-$n" ]; do sleep 0.02; done
say=$(cat "$H/release-$n"); [ -n "$say" ] || say="DONE: attempt $n"
code=$(cat "$H/exit-$n" 2>/dev/null || echo 0)
err=false; [ "$code" = 0 ] || err=true
printf '{"type":"result","subtype":"success","is_error":%s,"result":"%s","num_turns":1,"total_cost_usd":0,"session_id":"sess-gate"}\\n' "$err" "$say"
exit $code
`,
	);
	chmodSync(join(bin, "claude"), 0o755);
	return bin;
};

const inHome = (name: string, body: (home: string) => Promise<void>) =>
	test(name, async () => {
		const home = mkdtempSync(join(tmpdir(), "steer-gate-"));
		stateDb(home);
		const prevPath = process.env.PATH;
		process.env.PATH = `${stub(home)}:${prevPath ?? ""}`;
		try {
			await body(home);
		} finally {
			process.env.PATH = prevPath;
			await endRunners(home);
			rmSync(home, { recursive: true, force: true });
		}
	});

const until = async (ok: () => boolean, what = "condition") => {
	for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
	assert.ok(ok(), `timed out waiting for ${what}`);
};
const calls = (home: string) => (existsSync(join(home, "calls")) ? readFileSync(join(home, "calls"), "utf8").trim().split("\n").filter(Boolean).map((l) => l.split("\t")) : []);
const launches = (home: string) => calls(home).length;
const release = (home: string, n: number, say = "") => writeFileSync(join(home, `release-${n}`), say);
const started = (home: string, n: number) => existsSync(join(home, `started-${n}`));
const agent = (home: string, prompt = "build the thing") =>
	startRun({ home, cwd: home, kind: "agent", prompt, model: "claude-sonnet-5-5", account: "personal", uncontained: true });
const running = async (home: string, id: string, n: number) => {
	const store = openStore(home);
	await until(() => started(home, n) && store.read(id)?.progress?.sessionId === "sess-gate" && readRunAttemptGate(id, home)?.state === "active", `attempt ${n} running`);
	return store.read(id)!;
};
const refusal = (fn: () => unknown) => {
	try {
		fn();
	} catch (e) {
		assert.ok(e instanceof ReplyRefused, `expected ReplyRefused, got ${e}`);
		return e.receipt;
	}
	assert.fail("expected the reply to be refused");
};
const quiet = async (home: string, id: string) => {
	// Nothing was started behind a refusal: no runner for this home, no new stub attempt, nothing queued.
	await until(() => runnersOf(home).length === 0, "runners to exit");
	assert.deepEqual(peekRunSteers(id, home), []);
};

inHome("finish before enqueue: a steer for a job that ended is refused with an exact receipt and starts nothing", async (home) => {
	const job = agent(home);
	await running(home, job.id, 1);
	release(home, 1);
	const done = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.equal(done.outcome, "DONE");
	await until(() => runnersOf(home).length === 0, "runner exit");

	const receipt = refusal(() => replyRun(job.id, "stale: also do X", home));
	assert.deepEqual(receipt, { id: job.id, action: "steer", reason: "terminal", state: "closed", attempt: 1, outcome: "DONE", queued: false, launched: false });
	// Replayed (a retried tool call): the same receipt, still nothing.
	assert.deepEqual(refusal(() => replyRun(job.id, "stale: also do X", home)), receipt);
	await new Promise((r) => setTimeout(r, 300));
	await quiet(home, job.id);
	assert.equal(launches(home), 1);
	const after = openStore(home).read(job.id)!;
	assert.deepEqual([after.outcome, after.runs.length, after.end], ["DONE", 1, done.end]);
});

inHome("finish after enqueue, before the signal: the runner delivers the admitted steer itself; the late signal is a no-op", async (home) => {
	const job = agent(home);
	await running(home, job.id, 1);
	// replyRun's CAS half, with its signal held back until after the attempt's program has finished.
	const adm = admitRunSteer(job.id, "switch to plan v2", home, 1);
	assert.deepEqual(admitRunSteer(job.id, "switch to plan v2", home, 1), adm);
	assert.equal(peekRunSteers(job.id, home).length, 1);
	assert.equal(adm.ok, true);
	assert.deepEqual(adm.ok && [adm.state, adm.attempt], ["active", 1]);
	release(home, 1, "DONE: unsteered");
	await until(() => started(home, 2), "steered attempt 2");
	assert.deepEqual(calls(home)[1], ["sess-gate", "switch to plan v2"]);
	assert.deepEqual(readRunAttemptGate(job.id, home)?.attempt, 2);
	assert.equal(closeRunAttempt(job.id, 1, home, { pid: openStore(home).read(job.id)!.pid }).stale, true);
	assert.equal(readRunAttemptGate(job.id, home)?.attempt, 2);
	process.kill(openStore(home).read(job.id)!.pid!, "SIGUSR1"); // the held-back signal
	release(home, 2, "DONE: applied v2");
	const done = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.deepEqual([done.outcome, done.result, done.runs.length, done.runs[0].outcome], ["DONE", "applied v2", 2, "steered"]);
	assert.equal(launches(home), 2);
	assert.deepEqual(readRunAttemptGate(job.id, home)?.state, "closed");
});

inHome("the gate closing and a steer arriving can't both win: once the runner has closed, the CAS refuses", async (home) => {
	const job = agent(home);
	const rec = await running(home, job.id, 1);
	// The runner's close step, taken while the record on disk still says running (as between close and settle).
	const close = closeRunAttempt(job.id, 1, home, { takePending: true, pid: rec.pid });
	assert.deepEqual([close.closed, close.steers], [true, []]);
	assert.equal(openStore(home).read(job.id)!.outcome, "running");
	assert.equal(refusal(() => resumeRun(job.id, "premature", home, { attempt: 1 })).reason, "not-ended");
	const receipt = refusal(() => replyRun(job.id, "too late", home));
	assert.deepEqual([receipt.reason, receipt.state, receipt.attempt, receipt.queued, receipt.launched], ["terminal", "closed", 1, false, false]);
	assert.deepEqual(peekRunSteers(job.id, home), []);
	release(home, 1);
	const done = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.deepEqual([done.outcome, done.runs.length], ["DONE", 1]);
	assert.equal(launches(home), 1);
});

inHome("valid steer mid-flight, then an explicit resume; a stale attempt of the same ID and replays are refused", async (home) => {
	const job = agent(home);
	await running(home, job.id, 1);
	replyRun(job.id, "steer one", home, { attempt: 1 }); // the attempt the sender saw
	await until(() => started(home, 2), "steered attempt 2");
	assert.deepEqual(calls(home)[1], ["sess-gate", "steer one"]);

	// Same job ID, but the sender saw attempt 1: refused, nothing queued, attempt 2 undisturbed.
	const stale = refusal(() => replyRun(job.id, "meant for attempt 1", home, { attempt: 1 }));
	assert.deepEqual(stale, { id: job.id, action: "steer", reason: "stale-attempt", state: "active", attempt: 2, observed: 1, outcome: "running", queued: false, launched: false });
	assert.deepEqual(peekRunSteers(job.id, home), []);

	// An explicit resume is not a steer: refused while the job runs.
	assert.equal(refusal(() => resumeRun(job.id, "more", home)).reason, "not-ended");
	release(home, 2);
	const done = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.deepEqual([done.outcome, done.runs.length], ["DONE", 2]);
	await until(() => runnersOf(home).length === 0, "runner exit");

	// Resume names the attempt it saw end (2); a replay of the same request is refused, so it launches once.
	resumeRun(job.id, "now the docs", home, { attempt: 2 });
	assert.equal(refusal(() => resumeRun(job.id, "now the docs", home, { attempt: 2 })).reason, "not-ended");
	await running(home, job.id, 3);
	assert.deepEqual(calls(home)[2], ["sess-gate", "now the docs"]);
	release(home, 3);
	const resumed = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.deepEqual([resumed.outcome, resumed.runs.length], ["DONE", 3]);
	const replay = refusal(() => resumeRun(job.id, "now the docs", home, { attempt: 2 }));
	assert.deepEqual([replay.reason, replay.state, replay.attempt, replay.observed], ["stale-attempt", "closed", 3, 2]);
	await quiet(home, job.id);
	assert.equal(launches(home), 3);
});

inHome("a steer queued for an earlier attempt is dropped when the next attempt opens, never folded in", async (home) => {
	const job = agent(home);
	await running(home, job.id, 1);
	release(home, 1);
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	await until(() => runnersOf(home).length === 0, "runner exit");
	// A row a pre-gate writer (or a bug) left: text for attempt 1 that was never consumed.
	const db = stateDb(home);
	db.prepare("INSERT INTO log_state (store, key, value, at) VALUES ('run_steer', ?1, ?2, ?3) ON CONFLICT(store, key) DO UPDATE SET value = excluded.value")
		.run(job.id, JSON.stringify([{ text: "ghost for 1", at: 1, attempt: 1 }, { text: "ghost untagged", at: 1 }]), Date.now());
	resumeRun(job.id, "fresh work", home, { attempt: 1 });
	await running(home, job.id, 2);
	assert.deepEqual(calls(home)[1], ["sess-gate", "fresh work"]);
	release(home, 2);
	const done = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.equal(done.outcome, "DONE");
	assert.doesNotMatch(readFileSync(done.logFile, "utf8"), /ghost/);
});

inHome("a runner that is gone (ESRCH) never turns a steer into a resume: the steer is withdrawn and refused", async (home) => {
	const job = agent(home);
	const rec = await running(home, job.id, 1);
	process.kill(rec.pid!, "SIGKILL"); // the runner dies outright; its gate still says active for that pid
	try {
		process.kill(-rec.pgid!, "SIGKILL");
	} catch {}
	await until(() => {
		try {
			process.kill(rec.pid!, 0);
			return false;
		} catch {
			return true;
		}
	}, "runner death");
	const receipt = refusal(() => replyRun(job.id, "still there?", home, { attempt: 1 }));
	assert.deepEqual(receipt, { id: job.id, action: "steer", reason: "runner-gone", state: "active", attempt: 1, observed: 1, outcome: "running", queued: false, launched: false });
	assert.deepEqual(peekRunSteers(job.id, home), []);
	// The sweep settles it; afterwards a reply is refused as terminal, and nothing was ever launched again.
	await sweepRuns(async () => {}, home);
	const swept = openStore(home).read(job.id)!;
	assert.equal(swept.outcome, "FAILED");
	assert.equal(refusal(() => replyRun(job.id, "still there?", home)).reason, "terminal");
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(launches(home), 1);
});

inHome("failure: a failed attempt closes its gate; replies are refused and only an explicit resume continues", async (home) => {
	const job = agent(home);
	await running(home, job.id, 1);
	writeFileSync(join(home, "exit-1"), "1");
	release(home, 1, "FAILED: tests red");
	const failed = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.equal(failed.outcome, "FAILED");
	const receipt = refusal(() => replyRun(job.id, "try again", home));
	assert.deepEqual([receipt.reason, receipt.outcome, receipt.attempt], ["terminal", "FAILED", 1]);
	await quiet(home, job.id);
	assert.equal(launches(home), 1);
	resumeRun(job.id, "try again", home, { attempt: 1 });
	await running(home, job.id, 2);
	release(home, 2);
	assert.equal((await waitRun(job.id, home, { timeoutMs: 8_000 })).outcome, "DONE");
});

inHome("an ASK cannot turn a stale steer into a launch: explicit observed answer launches once", async (home) => {
	const job = agent(home);
	await running(home, job.id, 1);
	release(home, 1, "ASK: which branch?");
	const asking = await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.equal(asking.outcome, "asking");
	assert.equal(refusal(() => replyRun(job.id, "late steer", home, { attempt: 1 })).reason, "terminal");
	assert.equal(refusal(() => replyRun(job.id, "warm stale steer", home)).reason, "terminal");
	assert.equal(refusal(() => answerRun(job.id, "main", home)).reason, "attempt-required");
	assert.equal(refusal(() => resumeRun(job.id, "main", home, { attempt: 1 })).reason, "not-asking");
	answerRun(job.id, "main", home, { attempt: 1 });
	assert.equal(refusal(() => answerRun(job.id, "main", home, { attempt: 1 })).reason, "not-ended");
	await running(home, job.id, 2);
	assert.deepEqual(calls(home)[1], ["sess-gate", "main"]);
	release(home, 2);
	assert.equal((await waitRun(job.id, home, { timeoutMs: 8_000 })).outcome, "DONE");
	assert.equal(launches(home), 2);
});

inHome("warm MCP job_control reply (the old tool shape) goes through the same runtime check via the real CLI", async (home) => {
	const job = agent(home);
	await running(home, job.id, 1);
	release(home, 1);
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	await until(() => runnersOf(home).length === 0, "runner exit");
	const cli = (argv: string[]) => {
		const r = spawnSync(process.execPath, ["--no-warnings", RUNNER, ...argv, "--home", home], { encoding: "utf8", env: { ...process.env, LOG_HOME: home, REXCEL_HOME: home } });
		return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
	};
	assert.throws(() => adminJobControl("loggpt", { id: job.id, action: "reply", text: "also do Y" }, cli), (e: Error) => {
		assert.match(e.message, /^\? reply refused: \{"id":"run-[^"]+","action":"steer","reason":"terminal","state":"closed","attempt":1,"outcome":"DONE","queued":false,"launched":false\}/);
		return true;
	});
	await new Promise((r) => setTimeout(r, 300));
	await quiet(home, job.id);
	assert.equal(launches(home), 1);
	const rec: RunRecord = openStore(home).read(job.id)!;
	assert.deepEqual([rec.outcome, rec.runs.length], ["DONE", 1]);
});

inHome("an interrupted explicit continuation is retired without launching or recycling its generation", async home => {
	const job = agent(home);
	await running(home, job.id, 1);
	release(home, 1);
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	await quiet(home, job.id);
	assert.deepEqual(beginRunResume(job.id, home, 1), { ok: true, attempt: 2 });
	assert.equal(readRunAttemptGate(job.id, home)?.state, "pending");
	assert.deepEqual(retireUnlaunchedResumes(home, Date.now() + 100), [job.id]);
	assert.deepEqual([readRunAttemptGate(job.id, home)?.state, readRunAttemptGate(job.id, home)?.attempt], ["closed", 2]);
	let saved = false;
	assert.equal(commitRunContinuation(job.id, 2, home, () => { saved = true; }), false);
	assert.equal(saved, false);
	assert.throws(() => openRunAttempt(job.id, 2, process.pid, home), /no longer queued/);
	assert.equal(refusal(() => resumeRun(job.id, "retry", home, { attempt: 2 })).reason, "stale-job");
	assert.equal(launches(home), 1);
	await quiet(home, job.id);
});

inHome("MCP exact generation answer and resume through real CLI each launch once", async home => {
	const job = agent(home);
	await running(home, job.id, 1);
	release(home, 1, "ASK: branch?");
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	await quiet(home, job.id);
	const cli = (argv: string[]) => {
		const r = spawnSync(process.execPath, ["--no-warnings", RUNNER, ...argv, "--home", home], { encoding: "utf8", env: { ...process.env, LOG_HOME: home, REXCEL_HOME: home } });
		return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
	};
	assert.throws(() => adminJobControl("owner", { id: job.id, action: "reply", text: "stale" }, cli), /terminal/);
	const answer = { id: job.id, action: "answer" as const, text: "main", attempt: 1 };
	assert.equal(adminJobControl("owner", answer, cli).ok, true);
	assert.throws(() => adminJobControl("owner", answer, cli), /not-ended/);
	await running(home, job.id, 2);
	assert.deepEqual(calls(home)[1], ["sess-gate", "[MCP app owner] main"]);
	release(home, 2);
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.throws(() => adminJobControl("owner", answer, cli), /stale-attempt/);
	const resume = { id: job.id, action: "resume" as const, text: "more", attempt: 2 };
	assert.equal(adminJobControl("owner", resume, cli).ok, true);
	await running(home, job.id, 3);
	assert.deepEqual(calls(home)[2], ["sess-gate", "[MCP app owner] more"]);
	release(home, 3);
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	assert.throws(() => adminJobControl("owner", resume, cli), /stale-attempt/);
	await quiet(home, job.id);
	assert.equal(launches(home), 3);
});

inHome("settlement remains exclusive through cleanup: no premature resume, second terminal writer or wake", async home => {
	const job = agent(home);
	const observed = await running(home, job.id, 1);
	const store = openStore(home);
	const claimed = closeRunAttempt(job.id, 1, home, { pid: observed.pid, settlement: "test-cleanup" });
	assert.equal(claimed.stale, undefined);
	assert.equal(closeRunAttempt(job.id, 1, home, { settlement: "other" }).stale, true);
	// Simulate the terminal record being visible while cleanup still owns the generation.
	const terminal = { ...observed, outcome: "DONE", end: Date.now(), closed: Date.now(), pid: undefined, result: "old terminal" };
	store.write(terminal);
	assert.equal(refusal(() => resumeRun(job.id, "too soon", home, { attempt: 1 })).reason, "not-ended");
	let wakes = 0;
	await sweepRuns(async () => { wakes++; }, home);
	assert.equal(wakes, 0);
	// The old runner completes while its gate is owned by another terminal writer. No publish or second settle.
	release(home, 1);
	await until(() => runnersOf(home).length === 0, "old runner exit");
	assert.equal(store.read(job.id)!.result, "old terminal");
	assert.equal(finishRunSettlement(job.id, 1, "other", home), false);
	assert.equal(finishRunSettlement(job.id, 1, "test-cleanup", home), true);
	resumeRun(job.id, "new generation", home, { attempt: 1 });
	await running(home, job.id, 2);
	assert.equal(writeRunDelivery(job.id, 1, terminal.end!, home, () => assert.fail("stale acknowledgement wrote")), false);
	assert.equal(finishRunSettlement(job.id, 1, "test-cleanup", home), false);
	release(home, 2);
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	await quiet(home, job.id);
});

inHome("a sweeper holding an obsolete record and old launch generation cannot modify a newer attempt", async home => {
	const job = agent(home);
	const old = await running(home, job.id, 1);
	release(home, 1);
	await waitRun(job.id, home, { timeoutMs: 8_000 });
	await quiet(home, job.id);
	const store = openStore(home);
	assert.deepEqual(beginRunResume(job.id, home, 1), { ok: true, attempt: 2 });
	const queued = { ...store.read(job.id)!, outcome: "queued", end: undefined, closed: undefined, pid: undefined, terminalAttempt: undefined };
	assert.equal(commitRunContinuation(job.id, 2, home, () => store.write(queued)), true);
	const before = readRun(job.id, home);
	const path = join(home, "jobs", `${job.id}.json`);
	const queuedBytes = readFileSync(path);
	// The older launch command must not claim the newer queued record.
	const late = spawnSync(process.execPath, ["--no-warnings", RUNNER, "exec", job.id, "--home", home, "--attempt", "1"], { encoding: "utf8" });
	assert.notEqual(late.status, 0);
	assert.match(late.stderr, /Stale launch generation/);
	const legacyLate = spawnSync(process.execPath, ["--no-warnings", RUNNER, "exec", job.id, "--home", home], { encoding: "utf8" });
	assert.notEqual(legacyLate.status, 0);
	assert.match(legacyLate.stderr, /Stale launch generation/);
	assert.deepEqual(readFileSync(path), queuedBytes);
	assert.equal(launches(home), 1);
	// Deliberately expose an obsolete file snapshot to the sweeper; the authoritative generation stays newer.
	writeFileSync(path, JSON.stringify(old));
	let tells = 0;
	await sweepRuns(async () => { tells++; }, home);
	assert.equal(tells, 0);
	assert.deepEqual(readRun(job.id, home), before);
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), old);
	writeFileSync(path, queuedBytes);
	assert.equal(closeRunAttempt(job.id, 1, home, { settlement: "stale" }).stale, true);
	assert.equal(readRunAttemptGate(job.id, home)?.attempt, 2);
});

inHome("a stale queued snapshot cannot settle the same active generation without its pid", async home => {
	const job = agent(home);
	const active = await running(home, job.id, 1);
	assert.equal(readRunAttemptGate(job.id, home)?.pid, active.pid);
	assert.equal(closeRunAttempt(job.id, 1, home, { settlement: "stale-queued" }).stale, true);
	const before = readRun(job.id, home);
	const path = join(home, "jobs", `${job.id}.json`);
	const liveBytes = readFileSync(path);
	const stale = { ...job, outcome: "queued", pid: undefined, set: Date.now() - 120_000, events: [], runs: [] };
	let tells = 0;
	try {
		writeFileSync(path, JSON.stringify(stale));
		await sweepRuns(async () => { tells++; }, home);
		assert.equal(tells, 0);
		assert.deepEqual(readRun(job.id, home), before);
		assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), JSON.parse(JSON.stringify(stale)));
		assert.equal(readRunAttemptGate(job.id, home)?.state, "active");
	} finally { writeFileSync(path, liveBytes); }
	release(home, 1);
	assert.equal((await waitRun(job.id, home, { timeoutMs: 8_000 })).outcome, "DONE");
	await quiet(home, job.id);
	assert.equal(launches(home), 1);
});

inHome("idle sweeps need no writer and a continuation committed before the lock survives", async home => {
	const d = stateDb(home);
	const store = openStore(home);
	const job = { id: "race", runner: "structured", outcome: "DONE", runs: [{}], end: 1, told: 1 };
	store.write(job);
	assert.ok(beginRunResume(job.id, home, 1).ok);
	const other = new DatabaseSync(join(home, "log.sqlite"));
	const timeout = d.prepare("PRAGMA busy_timeout").get().timeout;
	try {
		d.exec("PRAGMA busy_timeout=0");
		other.exec("BEGIN IMMEDIATE");
		await sweepRuns(async () => assert.fail("unexpected delivery"), home);
		assert.deepEqual(retireUnlaunchedResumes(home, 0), []);
		assert.throws(() => retireUnlaunchedResumes(home, Date.now() + 1), /locked|busy/i);
	} finally {
		other.close();
		d.exec(`PRAGMA busy_timeout=${timeout}`);
	}
	const exec = d.exec.bind(d);
	let committed = false;
	d.exec = (sql: string) => {
		if (sql === "BEGIN IMMEDIATE") {
			d.exec = exec;
			committed = commitRunContinuation(job.id, 2, home, () => store.write({ ...job, outcome: "queued", end: undefined }));
		}
		return exec(sql);
	};
	try {
		assert.deepEqual(retireUnlaunchedResumes(home, Date.now() + 1), []);
		assert.ok(committed);
		assert.equal(readRunAttemptGate(job.id, home)?.state, "pending");
		assert.equal(launches(home), 0);
	} finally { d.exec = exec; }
});
