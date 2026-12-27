import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isExpiredOAuth, resolveAnthropicCredential } from "./models.ts";

describe("harness/models Anthropic Keychain setup-token fallback", () => {
	const now = 1_800_000_000_000;

	it("keeps a live (unexpired) OAuth or API key credential from auth.json", () => {
		const liveOAuth = { type: "oauth", access: "a", refresh: "r", expires: now + 60_000 };
		assert.equal(isExpiredOAuth(liveOAuth, now), false);
		assert.equal(resolveAnthropicCredential(liveOAuth, "sk-ant-oat01-keychain", now), liveOAuth);

		const apiKey = { type: "api_key", key: "sk-ant-api03-saved" };
		assert.equal(isExpiredOAuth(apiKey, now), false);
		assert.equal(resolveAnthropicCredential(apiKey, "sk-ant-oat01-keychain", now), apiKey);
	});

	it("falls back to the account's Keychain setup-token when auth.json OAuth is expired or missing", () => {
		const expiredOAuth = { type: "oauth", access: "old", refresh: "expired", expires: now - 1000 };
		assert.equal(isExpiredOAuth(expiredOAuth, now), true);
		assert.deepEqual(resolveAnthropicCredential(expiredOAuth, "sk-ant-oat01-work", now), {
			type: "api_key",
			key: "sk-ant-oat01-work",
		});
		assert.deepEqual(resolveAnthropicCredential(undefined, "sk-ant-oat01-work", now), {
			type: "api_key",
			key: "sk-ant-oat01-work",
		});
	});

	it("preserves account isolation: returns expired saved OAuth (never another account's key) when this account has no Keychain token", () => {
		const expiredPersonal = { type: "oauth", access: "old-p", refresh: "exp-p", expires: now - 5000 };
		assert.equal(resolveAnthropicCredential(expiredPersonal, undefined, now), expiredPersonal);
		assert.equal(resolveAnthropicCredential(undefined, undefined, now), undefined);
	});
});
