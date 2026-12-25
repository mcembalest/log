import test from "node:test";
import assert from "node:assert/strict";
import {
	buildDefaultRegistrySnapshot,
	planRoute,
	quotaPressureFromPlanStates,
	registryFromExistingSlots,
	validateRoutingRegistry,
	type RoutingRegistry,
	type RuntimeState,
} from "./account-routing.ts";
import type { HostCapacity } from "../workers/capacity.ts";
import { ANTHROPIC_PERSONAL_KEY, MODELS } from "./models.ts";
import { WORKER_MODELS } from "./drivers.ts";

// Generic, public-safe fixture: two boundaries, each with a subscription, included credits and a metered key.
const fixture = (): RoutingRegistry => ({
	version: 1,
	accounts: [
		{ accountId: "work", principal: "work", orgBoundary: "work", anthropicAccount: "ap" },
		{ accountId: "personal", principal: "personal", orgBoundary: "personal", anthropicAccount: "personal" },
		{ accountId: "local", principal: "this-host", orgBoundary: "local" },
	],
	payers: [
		{ payerId: "work-sub", accountId: "work", billingKind: "subscription", provider: "anthropic", authSlot: "anthropic" },
		{ payerId: "work-credits", accountId: "work", billingKind: "included_credits", provider: "anthropic", authSlot: "anthropic-credits", quotaKey: "anthropic-credits" },
		{ payerId: "work-api", accountId: "work", billingKind: "metered_api", provider: "google", authSlot: "google" },
		{ payerId: "personal-sub", accountId: "personal", billingKind: "subscription", provider: "anthropic", authSlot: "anthropic-personal" },
		{ payerId: "personal-api", accountId: "personal", billingKind: "metered_api", provider: "google", authSlot: "google-personal", quotaKey: "google-personal" },
		{ payerId: "local", accountId: "local", billingKind: "free_local", provider: "local", authSlot: "local" },
	],
	models: [
		{ modelId: "opus", modelRef: { provider: "anthropic", modelId: "claude-opus-x" }, harness: "pi", capabilities: ["chat", "codemode", "vision"] },
		{ modelId: "gem", modelRef: { provider: "google", modelId: "gemini-x" }, harness: "pi", capabilities: ["chat", "codemode", "vision"] },
		{ modelId: "cc-worker", modelRef: { provider: "anthropic", modelId: "sonnet" }, harness: "claude-code", capabilities: ["worker", "codemode"] },
		{ modelId: "tiny", modelRef: { provider: "local", modelId: "tiny" }, harness: "local", capabilities: ["chat"] },
	],
	hosts: [
		{ hostId: "laptop", locality: "local", maxConcurrency: 2 },
		{ hostId: "box", locality: "contained", capabilities: ["contained"], maxConcurrency: 4 },
		{ hostId: "rex", locality: "remote_rex", maxConcurrency: 8 },
		{ hostId: "cloud", locality: "cloud", allowedBoundaries: ["personal"] },
	],
	routes: [
		{ routeId: "opus-work-sub", modelId: "opus", payerId: "work-sub", hostIds: ["laptop"] },
		{ routeId: "opus-work-credits", modelId: "opus", payerId: "work-credits", hostIds: ["laptop"] },
		{ routeId: "gem-work-api", modelId: "gem", payerId: "work-api", hostIds: ["laptop"] },
		{ routeId: "opus-personal-sub", modelId: "opus", payerId: "personal-sub", hostIds: ["laptop", "cloud"] },
		{ routeId: "gem-personal-api", modelId: "gem", payerId: "personal-api", hostIds: ["laptop"] },
		{ routeId: "worker-work", modelId: "cc-worker", payerId: "work-sub", hostIds: ["laptop", "box", "rex", "cloud"] },
		{ routeId: "tiny-local", modelId: "tiny", payerId: "local", hostIds: ["laptop"] },
	],
	domains: [
		{
			domainId: "work-code",
			orgBoundary: "work",
			sensitivity: "confidential",
			allowedAccounts: ["work"],
			allowedPayers: ["work-sub", "work-credits", "work-api"],
			allowPaidFallback: false,
		},
		{
			domainId: "personal-notes",
			orgBoundary: "personal",
			sensitivity: "internal",
			allowedAccounts: ["personal", "local"],
			allowedPayers: ["personal-sub", "personal-api", "local"],
			allowPaidFallback: true,
			crossBoundaryAuthorized: ["local"],
		},
	],
});

const cap = (over: Partial<HostCapacity> & { memory?: boolean; disk?: boolean; quotas?: HostCapacity["pressure"]["quotas"] } = {}): HostCapacity => ({
	cores: 8,
	load1m: 1,
	freeMiB: over.memory ? 100 : 8000,
	totalMiB: 16000,
	diskFreeMiB: over.disk ? 100 : 50_000,
	diskTotalMiB: 100_000,
	workerThreads: 3,
	thresholds: { minFreeMemMiB: 512, minFreeDiskMiB: 1024 },
	pressure: { memory: !!over.memory, disk: !!over.disk, quotas: over.quotas ?? {} },
});

const allKnown = (over: RuntimeState = {}): RuntimeState => ({
	now: 1_000_000,
	health: {},
	quotas: {},
	hosts: { laptop: cap(), box: cap(), rex: cap(), cloud: cap() },
	inFlight: { laptop: 0, box: 0, rex: 0, cloud: 0 },
	...over,
});

const codes = (plan: ReturnType<typeof planRoute>, routeId: string, hostId?: string) =>
	plan.candidates.filter((c) => c.routeId === routeId && (!hostId || c.hostId === hostId)).flatMap((c) => c.rejections.map((r) => r.code));

// ---- validation -------------------------------------------------------------------------------------------------

test("a valid registry passes, and validation is deterministic and side-effect free", () => {
	const r = fixture();
	const before = JSON.stringify(r);
	assert.deepEqual(validateRoutingRegistry(r), { ok: true, errors: [] });
	assert.equal(JSON.stringify(r), before);
	assert.equal(validateRoutingRegistry(buildDefaultRegistrySnapshot()).ok, true);
});

test("duplicate ids, dangling refs, missing/secret auth slots fail with stable codes and paths", () => {
	const r = fixture();
	r.payers.push({ ...r.payers[0] });
	r.routes.push({ routeId: "ghost", modelId: "nope", payerId: "work-sub", hostIds: ["mars"] });
	r.payers[1].authSlot = "";
	r.payers[2].authSlot = "sk-ant-not-a-real-key";
	r.domains[0].preferredRoutes = ["missing-route"];
	const v1 = validateRoutingRegistry(r);
	const v2 = validateRoutingRegistry(r);
	assert.equal(v1.ok, false);
	assert.deepEqual(v1, v2);
	const got = v1.errors.map((e) => `${e.code}@${e.path}`);
	assert.deepEqual(got, [
		"dangling_reference@domains[0].preferredRoutes[0]",
		"missing_auth_slot@payers[1].authSlot",
		"secret_like_auth_slot@payers[2].authSlot",
		"duplicate_id@payers[6]",
		"dangling_reference@routes[7].hostIds[0]",
		"dangling_reference@routes[7].modelId",
	]);
	// Sorted by path, then code.
	const paths = v1.errors.map((e) => e.path);
	assert.deepEqual(paths, [...paths].sort());
});

test("cross-boundary bindings and invalid paid-fallback configs are rejected", () => {
	const r = fixture();
	r.domains[0].allowedAccounts.push("personal"); // work domain → personal account
	r.domains[1].allowedPayers.push("work-sub"); // personal domain → work payer
	r.domains.push({ domainId: "dead-paid", orgBoundary: "work", sensitivity: "internal", allowedAccounts: ["work"], allowedPayers: ["work-sub"], allowPaidFallback: true });
	r.domains.push({ domainId: "metered-only", orgBoundary: "work", sensitivity: "internal", allowedAccounts: ["work"], allowedPayers: ["work-api", "work-api"], allowPaidFallback: false });
	r.routes.push({ routeId: "w-cloud", modelId: "opus", payerId: "work-sub", hostIds: ["cloud"] });
	r.domains[0].preferredRoutes = ["w-cloud"];
	const v = validateRoutingRegistry(r);
	const got = v.errors.map((e) => `${e.code}@${e.path}`);
	assert.ok(got.includes("cross_boundary_leak@domains[0].allowedAccounts[1]"));
	assert.ok(got.includes("cross_boundary_leak@domains[1].allowedPayers[3]"));
	assert.ok(got.includes("paid_fallback_without_metered_payer@domains[2].allowPaidFallback"));
	assert.ok(got.includes("metered_only_without_paid_consent@domains[3].allowPaidFallback"));
	assert.ok(got.includes("host_boundary_leak@domains[0].preferredRoutes[0]"));
	// The planner refuses to plan on an invalid registry.
	const p = planRoute(r, { domainId: "work-code" }, allKnown());
	assert.equal(p.ok, false);
	assert.equal(p.blockReason, "invalid_registry");
	assert.deepEqual(p.registryErrors, v.errors);
});

// ---- authorization boundaries ------------------------------------------------------------------------------------

test("work and personal never cross: candidates are rejected in both directions, explicit cross requests block", () => {
	const r = fixture();
	const w = planRoute(r, { domainId: "work-code" }, allKnown());
	assert.equal(w.ok, true);
	assert.equal(w.route?.accountId, "work");
	assert.ok(codes(w, "opus-personal-sub").includes("cross_boundary"));
	assert.ok(codes(w, "tiny-local").includes("cross_boundary")); // local not authorized for work-code
	assert.ok(w.candidates.filter((c) => c.viable).every((c) => c.accountId === "work"));

	const p = planRoute(r, { domainId: "personal-notes" }, allKnown());
	assert.equal(p.ok, true);
	assert.equal(p.route?.accountId, "personal");
	assert.ok(codes(p, "opus-work-sub").includes("cross_boundary"));
	assert.ok(codes(p, "tiny-local").length === 0); // explicitly authorized "local"

	const x1 = planRoute(r, { domainId: "work-code", requestedPayer: "personal-sub" }, allKnown());
	assert.equal(x1.ok, false);
	assert.equal(x1.blockReason, "requested_payer_not_authorized");
	assert.equal(x1.effectivePayer, null);
	const x2 = planRoute(r, { domainId: "personal-notes", requestedPayer: "work-credits" }, allKnown());
	assert.equal(x2.blockReason, "requested_payer_not_authorized");
	assert.equal(planRoute(r, { domainId: "nope" }).blockReason, "unknown_domain");
	assert.equal(planRoute(r, { domainId: "work-code", requestedPayer: "nope" }).blockReason, "unknown_requested_payer");
});

// ---- payer / billing --------------------------------------------------------------------------------------------

test("requested vs effective payer: subscription first, credits next, paid fallback blocked when disallowed", () => {
	const r = fixture();
	const a = planRoute(r, { domainId: "work-code" }, allKnown());
	assert.equal(a.requestedPayer, "work-sub");
	assert.equal(a.requestedPayerSource, "domain_default");
	assert.equal(a.effectivePayer, "work-sub");
	assert.equal(a.fallbackUsed, false);
	assert.equal(a.paidFallbackUsed, false);
	assert.ok(codes(a, "gem-work-api").includes("paid_fallback_disallowed"));

	// Subscription quota exhausted → falls back to included credits (not paid).
	const b = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "5h window rejected" } } }));
	assert.equal(b.ok, true);
	assert.equal(b.effectivePayer, "work-credits");
	assert.equal(b.fallbackUsed, true);
	assert.equal(b.paidFallbackUsed, false);

	// Both unmetered payers exhausted, paid fallback disallowed → blocked, not silently metered.
	const c = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "cap" }, "anthropic-credits": { reason: "cap" } } }));
	assert.equal(c.ok, false);
	assert.equal(c.blockReason, "no_viable_candidate");
	assert.equal(c.requestedPayer, "work-sub");
	assert.equal(c.effectivePayer, null);
	assert.ok(c.blockCodes.includes("paid_fallback_disallowed"));
	assert.ok(c.blockCodes.includes("quota_pressure"));

	// An explicitly requested metered payer is not a fallback.
	const d = planRoute(r, { domainId: "work-code", requestedPayer: "work-api" }, allKnown());
	assert.equal(d.effectivePayer, "work-api");
	assert.equal(d.requestedPayerSource, "request");
	assert.equal(d.fallbackUsed, false);
	assert.equal(d.paidFallbackUsed, false);
});

test("paid fallback is allowed and flagged only when policy permits; the override can only tighten", () => {
	const r = fixture();
	const tripped: RuntimeState = allKnown({ health: { anthropic: { status: "tripped", trippedAt: 999_000, cooldownMs: 60_000, failures: 1, reason: "402" } } });
	const p = planRoute(r, { domainId: "personal-notes", requiredCapabilities: ["vision"] }, tripped);
	assert.equal(p.ok, true);
	assert.equal(p.requestedPayer, "personal-sub");
	assert.equal(p.effectivePayer, "personal-api");
	assert.equal(p.fallbackUsed, true);
	assert.equal(p.paidFallbackUsed, true);
	assert.equal(p.paidFallbackAllowed, true);
	assert.ok(codes(p, "opus-personal-sub").includes("provider_tripped"));

	const tight = planRoute(r, { domainId: "personal-notes", requiredCapabilities: ["vision"], allowPaidFallbackOverride: false }, tripped);
	assert.equal(tight.ok, false);
	assert.equal(tight.paidFallbackAllowed, false);
	assert.ok(tight.blockCodes.includes("paid_fallback_disallowed"));

	const widen = planRoute(r, { domainId: "work-code", allowPaidFallbackOverride: true }, allKnown({ quotas: { anthropic: { reason: "cap" }, "anthropic-credits": { reason: "cap" } } }));
	assert.equal(widen.ok, false);
	assert.equal(widen.paidFallbackAllowed, false);

	// Health cooldown expired → provider usable again; no clock → stays tripped.
	assert.equal(planRoute(r, { domainId: "personal-notes" }, { ...tripped, now: 2_000_000 }).effectivePayer, "personal-sub");
	assert.ok(codes(planRoute(r, { domainId: "personal-notes" }, { ...tripped, now: undefined }), "opus-personal-sub", "laptop").includes("provider_tripped"));
});

// ---- known vs unknown capacity / quota --------------------------------------------------------------------------

test("absent snapshots are reported unknown, never healthy; strict modes reject unknowns", () => {
	const r = fixture();
	const p = planRoute(r, { domainId: "work-code" });
	assert.equal(p.ok, true);
	assert.equal(p.capacityState, "unknown");
	assert.equal(p.quotaState, "unknown");
	assert.equal(p.healthState, "unknown");
	assert.ok(p.candidates.every((c) => c.capacityState === "unknown"));

	const strictCap = planRoute(r, { domainId: "work-code" }, { requireKnownCapacity: true });
	assert.equal(strictCap.ok, false);
	assert.ok(strictCap.blockCodes.includes("capacity_unknown"));
	assert.equal(strictCap.capacityState, "unknown");

	const strictQuota = planRoute(r, { domainId: "work-code" }, { requireKnownQuota: true, hosts: {} });
	assert.equal(strictQuota.ok, false);
	assert.ok(strictQuota.blockCodes.includes("quota_unknown"));

	// Domain-level strictness works too; a host snapshot carries its own quota map, making quota known.
	const r2 = fixture();
	r2.domains[0].requireKnownCapacity = true;
	r2.domains[0].requireKnownQuota = true;
	const k = planRoute(r2, { domainId: "work-code" }, { hosts: { laptop: cap() } });
	assert.equal(k.ok, true);
	assert.equal(k.capacityState, "known");
	assert.equal(k.quotaState, "known");

	// Known capacity is preferred over unknown when otherwise tied.
	const worker = planRoute(r, { domainId: "work-code", requiredCapabilities: ["worker"] }, { quotas: {}, hosts: { rex: cap() } });
	assert.equal(worker.route?.hostId, "rex");
	assert.equal(worker.capacityState, "known");
});

test("tripped pressure flags (memory, disk, quota in host snapshot) reject with explicit codes", () => {
	const r = fixture();
	const bad = cap({ memory: true, disk: true, quotas: { anthropic: { reason: "7d window at 99%" } } });
	const p = planRoute(r, { domainId: "work-code" }, { hosts: { laptop: bad, box: bad, rex: bad, cloud: bad } });
	assert.equal(p.ok, false);
	assert.deepEqual(codes(p, "opus-work-sub"), ["quota_pressure", "host_memory_pressure", "host_disk_pressure"]);
	assert.deepEqual(codes(p, "opus-work-credits"), ["host_memory_pressure", "host_disk_pressure"]);
	assert.equal(p.capacityState, "known");
	assert.equal(p.quotaState, "known");
	// An expired reset clears quota pressure.
	const q = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "cap", resetsAt: 500_000 } } }));
	assert.equal(q.effectivePayer, "work-sub");
});

// ---- compute placement -----------------------------------------------------------------------------------------

test("placement prefers local → contained → remote_rex → cloud and skips saturated or pressured hosts", () => {
	const r = fixture();
	const req = { domainId: "work-code", requiredCapabilities: ["worker"] };
	assert.equal(planRoute(r, req, allKnown()).route?.hostId, "laptop");
	assert.equal(planRoute(r, req, allKnown({ inFlight: { laptop: 2, box: 0, rex: 0 } })).route?.hostId, "box");
	const p = planRoute(r, req, allKnown({ inFlight: { laptop: 2, box: 0, rex: 0 }, hosts: { laptop: cap(), box: cap({ memory: true }), rex: cap(), cloud: cap() } }));
	assert.equal(p.route?.hostId, "rex");
	assert.equal(p.route?.locality, "remote_rex");
	assert.deepEqual(codes(p, "worker-work", "laptop"), ["host_saturated"]);
	assert.deepEqual(codes(p, "worker-work", "box"), ["host_memory_pressure"]);
	// The cloud host refuses work data regardless of capacity.
	assert.deepEqual(codes(p, "worker-work", "cloud"), ["host_boundary"]);
	const d = planRoute(r, req, allKnown({ hosts: { laptop: cap({ disk: true }), box: cap({ disk: true }), rex: cap({ disk: true }), cloud: cap() } }));
	assert.equal(d.ok, false);
	assert.deepEqual(codes(d, "worker-work"), ["host_disk_pressure", "host_disk_pressure", "host_disk_pressure", "host_boundary"]);
	assert.ok(d.blockCodes.includes("host_disk_pressure") && d.blockCodes.includes("host_boundary"));
});

// ---- capabilities + audit trail --------------------------------------------------------------------------------

test("capability filtering (vision, contained, codemode) and a deterministic candidate audit trail", () => {
	const r = fixture();
	const c = planRoute(r, { domainId: "work-code", requiredCapabilities: ["contained", "codemode"] }, allKnown());
	assert.equal(c.ok, true);
	assert.equal(c.route?.routeId, "worker-work");
	assert.equal(c.route?.hostId, "box");
	assert.ok(codes(c, "opus-work-sub").includes("missing_capability"));

	const v = planRoute(r, { domainId: "work-code", requiredCapabilities: ["vision"] }, allKnown());
	assert.equal(v.route?.modelId, "opus");
	assert.ok(codes(v, "worker-work", "laptop").includes("missing_capability"));

	const none = planRoute(r, { domainId: "work-code", requiredCapabilities: ["sys1"] }, allKnown());
	assert.equal(none.ok, false);
	assert.ok(none.blockCodes.includes("missing_capability"));

	// Every route × host is present, exactly one selected, ranks contiguous, and runs are identical.
	const again = planRoute(r, { domainId: "work-code", requiredCapabilities: ["contained", "codemode"] }, allKnown());
	assert.deepEqual(c, again);
	assert.equal(c.candidates.length, r.routes.reduce((n, x) => n + x.hostIds.length, 0));
	assert.equal(c.candidates.filter((x) => x.selected).length, 1);
	const ranks = c.candidates.filter((x) => x.viable).map((x) => x.rank ?? 0).sort((a, b) => a - b);
	assert.deepEqual(ranks, ranks.map((_, i) => i + 1));
	assert.ok(c.candidates.filter((x) => !x.viable).every((x) => x.rank === null && x.rejections.length > 0));
	assert.ok(c.candidates.every((x) => x.rejections.every((j) => j.reason.length > 0)));

	// Requested model/host narrow the search with explicit rejection codes.
	const m = planRoute(r, { domainId: "work-code", requestedModel: "cc-worker", requestedHost: "rex" }, allKnown());
	assert.equal(m.route?.routeId, "worker-work");
	assert.equal(m.route?.hostId, "rex");
	assert.ok(codes(m, "opus-work-sub").includes("requested_model_mismatch"));
	assert.ok(codes(m, "worker-work", "laptop").includes("requested_host_mismatch"));
	assert.equal(planRoute(r, { domainId: "work-code", requestedHost: "mars" }).blockReason, "unknown_requested_host");
	assert.equal(planRoute(r, { domainId: "work-code", requestedModel: "nope" }).blockReason, "unknown_requested_model");
});

// ---- existing slots --------------------------------------------------------------------------------------------

test("the default snapshot mirrors existing MODELS, WORKER_MODELS and AnthropicAccount slots without secrets", () => {
	const r = buildDefaultRegistrySnapshot();
	assert.deepEqual(r, registryFromExistingSlots());
	assert.equal(validateRoutingRegistry(r).ok, true);
	for (const [alias, ref] of Object.entries(MODELS)) {
		const m = r.models.find((x) => x.alias === alias);
		assert.ok(m, `missing MODELS.${alias}`);
		assert.deepEqual(m.modelRef, ref);
	}
	for (const w of WORKER_MODELS) {
		const m = r.models.find((x) => x.workerId === w.id);
		assert.ok(m, `missing worker ${w.id}`);
		assert.equal(m.harness, w.provider === "claude" ? "claude-code" : "pi");
		for (const acct of ["work", "personal"]) assert.ok(r.routes.some((x) => x.routeId === `worker:${w.id}:${acct}`));
	}
	assert.deepEqual(r.accounts.filter((a) => a.anthropicAccount).map((a) => [a.anthropicAccount, a.orgBoundary]), [["ap", "work"], ["personal", "personal"]]);
	const slots = r.payers.map((p) => p.authSlot);
	assert.ok(slots.includes("anthropic") && slots.includes(ANTHROPIC_PERSONAL_KEY));
	assert.ok(r.payers.every((p) => p.authSlot && !/@|sk-|AIza/.test(p.authSlot)));
	assert.ok(r.domains.every((d) => d.allowPaidFallback === false));

	// Default plans keep boundaries: work threads land on the work subscription, personal on the personal one.
	const w = planRoute(r, { domainId: "work", requiredCapabilities: ["vision"] });
	assert.equal(w.effectivePayer, "work-sub");
	const p = planRoute(r, { domainId: "personal", requiredCapabilities: ["vision"] });
	assert.equal(p.effectivePayer, "personal-sub");
	assert.ok(!r.domains.some((d) => d.allowedPayers.includes("unassigned-openai-sub")));
});

test("planStates strings become quota pressure only when capped", () => {
	assert.deepEqual(quotaPressureFromPlanStates({ claude: "5h 40%", "ai-pro": "weekly cap", "api-key": "billed per token" }), {});
	assert.deepEqual(quotaPressureFromPlanStates({ claude: "capped until Fri 05:17", "ai-pro": "capped until Sat 01:00" }), {
		agy: { reason: "capped until Sat 01:00" },
		anthropic: { reason: "capped until Fri 05:17" },
	});
});
