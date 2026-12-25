// Shadow-only account routing projection and four-way Usage billing clarity.
// Strictly passive and read-only: distinguishes plan-included allowance ($0 cash overage), credit-funded API valuation
// (token-priced equivalent against a credit pool), actual net cash / billed overage, and unknown/unverified balances,
// and projects Log = f(config) room+thread domain overrides onto harness/account-routing.ts without ever switching
// live models, mutating failover, or issuing paid probes.
import {
	buildDefaultRegistrySnapshot,
	buildShadowTelemetryRecord,
	evaluateShadowEvidenceGate,
	guardFailoverChain,
	planRoute,
	providerAccountsForSelection,
	quotaPressureFromPlanStates,
	type BillingClass,
	type CreditBalance,
	type CreditBalanceObservation,
	type Entitlement,
	type EntitlementStatus,
	type FailoverChainGuard,
	type RoutePlan,
	type RouteRole,
	type RoutingRegistry,
	type RuntimeState,
	type ShadowGateResult,
	type ShadowTelemetryRecord,
	type TokenUsage,
} from "../harness/account-routing.ts";
import type { ProviderHealthEntry } from "../harness/failover.ts";
import type { AnthropicAccount } from "../harness/models.ts";
import { ancestorsOf, type WorkspaceTree } from "../server/activity.ts";
import { conf } from "../server/config.ts";
import { logHome } from "../server/home.ts";

export type FundingCategory = "plan_included" | "credit_funded" | "net_cash" | "unknown";
export type DomainId = "work" | "personal";
export type BalanceState = CreditBalance | { status: "not_applicable" };

export interface PayerFundingInput {
	id: string;
	provider?: string;
	billingClass?: BillingClass | "unknown";
	usd: number;
	overageActive?: boolean;
	entitlementVerified?: boolean;
	creditBalance?: CreditBalanceObservation;
	cacheReadUsd?: number;
	cacheWriteUsd?: number | "unknown";
}

export interface PayerFundingClassification {
	fundingCategory: FundingCategory;
	billingClass: BillingClass | "unknown";
	entitlementStatus: EntitlementStatus;
	planAllowanceEquivUsd: number;
	creditFundedValuationUsd: number;
	netCashUsd: number | "unknown";
	creditBalance: BalanceState;
	overageActive: boolean;
}

export interface FundingSummary {
	planIncludedUsd: number;
	creditFundedValuationUsd: number;
	netCashUsd: number | "unknown";
	knownNetCashUsd: number;
	unknownValuationUsd: number;
	unknownBalanceCount: number;
	overageActive: boolean;
	cacheCost: {
		cacheReadUsd: number;
		cacheWriteUsd: number | "unknown";
		knownCacheWriteUsd: number;
		unknownCacheWriteRows: number;
	};
}

export interface ShadowDomainConfig {
	mode: "off" | "shadow";
	defaultDomain: DomainId;
	workRooms: readonly number[];
	personalRooms: readonly number[];
	workThreads: readonly number[];
	personalThreads: readonly number[];
}

export interface DomainResolution {
	threadId: number;
	domainId: DomainId;
	source: "thread_override" | "room_override" | "default";
	matchedRoomId: number | null;
	conflict: boolean;
}

export interface ShadowRouteSummary {
	domainId: DomainId;
	role: RouteRole;
	surface: "threads" | "workers" | "nightly";
	requestedModel: string;
	ok: boolean;
	routeId: string | null;
	requestedPayer: string | null;
	effectivePayer: string | null;
	billingClass: BillingClass | null;
	fundingCategory: FundingCategory;
	entitlementStatus: EntitlementStatus;
	creditBalance: BalanceState;
	fallbackUsed: boolean;
	paidFallbackUsed: boolean;
	blockReason: RoutePlan["blockReason"];
	blockCodes: RoutePlan["blockCodes"];
}

export interface ShadowFailoverSummary {
	switchAll: boolean;
	chain: string[];
	allowedHops: number;
	totalHops: number;
	selectedModel: string | null;
	hops: {
		index: number;
		modelId: string;
		role: "primary" | "fallback";
		allowed: boolean;
		codes: string[];
	}[];
}

export interface ShadowGateSummary {
	domainId: DomainId;
	promote: boolean;
	recommendedMode: "shadow" | "active";
	records: number;
	unmetChecks: string[];
}

export interface ShadowRoutingSnapshot {
	schema: "log.usage.routing-shadow/1";
	mode: "off" | "shadow";
	liveSwitchingEnabled: false;
	liveProbesEnabled: false;
	autoFallbackMutated: false;
	at: number;
	config: ShadowDomainConfig & {
		threadsModel: string;
		threadsAccount: AnthropicAccount;
		workersModel: string;
		workersAccount: AnthropicAccount;
		nightlyModel: string;
		nightlyAccount: AnthropicAccount;
		backupAll: boolean;
		backupChain: string[];
	};
	resolvedThread: DomainResolution | null;
	plans: ShadowRouteSummary[];
	failoverGuard: ShadowFailoverSummary;
	evidenceGate: ShadowGateSummary[];
	recordsCount: number;
}

export interface ObservedPayerRow {
	id: string;
	usd: number;
	turns: number;
	tokens: TokenUsage;
	fundingCategory: FundingCategory;
	billingClass: BillingClass | "unknown";
	entitlementStatus: EntitlementStatus;
	netCashUsd: number | "unknown";
	creditBalance: BalanceState;
	overageActive: boolean;
	cacheReadUsd: number;
	cacheWriteUsd: number | "unknown";
}

const round2 = (x: number) => Math.round(x * 100) / 100;
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

const verifiedBalance = (obs?: CreditBalanceObservation): CreditBalance =>
	obs && obs.verified && Number.isFinite(obs.remainingUsd)
		? { status: "verified", remainingUsd: round4(obs.remainingUsd), observedAt: obs.observedAt }
		: { status: "unknown" };

export const fundingCategoryForBillingClass = (
	billingClass: BillingClass | "unknown" | null,
	entitlementStatus: EntitlementStatus,
	overageActive = false,
): FundingCategory => {
	if (!billingClass || billingClass === "unknown") return "unknown";
	if (billingClass === "paid_overage") return "net_cash";
	if (billingClass === "api_credits") return "credit_funded";
	if (billingClass === "free_local" || billingClass === "free_tier") return "plan_included";
	if (billingClass === "bundled_subscription") return entitlementStatus === "unknown" ? "unknown" : "plan_included";
	if (billingClass === "native_subscription") {
		if (entitlementStatus === "unknown") return "unknown";
		return overageActive ? "net_cash" : "plan_included";
	}
	return "unknown";
};

const inferBillingClass = (id: string, provider?: string): { billingClass: BillingClass | "unknown"; defaultEntitlement: EntitlementStatus } => {
	if (id.startsWith("anthropic-threads") || id.startsWith("anthropic-cc") || provider === "anthropic") {
		return { billingClass: "native_subscription", defaultEntitlement: "declared" };
	}
	if (id.startsWith("google-") || id === "agy-key" || provider === "google") {
		return { billingClass: "api_credits", defaultEntitlement: "declared" };
	}
	if (id === "agy-pro" || provider === "agy") {
		return { billingClass: "bundled_subscription", defaultEntitlement: "unknown" };
	}
	if (id === "openai" || provider === "openai") {
		return { billingClass: "native_subscription", defaultEntitlement: "unknown" };
	}
	if (id === "local" || provider === "local") {
		return { billingClass: "free_local", defaultEntitlement: "verified" };
	}
	return { billingClass: "unknown", defaultEntitlement: "unknown" };
};

/**
 * Classifies one Usage payer bucket into the four-way funding taxonomy without guessing unverified balances or
 * conflating token-priced list valuations with out-of-pocket cash spend.
 */
export const classifyPayerFunding = (input: PayerFundingInput): PayerFundingClassification => {
	const usd = Number.isFinite(input.usd) ? round4(Math.max(0, input.usd)) : 0;
	const inferred = inferBillingClass(input.id, input.provider);
	const billingClass = input.billingClass ?? inferred.billingClass;
	const entitlementStatus: EntitlementStatus =
		billingClass === "bundled_subscription" || billingClass === "unknown"
			? "unknown"
			: input.entitlementVerified
				? "verified"
				: inferred.defaultEntitlement;
	const overageActive = Boolean(input.overageActive && billingClass === "native_subscription");
	const fundingCategory = fundingCategoryForBillingClass(billingClass, entitlementStatus, overageActive);

	if (fundingCategory === "plan_included") {
		return {
			fundingCategory,
			billingClass,
			entitlementStatus,
			planAllowanceEquivUsd: usd,
			creditFundedValuationUsd: 0,
			netCashUsd: 0,
			creditBalance: { status: "not_applicable" },
			overageActive: false,
		};
	}

	if (fundingCategory === "credit_funded") {
		const creditBalance = verifiedBalance(input.creditBalance);
		const coveredByVerifiedPool = creditBalance.status === "verified" && creditBalance.remainingUsd > 0;
		return {
			fundingCategory,
			billingClass,
			entitlementStatus,
			planAllowanceEquivUsd: 0,
			creditFundedValuationUsd: usd,
			netCashUsd: coveredByVerifiedPool ? 0 : "unknown",
			creditBalance,
			overageActive: false,
		};
	}

	if (fundingCategory === "net_cash") {
		if (billingClass === "paid_overage") {
			return {
				fundingCategory,
				billingClass,
				entitlementStatus,
				planAllowanceEquivUsd: 0,
				creditFundedValuationUsd: 0,
				netCashUsd: usd,
				creditBalance: input.creditBalance ? verifiedBalance(input.creditBalance) : { status: "not_applicable" },
				overageActive: true,
			};
		}
		// Subscription overage reported active by provider headers, but exact split between prior included calls
		// and billed overage calls is not itemized by rate-limit headers: keep net cash unknown rather than guessing.
		return {
			fundingCategory,
			billingClass,
			entitlementStatus,
			planAllowanceEquivUsd: usd,
			creditFundedValuationUsd: 0,
			netCashUsd: "unknown",
			creditBalance: { status: "unknown" },
			overageActive: true,
		};
	}

	return {
		fundingCategory: "unknown",
		billingClass,
		entitlementStatus: "unknown",
		planAllowanceEquivUsd: 0,
		creditFundedValuationUsd: 0,
		netCashUsd: "unknown",
		creditBalance: { status: "unknown" },
		overageActive: false,
	};
};

/**
 * Rolls up per-payer classifications into day-level totals that keep plan-included allowance, credit-funded API
 * valuation, actual net cash, unknown balances, and measured vs unknown cache writes strictly separated.
 */
export const summarizeFunding = (rows: readonly ObservedPayerRow[]): FundingSummary => {
	let planIncludedUsd = 0;
	let creditFundedValuationUsd = 0;
	let knownNetCashUsd = 0;
	let unknownValuationUsd = 0;
	let unknownBalanceCount = 0;
	let anyUnknownCash = false;
	let overageActive = false;
	let cacheReadUsd = 0;
	let knownCacheWriteUsd = 0;
	let unknownCacheWriteRows = 0;

	for (const r of rows) {
		if (r.overageActive) overageActive = true;
		if (r.fundingCategory === "plan_included") planIncludedUsd += r.usd;
		else if (r.fundingCategory === "credit_funded") creditFundedValuationUsd += r.usd;
		else if (r.fundingCategory === "unknown") unknownValuationUsd += r.usd;
		else if (r.fundingCategory === "net_cash" && r.billingClass === "native_subscription") planIncludedUsd += r.usd;

		if (r.netCashUsd === "unknown") anyUnknownCash = true;
		else knownNetCashUsd += r.netCashUsd;

		if (r.creditBalance.status === "unknown" || r.fundingCategory === "unknown") unknownBalanceCount++;

		cacheReadUsd += r.cacheReadUsd;
		if (r.cacheWriteUsd === "unknown") unknownCacheWriteRows++;
		else knownCacheWriteUsd += r.cacheWriteUsd;
	}

	return {
		planIncludedUsd: round2(planIncludedUsd),
		creditFundedValuationUsd: round2(creditFundedValuationUsd),
		netCashUsd: anyUnknownCash ? "unknown" : round2(knownNetCashUsd),
		knownNetCashUsd: round2(knownNetCashUsd),
		unknownValuationUsd: round2(unknownValuationUsd),
		unknownBalanceCount,
		overageActive,
		cacheCost: {
			cacheReadUsd: round2(cacheReadUsd),
			cacheWriteUsd: unknownCacheWriteRows > 0 ? "unknown" : round2(knownCacheWriteUsd),
			knownCacheWriteUsd: round2(knownCacheWriteUsd),
			unknownCacheWriteRows,
		},
	};
};

/** Reads the declarative shadow-only routing domain config from Log = f(config). */
export const readShadowDomainConfig = (home = logHome()): ShadowDomainConfig => ({
	mode: conf("routing.mode", home) === "off" ? "off" : "shadow",
	defaultDomain: conf("routing.defaultDomain", home) === "work" ? "work" : "personal",
	workRooms: conf("routing.workRooms", home),
	personalRooms: conf("routing.personalRooms", home),
	workThreads: conf("routing.workThreads", home),
	personalThreads: conf("routing.personalThreads", home),
});

/**
 * Resolves a thread's routing domain from Log = f(config) overrides:
 *   1. Thread override (routing.workThreads / routing.personalThreads)
 *   2. Nearest ancestor room override (routing.workRooms / routing.personalRooms)
 *   3. Fallback default (routing.defaultDomain)
 * If both work and personal list the same thread or same ancestor room, falls back conservatively to "personal"
 * with `conflict: true` rather than silently widening into an org boundary.
 */
export const resolveThreadDomain = (
	threadId: number,
	cfg: ShadowDomainConfig,
	tree?: WorkspaceTree,
): DomainResolution => {
	const inWorkThread = cfg.workThreads.includes(threadId);
	const inPersonalThread = cfg.personalThreads.includes(threadId);
	if (inWorkThread && inPersonalThread) {
		return { threadId, domainId: "personal", source: "thread_override", matchedRoomId: null, conflict: true };
	}
	if (inWorkThread) return { threadId, domainId: "work", source: "thread_override", matchedRoomId: null, conflict: false };
	if (inPersonalThread) return { threadId, domainId: "personal", source: "thread_override", matchedRoomId: null, conflict: false };

	if (tree && (cfg.workRooms.length || cfg.personalRooms.length)) {
		const workSet = new Set(cfg.workRooms);
		const personalSet = new Set(cfg.personalRooms);
		for (const anc of ancestorsOf(threadId, tree)) {
			const inWork = workSet.has(anc);
			const inPersonal = personalSet.has(anc);
			if (inWork && inPersonal) {
				return { threadId, domainId: "personal", source: "room_override", matchedRoomId: anc, conflict: true };
			}
			if (inWork) return { threadId, domainId: "work", source: "room_override", matchedRoomId: anc, conflict: false };
			if (inPersonal) return { threadId, domainId: "personal", source: "room_override", matchedRoomId: anc, conflict: false };
		}
	}

	return { threadId, domainId: cfg.defaultDomain, source: "default", matchedRoomId: null, conflict: false };
};

const summarizePlan = (
	domainId: DomainId,
	surface: "threads" | "workers" | "nightly",
	requestedModel: string,
	plan: RoutePlan,
	overageActive: boolean,
): ShadowRouteSummary => {
	const billingClass = plan.funding?.billingClass ?? null;
	const entitlementStatus: EntitlementStatus = plan.funding?.entitlement.status ?? "unknown";
	const creditBalance: BalanceState =
		billingClass === "api_credits"
			? (plan.funding?.creditBalance ?? { status: "unknown" })
			: billingClass === "native_subscription" || billingClass === "free_local" || billingClass === "free_tier"
				? (overageActive ? { status: "unknown" } : { status: "not_applicable" })
				: { status: "unknown" };
	return {
		domainId,
		role: plan.role,
		surface,
		requestedModel,
		ok: plan.ok,
		routeId: plan.route?.routeId ?? null,
		requestedPayer: plan.requestedPayer,
		effectivePayer: plan.effectivePayer,
		billingClass,
		fundingCategory: fundingCategoryForBillingClass(billingClass, entitlementStatus, overageActive && billingClass === "native_subscription"),
		entitlementStatus,
		creditBalance,
		fallbackUsed: plan.fallbackUsed,
		paidFallbackUsed: plan.paidFallbackUsed,
		blockReason: plan.blockReason,
		blockCodes: plan.blockCodes,
	};
};

const summarizeFailover = (chain: string[], guard: FailoverChainGuard): ShadowFailoverSummary => ({
	switchAll: guard.switchAll,
	chain: [...chain],
	allowedHops: guard.hops.filter((h) => h.allowed).length,
	totalHops: guard.hops.length,
	selectedModel: guard.selected?.modelId ?? null,
	hops: guard.hops.map((h) => ({
		index: h.index,
		modelId: h.modelId,
		role: h.role,
		allowed: h.allowed,
		codes: [...h.codes],
	})),
});

const summarizeGate = (domainId: DomainId, gate: ShadowGateResult): ShadowGateSummary => ({
	domainId,
	promote: gate.promote,
	recommendedMode: gate.recommendedMode,
	records: gate.counts.records,
	unmetChecks: gate.checks.filter((c) => !c.pass).map((c) => c.id),
});

export interface ShadowSnapshotOptions {
	home?: string;
	tree?: WorkspaceTree;
	threadId?: number;
	quota?: { plans?: Record<string, string | undefined>; anthropic?: { overageInUse?: boolean } | null } | null;
	health?: Record<string, ProviderHealthEntry>;
	entitlements?: Record<string, Partial<Entitlement>>;
	creditBalances?: Record<string, CreditBalanceObservation>;
	observedPayers?: readonly ObservedPayerRow[];
	registry?: RoutingRegistry;
	now?: number;
	configOverride?: Partial<ShadowRoutingSnapshot["config"]>;
}

const domainAndRoleOfRow = (id: string): { domainId: DomainId; role: RouteRole; payerId: string } | null => {
	if (id === "anthropic-threads") return { domainId: "work", role: "thread", payerId: "work-sub" };
	if (id === "anthropic-threads-personal") return { domainId: "personal", role: "thread", payerId: "personal-sub" };
	if (id === "anthropic-cc") return { domainId: "work", role: "worker", payerId: "work-worker-sub" };
	if (id === "anthropic-cc-personal") return { domainId: "personal", role: "worker", payerId: "personal-worker-sub" };
	if (id === "google-api") return { domainId: "work", role: "thread", payerId: "work-api" };
	if (id === "google-helium") return { domainId: "work", role: "worker", payerId: "work-worker-api" };
	if (id === "google-helium-personal") return { domainId: "personal", role: "worker", payerId: "personal-worker-api" };
	return null;
};

/**
 * Pure/read-only shadow snapshot of account routing under current Log = f(config) settings.
 * Never switches live models, mutates failover state, or sends paid probes.
 */
export const buildShadowRoutingSnapshot = (opts: ShadowSnapshotOptions = {}): ShadowRoutingSnapshot => {
	const home = opts.home ?? logHome();
	const now = opts.now ?? Date.now();
	const domainCfg = readShadowDomainConfig(home);
	const acct = (v: unknown): AnthropicAccount => (v === "personal" ? "personal" : "ap");

	const cfg: ShadowRoutingSnapshot["config"] = {
		mode: opts.configOverride?.mode ?? domainCfg.mode,
		defaultDomain: opts.configOverride?.defaultDomain ?? domainCfg.defaultDomain,
		workRooms: opts.configOverride?.workRooms ?? domainCfg.workRooms,
		personalRooms: opts.configOverride?.personalRooms ?? domainCfg.personalRooms,
		workThreads: opts.configOverride?.workThreads ?? domainCfg.workThreads,
		personalThreads: opts.configOverride?.personalThreads ?? domainCfg.personalThreads,
		threadsModel: opts.configOverride?.threadsModel ?? conf("threads.model", home),
		threadsAccount: opts.configOverride?.threadsAccount ?? acct(conf("threads.account", home)),
		workersModel: opts.configOverride?.workersModel ?? conf("workers.model", home),
		workersAccount: opts.configOverride?.workersAccount ?? acct(conf("workers.account", home)),
		nightlyModel: opts.configOverride?.nightlyModel ?? conf("nightly.model", home),
		nightlyAccount: opts.configOverride?.nightlyAccount ?? acct(conf("nightly.account", home)),
		backupAll: opts.configOverride?.backupAll ?? conf("backup.all", home),
		backupChain: opts.configOverride?.backupChain ?? [...conf("backup.chain", home)],
	};

	const registry = opts.registry ?? buildDefaultRegistrySnapshot();
	const quotas = opts.quota?.plans ? quotaPressureFromPlanStates(opts.quota.plans) : undefined;
	const runtime: RuntimeState = {
		now,
		...(quotas && Object.keys(quotas).length ? { quotas } : {}),
		...(opts.health ? { health: opts.health } : {}),
		...(opts.entitlements ? { entitlements: opts.entitlements } : {}),
		...(opts.creditBalances ? { creditBalances: opts.creditBalances } : {}),
	};
	const overageActive = Boolean(opts.quota?.anthropic?.overageInUse);

	const resolvedThread =
		typeof opts.threadId === "number" && Number.isInteger(opts.threadId) && opts.threadId > 0
			? resolveThreadDomain(opts.threadId, cfg, opts.tree)
			: null;

	const plans: ShadowRouteSummary[] = [];
	const domains: readonly DomainId[] = ["work", "personal"];
	const threadAccounts = providerAccountsForSelection("thread", cfg.threadsAccount);
	const workerAccounts = providerAccountsForSelection("worker", cfg.workersAccount);
	const nightlyAccounts = providerAccountsForSelection("worker", cfg.nightlyAccount);

	for (const domainId of domains) {
		const threadPlan = planRoute(
			registry,
			{ domainId, role: "thread", requestedModel: cfg.threadsModel, providerAccounts: threadAccounts },
			runtime,
		);
		plans.push(summarizePlan(domainId, "threads", cfg.threadsModel, threadPlan, overageActive));

		const workerModelId = `worker:${cfg.workersModel}`;
		const workerPlan = planRoute(
			registry,
			{ domainId, role: "worker", requestedModel: workerModelId, providerAccounts: workerAccounts },
			runtime,
		);
		plans.push(summarizePlan(domainId, "workers", workerModelId, workerPlan, overageActive));

		const nightlyModelId = `worker:${cfg.nightlyModel}`;
		const nightlyPlan = planRoute(
			registry,
			{ domainId, role: "worker", requestedModel: nightlyModelId, providerAccounts: nightlyAccounts },
			runtime,
		);
		plans.push(summarizePlan(domainId, "nightly", nightlyModelId, nightlyPlan, overageActive));
	}

	const failoverGuard = summarizeFailover(
		cfg.backupChain,
		guardFailoverChain(
			registry,
			{
				chain: cfg.backupChain,
				domainIds: cfg.backupAll ? ["work", "personal"] : [cfg.defaultDomain],
				switchAll: cfg.backupAll,
				role: "thread",
				providerAccounts: threadAccounts,
			},
			runtime,
		),
	);

	// Passive shadow telemetry records over observed day buckets (strictly passive_observation, never probes).
	const records: ShadowTelemetryRecord[] = [];
	if (cfg.mode === "shadow" && opts.observedPayers?.length) {
		for (const row of opts.observedPayers) {
			if (row.turns <= 0) continue;
			const mapped = domainAndRoleOfRow(row.id);
			if (!mapped) continue;
			const plan = planRoute(
				registry,
				{ domainId: mapped.domainId, role: mapped.role, requestedPayer: mapped.payerId },
				runtime,
			);
			const built = buildShadowTelemetryRecord(
				registry,
				plan,
				plan.route
					? {
							source: "passive_observation",
							at: now,
							payerId: plan.effectivePayer ?? undefined,
							hostId: plan.route.hostId,
							tokens: row.tokens,
							result: { ok: true, verified: row.entitlementStatus === "verified" },
						}
					: undefined,
			);
			if (built.ok) records.push(built.record);
		}
	}

	const evidenceGate: ShadowGateSummary[] = domains.map((domainId) =>
		summarizeGate(domainId, evaluateShadowEvidenceGate(records, { domainId })),
	);

	return {
		schema: "log.usage.routing-shadow/1",
		mode: cfg.mode,
		liveSwitchingEnabled: false,
		liveProbesEnabled: false,
		autoFallbackMutated: false,
		at: now,
		config: cfg,
		resolvedThread,
		plans,
		failoverGuard,
		evidenceGate,
		recordsCount: records.length,
	};
};
