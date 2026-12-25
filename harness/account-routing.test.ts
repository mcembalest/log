import test from "node:test";
import assert from "node:assert/strict";
import {
	buildDefaultRegistrySnapshot,
	buildShadowTelemetryRecord,
	evaluateShadowEvidenceGate,
	guardFailoverChain,
	meteredValuation,
	planRoute,
	providerAccountsForSelection,
	quotaPressureFromPlanStates,
	registryFromExistingSlots,
	validateRoutingRegistry,
	type ObservedExecution,
	type RoutingRegistry,
	type RuntimeState,
	type ShadowTelemetryRecord,
} from "./account-routing.ts";
import type { HostCapacity } from "../workers/capacity.ts";
import { ANTHROPIC_PERSONAL_KEY, MODELS } from "./models.ts";
import { WORKER_MODELS } from "./drivers.ts";

// Generic, public-safe fixture: two boundaries; work has a plan, verified API credits and paid overage.
const fixture = (): RoutingRegistry => ({
	version: 2,
	accounts: [
		{ accountId: "work", principal: "work", orgBoundary: "work", anthropicAccount: "ap" },
		{ accountId: "personal", principal: "personal", orgBoundary: "personal", anthropicAccount: "personal" },
		{ accountId: "local", principal: "this-host", orgBoundary: "local" },
	],
	payers: [
		{ payerId: "work-sub", accountId: "work", billingClass: "native_subscription", provider: "anthropic", authSlot: "anthropic", entitlement: { status: "declared", apiAccess: false }, harnesses: ["pi", "claude-code"], allowedDomains: ["work-code"] },
		{ payerId: "work-credits", accountId: "work", billingClass: "api_credits", provider: "anthropic", authSlot: "anthropic-credits", quotaKey: "anthropic-credits", entitlement: { status: "verified", apiAccess: true }, allowedDomains: ["work-code"] },
		{ payerId: "work-api", accountId: "work", billingClass: "paid_overage", provider: "google", authSlot: "google", entitlement: { status: "verified", apiAccess: true }, allowedDomains: ["work-code"] },
		{ payerId: "personal-sub", accountId: "personal", billingClass: "native_subscription", provider: "anthropic", authSlot: "anthropic-personal", entitlement: { status: "declared", apiAccess: false } },
		{ payerId: "personal-api", accountId: "personal", billingClass: "paid_overage", provider: "google", authSlot: "google-personal", quotaKey: "google-personal", entitlement: { status: "verified", apiAccess: true } },
		{ payerId: "personal-bundle", accountId: "personal", billingClass: "bundled_subscription", provider: "google", authSlot: "bundle:pro", quotaKey: "bundle", entitlement: { status: "declared", apiAccess: false } },
		{ payerId: "local", accountId: "local", billingClass: "free_local", provider: "local", authSlot: "local", entitlement: { status: "verified", apiAccess: false } },
	],
	models: [
		{ modelId: "opus", modelRef: { provider: "anthropic", modelId: "claude-opus-x" }, harness: "pi", access: "native_plan", capabilities: ["chat", "codemode", "vision"] },
		{ modelId: "gem", modelRef: { provider: "google", modelId: "gemini-x" }, harness: "pi", access: "api", capabilities: ["chat", "codemode", "vision"] },
		{ modelId: "gem-app", modelRef: { provider: "google", modelId: "gemini-app" }, harness: "agy", access: "bundle_app", capabilities: ["chat"] },
		{ modelId: "cc-worker", modelRef: { provider: "anthropic", modelId: "sonnet" }, harness: "claude-code", access: "native_plan", capabilities: ["worker", "codemode"] },
		{ modelId: "tiny", modelRef: { provider: "local", modelId: "tiny" }, harness: "local", access: "local", capabilities: ["chat"] },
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
		{ routeId: "gem-personal-bundle", modelId: "gem", payerId: "personal-bundle", hostIds: ["laptop"] },
		{ routeId: "gemapp-personal-bundle", modelId: "gem-app", payerId: "personal-bundle", hostIds: ["laptop"] },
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
			allowedPayers: ["personal-sub", "personal-api", "personal-bundle", "local"],
			defaultPayers: { google: "personal-bundle" },
			allowPaidFallback: true,
			crossBoundaryAuthorized: ["local"],
		},
	],
});

const cap = (over: { memory?: boolean; disk?: boolean; quotas?: HostCapacity["pressure"]["quotas"] } = {}): HostCapacity => ({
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

const DEFAULT_CHAIN = ["NeonApi", "Opus", "Fable", "Neon", "GPT", "Local"];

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
	assert.equal(v1.ok, false);
	assert.deepEqual(v1, validateRoutingRegistry(r));
	assert.deepEqual(v1.errors.map((e) => `${e.code}@${e.path}`), [
		"dangling_reference@domains[0].preferredRoutes[0]",
		"missing_auth_slot@payers[1].authSlot",
		"secret_like_auth_slot@payers[2].authSlot",
		"duplicate_id@payers[7]",
		"dangling_reference@routes[9].hostIds[0]",
		"dangling_reference@routes[9].modelId",
	]);
});

test("cross-boundary bindings, org payers without approved domains, bundle API claims and bad paid configs are rejected", () => {
	const r = fixture();
	r.domains[0].allowedAccounts.push("personal");
	r.domains[1].allowedPayers.push("work-sub");
	r.domains.push({ domainId: "dead-paid", orgBoundary: "work", sensitivity: "internal", allowedAccounts: ["work"], allowedPayers: ["work-sub"], allowPaidFallback: true });
	r.domains.push({ domainId: "paid-only", orgBoundary: "work", sensitivity: "internal", allowedAccounts: ["work"], allowedPayers: ["work-api", "work-api"], allowPaidFallback: false });
	r.routes.push({ routeId: "w-cloud", modelId: "opus", payerId: "work-sub", hostIds: ["cloud"] });
	r.domains[0].preferredRoutes = ["w-cloud"];
	delete r.payers[1].allowedDomains; // org payer, no approved domains
	r.payers[5].entitlement.apiAccess = true; // bundle claiming API access
	r.routes.push({ routeId: "harness-bad", modelId: "cc-worker", payerId: "personal-api", hostIds: ["box"] });
	r.payers[4].harnesses = ["pi"];
	r.domains[1].defaultPayers = { google: "work-api" };
	const got = validateRoutingRegistry(r).errors.map((e) => `${e.code}@${e.path}`);
	for (const want of [
		"cross_boundary_leak@domains[0].allowedAccounts[1]",
		"cross_boundary_leak@domains[1].allowedPayers[4]",
		"paid_fallback_without_paid_payer@domains[2].allowPaidFallback",
		"paid_only_without_paid_consent@domains[3].allowPaidFallback",
		"host_boundary_leak@domains[0].preferredRoutes[0]",
		"org_payer_without_approved_domains@payers[1].allowedDomains",
		"bundled_api_claim@payers[5].entitlement.apiAccess",
		"provider_mismatch@routes[10]",
		"payer_harness_mismatch@routes[10]",
		"default_payer_mismatch@domains[1].defaultPayers.google",
	])
		assert.ok(got.includes(want), `missing ${want} in ${got.join(" | ")}`);
	const p = planRoute(r, { domainId: "work-code" }, allKnown());
	assert.equal(p.blockReason, "invalid_registry");
});

// ---- 1. billing classes + entitlement provenance -----------------------------------------------------------------

test("a bundled subscription never pays for API/frontier models, even if runtime claims API access", () => {
	const r = fixture();
	const rt = allKnown({ entitlements: { "personal-bundle": { status: "verified", apiAccess: true } } });
	const p = planRoute(r, { domainId: "personal-notes", requestedModel: "gem", requestedPayer: "personal-bundle" }, rt);
	assert.equal(p.ok, false);
	assert.ok(codes(p, "gem-personal-bundle").includes("bundled_no_api_entitlement"));
	// Its own app features are fine.
	const app = planRoute(r, { domainId: "personal-notes", requestedModel: "gem-app" }, rt);
	assert.equal(app.route?.routeId, "gemapp-personal-bundle");
	assert.equal(app.funding?.usage, "bundled_plan");
	assert.equal(app.funding?.entitlement.apiAccess, false);
	// The default google payer is the bundle, but a gem request goes to the API payer instead and says so.
	const g = planRoute(r, { domainId: "personal-notes", requestedModel: "gem" }, allKnown());
	assert.equal(g.route?.routeId, "gem-personal-api");
	assert.equal(g.funding?.usage, "paid_overage");
});

test("unknown entitlement never routes; declared serves only the primary payer; verified may serve fallbacks", () => {
	const r = fixture();
	r.payers[3].entitlement.status = "unknown";
	const p = planRoute(r, { domainId: "personal-notes", requiredCapabilities: ["vision"] }, allKnown());
	assert.ok(codes(p, "opus-personal-sub").includes("entitlement_unknown"));
	// Declared primary is fine…
	const w = planRoute(fixture(), { domainId: "work-code" }, allKnown());
	assert.equal(w.effectivePayer, "work-sub");
	assert.equal(w.funding?.entitlement.status, "declared");
	// …but a domain can require verified even for the primary.
	const strict = fixture();
	strict.domains[0].requireVerifiedEntitlement = true;
	const s = planRoute(strict, { domainId: "work-code" }, allKnown());
	assert.equal(s.effectivePayer, "work-credits");
	assert.ok(codes(s, "opus-work-sub").includes("entitlement_unverified"));
});

// ---- authorization boundaries ------------------------------------------------------------------------------------

test("work and personal never cross: candidates are rejected both ways, explicit cross requests block", () => {
	const r = fixture();
	const w = planRoute(r, { domainId: "work-code" }, allKnown());
	assert.equal(w.route?.accountId, "work");
	assert.ok(codes(w, "opus-personal-sub").includes("cross_boundary"));
	assert.ok(codes(w, "tiny-local").includes("cross_boundary"));
	const p = planRoute(r, { domainId: "personal-notes" }, allKnown());
	assert.equal(p.route?.accountId, "personal");
	assert.ok(codes(p, "opus-work-sub").includes("cross_boundary"));
	assert.ok(codes(p, "opus-work-sub").includes("payer_domain_restricted"));
	assert.equal(planRoute(r, { domainId: "work-code", requestedPayer: "personal-sub" }).blockReason, "requested_payer_not_authorized");
	assert.equal(planRoute(r, { domainId: "personal-notes", requestedPayer: "work-credits" }).blockReason, "requested_payer_not_authorized");
	assert.equal(planRoute(r, { domainId: "nope" }).blockReason, "unknown_domain");
});

// ---- 2. per-provider accounts + worker payer separation ----------------------------------------------------------

test("threads.account selects only the Anthropic slot; it never pays for another provider's key", () => {
	assert.deepEqual(providerAccountsForSelection("thread", "personal"), { anthropic: "personal" });
	assert.deepEqual(providerAccountsForSelection("worker", "personal"), { anthropic: "personal", google: "personal" });
	const r = buildDefaultRegistrySnapshot();
	const providerAccounts = providerAccountsForSelection("thread", "personal");
	// A work NeonApi thread stays on the work key even when threads.account is personal.
	const neon = planRoute(r, { domainId: "work", requestedModel: "NeonApi", providerAccounts });
	assert.equal(neon.ok, true);
	assert.equal(neon.effectivePayer, "work-api");
	assert.equal(neon.funding?.authSlot, "google");
	// Anthropic work routes are excluded by the selection (no silent switch to the personal account either).
	const opus = planRoute(r, { domainId: "work", requestedModel: "Opus", providerAccounts });
	assert.equal(opus.ok, false);
	assert.ok(codes(opus, "Opus:work").includes("provider_account_mismatch"));
	assert.ok(codes(opus, "Opus:personal").includes("cross_boundary"));
	// In the personal domain, the selection puts Opus on the personal slot.
	const po = planRoute(r, { domainId: "personal", requestedModel: "Opus", providerAccounts });
	assert.equal(po.funding?.authSlot, ANTHROPIC_PERSONAL_KEY);
});

test("worker payer is separate from the thread payer; a normal worker request is not a fallback", () => {
	const r = buildDefaultRegistrySnapshot();
	const w = planRoute(r, { domainId: "work", role: "worker" });
	assert.equal(w.ok, true);
	assert.equal(w.requestedPayer, "work-worker-sub");
	assert.equal(w.requestedPayerSource, "policy_primary");
	assert.equal(w.fallbackUsed, false);
	assert.equal(w.funding?.effectiveWorkerPayer, "work-worker-sub");
	assert.equal(w.funding?.effectiveThreadPayer, null);
	assert.equal(w.funding?.usage, "native_plan");
	const t = planRoute(r, { domainId: "work" });
	assert.equal(t.funding?.effectiveThreadPayer, "work-api");
	assert.equal(t.funding?.effectiveWorkerPayer, null);
	assert.equal(t.funding?.usage, "api_credits");
	// A thread (pi) credential never serves Claude Code workers.
	assert.ok(w.candidates.filter((c) => c.payerId === "work-sub").every((c) => !c.viable));
});

test("explicit requestedPayer is strict: no fallback to any other payer", () => {
	const r = fixture();
	const rt = allKnown({ quotas: { anthropic: { reason: "cap" } } });
	const p = planRoute(r, { domainId: "work-code", requestedPayer: "work-sub" }, rt);
	assert.equal(p.ok, false);
	assert.ok(codes(p, "opus-work-credits").includes("requested_payer_mismatch"));
	const d = planRoute(r, { domainId: "work-code", requestedPayer: "work-api" }, allKnown());
	assert.equal(d.effectivePayer, "work-api");
	assert.equal(d.fallbackUsed, false);
	assert.equal(d.paidFallbackUsed, false);
});

// ---- payer / billing fallbacks ----------------------------------------------------------------------------------

test("requested vs effective payer: plan first, verified credits next, paid overage blocked without consent", () => {
	const r = fixture();
	const a = planRoute(r, { domainId: "work-code" }, allKnown());
	assert.equal(a.requestedPayer, "work-sub");
	assert.equal(a.effectivePayer, "work-sub");
	assert.equal(a.fallbackUsed, false);
	assert.ok(codes(a, "gem-work-api").includes("paid_overage_not_authorized"));

	const b = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "5h window rejected" } } }));
	assert.equal(b.effectivePayer, "work-credits");
	assert.equal(b.requestedPayer, "work-sub");
	assert.equal(b.fallbackUsed, true);
	assert.equal(b.paidFallbackUsed, false);
	assert.equal(b.funding?.usage, "api_credits");

	// Verified zero credit balance blocks credits; overage needs consent → blocked.
	const c = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "cap" } }, creditBalances: { "work-credits": { remainingUsd: 0, verified: true, observedAt: 1 } } }));
	assert.equal(c.ok, false);
	assert.ok(c.blockCodes.includes("credit_balance_exhausted"));
	assert.ok(c.blockCodes.includes("paid_overage_not_authorized"));
	assert.equal(c.effectivePayer, null);
	// An unverified balance observation is not a balance.
	const u = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "cap" } }, creditBalances: { "work-credits": { remainingUsd: 0, verified: false, observedAt: 1 } } }));
	assert.equal(u.effectivePayer, "work-credits");
	assert.deepEqual(u.funding?.creditBalance, { status: "unknown" });
});

test("paid fallback is allowed and flagged only when policy permits; the override can only tighten", () => {
	const r = fixture();
	const tripped = allKnown({ health: { anthropic: { status: "tripped", trippedAt: 999_000, cooldownMs: 60_000, failures: 1, reason: "402" } } });
	const p = planRoute(r, { domainId: "personal-notes", requiredCapabilities: ["vision"] }, tripped);
	assert.equal(p.requestedPayer, "personal-sub");
	assert.equal(p.effectivePayer, "personal-api");
	assert.equal(p.fallbackUsed, true);
	assert.equal(p.paidFallbackUsed, true);
	assert.ok(codes(p, "opus-personal-sub").includes("provider_tripped"));
	const tight = planRoute(r, { domainId: "personal-notes", requiredCapabilities: ["vision"], allowPaidFallbackOverride: false }, tripped);
	assert.equal(tight.ok, false);
	assert.ok(tight.blockCodes.includes("paid_overage_not_authorized"));
	const widen = planRoute(r, { domainId: "work-code", allowPaidFallbackOverride: true }, allKnown({ quotas: { anthropic: { reason: "cap" }, "anthropic-credits": { reason: "cap" } } }));
	assert.equal(widen.ok, false);
	assert.equal(widen.paidFallbackAllowed, false);
	assert.equal(planRoute(r, { domainId: "personal-notes" }, { ...tripped, now: 2_000_000 }).effectivePayer, "personal-sub");
});

// ---- known vs unknown capacity / quota --------------------------------------------------------------------------

test("absent snapshots are reported unknown, never healthy; strict modes reject unknowns", () => {
	const r = fixture();
	const p = planRoute(r, { domainId: "work-code" });
	assert.equal(p.ok, true);
	assert.equal(p.capacityState, "unknown");
	assert.equal(p.quotaState, "unknown");
	assert.equal(p.healthState, "unknown");
	assert.deepEqual(p.funding?.creditBalance, { status: "unknown" });
	assert.ok(planRoute(r, { domainId: "work-code" }, { requireKnownCapacity: true }).blockCodes.includes("capacity_unknown"));
	assert.ok(planRoute(r, { domainId: "work-code" }, { requireKnownQuota: true }).blockCodes.includes("quota_unknown"));
	const k = planRoute(r, { domainId: "work-code", role: "worker" }, { quotas: {}, hosts: { rex: cap() } });
	assert.equal(k.route?.hostId, "rex");
	assert.equal(k.capacityState, "known");
});

test("pressure flags reject with explicit codes; expired resets clear quota pressure", () => {
	const r = fixture();
	const bad = cap({ memory: true, disk: true, quotas: { anthropic: { reason: "7d window at 99%" } } });
	const p = planRoute(r, { domainId: "work-code" }, { hosts: { laptop: bad, box: bad, rex: bad, cloud: bad } });
	assert.equal(p.ok, false);
	assert.deepEqual(codes(p, "opus-work-sub"), ["quota_pressure", "host_memory_pressure", "host_disk_pressure"]);
	assert.equal(p.capacityState, "known");
	assert.equal(p.quotaState, "known");
	const q = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "cap", resetsAt: 500_000 } } }));
	assert.equal(q.effectivePayer, "work-sub");
});

// ---- compute placement -----------------------------------------------------------------------------------------

test("placement prefers local → contained → remote_rex → cloud and skips saturated or pressured hosts", () => {
	const r = fixture();
	const req = { domainId: "work-code", role: "worker" as const };
	assert.equal(planRoute(r, req, allKnown()).route?.hostId, "laptop");
	assert.equal(planRoute(r, req, allKnown({ inFlight: { laptop: 2 } })).route?.hostId, "box");
	const p = planRoute(r, req, allKnown({ inFlight: { laptop: 2 }, hosts: { laptop: cap(), box: cap({ memory: true }), rex: cap(), cloud: cap() } }));
	assert.equal(p.route?.locality, "remote_rex");
	assert.equal(p.fallbackUsed, false);
	assert.deepEqual(codes(p, "worker-work", "laptop"), ["host_saturated"]);
	assert.deepEqual(codes(p, "worker-work", "box"), ["host_memory_pressure"]);
	assert.deepEqual(codes(p, "worker-work", "cloud"), ["host_boundary"]);
});

// ---- capabilities + audit trail --------------------------------------------------------------------------------

test("capability filtering and a deterministic candidate audit trail", () => {
	const r = fixture();
	const c = planRoute(r, { domainId: "work-code", requiredCapabilities: ["contained", "codemode"] }, allKnown());
	assert.equal(c.route?.routeId, "worker-work");
	assert.equal(c.route?.hostId, "box");
	assert.ok(codes(c, "opus-work-sub").includes("missing_capability"));
	assert.ok(planRoute(r, { domainId: "work-code", requiredCapabilities: ["sys1"] }, allKnown()).blockCodes.includes("missing_capability"));
	assert.deepEqual(c, planRoute(r, { domainId: "work-code", requiredCapabilities: ["contained", "codemode"] }, allKnown()));
	assert.equal(c.candidates.length, r.routes.reduce((n, x) => n + x.hostIds.length, 0));
	assert.equal(c.candidates.filter((x) => x.selected).length, 1);
	assert.equal(c.candidates.filter((x) => x.primary).length, 1);
	const ranks = c.candidates.filter((x) => x.viable).map((x) => x.rank ?? 0).sort((a, b) => a - b);
	assert.deepEqual(ranks, ranks.map((_, i) => i + 1));
	assert.ok(c.candidates.filter((x) => !x.viable).every((x) => x.rank === null && x.rejections.length > 0));
	assert.equal(planRoute(r, { domainId: "work-code", requestedHost: "mars" }).blockReason, "unknown_requested_host");
});

// ---- 3. failover chain guard -----------------------------------------------------------------------------------

test("failover chain guard blocks cross-domain and unverified entitlement jumps at every hop", () => {
	const r = buildDefaultRegistrySnapshot();
	const g = guardFailoverChain(r, { chain: DEFAULT_CHAIN, domainIds: ["work", "personal"], switchAll: true });
	assert.deepEqual(g.hops.map((h) => [h.modelId, h.allowed]), [["NeonApi", false], ["Opus", false], ["Fable", false], ["Neon", false], ["GPT", false], ["Local", true]]);
	const by = (m: string) => g.hops.find((h) => h.modelId === m)!;
	assert.ok(by("NeonApi").codes.includes("cross_domain_jump")); // backup.all would move personal threads onto the work key
	assert.equal(by("NeonApi").domains.find((d) => d.domainId === "work")?.allowed, true);
	assert.ok(by("Opus").codes.includes("unverified_entitlement_jump"));
	assert.ok(by("Neon").codes.includes("bundled_entitlement_jump"));
	assert.ok(by("GPT").codes.includes("cross_domain_jump"));
	assert.deepEqual(g.selected, { index: 5, modelId: "Local" });
	assert.deepEqual(by("Local").domains.map((d) => [d.effectivePayer, d.billingClass, d.entitlementStatus]), [["local", "free_local", "verified"], ["local", "free_local", "verified"]]);

	// Verified entitlements unlock Opus per domain, each on its own payer, never the other's.
	const verified = { entitlements: { "work-sub": { status: "verified" as const }, "personal-sub": { status: "verified" as const } } };
	const g2 = guardFailoverChain(r, { chain: DEFAULT_CHAIN, domainIds: ["work", "personal"], switchAll: true }, verified);
	assert.deepEqual(g2.selected, { index: 1, modelId: "Opus" });
	assert.deepEqual(g2.hops[1].domains.map((d) => [d.domainId, d.effectivePayer]), [["personal", "personal-sub"], ["work", "work-sub"]]);
	// Without switchAll only the first domain is considered: NeonApi is the primary and is allowed for work.
	const g3 = guardFailoverChain(r, { chain: DEFAULT_CHAIN, domainIds: ["work"], switchAll: false });
	assert.deepEqual(g3.selected, { index: 0, modelId: "NeonApi" });
	assert.equal(g3.hops[0].role, "primary");
	assert.deepEqual(g3.hops[0].domains[0], { domainId: "work", allowed: true, effectivePayer: "work-api", billingClass: "api_credits", entitlementStatus: "declared", codes: [] });
	assert.deepEqual(guardFailoverChain(r, { chain: ["Nope"], domainIds: ["work"], switchAll: false }).hops[0].codes, ["unknown_requested_model"]);
});

// ---- 4 + 5. entitlement / valuation / balance separation, shadow record, evidence gate ---------------------------

const observed = (over: Partial<ObservedExecution> = {}): ObservedExecution => ({
	source: "passive_observation",
	at: 1_700_000_000_000,
	latencyMs: 1200,
	tokens: { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 },
	prices: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
	result: { ok: true, verified: true },
	...over,
});

test("shadow record keeps entitlement, metered valuation and credit balance separate", () => {
	const r = fixture();
	const plan = planRoute(r, { domainId: "work-code" }, allKnown({ quotas: { anthropic: { reason: "cap" } } }));
	const built = buildShadowTelemetryRecord(r, plan, observed());
	assert.equal(built.ok, true);
	if (!built.ok) return;
	const rec = built.record;
	assert.equal(rec.liveProbe, false);
	assert.equal(rec.crossDomain, false);
	assert.deepEqual(rec.requested, { payerId: "work-sub", source: "policy_primary" });
	assert.equal(rec.selected?.payerId, "work-credits");
	assert.deepEqual(rec.credentialRef, { authSlot: "anthropic-credits" });
	assert.equal(rec.billingClass, "api_credits");
	assert.equal(rec.effectiveThreadPayer, "work-credits");
	assert.equal(rec.effectiveWorkerPayer, null);
	// (a) entitlement, (b) valuation, (c) balance — three different things.
	assert.deepEqual(rec.entitlement, { status: "verified", apiAccess: true });
	assert.deepEqual(rec.meteredValuation, { kind: "token_priced_valuation", usd: 4.5, basis: "list_price_per_mtok", isInvoice: false, isCashOutOfPocket: false });
	assert.deepEqual(rec.creditBalance, { status: "unknown" }); // not derived from valuation
	assert.equal(rec.result, "verified_ok");
	assert.equal(rec.latencyMs, 1200);
	assert.equal(rec.hostId, "laptop");
	// An unverified balance stays unknown; a verified one is carried as observed.
	const unv = buildShadowTelemetryRecord(r, plan, observed({ creditBalance: { remainingUsd: 12, verified: false, observedAt: 5 } }));
	assert.ok(unv.ok && unv.record.creditBalance.status === "unknown");
	const ver = buildShadowTelemetryRecord(r, plan, observed({ creditBalance: { remainingUsd: 12, verified: true, observedAt: 5 } }));
	assert.ok(ver.ok);
	if (ver.ok) assert.deepEqual(ver.record.creditBalance, { status: "verified", remainingUsd: 12, observedAt: 5 });
	// Without observation: all unknown, nothing guessed.
	const bare = buildShadowTelemetryRecord(r, plan);
	assert.ok(bare.ok);
	if (bare.ok) {
		assert.equal(bare.record.tokens, "unknown");
		assert.equal(bare.record.meteredValuation, "unknown");
		assert.equal(bare.record.latencyMs, "unknown");
		assert.equal(bare.record.result, "not_observed");
	}
	assert.equal(meteredValuation({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }).usd, 0);
});

test("shadow builder refuses live probes, executions of blocked plans and silent payer/host fallbacks", () => {
	const r = fixture();
	const plan = planRoute(r, { domainId: "work-code" }, allKnown());
	const probe = { ...observed(), source: "live_probe" } as unknown as ObservedExecution;
	assert.deepEqual(buildShadowTelemetryRecord(r, plan, probe), { ok: false, error: "live_probe_forbidden" });
	assert.deepEqual(buildShadowTelemetryRecord(r, plan, observed({ payerId: "personal-sub" })), { ok: false, error: "observed_payer_mismatch" });
	assert.deepEqual(buildShadowTelemetryRecord(r, plan, observed({ hostId: "rex" })), { ok: false, error: "observed_host_mismatch" });
	const blocked = planRoute(r, { domainId: "work-code", requiredCapabilities: ["sys1"] }, allKnown());
	assert.deepEqual(buildShadowTelemetryRecord(r, blocked, observed()), { ok: false, error: "execution_despite_block" });
	const forged = { ...plan, route: { ...plan.route!, accountId: "personal" } };
	assert.deepEqual(buildShadowTelemetryRecord(r, forged, observed()), { ok: false, error: "cross_domain_route" });
});

test("shadow evidence gate promotes only on enough verified, passive, entitled, balance-known evidence", () => {
	const r = fixture();
	const rt = allKnown({ quotas: { anthropic: { reason: "cap" } } });
	const plan = planRoute(r, { domainId: "work-code" }, rt);
	const rec = (o: Partial<ObservedExecution> = {}): ShadowTelemetryRecord => {
		const b = buildShadowTelemetryRecord(r, plan, observed(o));
		assert.ok(b.ok);
		return (b as { ok: true; record: ShadowTelemetryRecord }).record;
	};
	const good = Array.from({ length: 20 }, () => rec({ creditBalance: { remainingUsd: 50, verified: true, observedAt: 1 } }));
	const pass = evaluateShadowEvidenceGate(good, { domainId: "work-code" });
	assert.equal(pass.promote, true);
	assert.equal(pass.recommendedMode, "active");
	assert.equal(pass.counts.verifiedOk, 20);

	const few = evaluateShadowEvidenceGate(good.slice(0, 5), { domainId: "work-code" });
	assert.equal(few.promote, false);
	assert.deepEqual(few.checks.filter((c) => !c.pass).map((c) => c.id), ["enough_records"]);

	const noBalance = evaluateShadowEvidenceGate(Array.from({ length: 20 }, () => rec()), { domainId: "work-code" });
	assert.deepEqual(noBalance.checks.filter((c) => !c.pass).map((c) => c.id), ["credit_balance_known"]);

	const unverified = evaluateShadowEvidenceGate([...good.slice(1), rec({ result: { ok: true, verified: false }, creditBalance: { remainingUsd: 1, verified: true, observedAt: 1 } })], { domainId: "work-code" });
	assert.ok(unverified.checks.some((c) => c.id === "verified_results" && !c.pass));

	// Declared (unverified) entitlement on the primary blocks promotion.
	const declaredPlan = planRoute(r, { domainId: "work-code" }, allKnown());
	const declared = Array.from({ length: 20 }, () => {
		const b = buildShadowTelemetryRecord(r, declaredPlan, observed());
		return (b as { ok: true; record: ShadowTelemetryRecord }).record;
	});
	const d = evaluateShadowEvidenceGate(declared, { domainId: "work-code" });
	assert.deepEqual(d.checks.filter((c) => !c.pass).map((c) => c.id), ["verified_entitlement"]);

	// Paid fallbacks block promotion.
	const tripped = allKnown({ health: { anthropic: { status: "tripped", failures: 1 } }, entitlements: { "personal-sub": { status: "verified" } } });
	const paidPlan = planRoute(r, { domainId: "personal-notes", requiredCapabilities: ["vision"] }, tripped);
	assert.equal(paidPlan.paidFallbackUsed, true);
	const paid = Array.from({ length: 20 }, () => (buildShadowTelemetryRecord(r, paidPlan, observed({ creditBalance: { remainingUsd: 9, verified: true, observedAt: 1 } })) as { ok: true; record: ShadowTelemetryRecord }).record);
	assert.ok(evaluateShadowEvidenceGate(paid, { domainId: "personal-notes" }).checks.some((c) => c.id === "no_paid_fallback" && !c.pass));
	assert.equal(evaluateShadowEvidenceGate([], { domainId: "work-code" }).promote, false);
});

// ---- 6. existing slots + Neon/Opus defaults --------------------------------------------------------------------

test("the default snapshot mirrors existing slots without secrets and keeps Neon/Opus preference", () => {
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
	// The bundle never claims API access; Neon (frontier, API) is never paid by it.
	const bundle = r.payers.find((p) => p.billingClass === "bundled_subscription")!;
	assert.equal(bundle.entitlement.apiAccess, false);
	assert.equal(r.models.find((m) => m.modelId === "Neon")?.access, "api");

	// Neon/Opus first, not alphabetical (Fable would win a pure id tie-break).
	assert.deepEqual(r.domains.find((d) => d.domainId === "work")?.preferredRoutes?.slice(0, 3), ["NeonApi:work", "Opus:work", "Fable:work"]);
	const w = planRoute(r, { domainId: "work" });
	assert.equal(w.route?.routeId, "NeonApi:work");
	assert.equal(w.fallbackUsed, false);
	const p = planRoute(r, { domainId: "personal" });
	assert.equal(p.route?.routeId, "Opus:personal");
	assert.ok(codes(p, "Neon:personal").includes("bundled_no_api_entitlement"));
	const wo = planRoute(r, { domainId: "work", requestedModel: "Opus" });
	assert.equal(wo.route?.routeId, "Opus:work");
	assert.ok(!r.domains.some((d) => d.allowedPayers.includes("unassigned-openai-sub")));
});

test("planStates strings become quota pressure only when capped", () => {
	assert.deepEqual(quotaPressureFromPlanStates({ claude: "5h 40%", "ai-pro": "weekly cap", "api-key": "billed per token" }), {});
	assert.deepEqual(quotaPressureFromPlanStates({ claude: "capped until Fri 05:17", "ai-pro": "capped until Sat 01:00" }), {
		agy: { reason: "capped until Sat 01:00" },
		anthropic: { reason: "capped until Fri 05:17" },
	});
});
