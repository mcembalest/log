import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import {
	changedKeys,
	failure,
	formatReport,
	type LoopReport,
	nodeBinary,
	parseArgs,
	PHASE_NAMES,
	type PhaseResult,
	phases,
	PROFILES,
	selectPhases,
	snapshot,
	stats,
	summarize,
	timeLoop,
} from "./timeit-loop.ts";

const ROOT = resolve(import.meta.dirname, "..");

describe("timeit-loop", () => {
	test("arguments fail closed", () => {
		assert.deepEqual(parseArgs([]), { runs: 1, only: [], json: false, list: false });
		assert.deepEqual(parseArgs(["--runs", "3", "--phase", "docs:check", "--json"]), { runs: 3, only: ["docs:check"], json: true, list: false });
		for (const bad of [["--runs", "0"], ["--runs", "1.5"], ["--runs"], ["--phase", "deploy"], ["--write"]]) assert.equal(typeof parseArgs(bad), "string", bad.join(" "));
	});

	test("--phases and --profile add phases, in run order, and fail closed on anything unknown", () => {
		assert.deepEqual(parseArgs(["--phases", "docs:check,change-scope", "--phase", "change-scope"]), { runs: 1, only: ["docs:check", "change-scope"], json: false, list: false });
		assert.deepEqual(parseArgs(["--profile", "docs", "--json"]), { runs: 1, only: [], profile: "docs", json: true, list: false });
		assert.deepEqual(parseArgs(["--profile", "tests", "--profile", "tests"]), { runs: 1, only: [], profile: "tests", json: false, list: false });
		for (const bad of [
			["--phases"],
			["--phases", ""],
			["--phases", "change-scope,"],
			["--phases", "change-scope,,docs:check"],
			["--phases", "change-scope,deploy"],
			["--profile"],
			["--profile", "everything"],
			["--profile", "toString"],
			["--profile", "docs", "--profile", "quick"],
		])
			assert.equal(typeof parseArgs(bad), "string", bad.join(" "));

		assert.deepEqual(selectPhases(), [...PHASE_NAMES]);
		assert.deepEqual(selectPhases(["scripts/change-scope.test.ts", "change-scope"]), ["change-scope", "scripts/change-scope.test.ts"]);
		assert.deepEqual(selectPhases(["fast-edit:usage"], "tests"), ["scripts/docs/data.test.ts", "scripts/change-scope.test.ts", "fast-edit:usage"]);
		assert.deepEqual(selectPhases([], "all"), [...PHASE_NAMES]);
		for (const [name, members] of Object.entries(PROFILES)) {
			assert.ok(members.length > 0, name);
			for (const m of members) assert.ok((PHASE_NAMES as readonly string[]).includes(m), `${name}: ${m}`);
		}
		assert.deepEqual(selectPhases([], "quick"), ["change-scope", "docs:check", "fast-edit:usage"]);
	});

	test("the phases are the named dev-loop steps, and docs:check is skipped without its tools", () => {
		const opts = { root: ROOT, base: "a".repeat(40), head: "b".repeat(40), node: "/opt/node", webModules: false };
		assert.deepEqual(phases({ ...opts, bun: true }).map((p) => p.name), [...PHASE_NAMES]);
		assert.match(phases({ ...opts, bun: false }).find((p) => p.name === "docs:check")!.missing!, /bun/);
		assert.match(phases({ ...opts, bun: true }).find((p) => p.name === "docs:check")!.missing!, /web\/node_modules/);
		// Read-only commands only: --check never writes the generated docs.
		const docs = phases({ ...opts, bun: true, webModules: true }).find((p) => p.name === "docs:check")!;
		assert.equal(docs.missing, undefined);
		assert.deepEqual(docs.steps[0], ["bun", "scripts/build-docs.ts", "--check"]);
	});

	test("Node-only commands run under node, even when bun runs the script", () => {
		assert.equal(nodeBinary({ node: "24.0.0" }, "/opt/node", () => false), "/opt/node");
		const underBun = (installed: boolean) => nodeBinary({ node: "24.0.0", bun: "1.3.0" }, "/opt/bun", (cmd) => installed && cmd === "node");
		assert.equal(underBun(true), "node");
		assert.equal(underBun(false), undefined);

		const opts = { root: ROOT, base: "a".repeat(40), head: "b".repeat(40), bun: true, webModules: true };
		const [scope, docs, dataSuite, scopeSuite, fastEdit] = phases({ ...opts, node: underBun(true) });
		assert.equal(scope.steps[0][0], "bun");
		assert.deepEqual(docs.steps.map((s) => s[0]), ["bun", "node", "node"]);
		assert.deepEqual([dataSuite, scopeSuite].map((p) => p.steps[0][0]), ["node", "node"]);
		// fast-edit without a subcommand: its usage error, the only exit that counts as a pass for it.
		assert.deepEqual(fastEdit.steps, [["bun", "scripts/fast-edit.ts"]]);
		assert.equal(fastEdit.expectExit, 2);
		// Without node, the phases that need it are skipped and the ones bun runs still run.
		assert.deepEqual(phases({ ...opts, node: underBun(false) }).map((p) => p.missing), [undefined, ...Array(3).fill("node is not installed"), undefined]);
	});

	test("stats, failure reasons and change detection", () => {
		assert.deepEqual(stats([30, 10, 20]), { minMs: 10, medianMs: 20, maxMs: 30 });
		assert.deepEqual(stats([4, 1, 3, 2]), { minMs: 1, medianMs: 2.5, maxMs: 4 });
		assert.equal(stats([]), undefined);
		assert.equal(failure("ok 1 - a\n    not ok 2 - b\n# fail 1\n"), "not ok 2 - b");
		assert.equal(failure("one\ntwo\nthree\nfour\n"), "two | three | four");
		assert.deepEqual(changedKeys(new Map([["HEAD", "x"], ["a", "1"]]), new Map([["HEAD", "y"], ["a", "1"], ["b", "2"]])), ["HEAD", "b"]);
	});

	test("each phase's share of one pass, and the bottleneck", () => {
		const phase = (name: string, more: Partial<PhaseResult>): PhaseResult => ({ name, status: "ok", runsMs: [], commands: [], steps: [], ...more });
		const { phases: shared, totalMs, bottleneck } = summarize([
			phase("a", { runsMs: [100, 300], medianMs: 200 }),
			phase("b", { runsMs: [600], medianMs: 600 }),
			phase("c", { status: "skipped", reason: "bun is not installed" }),
			// A failure counts the time it took to fail.
			phase("d", { status: "failed", runsMs: [200] }),
		]);
		assert.equal(totalMs, 1000);
		assert.deepEqual(shared.map((p) => p.pct), [20, 60, undefined, 20]);
		assert.deepEqual(bottleneck, { name: "b", pct: 60 });
		assert.deepEqual(summarize([phase("c", { status: "skipped" })]), { phases: [phase("c", { status: "skipped" })], totalMs: 0 });
		assert.deepEqual(summarize([phase("z", { runsMs: [0], medianMs: 0 })]).phases[0].pct, 0);
	});

	test("the table shows shares, the steps of a phase of several commands, the total and the bottleneck", () => {
		const report: LoopReport = {
			schema: 2,
			root: ROOT,
			head: "b".repeat(40),
			base: "a".repeat(40),
			runtime: "bun",
			runs: 1,
			readOnly: true,
			changed: [],
			profile: "docs",
			selected: ["change-scope", "docs:check"],
			totalMs: 4000,
			wallMs: 4500,
			bottleneck: { name: "docs:check", pct: 75 },
			phases: [
				{ name: "change-scope", status: "ok", runsMs: [1000], medianMs: 1000, minMs: 1000, maxMs: 1000, commands: ["bun scripts/change-scope.ts"], steps: [{ command: "bun scripts/change-scope.ts", runsMs: [1000], medianMs: 1000 }], pct: 25 },
				{
					name: "docs:check",
					status: "ok",
					runsMs: [3000],
					medianMs: 3000,
					minMs: 3000,
					maxMs: 3000,
					commands: ["bun scripts/build-docs.ts --check", "node --check scripts/docs/client.js"],
					steps: [
						{ command: "bun scripts/build-docs.ts --check", runsMs: [2900], medianMs: 2900 },
						{ command: "node --check scripts/docs/client.js", runsMs: [100], medianMs: 100 },
					],
					pct: 75,
				},
			],
		};
		const text = formatReport(report);
		assert.match(text, /profile docs/);
		assert.match(text, /phase +status +median +min +max +share/);
		assert.match(text, /change-scope +ok +1\.00s +1\.00s +1\.00s +25\.0%/);
		assert.match(text, /\n {4} *2\.90s {2}bun scripts\/build-docs\.ts --check\n/);
		// A one-command phase doesn't repeat its command.
		assert.doesNotMatch(text, /s {2}bun scripts\/change-scope\.ts/);
		assert.match(text, /total 4\.00s per pass, wall 4\.50s; bottleneck docs:check \(75\.0%\)/);
		assert.match(text, /read-only: no change/);
		assert.match(formatReport({ ...report, readOnly: false, changed: ["HEAD"] }), /NOT read-only: changed HEAD/);
	});

	test("the snapshot sees a new fast/* branch, which fast-edit start would make", () => {
		const dir = mkdtempSync(join(tmpdir(), "timeit-loop-test-"));
		try {
			const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
			const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env, stdio: "ignore" });
			git("init", "-q", "-b", "main");
			git("-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "x");
			const before = snapshot(dir);
			git("branch", "other");
			assert.deepEqual(changedKeys(before, snapshot(dir)), [], "another session's branch is not this run's doing");
			git("branch", "fast/x");
			assert.deepEqual(changedKeys(before, snapshot(dir)), ["fast/* branches"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a real run times change-scope and leaves HEAD, the worktree and the generated docs alone", () => {
		const before = snapshot(ROOT);
		const report = timeLoop({ only: ["change-scope"], runs: 2 });
		assert.deepEqual(changedKeys(before, snapshot(ROOT)), []);
		assert.equal(report.readOnly, true);
		assert.equal(report.head, execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim());
		const [phase] = report.phases;
		assert.equal(phase.name, "change-scope");
		assert.equal(phase.status, "ok", phase.reason ?? "change-scope did not pass");
		assert.equal(phase.runsMs.length, 2);
		assert.ok(phase.minMs! > 0 && phase.minMs! <= phase.medianMs! && phase.medianMs! <= phase.maxMs!);
		assert.deepEqual(phase.steps.map((s) => s.runsMs.length), [2]);
		assert.equal(phase.pct, 100);
		assert.deepEqual(report.bottleneck, { name: "change-scope", pct: 100 });
		assert.ok(report.wallMs >= report.totalMs);
	});

	test("the CLI's JSON report has a stable shape, and the run changes nothing", () => {
		const before = snapshot(ROOT);
		const cli = (...args: string[]) => spawnSync(nodeBinary() ?? "node", ["--experimental-strip-types", "--no-warnings", "scripts/timeit-loop.ts", ...args], { cwd: ROOT, encoding: "utf8" });
		const r = cli("--phases", "fast-edit:usage,change-scope", "--json");
		assert.equal(r.status, 0, r.stderr);
		const report = JSON.parse(r.stdout) as LoopReport;
		assert.deepEqual(Object.keys(report).sort(), ["base", "bottleneck", "changed", "head", "phases", "readOnly", "root", "runs", "runtime", "schema", "selected", "totalMs", "wallMs"]);
		assert.equal(report.schema, 2);
		assert.equal(report.readOnly, true);
		assert.deepEqual(report.changed, []);
		assert.deepEqual(report.selected, ["change-scope", "fast-edit:usage"]);
		assert.deepEqual(report.phases.map((p) => [p.name, p.status]), [["change-scope", "ok"], ["fast-edit:usage", "ok"]]);
		assert.equal(report.phases[1].exitCode, 2);
		for (const p of report.phases) {
			assert.ok(typeof p.medianMs === "number" && p.medianMs > 0, p.name);
			assert.ok(typeof p.pct === "number" && p.pct >= 0 && p.pct <= 100, p.name);
			assert.deepEqual(p.steps.map((s) => s.command), p.commands);
			for (const s of p.steps) assert.ok(typeof s.medianMs === "number" && s.runsMs.length === 1);
		}
		assert.ok(Math.abs(report.phases.reduce((sum, p) => sum + p.pct!, 0) - 100) < 0.2);
		assert.ok(report.totalMs > 0 && report.wallMs >= report.totalMs);
		assert.ok(report.phases.some((p) => p.name === report.bottleneck!.name && p.pct === report.bottleneck!.pct));

		const listed = cli("--list", "--profile", "tests", "--json");
		assert.equal(listed.status, 0, listed.stderr);
		assert.deepEqual((JSON.parse(listed.stdout) as { name: string }[]).map((p) => p.name), [...PROFILES.tests]);

		const bad = cli("--profile", "nope");
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /unknown profile "nope"; one of quick, docs, tests, all\nUsage: /);
		assert.equal(bad.stdout, "");
		assert.deepEqual(changedKeys(before, snapshot(ROOT)), []);
	});
});
