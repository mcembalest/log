import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stateDb } from "../server/state.ts";
import { listRuns, readRun } from "../server/runs.ts";
import { depState, extractVerdict, openRunStore, parseStreamLine, startRun, stopRun } from "./runner.ts";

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
});

test("extractVerdict: prefers explicit markers, fails closed on errors and empty agent results", () => {
	assert.deepEqual(extractVerdict("work...\nDONE: abc1234 landed", false, 0), { outcome: "DONE", result: "DONE: abc1234 landed" });
	assert.deepEqual(extractVerdict("FAILED: test broke", false, 0), { outcome: "FAILED", result: "FAILED: test broke" });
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

test("startRun shell DAG: runs dependents on DONE, fails closed on upstream FAILED, writes log.sqlite runs", async () => {
	const home = mkdtempSync(join(tmpdir(), "runner-dag-"));
	try {
		// Initialize log.sqlite via stateDb so putJobRun writes into it
		stateDb(home);

		const markerFile = join(home, "order.txt");
		writeFileSync(markerFile, "");

		const a = startRun({
			home,
			cwd: home,
			name: "step-a",
			cmd: `sleep 0.08 && echo A >> ${JSON.stringify(markerFile)} && echo "DONE: step A"`,
			from: "16685",
			todo: "test-dag",
		});
		const b = startRun({
			home,
			cwd: home,
			name: "step-b",
			cmd: `echo B >> ${JSON.stringify(markerFile)} && echo "DONE: step B"`,
			dependsOn: [a.job.id],
			parent: a.job.id,
		});
		assert.equal(b.job.outcome, "waiting");

		const d = startRun({
			home,
			cwd: home,
			name: "step-fail",
			cmd: `sleep 0.05 && echo "FAILED: boom" && exit 1`,
		});
		const e = startRun({
			home,
			cwd: home,
			name: "step-blocked",
			cmd: `echo SHOULD_NOT_RUN >> ${JSON.stringify(markerFile)}`,
			dependsOn: [d.job.id],
		});
		assert.equal(e.job.outcome, "waiting");

		const [ra, rb, rd, re] = await Promise.all([a.done, b.done, d.done, e.done]);
		assert.equal(ra.outcome, "DONE");
		assert.equal(rb.outcome, "DONE");
		assert.equal(rd.outcome, "FAILED");
		assert.equal(re.outcome, "FAILED");
		assert.match(re.result ?? "", /blocked by upstream/);

		const order = readFileSync(markerFile, "utf8").trim().split("\n");
		assert.deepEqual(order, ["A", "B"]);

		const rowB = readRun(rb.id, home);
		assert.equal(rowB?.kind, "run");
		assert.equal(rowB?.status, "DONE");
		assert.equal(rowB?.parent, ra.id);
		assert.deepEqual(rowB?.dependsOn, [ra.id]);

		const allRows = listRuns(home, { kind: "run", limit: 10 });
		assert.equal(allRows.length, 4);
		assert.equal(openRunStore(home).open().length, 0);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("stopRun propagates failure immediately to waiting dependent jobs", async () => {
	const home = mkdtempSync(join(tmpdir(), "runner-stop-"));
	try {
		stateDb(home);
		const upstream = startRun({ home, cwd: home, name: "slow-up", cmd: "sleep 30" });
		const downstream = startRun({
			home,
			cwd: home,
			name: "wait-down",
			cmd: "echo SHOULD_NOT_RUN",
			dependsOn: [upstream.job.id],
		});
		assert.equal(downstream.job.outcome, "waiting");
		const stopped = stopRun(upstream.job.id, home);
		assert.equal(stopped.outcome, "stopped");
		const down = await downstream.done;
		assert.equal(down.outcome, "FAILED");
		assert.match(down.result ?? "", /blocked by upstream .* \(stopped\)/);
		await upstream.done;
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
