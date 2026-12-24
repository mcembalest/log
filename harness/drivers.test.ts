import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drivers, notReady } from "./drivers.ts";
import { MODELS } from "./models.ts";

test("workers and nightly keep AP options labeled AP even when interactive ~/.claude.json is personal", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-drivers-"));
	try {
		const authPath = join(dir, "auth.json");
		const claudeJson = join(dir, ".claude.json");
		writeFileSync(authPath, JSON.stringify({ anthropic: { type: "oauth" }, "anthropic-personal": { type: "oauth" } }));
		writeFileSync(claudeJson, JSON.stringify({ oauthAccount: { emailAddress: "personal@example.com" } }));

		const d = drivers({
			home: dir,
			models: MODELS,
			model: "NeonApi",
			neonPlan: "pro",
			plans: ["pro", "key"],
			authPath,
			claudeJson,
			workerReady: { ap: true, personal: true },
		});

		for (const row of [d.workers, d.nightly]) {
			const ap = row.options.filter((o) => o.id.endsWith(":ap"));
			const personal = row.options.filter((o) => o.id.endsWith(":personal"));
			assert.equal(ap.length, 3);
			assert.equal(personal.length, 3);
			assert.ok(ap.every((o) => o.who === "AP" && o.quota === "claude" && o.ready === true));
			assert.ok(personal.every((o) => o.who === "Personal" && o.quota === "claude-personal" && o.ready === true));
		}

		const opusAp = d.threads.options.find((o) => o.id === "Opus:ap");
		assert.equal(opusAp?.who, "AP");

		assert.equal(notReady({ "workers.account": "ap" }, authPath, (a) => a === "ap"), undefined);
		assert.match(notReady({ "workers.account": "ap" }, authPath, () => false) ?? "", /log-worker-claude/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
