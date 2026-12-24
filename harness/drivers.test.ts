import { installation } from "../server/installation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drivers, geminiWorkerModelId, isGeminiWorkerModel, notReady } from "./drivers.ts";
import { MODELS } from "./models.ts";

test("workers and nightly include Claude (AP/Personal) and Gemini Helium/Neon (AP/Personal) with accurate badges and readiness", () => {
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
			geminiReady: { ap: true, personal: true },
		});

		for (const row of [d.workers, d.nightly]) {
			const ap = row.options.filter((o) => o.id.endsWith(":ap"));
			const personal = row.options.filter((o) => o.id.endsWith(":personal"));
			assert.equal(ap.length, 5);
			assert.equal(personal.length, 5);
			assert.deepEqual(ap.map((o) => o.id), ["sonnet:ap", "opus:ap", "haiku:ap", "helium:ap", "neon:ap"]);
			assert.deepEqual(personal.map((o) => o.id), ["sonnet:personal", "opus:personal", "haiku:personal", "helium:personal", "neon:personal"]);
			for (const o of ap) {
				assert.equal(o.who, "AP");
				assert.equal(o.ready, true);
				assert.equal(o.quota, isGeminiWorkerModel(o.id.split(":")[0]) ? "api-key" : "claude");
			}
			for (const o of personal) {
				assert.equal(o.who, "Personal");
				assert.equal(o.ready, true);
				assert.equal(o.quota, isGeminiWorkerModel(o.id.split(":")[0]) ? "api-key" : "claude-personal");
			}
		}

		assert.equal(geminiWorkerModelId("helium"), "gemini-4-helium");
		assert.equal(geminiWorkerModelId("neon"), "gemini-4-neon");
		assert.equal(isGeminiWorkerModel("helium"), true);
		assert.equal(isGeminiWorkerModel("neon"), true);
		assert.equal(isGeminiWorkerModel("opus"), false);

		const opusAp = d.threads.options.find((o) => o.id === "Opus:ap");
		assert.equal(opusAp?.who, "AP");

		assert.equal(notReady({ "workers.account": "ap" }, authPath, (a) => a === "ap", () => true, dir), undefined);
		assert.ok((notReady({ "workers.account": "ap" }, authPath, () => false, () => true, dir) ?? "").includes(installation.claudeWork));
		assert.equal(notReady({ "workers.model": "helium", "workers.account": "ap" }, authPath, () => false, (a) => a === "ap", dir), undefined);
		assert.ok((notReady({ "workers.model": "neon", "workers.account": "personal" }, authPath, () => true, () => false, dir) ?? "").includes(installation.geminiPersonal));
		assert.ok((notReady({ "nightly.model": "helium", "nightly.account": "ap" }, authPath, () => true, () => false, dir) ?? "").includes(installation.geminiWork));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
