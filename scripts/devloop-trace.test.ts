import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { formatSummaryLine, readEvents, recordStage, summarizeTrace } from "./devloop-trace.ts";

describe("scripts/devloop-trace.ts", () => {
	test("records full request->publish lifecycle and computes exact stage deltas", () => {
		const tmp = mkdtempSync(join(tmpdir(), "devloop-trace-"));
		const file = join(tmp, "traces.jsonl");
		try {
			const t0 = 1_700_000_000_000;
			recordStage("pr-109", "request", { ts: t0, label: "baseline", file });
			recordStage("pr-109", "admit", { ts: t0 + 300_000, file });
			recordStage("pr-109", "first_edit", { ts: t0 + 480_000, file });
			recordStage("pr-109", "preview", { ts: t0 + 500_000, file });
			recordStage("pr-109", "check", { ts: t0 + 520_000, file });
			recordStage("pr-109", "pr_open", { ts: t0 + 550_000, file });
			recordStage("pr-109", "merge", { ts: t0 + 673_000, file });
			recordStage("pr-109", "publish", { ts: t0 + 705_000, file });

			const events = readEvents(file);
			assert.equal(events.length, 8);
			const summary = summarizeTrace(events, "pr-109");
			assert.equal(summary.label, "baseline");
			assert.equal(summary.deltasMs.requestToAdmit, 300_000);
			assert.equal(summary.deltasMs.admitToFirstEdit, 180_000);
			assert.equal(summary.deltasMs.firstEditToPreview, 20_000);
			assert.equal(summary.deltasMs.previewToCheck, 20_000);
			assert.equal(summary.deltasMs.requestToPrOpen, 550_000);
			assert.equal(summary.deltasMs.prOpenToMerge, 123_000);
			assert.equal(summary.deltasMs.mergeToPublish, 32_000);
			assert.equal(summary.deltasMs.total, 705_000);

			const line = formatSummaryLine(summary);
			assert.match(line, /pr-109 \(baseline\):/);
			assert.match(line, /pr=9m10s/);
			assert.match(line, /total=11m45s/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});
