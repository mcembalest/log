import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { auditTestInventory } from "./test-inventory.ts";

const ROOT = resolve(import.meta.dirname, "..");

describe("scripts/test-inventory.ts", () => {
	test("accounts for 100% of test suites in this repo including worker Node suites and all web suites", () => {
		const audit = auditTestInventory(ROOT);
		assert.equal(audit.ok, true, `unassigned=${audit.unassigned.join(",")} missing=${audit.missingExplicit.join(",")}`);
		assert.deepEqual(audit.unassigned, []);
		assert.deepEqual(audit.missingExplicit, []);
		// Previously omitted worker Node suites must be included.
		assert.ok(audit.node.includes("workers/jobs-lifecycle.test.ts"));
		assert.ok(audit.node.includes("workers/jobs-worktree.test.ts"));
		assert.ok(audit.node.includes("workers/local-compute.test.ts"));
		assert.ok(audit.node.includes("scripts/docs/dev.test.ts"));
		assert.ok(audit.node.includes("scripts/docs/preview.test.mjs"));
		// All web suites must be included (src/, demo/, scripts/, vite config).
		assert.ok(audit.web.length >= 13, `expected >= 13 web test files, got ${audit.web.length}`);
		assert.ok(audit.web.includes("web/src/components/active-places.test.ts"));
		assert.ok(audit.web.includes("web/src/components/explorer/visual-grammar.test.ts"));
		assert.ok(audit.web.includes("web/src/lib/multiplicity.test.ts"));
		assert.ok(audit.web.includes("web/demo/shim.test.ts"));
		assert.ok(audit.web.includes("web/scripts/preview-loop.test.ts"));
		assert.ok(audit.web.includes("web/vite-worktree.test.ts"));
	});

	test("fails closed when an unassigned test file exists", () => {
		const tmp = mkdtempSync(join(tmpdir(), "test-inv-"));
		try {
			mkdirSync(join(tmp, "workers"), { recursive: true });
			mkdirSync(join(tmp, "scripts"), { recursive: true });
			mkdirSync(join(tmp, "orphan"), { recursive: true });
			writeFileSync(join(tmp, "workers/runner.test.ts"), "");
			writeFileSync(join(tmp, "workers/capacity.test.ts"), "");
			writeFileSync(join(tmp, "scripts/deploy.test.ts"), "");
			writeFileSync(join(tmp, "orphan/forgotten.test.ts"), "");

			const audit = auditTestInventory(tmp);
			assert.equal(audit.ok, false);
			assert.deepEqual(audit.unassigned, ["orphan/forgotten.test.ts"]);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	test("fails closed when an explicit test suite is missing", () => {
		const tmp = mkdtempSync(join(tmpdir(), "test-inv-miss-"));
		try {
			mkdirSync(join(tmp, "server"), { recursive: true });
			writeFileSync(join(tmp, "server/sample.test.ts"), "");

			const audit = auditTestInventory(tmp);
			assert.equal(audit.ok, false);
			assert.ok(audit.missingExplicit.includes("scripts/deploy.test.ts"));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});
