import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	detectWorkerOrphans,
	parseEtimeMs,
	parseLaunchctlList,
	parseLsofCwd,
	parsePsOutput,
	type OsProcess,
} from "../workers/process-tree.ts";
import { serveHealth } from "./health.ts";
import { putJobRun } from "./runs.ts";
import { stateDb } from "./state.ts";

test("process-tree parsers handle POSIX etime, ps, launchctl list, and lsof cwd formats", () => {
	assert.equal(parseEtimeMs("00:00"), 0);
	assert.equal(parseEtimeMs("05:12"), (5 * 60 + 12) * 1_000);
	assert.equal(parseEtimeMs("02:03:04"), (2 * 3600 + 3 * 60 + 4) * 1_000);
	assert.equal(parseEtimeMs("11-05:10:00"), (11 * 86400 + 5 * 3600 + 10 * 60) * 1_000);
	assert.equal(parseEtimeMs("bad"), undefined);

	const ps = parsePsOutput([
		"  101     1   101   501    01:02:03 /usr/bin/python3 script.py --token=sk-secret-123",
		"  102   101   101   501       00:30 /bin/sleep 60",
	].join("\n"));
	assert.equal(ps.length, 2);
	assert.deepEqual(ps[0], {
		pid: 101,
		ppid: 1,
		pgid: 101,
		uid: 501,
		ageMs: 3723_000,
		command: "/usr/bin/python3 script.py --token=sk-secret-123",
	});

	const lc = parseLaunchctlList("PID\tStatus\tLabel\n-\t0\tcom.example.idle\n4321\t0\tcom.example.service\n");
	assert.deepEqual([...lc], [4321]);

	const cwds = parseLsofCwd("p101\nfcwd\nn/tmp/workers/proj-a\np202\nfcwd\nn/tmp/other\n");
	assert.equal(cwds.get(101), "/tmp/workers/proj-a");
	assert.equal(cwds.get(202), "/tmp/other");
});

test("detectWorkerOrphans deterministically flags only unmatched long-running PPID-1 processes under workersRoot", () => {
	const home = mkdtempSync(join(tmpdir(), "orphan-detect-"));
	const workersRoot = "/tmp/synthetic-workers";
	try {
		stateDb(home);
		// Active rexcel job owns runner pid 2001 and child/pgid 2002.
		putJobRun({ id: "run-active", runner: "structured", outcome: "running", pid: 2001, child: 2002, pgid: 2002 }, home);
		// Settled rexcel job is no longer active (must NOT shield a leaked pid 3001).
		putJobRun({ id: "run-done", runner: "structured", outcome: "DONE", end: Date.now() - 10_000, pid: 3000, child: 3001, pgid: 3001 }, home);
		// Dead runner (pid 3099 not in ps snapshot) must NOT shield a stranded child 3002.
		putJobRun({ id: "run-dead", runner: "structured", outcome: "running", pid: 3099, child: 3002, pgid: 3002 }, home);

		const processes: OsProcess[] = [
			// Matched active runner + child PGID member -> excluded
			{ pid: 2001, ppid: 1, pgid: 2001, uid: 501, ageMs: 3_600_000, command: "bun runner.ts exec run-active", cwd: `${workersRoot}/proj-active` },
			{ pid: 2002, ppid: 1, pgid: 2002, uid: 501, ageMs: 3_600_000, command: "/usr/bin/python3 train.py", cwd: `${workersRoot}/proj-active` },
			{ pid: 2003, ppid: 1, pgid: 2002, uid: 501, ageMs: 3_600_000, command: "/usr/bin/python3 worker.py", cwd: `${workersRoot}/proj-active` },
			// Known launchd service -> excluded
			{ pid: 2100, ppid: 1, pgid: 2100, uid: 501, ageMs: 9_000_000, command: "/usr/local/bin/daemon", cwd: `${workersRoot}/proj-daemon` },
			// Non-PPID-1 child -> excluded
			{ pid: 2200, ppid: 2100, pgid: 2100, uid: 501, ageMs: 9_000_000, command: "/usr/bin/python3 child.py", cwd: `${workersRoot}/proj-child` },
			// Short-lived PPID-1 under workersRoot -> excluded
			{ pid: 2300, ppid: 1, pgid: 2300, uid: 501, ageMs: 30_000, command: "/usr/bin/python3 quick.py", cwd: `${workersRoot}/proj-short` },
			// Unrelated PPID-1 outside workersRoot -> excluded
			{ pid: 2400, ppid: 1, pgid: 2400, uid: 501, ageMs: 9_000_000, command: "/usr/bin/python3 other.py", cwd: "/tmp/unrelated-project" },
			// Exact workersRoot (not under workersRoot/*) with unrelated cmd -> excluded
			{ pid: 2500, ppid: 1, pgid: 2500, uid: 501, ageMs: 9_000_000, command: "/bin/zsh", cwd: workersRoot },
			// Different UID -> excluded
			{ pid: 2600, ppid: 1, pgid: 2600, uid: 0, ageMs: 9_000_000, command: "/usr/bin/python3 root.py", cwd: `${workersRoot}/proj-root` },
			// True orphan 1: matched by cwd + command (secret arg must NOT leak!)
			{ pid: 3001, ppid: 1, pgid: 3001, uid: 501, ageMs: 86_400_000, command: `/usr/bin/python3 ${workersRoot}/proj-alpha/run.py --token=sk-live-secret`, cwd: `${workersRoot}/proj-alpha` },
			// True orphan 2: matched by command only (cwd is /tmp), former runner dead
			{ pid: 3002, ppid: 1, pgid: 3002, uid: 501, ageMs: 1_200_000, command: `node ${workersRoot}/proj-beta/worker.mjs`, cwd: "/tmp" },
		];

		const report = detectWorkerOrphans(home, {
			workersRoot,
			minAgeMs: 600_000,
			uid: 501,
			processes,
			launchdPids: new Set([2100]),
			skipCache: true,
		});

		assert.equal(report.count, 2);
		assert.deepEqual(report.orphans, [
			{ pid: 3001, ppid: 1, pgid: 3001, ageMs: 86_400_000, command: "python3", subdir: "proj-alpha", matchedBy: "both" },
			{ pid: 3002, ppid: 1, pgid: 3002, ageMs: 1_200_000, command: "node", subdir: "proj-beta", matchedBy: "command" },
		]);
		assert.doesNotMatch(JSON.stringify(report), /sk-live-secret/);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("detectWorkerOrphans does not create files in an empty home and serveHealth includes orphan report", () => {
	const empty = mkdtempSync(join(tmpdir(), "orphan-empty-"));
	try {
		const r = detectWorkerOrphans(empty, { workersRoot: join(empty, "missing-workers"), skipCache: true });
		assert.deepEqual(r, { count: 0, minAgeMs: 600_000, orphans: [] });
		assert.deepEqual(readdirSync(empty), []);
	} finally {
		rmSync(empty, { recursive: true, force: true });
	}

	const home = mkdtempSync(join(tmpdir(), "health-orphans-"));
	const dir = mkdtempSync(join(tmpdir(), "health-dir-"));
	try {
		writeFileSync(join(dir, "release.json"), JSON.stringify({
			releaseId: "20261225-000000-000-abcdef1",
			sha: "abcdef1234567890",
			instanceSha: "1234567890abcdef",
			clientBuild: "index-test.js",
			runtimeSha256: "0".repeat(64),
			depsHash: "1".repeat(16),
			schemaVersion: 3,
			settingsGeneration: 1,
		}));
		let statusCode = 0;
		let body = "";
		const res = {
			writeHead(code: number) { statusCode = code; },
			end(chunk: string) { body = chunk; },
		} as unknown as ServerResponse;

		serveHealth(res, {
			dir,
			home,
			startedAt: Date.now() - 1000,
			failure: null,
			plugins: { failed: () => [], names: () => [] },
			orphans: {
				workersRoot: "/tmp/synthetic-workers",
				minAgeMs: 600_000,
				uid: 501,
				launchdPids: new Set(),
				skipCache: true,
				processes: [
					{ pid: 4001, ppid: 1, pgid: 4001, uid: 501, ageMs: 900_000, command: "python3 run.py", cwd: "/tmp/synthetic-workers/proj-z" },
				],
			},
		});
		assert.equal(statusCode, 200);
		const parsed = JSON.parse(body);
		assert.equal(parsed.orphans.count, 1);
		assert.deepEqual(parsed.orphans.orphans[0], {
			pid: 4001,
			ppid: 1,
			pgid: 4001,
			ageMs: 900_000,
			command: "python3",
			subdir: "proj-z",
			matchedBy: "cwd",
		});
	} finally {
		rmSync(home, { recursive: true, force: true });
		rmSync(dir, { recursive: true, force: true });
	}
});
