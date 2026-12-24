import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInstallation, isRelay } from "./installation.ts";

test("an optional profile selects names without permitting arbitrary keys or invalid values", () => {
	const root = mkdtempSync(join(tmpdir(), "profile-test-"));
	try {
		const path = join(root, "profile.json");
		assert.equal(readInstallation(path).launchPrefix, "local.log.");
		writeFileSync(path, JSON.stringify({ launchPrefix: "demo.app.", geminiWork: "example-worker" }));
		const profile = readInstallation(path);
		assert.equal(profile.geminiWork, "example-worker");
		assert.equal(profile.launchPrefix, "demo.app.");
		for (const invalid of [{token:"secret"}, {launchPrefix:"../"}, {claudeWork:""}, {legacyName:2},null]) {
			writeFileSync(path, JSON.stringify(invalid));
			assert.throws(() => readInstallation(path));
		}
		assert.ok(isRelay("[From a thread]"));
		assert.ok(isRelay("Not the user speaking"));
		assert.ok(!isRelay("From a book"));
	} finally { rmSync(root,{recursive:true,force:true}); }
});
