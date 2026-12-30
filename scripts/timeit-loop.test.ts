import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { changedKeys, failure, parseArgs, PHASE_NAMES, phases, snapshot, stats, timeLoop } from "./timeit-loop.ts";

const ROOT = resolve(import.meta.dirname, "..");

describe("timeit-loop", () => {
	test("arguments fail closed", () => {
		assert.deepEqual(parseArgs([]), { runs: 1, only: [], json: false, list: false });
		assert.deepEqual(parseArgs(["--runs", "3", "--phase", "docs:check", "--json"]), { runs: 3, only: ["docs:check"], json: true, list: false });
		for (const bad of [["--runs", "0"], ["--runs", "1.5"], ["--runs"], ["--phase", "deploy"], ["--write"]]) assert.equal(typeof parseArgs(bad), "string", bad.join(" "));
	});

	test("the phases are the named dev-loop steps, and docs:check is skipped without its tools", () => {
		const opts = { root: ROOT, base: "a".repeat(40), head: "b".repeat(40), webModules: false };
		assert.deepEqual(phases({ ...opts, bun: true }).map((p) => p.name), [...PHASE_NAMES]);
		assert.match(phases({ ...opts, bun: false }).find((p) => p.name === "docs:check")!.missing!, /bun/);
		assert.match(phases({ ...opts, bun: true }).find((p) => p.name === "docs:check")!.missing!, /web\/node_modules/);
		// Read-only commands only: --check never writes the generated docs.
		const docs = phases({ ...opts, bun: true, webModules: true }).find((p) => p.name === "docs:check")!;
		assert.equal(docs.missing, undefined);
		assert.deepEqual(docs.steps[0], ["bun", "scripts/build-docs.ts", "--check"]);
	});

	test("stats, failure reasons and change detection", () => {
		assert.deepEqual(stats([30, 10, 20]), { minMs: 10, medianMs: 20, maxMs: 30 });
		assert.deepEqual(stats([4, 1, 3, 2]), { minMs: 1, medianMs: 2.5, maxMs: 4 });
		assert.equal(stats([]), undefined);
		assert.equal(failure("ok 1 - a\n    not ok 2 - b\n# fail 1\n"), "not ok 2 - b");
		assert.equal(failure("one\ntwo\nthree\nfour\n"), "two | three | four");
		assert.deepEqual(changedKeys(new Map([["HEAD", "x"], ["a", "1"]]), new Map([["HEAD", "y"], ["a", "1"], ["b", "2"]])), ["HEAD", "b"]);
	});

	test("a real run times change-scope and leaves HEAD, the worktree and the generated docs alone", () => {
		const before = snapshot(ROOT);
		const report = timeLoop({ only: ["change-scope"], runs: 2 });
		assert.deepEqual(changedKeys(before, snapshot(ROOT)), []);
		assert.equal(report.readOnly, true);
		assert.equal(report.head, execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim());
		const [phase] = report.phases;
		assert.equal(phase.name, "change-scope");
		assert.equal(phase.status, "ok", phase.reason);
		assert.equal(phase.runsMs.length, 2);
		assert.ok(phase.minMs! > 0 && phase.minMs! <= phase.medianMs! && phase.medianMs! <= phase.maxMs!);
	});
});
