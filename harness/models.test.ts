import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectiveAnthropicAuth, isExpiredOAuth, resolveAnthropicCredential } from "./models.ts";

describe("harness/models effectiveAnthropicAuth & Keychain fallback", () => {
	const now = 1_800_000_000_000;

	it("keeps a live (unexpired) OAuth or API key credential from auth.json and marks payer unverified", () => {
		const liveOAuth = { type: "oauth", access: "a", refresh: "r", expires: now + 60_000 };
		assert.equal(isExpiredOAuth(liveOAuth, now), false);
		assert.equal(resolveAnthropicCredential(liveOAuth, "sk-ant-oat01-keychain", now), liveOAuth);
		const effOAuth = effectiveAnthropicAuth({ account: "ap", saved: liveOAuth, hasKeychainFallback: true, now });
		assert.equal(effOAuth.source, "auth_oauth");
		assert.equal(effOAuth.ready, true);
		assert.equal(effOAuth.signedIn, true);
		assert.equal(effOAuth.oauthExpired, false);
		assert.equal(effOAuth.payerUnverified, true);
		assert.match(effOAuth.label, /OAuth.*payer unverified/);

		const apiKey = { type: "api_key", key: "sk-ant-api03-saved" };
		assert.equal(isExpiredOAuth(apiKey, now), false);
		assert.equal(resolveAnthropicCredential(apiKey, "sk-ant-oat01-keychain", now), apiKey);
		const effKey = effectiveAnthropicAuth({ account: "ap", saved: apiKey, hasKeychainFallback: true, now });
		assert.equal(effKey.source, "auth_api_key");
		assert.equal(effKey.ready, true);
		assert.equal(effKey.signedIn, true);
		assert.equal(effKey.payerUnverified, true);
	});

	it("falls back to account-matched Keychain token for expired or missing auth.json OAuth without claiming API billing or plan entitlement", () => {
		const expiredOAuth = { type: "oauth", access: "old", refresh: "expired", expires: now - 1000 };
		assert.equal(isExpiredOAuth(expiredOAuth, now), true);
		assert.deepEqual(resolveAnthropicCredential(expiredOAuth, "sk-ant-oat01-work", now), {
			type: "api_key",
			key: "sk-ant-oat01-work",
		});
		const effExp = effectiveAnthropicAuth({ account: "ap", saved: expiredOAuth, hasKeychainFallback: true, now });
		assert.equal(effExp.source, "keychain_fallback");
		assert.equal(effExp.ready, true);
		assert.equal(effExp.signedIn, true);
		assert.equal(effExp.oauthExpired, true);
		assert.equal(effExp.payerUnverified, true);
		assert.match(effExp.label, /Keychain token.*OAuth expired.*payer unverified/);
		assert.equal(/Claude plan|API key/i.test(effExp.label), false);

		assert.deepEqual(resolveAnthropicCredential(undefined, "sk-ant-oat01-work", now), {
			type: "api_key",
			key: "sk-ant-oat01-work",
		});
		const effMissing = effectiveAnthropicAuth({ account: "personal", saved: undefined, hasKeychainFallback: true, now });
		assert.equal(effMissing.source, "keychain_fallback");
		assert.equal(effMissing.ready, true);
		assert.equal(effMissing.signedIn, true);
		assert.equal(effMissing.oauthExpired, false);
		assert.equal(effMissing.payerUnverified, true);
		assert.match(effMissing.label, /Keychain token.*fallback.*payer unverified/);
		assert.equal(/Claude plan|API key/i.test(effMissing.label), false);
	});

	it("preserves account isolation and reports not-ready cleanly when no Keychain fallback exists", () => {
		const expiredPersonal = { type: "oauth", access: "old-p", refresh: "exp-p", expires: now - 5000 };
		assert.equal(resolveAnthropicCredential(expiredPersonal, undefined, now), expiredPersonal);
		const effExpNoFb = effectiveAnthropicAuth({ account: "personal", saved: expiredPersonal, hasKeychainFallback: false, now });
		assert.equal(effExpNoFb.source, "auth_oauth_expired");
		assert.equal(effExpNoFb.ready, false);
		assert.equal(effExpNoFb.signedIn, true);
		assert.equal(effExpNoFb.oauthExpired, true);
		assert.match(effExpNoFb.label, /OAuth expired/);

		assert.equal(resolveAnthropicCredential(undefined, undefined, now), undefined);
		const effNone = effectiveAnthropicAuth({ account: "personal", saved: undefined, hasKeychainFallback: false, now });
		assert.equal(effNone.source, "none");
		assert.equal(effNone.ready, false);
		assert.equal(effNone.signedIn, false);
		assert.equal(effNone.oauthExpired, false);
		assert.equal(effNone.label, "sign in needed");
	});
});

import { createModels } from "@earendil-works/pi-ai/models";
import { piAdapters } from "./models.ts";

it("Pi cannot replace missing selected Anthropic or Google credentials with ambient credentials", async () => {
	const models = createModels({ authContext: { env: async () => "synthetic-ambient", fileExists: async () => false } });
	for (const { provider } of piAdapters()) {
		if (!["anthropic", "google"].includes(provider.id)) continue;
		models.setProvider(provider);
		assert.equal(await models.getAuth(provider.id), undefined);
		assert.ok(await models.getAuth(provider.id, { apiKey: "synthetic-explicit" }));
	}
});

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentialStore } from "./models.ts";

it("Pi serializes same-slot refresh, preserves no-ops and pins explicit login and logout", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "pi-accounts-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const path = join(home, "auth.json");
	const ap = credentialStore("ap", path);
	const personal = credentialStore("personal", path);
	const expired = { type: "oauth", access: "fixture", refresh: "old", expires: 1 };
	const fresh = { ...expired, access: "new", expires: Date.now() + 600_000 };
	const sibling = { type: "api_key", key: "sibling" };
	await ap.modify("anthropic", async () => expired);
	await personal.modify("anthropic", async () => sibling);
	const updated = ap.modify("anthropic", async (old) => {
		assert.deepEqual(old, expired);
		await Promise.resolve();
		return fresh;
	});
	const noop = ap.modify("anthropic", async (old) => {
		assert.deepEqual(old, fresh);
		return undefined;
	});
	assert.deepEqual(await Promise.all([updated, noop]), [fresh, fresh]);
	assert.deepEqual(await personal.read("anthropic"), sibling);
	assert.equal(await ap.read("anthropic-personal"), undefined);
	await assert.rejects(ap.modify("anthropic-personal", async () => fresh), /provider/);
	await personal.delete("anthropic");
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { anthropic: fresh });
	await assert.rejects(ap.modify("anthropic", async () => {
		writeFileSync(path, JSON.stringify({ anthropic: sibling }));
		return fresh;
	}), /changed during update/);
	assert.deepEqual(await ap.read("anthropic"), sibling);
});
