import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFailoverController, isProviderHaltError, resolveModelChoice } from "./failover.ts";
import { MODELS, type ModelRef } from "./models.ts";

test("isProviderHaltError classifies auth/quota/billing halts and ignores aborts/overflow/transient 503", () => {
	assert.equal(isProviderHaltError("HTTP 403 PERMISSION_DENIED: API key disabled for company break"), true);
	assert.equal(isProviderHaltError("401 Unauthorized: API_KEY_INVALID"), true);
	assert.equal(isProviderHaltError("Your credit balance is too low to access the API"), true);
	assert.equal(isProviderHaltError("RESOURCE_EXHAUSTED: daily quota limit reached"), true);
	assert.equal(isProviderHaltError("429 Too Many Requests", "provider_error"), true);

	assert.equal(isProviderHaltError("Request aborted by user", "aborted"), false);
	assert.equal(isProviderHaltError("prompt is too long: 450000 tokens", "overflow"), false);
	assert.equal(isProviderHaltError("503 Service Unavailable"), false);
	assert.equal(isProviderHaltError("ECONNRESET socket hang up"), false);
});

test("failover trips halted Gemini provider, switches to Opus, continues turn, and notifies once", async () => {
	const home = mkdtempSync(join(tmpdir(), "log-failover-"));
	const authPath = join(home, "auth.json");
	writeFileSync(authPath, JSON.stringify({ anthropic: { type: "oauth", access: "tok" }, google: { type: "api_key", key: "k" } }));
	try {
		let now = 1_000_000;
		let current: ModelRef = MODELS.NeonApi;
		const switchedAll: ModelRef[] = [];
		const continued: number[] = [];
		const notices: string[] = [];

		const ctrl = createFailoverController({
			home,
			authPath,
			now: () => now,
			currentModel: () => current,
			switchAll: async (ref) => {
				switchedAll.push(ref);
				current = ref;
			},
			switchThread: async () => true,
			continueThread: async (tid) => {
				continued.push(tid);
			},
			notify: (text) => {
				notices.push(text);
			},
		});

		const ev = await ctrl.handleRunFailure({
			conversationId: 17437,
			provider: "google",
			reason: "provider_error",
			detail: "403 PERMISSION_DENIED: Billing disabled during break",
		});

		assert.equal(ev?.fromProvider, "google");
		assert.equal(ev?.to.alias, "Opus");
		assert.deepEqual(ev?.to.ref, MODELS.Opus);
		assert.equal(switchedAll.length, 1);
		assert.deepEqual(continued, [17437]);
		assert.equal(notices.length, 1);
		assert.equal(ctrl.isTripped("google", now), true);

		// Loop guard blocks re-failover on the same thread within 60s
		const secondSame = await ctrl.handleRunFailure({
			conversationId: 17437,
			provider: "google",
			reason: "provider_error",
			detail: "403 PERMISSION_DENIED",
		});
		assert.equal(secondSame, undefined);

		// Cooldown expires after 30 minutes
		now += 31 * 60_000;
		assert.equal(ctrl.isTripped("google", now), false);

		// Manual reset clears immediately
		ctrl.recordFailure("google", "403", now);
		assert.equal(ctrl.isTripped("google", now), true);
		ctrl.resetProvider("google");
		assert.equal(ctrl.isTripped("google", now), false);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("resolveModelChoice and HTTP switch reject unsigned-in/unknown models clearly", async () => {
	const home = mkdtempSync(join(tmpdir(), "log-failover-http-"));
	const authPath = join(home, "auth.json");
	writeFileSync(authPath, JSON.stringify({ anthropic: { type: "oauth", access: "tok" } }));
	try {
		const badOpenAI = resolveModelChoice("GPT", { authPath, home });
		assert.equal(badOpenAI.ok, false);
		if (!badOpenAI.ok) assert.match(badOpenAI.error, /not signed in/);

		const badUnknown = resolveModelChoice("BogusModel", { authPath, home });
		assert.equal(badUnknown.ok, false);

		const okOpus = resolveModelChoice("Opus", { authPath, home });
		assert.equal(okOpus.ok, true);

		let current: ModelRef = MODELS.Opus;
		const ctrl = createFailoverController({
			home,
			authPath,
			currentModel: () => current,
			switchAll: async (ref) => {
				current = ref;
			},
			switchThread: async () => true,
			continueThread: async () => {},
		});

		// Reject unsigned-in model with 400 (no silent 204)
		let code = 0;
		let bodyOut = "";
		const res = {
			writeHead(c: number) {
				code = c;
				return res;
			},
			end(d: string) {
				bodyOut = d;
			},
		};
		await ctrl.handle({ method: "POST" } as any, res as any, new URL("http://localhost/api/providers/switch"), {
			json: () => {},
			body: async () => JSON.stringify({ model: "GPT" }),
		});
		assert.equal(code, 400);
		assert.match(bodyOut, /not signed in/);

		// Configure local endpoint + inspect GET /api/providers
		let jsonOut: any;
		await ctrl.handle({ method: "POST" } as any, res as any, new URL("http://localhost/api/providers/local"), {
			json: (_req, _res, v) => {
				jsonOut = v;
			},
			body: async () => JSON.stringify({ baseUrl: "http://127.0.0.1:11434/v1", modelId: "qwen3:32b" }),
		});
		assert.equal(jsonOut.ok, true);
		assert.equal(jsonOut.local.modelId, "qwen3:32b");

		await ctrl.handle({ method: "GET" } as any, res as any, new URL("http://localhost/api/providers"), {
			json: (_req, _res, v) => {
				jsonOut = v;
			},
			body: async () => "",
		});
		assert.equal(jsonOut.local.modelId, "qwen3:32b");
		assert.equal(jsonOut.providers.some((p: any) => p.id === "local" && p.signedIn === true), true);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
