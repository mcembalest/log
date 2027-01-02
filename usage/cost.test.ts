import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODELS } from "../harness/models.ts";
import { COMPACT_AT, compaction } from "./cost.ts";
import { price } from "./claudecode.ts";
import { jobCosts, readJobs } from "./cost-items.ts";
import { dailyCost, jobRuns } from "./costhistory.ts";

test("every model threads can run on compacts at the same size", () => {
	assert.equal(COMPACT_AT, 400_000);
	for (const m of Object.values(MODELS)) assert.ok(compaction.modelOverrides[`${m.provider}/${m.modelId}`], `${m.modelId} has no compaction band`);
});

test("a runner job's calls are its own: sessions from its progress, a stopped job priced by its calls", () => {
	const base = mkdtempSync(join(tmpdir(), "usage-jobs-"));
	try {
		const jobsDir = join(base, "jobs"), root = join(base, "projects"), id = "run-20270101-120000-abc123", at = Date.now();
		mkdirSync(jobsDir);
		mkdirSync(join(root, "p"), { recursive: true });
		writeFileSync(join(jobsDir, `${id}.json`), JSON.stringify({ id, name: "n", outcome: "stopped", start: at - 5000, end: at + 5000, runs: [{ start: at - 5000 }], progress: { sessionId: "s1" } }));
		const usage = { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
		writeFileSync(join(root, "p", "s1.jsonl"), `${JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), sessionId: "s1", cwd: "/w", message: { id: "m1", model: "claude-haiku-5-5", usage, content: [] } })}\n`);
		const { cost } = jobCosts(readJobs(jobsDir), { jobsDir, claudeRoot: root } as any);
		assert.equal((cost as Record<string, number>)[id], Math.round(price("claude-haiku-5-5", { input: 1000, output: 1000 })! * 1e4) / 1e4);
		assert.equal(jobRuns(jobsDir).get("s1")?.[0]?.name, "n");
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("job files and moments are read at their JSON boundary: non-objects, id-less records and malformed moments are skipped", () => {
	const base = mkdtempSync(join(tmpdir(), "usage-boundary-"));
	try {
		const jobsDir = join(base, "jobs");
		mkdirSync(jobsDir);
		const file = (name: string, text: string) => writeFileSync(join(jobsDir, name), text);
		for (const [name, text] of [["num.json", "5"], ["arr.json", "[1]"], ["str.json", '"s"'], ["null.json", "null"], ["bad.json", "{"]]) file(name, text);
		// No id: not a job for the pills, but its session's runs still count for sourceOf (as before).
		file("noid.json", JSON.stringify({ name: "noid", start: 5, usage: { sessions: ["s9"] } }));
		file("good.json", JSON.stringify({ id: "j", name: "BRIEF-x", start: 2, runs: [{ start: 1 }, null, { start: "x" }], usage: { sessions: ["s1"] } }));
		file("prog.json", JSON.stringify({ id: "k", start: 3, progress: { sessionId: "s2" } }));
		assert.deepEqual(readJobs(jobsDir).map((j) => j.id).sort(), ["j", "k"]);
		assert.deepEqual(readJobs(jobsDir).find((j) => j.id === "k")?.usage, { sessions: ["s2"] });
		assert.deepEqual(Object.fromEntries(jobRuns(jobsDir)), { s1: [{ start: 1, name: "x" }], s2: [{ start: 3, name: "prog" }], s9: [{ start: 5, name: "noid" }] });

		const data = { calls: [], compactions: [], titles: { 1: "main" }, compactionCalls: { since: Infinity, list: [], warm: [] }, snaps: [], ledger: {} };
		const moments = [{ date: "2027-01-01", title: "kept", note: "n" }, { date: 5, title: "no" }, "str", null, [1], { date: "2027-01-02" }];
		const out = dailyCost({ data, claude: [], moments, momentsMeta: {}, windowDays: 0, now: Date.parse("2027-01-03T12:00:00Z") });
		assert.deepEqual(out.moments, [{ date: "2027-01-01", title: "kept", note: "n" }]);
		assert.notEqual(out.moments[0], moments[0], "served moments are copies");
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});
