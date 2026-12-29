import { installation } from "../server/installation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workerAccountConflict, drivers, geminiWorkerModelId, isGeminiWorkerModel, notReady, piPayer, signedIn } from "./drivers.ts";
import { ANTHROPIC_PERSONAL_KEY, MODELS, resolveAnthropicCredential } from "./models.ts";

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
		assert.equal(bad.workers.options.find((o) => o.id === "opus:ap")?.ready, false);
		assert.match(workerAccountConflict("ap", false, { ap: { org: "11111111-aaaa-bbbb-cccc-000000000001", fresh: false } }, claudeJson, personalJson) ?? "", /mismatch/);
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

test("resolveAnthropicCredential, signedIn, piPayer, and drivers stay aligned across valid, expired, missing, and no-fallback cases for AP and personal", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-drivers-auth-matrix-"));
	const now = 1_800_000_000_000;
	try {
		const cases: Array<{
			name: string;
			authDoc: Record<string, any>;
			fallback: { ap: boolean; personal: boolean };
			expectAp: { source: string; ready: boolean; signedIn: boolean; usesFallback: boolean };
			expectPersonal: { source: string; ready: boolean; signedIn: boolean; usesFallback: boolean; showsFable: boolean };
		}> = [
			{
				name: "valid saved OAuth (both)",
				authDoc: {
					anthropic: { type: "oauth", access: "live-ap", refresh: "r-ap", expires: now + 60_000 },
					[ANTHROPIC_PERSONAL_KEY]: { type: "oauth", access: "live-p", refresh: "r-p", expires: now + 60_000 },
				},
				fallback: { ap: true, personal: true },
				expectAp: { source: "auth_oauth", ready: true, signedIn: true, usesFallback: false },
				expectPersonal: { source: "auth_oauth", ready: true, signedIn: true, usesFallback: false, showsFable: true },
			},
			{
				name: "expired saved OAuth + fallback (both)",
				authDoc: {
					anthropic: { type: "oauth", access: "old-ap", refresh: "exp-ap", expires: now - 10_000 },
					[ANTHROPIC_PERSONAL_KEY]: { type: "oauth", access: "old-p", refresh: "exp-p", expires: now - 10_000 },
				},
				fallback: { ap: true, personal: true },
				expectAp: { source: "keychain_fallback", ready: true, signedIn: true, usesFallback: true },
				expectPersonal: { source: "keychain_fallback", ready: true, signedIn: true, usesFallback: true, showsFable: true },
			},
			{
				name: "missing saved OAuth + fallback (both)",
				authDoc: {},
				fallback: { ap: true, personal: true },
				expectAp: { source: "keychain_fallback", ready: true, signedIn: true, usesFallback: true },
				expectPersonal: { source: "keychain_fallback", ready: true, signedIn: true, usesFallback: true, showsFable: true },
			},
			{
				name: "expired saved OAuth + no fallback (AP), missing + no fallback (personal)",
				authDoc: {
					anthropic: { type: "oauth", access: "old-ap", refresh: "exp-ap", expires: now - 10_000 },
				},
				fallback: { ap: false, personal: false },
				expectAp: { source: "auth_oauth_expired", ready: false, signedIn: true, usesFallback: false },
				expectPersonal: { source: "none", ready: false, signedIn: false, usesFallback: false, showsFable: false },
			},
		];

		for (const tc of cases) {
			const authPath = join(dir, `${tc.name.replace(/[^a-z0-9]+/gi, "-")}.json`);
			writeFileSync(authPath, JSON.stringify(tc.authDoc));

			const apResolved = resolveAnthropicCredential(tc.authDoc.anthropic, tc.fallback.ap ? "synthetic-ap-tok" : undefined, now);
			assert.equal(apResolved?.key === "synthetic-ap-tok", tc.expectAp.usesFallback, `${tc.name} AP runtime resolution`);

			const pResolved = resolveAnthropicCredential(tc.authDoc[ANTHROPIC_PERSONAL_KEY], tc.fallback.personal ? "synthetic-p-tok" : undefined, now);
			assert.equal(pResolved?.key === "synthetic-p-tok", tc.expectPersonal.usesFallback, `${tc.name} personal runtime resolution`);

			assert.equal(signedIn(authPath, "anthropic", dir, { hasKeychainFallback: tc.fallback.ap, now }), tc.expectAp.signedIn, `${tc.name} AP signedIn`);
			assert.equal(signedIn(authPath, ANTHROPIC_PERSONAL_KEY, dir, { hasKeychainFallback: tc.fallback.personal, now }), tc.expectPersonal.signedIn, `${tc.name} personal signedIn`);

			const d = drivers({
				home: dir,
				models: MODELS,
				model: "NeonApi",
				neonPlan: "pro",
				plans: ["pro", "key"],
				authPath,
				claudeJson: join(dir, "missing.json"),
				personalClaudeJson: join(dir, "missing-p.json"),
				workerReady: { ap: tc.fallback.ap, personal: tc.fallback.personal },
				geminiReady: { ap: true, personal: true },
				anthropicFallback: tc.fallback,
				now,
			});

			const opusAp = d.threads.options.find((o) => o.id === "Opus:ap");
			assert.equal(opusAp?.credentialSource, tc.expectAp.source, `${tc.name} AP credentialSource`);
			assert.equal(opusAp?.ready, tc.expectAp.ready, `${tc.name} AP ready`);
			assert.equal(opusAp?.payerUnverified, true, `${tc.name} AP payerUnverified`);
			assert.equal(opusAp?.how, `${piPayer(authPath, "anthropic", { hasKeychainFallback: tc.fallback.ap, now })} · pi`, `${tc.name} AP how matches piPayer`);
			assert.equal(/Claude plan|API key/i.test(opusAp?.how ?? ""), false, `${tc.name} AP how never fabricates plan/API billing`);
			if (tc.expectAp.source === "keychain_fallback") {
				assert.equal(opusAp?.email, `Keychain ${installation.claudeWork}`);
			}

			const opusPersonal = d.threads.options.find((o) => o.id === "Opus:personal");
			assert.equal(opusPersonal?.credentialSource, tc.expectPersonal.source, `${tc.name} personal credentialSource`);
			assert.equal(opusPersonal?.ready, tc.expectPersonal.ready, `${tc.name} personal ready`);
			assert.equal(opusPersonal?.payerUnverified, true, `${tc.name} personal payerUnverified`);
			assert.equal(opusPersonal?.how, `${piPayer(authPath, ANTHROPIC_PERSONAL_KEY, { hasKeychainFallback: tc.fallback.personal, now })} · pi`, `${tc.name} personal how matches piPayer`);
			if (tc.expectPersonal.source === "keychain_fallback") {
				assert.equal(opusPersonal?.email, `Keychain ${installation.claudePersonal}`);
			}

			const fablePersonal = d.threads.options.find((o) => o.id === "Fable:personal");
			assert.equal(Boolean(fablePersonal), tc.expectPersonal.showsFable, `${tc.name} Fable:personal visibility`);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
