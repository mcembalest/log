import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { classifyFastTrack } from "./fast-edit.ts";

describe("scripts/fast-edit.ts eligibility guard", () => {
	test("fast-tracks tiny reversible docs/SVG/README edits", () => {
		const r = classifyFastTrack(["web/src/components/teach/thread-map.svg", "docs/index.html"], 18);
		assert.equal(r.eligible, true);
		assert.equal(r.kind, "docs");
	});

	test("fast-tracks tiny reversible web UI edits", () => {
		const r = classifyFastTrack(["web/src/components/ToposShell.tsx"], 24);
		assert.equal(r.eligible, true);
		assert.equal(r.kind, "docs"); // grounded docs input too
		const r2 = classifyFastTrack(["web/src/components/App.tsx"], 24);
		assert.equal(r2.eligible, true);
		assert.equal(r2.kind, "web");
	});

	test("refuses fast-track for protected CI, auth, edge, lockfile, or oversized changes", () => {
		assert.equal(classifyFastTrack([".github/workflows/public.yml"], 10).eligible, false);
		assert.equal(classifyFastTrack(["server/mcp-edge.ts"], 5).eligible, false);
		assert.equal(classifyFastTrack(["package.json"], 2).eligible, false);
		assert.equal(classifyFastTrack(["scripts/deploy.ts"], 12).eligible, false);
		assert.equal(classifyFastTrack(["README.md"], 400).eligible, false);
		assert.equal(
			classifyFastTrack(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts", "i.ts"], 9).eligible,
			false,
		);
	});
});
