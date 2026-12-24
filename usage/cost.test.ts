import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODELS } from "../harness/models.ts";
import { COMPACT_AT, compaction } from "./cost.ts";
import { price } from "./claudecode.ts";
import { jobCosts, readJobs } from "./cost-items.ts";
import { jobRuns } from "./costhistory.ts";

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
		assert.equal(jobRuns(jobsDir).get("s1")[0].name, "n");
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});
