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

test("drivers surfaces verified vs unverified/stale org tags and flags org mismatches on worker rows", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-drivers-org-"));
	try {
		const authPath = join(dir, "auth.json");
		const claudeJson = join(dir, "claude.json");
		const personalJson = join(dir, "personal-claude.json");
		writeFileSync(authPath, JSON.stringify({ anthropic: { type: "oauth" } }));
		writeFileSync(claudeJson, JSON.stringify({ oauthAccount: { emailAddress: "personal@other.example", organizationUuid: "11111111-aaaa-bbbb-cccc-000000000001" } }));
		writeFileSync(personalJson, JSON.stringify({ oauthAccount: { emailAddress: "personal@other.example", organizationUuid: "11111111-aaaa-bbbb-cccc-000000000001" } }));

		// AP org has no known AP sign-in -> labeled (unverified), while Personal matches known personal sign-in -> verified.
		const ok = drivers({
			home: dir,
			models: MODELS,
			model: "NeonApi",
			neonPlan: "pro",
			plans: ["pro", "key"],
			authPath,
			claudeJson,
			personalClaudeJson: personalJson,
			workerReady: { ap: true, personal: true },
			geminiReady: { ap: true, personal: true },
			workerOrgs: { ap: "22222222-aaaa-bbbb-cccc-000000000002", personal: "11111111-aaaa-bbbb-cccc-000000000001" },
		});
		const opusApOk = ok.workers.options.find((o) => o.id === "opus:ap");
		const opusPersOk = ok.workers.options.find((o) => o.id === "opus:personal");
		assert.equal(opusApOk?.email, `Keychain ${installation.claudeWork} · org 22222222 (unverified)`);
		assert.equal(opusApOk?.how, "Claude plan · Claude Code");
		assert.equal("warning" in (opusApOk ?? {}), false);
		assert.equal(opusPersOk?.email, `Keychain ${installation.claudePersonal} · org 11111111`);

		// Stale probe is labeled (stale), never verified
		const staleRes = drivers({
			home: dir,
			models: MODELS,
			model: "NeonApi",
			neonPlan: "pro",
			plans: ["pro", "key"],
			authPath,
			claudeJson,
			personalClaudeJson: personalJson,
			workerReady: { ap: true, personal: true },
			geminiReady: { ap: true, personal: true },
			workerOrgs: { personal: { org: "11111111-aaaa-bbbb-cccc-000000000001", fresh: false, verifiedAt: 1000 } },
		});
		const opusPersStale = staleRes.workers.options.find((o) => o.id === "opus:personal");
		assert.equal(opusPersStale?.email, `Keychain ${installation.claudePersonal} · org 11111111 (stale)`);

		// AP worker token actually belongs to Personal org: flagged in email, how, and warning.
		const bad = drivers({
			home: dir,
			models: MODELS,
			model: "NeonApi",
			neonPlan: "pro",
			plans: ["pro", "key"],
			authPath,
			claudeJson,
			personalClaudeJson: personalJson,
			workerReady: { ap: true, personal: true },
			geminiReady: { ap: true, personal: true },
			workerOrgs: { ap: "11111111-aaaa-bbbb-cccc-000000000001" },
		});
		const opusApBad = bad.workers.options.find((o) => o.id === "opus:ap") as { email?: string; how?: string; warning?: string } | undefined;
		assert.match(opusApBad?.email ?? "", /^Org mismatch · Keychain .* · org 11111111 · same org as the Personal Claude sign-in$/);
		assert.match(opusApBad?.how ?? "", /^org mismatch · /);
		assert.match(opusApBad?.warning ?? "", /bills org 11111111/);

		// Both worker tokens bill the same org even without .claude.json orgs: both rows flagged.
		const shared = drivers({
			home: dir,
			models: MODELS,
			model: "NeonApi",
			neonPlan: "pro",
			plans: ["pro", "key"],
			authPath,
			claudeJson: join(dir, "missing.json"),
			personalClaudeJson: join(dir, "missing-p.json"),
			workerReady: { ap: true, personal: true },
			geminiReady: { ap: true, personal: true },
			workerOrgs: { ap: "33333333-aaaa-bbbb-cccc-000000000003", personal: "33333333-aaaa-bbbb-cccc-000000000003" },
		});
		const sharedAp = shared.workers.options.find((o) => o.id === "opus:ap") as { warning?: string } | undefined;
		const sharedPersonal = shared.workers.options.find((o) => o.id === "opus:personal") as { warning?: string } | undefined;
		assert.match(sharedAp?.warning ?? "", new RegExp(installation.claudePersonal));
		assert.match(sharedPersonal?.warning ?? "", new RegExp(installation.claudeWork));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
