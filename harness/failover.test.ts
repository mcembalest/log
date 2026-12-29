import { test } from "node:test";
import { change } from "../server/config.ts";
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
		change({ set: { "routing.defaultDomain": "work" } }, "test", home);
		let now = 1_000_000;
		let current: ModelRef = MODELS.NeonApi;
		const switchedAll: ModelRef[] = [];
		const continued: number[] = [];
		const notices: string[] = [];

		const ctrl = createFailoverController({
			home,
			authPath,
			now: () => now,
			entitlements: () => ({ "work-sub": { status: "verified" } }),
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
		change({ set: { "local.url": "http://127.0.0.1:11434/v1", "local.model": "qwen3:32b" } }, "test", home);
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

test("automatic recovery checks every candidate including index zero against the selected slot and affected domains", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-guard-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const authPath = join(home, "auth.json");
	const auth = { type: "api_key", key: "synthetic" };
	writeFileSync(authPath, JSON.stringify({ anthropic: auth, google: auth }));
	change({ set: { "threads.account": "personal", "backup.chain": ["Opus", "NeonApi"], "routing.defaultDomain": "personal" } }, "test", home);
	assert.equal(resolveModelChoice("Opus", { home, authPath }).ok, false);
	assert.equal(resolveModelChoice("Opus", { home, authPath, account: "ap" }).ok, true);
	assert.equal(resolveModelChoice("anthropic/claude-opus-5-6", { home, authPath }).ok, false);
	writeFileSync(authPath, JSON.stringify({ "anthropic-personal": auth, google: auth }));
	assert.equal(resolveModelChoice("Opus", { home, authPath }).ok, true);
	let verified = false;
	const actions: string[] = [];
	const ctrl = createFailoverController({
		home, authPath, currentModel: () => MODELS.GPT,
		entitlements: () => verified ? { "personal-sub": { status: "verified" }, "work-api": { status: "verified" } } : undefined,
		switchAll: async () => { actions.push("all"); },
		switchThread: async () => { actions.push("thread"); return false; },
		continueThread: async () => { actions.push("continue"); },
	});
	const failure = { conversationId: 7, provider: "openai", detail: "401" };
	assert.equal(await ctrl.handleRunFailure(failure), undefined);
	verified = true;
	assert.equal(ctrl.pickFallback("openai")?.evidence[0].effectivePayer, "personal-sub");
	change({ set: { "routing.workThreads": [8] } }, "test", home);
	assert.equal(await ctrl.handleRunFailure(failure), undefined);
	assert.deepEqual(actions, []);
	change({ set: { "backup.all": false } }, "test", home);
	assert.equal(ctrl.pickFallback("openai", Date.now(), 8)?.alias, "NeonApi");
	assert.equal(await ctrl.handleRunFailure(failure), undefined);
	assert.deepEqual(actions, ["thread"], "failed switch must never resume");
});

test("without verified remote entitlement only configured loopback recovery is eligible and a failed continuation is never reported as success", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-loopback-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const authPath = join(home, "auth.json");
	writeFileSync(authPath, JSON.stringify({ anthropic: { type: "api_key", key: "synthetic" } }));
	change({ set: { "backup.chain": ["Opus", "Local"], "local.model": "fixture", "local.url": "https://example.invalid/v1" } }, "test", home);
	const notices: string[] = [];
	let attempted: ModelRef | undefined;
	const ctrl = createFailoverController({
		home, authPath, currentModel: () => MODELS.GPT,
		switchAll: async () => {},
		switchThread: async () => true,
		continueThread: async (_, expected) => { attempted = expected; return false; },
		notify: (s) => { notices.push(s); },
	});
	assert.equal(ctrl.pickFallback("openai"), undefined);
	change({ set: { "local.url": "http://127.0.0.1:8080/v1" } }, "test", home);
	assert.equal(ctrl.pickFallback("openai")?.evidence[0].entitlementStatus, "verified");
	assert.equal(await ctrl.handleRunFailure({ conversationId: 7, provider: "openai", detail: "401" }), undefined);
	assert.deepEqual(attempted, { provider: "local", modelId: "fixture" });
	assert.match(notices[0], /Could not confirm continuation/);
});
