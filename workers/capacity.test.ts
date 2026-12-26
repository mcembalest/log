import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { append, stateDb } from "../server/state.ts";
import { admissionBlockers, computeCommand, hostCapacity, readQuotaPressure, shellEnvironment, threadBudget, workerPath } from "./capacity.ts";

test("recognize direct and wrapped encodes without claiming probes, prompts or stream copies", () => {
	for (const command of [
		"ffmpeg -i in.mov out.mp4",
		"ffmpeg -i a -c:a copy -c:v libx264 b",
		"A=1 /opt/bin/blender scene -f 4",
		"HandBrakeCLI -i file",
		"nice -n 10 /opt/homebrew/bin/ffmpeg -i in.mov out.mp4",
		"env FOO=1 caffeinate -is -- ffmpeg -i in.mov out.mp4",
		"cd /tmp && timeout 60s x265 --input raw.y4m -o out.hevc",
		"bash -o pipefail -lc 'nice -n 5 ffmpeg -i a.mov b.mp4'",
		"sh -c \"cd work && nohup HandBrakeCLI -i in.mkv -o out.mp4\"",
		"ionice -c 3 taskset -c 0-3 x264 in.y4m -o out.264",
		"set -euo pipefail\ncd /tmp\n/usr/local/bin/reel render track2.json",
	]) {
		assert.ok(computeCommand(command), `expected heavy: ${command}`);
	}
	for (const command of [
		"ffprobe file",
		"echo ffmpeg -i file",
		"echo 'ffmpeg -i in.mov out.mp4'",
		"sh -c 'echo ffmpeg -i in.mov out.mp4'",
		"ffmpeg -version",
		"ffmpeg -i a -c copy b",
		"nice -n 5 env A=1 ffmpeg -i a -c:v copy b",
		"command -v ffmpeg",
		"nice -n 5 ffprobe in.mov",
		"python3 -c 'print(\"ffmpeg -i a b\")'",
		"cat scene.blend",
	]) {
		assert.ok(!computeCommand(command), `expected light: ${command}`);
	}
});

test("heavy workers get headroom, scale down under memory tightness, and preserve submitting thread", () => {
	assert.equal(threadBudget(8, 0), 4);
	assert.equal(threadBudget(8, 5), 2);
	assert.equal(threadBudget(1, 12), 1);
	assert.equal(threadBudget(8, 0, 500, 512), 1);
	assert.equal(threadBudget(8, 0, 800, 512), 2);
	const base = { REXCEL_THREAD: "3", OMP_NUM_THREADS: "2" };
	const env = shellEnvironment(base, { from: "4", heavy: true }, 3);
	assert.equal(env.REXCEL_THREAD, "4");
	assert.equal(env.OMP_NUM_THREADS, "2");
	assert.equal(env.OPENBLAS_NUM_THREADS, "3");
	assert.equal(env.LOG_JOB_THREADS, "3");
	assert.equal(base.REXCEL_THREAD, "3");
	assert.deepEqual(shellEnvironment(base, {}), { OMP_NUM_THREADS: "2" });
});

test("admission blockers isolate memory, disk and model quota pressure from unaffected work", () => {
	const now = Date.now();
	const cap = hostCapacity(undefined, {
		now,
		freeMiB: 200,
		totalMiB: 16384,
		minFreeMemMiB: 512,
		diskFreeMiB: 400,
		diskTotalMiB: 100000,
		minFreeDiskMiB: 1024,
		quotas: { anthropic: { reason: "5h window rejected", resetsAt: now + 60_000 } },
	});
	assert.equal(cap.pressure.memory, true);
	assert.equal(cap.pressure.disk, true);
	assert.equal(cap.workerThreads, 1);

	// Light shell job is never blocked by memory, disk, or model quota pressure
	assert.deepEqual(admissionBlockers({ kind: "shell", heavy: false }, cap), []);
	// Heavy shell job sees memory + disk pressure, not model quota
	const heavyBlockers = admissionBlockers({ kind: "shell", heavy: true }, cap);
	assert.equal(heavyBlockers.length, 2);
	assert.match(heavyBlockers[0], /memory/i);
	assert.match(heavyBlockers[1], /disk/i);
	// Claude agent sees anthropic quota; Gemini agent does not
	const claudeBlockers = admissionBlockers({ kind: "agent", model: "claude-sonnet-5-6" }, cap);
	assert.equal(claudeBlockers.length, 1);
	assert.match(claudeBlockers[0], /anthropic model quota/i);
	assert.deepEqual(admissionBlockers({ kind: "agent", model: "gemini-4-helium" }, cap), []);
});

test("readQuotaPressure reads local log_state and telemetry spans and clears after reset", () => {
	const home = mkdtempSync(join(tmpdir(), "cap-quota-"));
	try {
		stateDb(home);
		const now = 1_700_000_000_000;
		append("quota", { kind: "exhausted", provider: "google", resetsAt: now + 30_000, at: now - 1000 }, home, now - 1000);
		const tel = new DatabaseSync(join(home, "telemetry.sqlite"));
		tel.exec("CREATE TABLE telemetry_spans (started_us INTEGER, attributes TEXT)");
		tel.prepare("INSERT INTO telemetry_spans (started_us, attributes) VALUES (?, ?)").run(
			now * 1000,
			JSON.stringify({
				"quota.unified.5h.status": "rejected",
				"quota.unified.5h.utilization": 1,
				"quota.unified.5h.reset": Math.floor((now + 60_000) / 1000),
				"quota.unified.overage.in.use": "false",
			}),
		);
		tel.close();

		const active = readQuotaPressure(home, now);
		assert.ok(active.google);
		assert.ok(active.anthropic);
		// After reset windows pass, both clear automatically
		assert.deepEqual(readQuotaPressure(home, now + 120_000), {});
		// Explicit cleared row clears google before resetsAt
		append("quota", { kind: "cleared", provider: "google", at: now + 1000 }, home, now + 1000);
		const afterClear = readQuotaPressure(home, now + 2000);
		assert.equal(afterClear.google, undefined);
		assert.ok(afterClear.anthropic);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("workerPath appends existing user tool directories without overriding caller PATH", () => {
	const existing = new Set([
		"/Users/tester/.bun/bin",
		"/Users/tester/.local/bin",
		"/Users/tester/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS",
		"/opt/homebrew/bin",
	]);
	const out = workerPath("/custom/bin:/usr/bin:/opt/homebrew/bin", {
		home: "/Users/tester",
		platform: "darwin",
		dirExists: (p) => existing.has(p),
	});
	assert.deepEqual(out.split(":"), [
		"/custom/bin",
		"/usr/bin",
		"/opt/homebrew/bin",
		"/Users/tester/.bun/bin",
		"/Users/tester/.local/bin",
		"/Users/tester/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS",
	]);

	// Linux skips darwin-only dirs and nonexistent paths.
	const linuxOut = workerPath("/usr/bin", {
		home: "/home/tester",
		platform: "linux",
		dirExists: (p) => p === "/home/tester/.bun/bin",
	});
	assert.equal(linuxOut, "/usr/bin:/home/tester/.bun/bin");
});
