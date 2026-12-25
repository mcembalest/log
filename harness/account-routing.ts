// Account-aware routing, first increment: a declarative registry over six orthogonal axes (account, payer, model,
// harness, compute host, data domain), a deterministic validator, and a no-spend dry-run planner. Everything here is
// pure: no reads of auth.json, Keychain, config or the clock, no network, no writes. Live state (provider health,
// host capacity, quota pressure) comes in as optional snapshots and missing snapshots are reported as "unknown",
// never assumed healthy. Auth slots are referenced by name (pi auth.json ids, Claude Code accounts) and never hold
// secrets. See docs/account-routing.md for the contract and the integration seams.
import type { FailoverPolicy, ProviderHealthEntry } from "./failover.ts";
import type { HostCapacity, QuotaPressureEntry } from "../workers/capacity.ts";
import { ANTHROPIC_PERSONAL_KEY, MODELS, type AnthropicAccount, type ModelRef } from "./models.ts";
import { geminiWorkerModelId, isGeminiWorkerModel, WORKER_HARNESS, WORKER_MODELS } from "./drivers.ts";
import { LOCAL_PROVIDER_ID } from "./local.ts";

// ---------------------------------------------------------------------------------------------------------------
// Registry types
// ---------------------------------------------------------------------------------------------------------------

export type OrgBoundary = "work" | "personal" | "local" | (string & {});
export type BillingKind = "subscription" | "included_credits" | "metered_api" | "free_local";
export type HarnessKind = "pi" | "claude-code" | "codex" | "local" | "agy" | (string & {});
export type Capability = "chat" | "codemode" | "vision" | "sys1" | "worker" | "contained" | (string & {});
export type Locality = "local" | "contained" | "remote_rex" | "cloud";
export type Sensitivity = "public" | "internal" | "confidential";

export const BILLING_KINDS: readonly BillingKind[] = ["subscription", "included_credits", "metered_api", "free_local"];
export const LOCALITIES: readonly Locality[] = ["local", "contained", "remote_rex", "cloud"];
export const DEFAULT_BILLING_PREFERENCE: readonly BillingKind[] = ["subscription", "included_credits", "free_local", "metered_api"];
export const DEFAULT_LOCALITY_PREFERENCE: readonly Locality[] = ["local", "contained", "remote_rex", "cloud"];

/** Axis 1: who is acting / whose data and identity a sign-in belongs to. */
export interface AccountEntry {
	accountId: string;
	principal: string;
	orgBoundary: OrgBoundary;
	/** The existing AnthropicAccount slot this account corresponds to (threads.account / workers.account). */
	anthropicAccount?: AnthropicAccount;
}

/** Axis 2: what pays. `authSlot` names an existing credential slot; it is never a secret. */
export interface PayerEntry {
	payerId: string;
	accountId: string;
	billingKind: BillingKind;
	/** Provider id as used by pi-ai / failover health / quota pressure ("anthropic", "google", "agy", "local"). */
	provider: string;
	authSlot: string;
	/** If set, the only domains this payer may serve. */
	allowedDomains?: string[];
	/** Key into a QuotaPressureEntry map; defaults to `provider`. */
	quotaKey?: string;
	/** Key into a ProviderHealthEntry map; defaults to `provider`. */
	healthKey?: string;
}

/** Axes 3 + 4: the model and the harness it runs through. */
export interface ModelEntry {
	modelId: string;
	modelRef: ModelRef;
	harness: HarnessKind;
	capabilities: Capability[];
	/** Existing slot names this entry mirrors (MODELS alias, WORKER_MODELS id). */
	alias?: string;
	workerId?: string;
}

/** Axis 5: where the work runs. Static limits; live state arrives as HostCapacity. */
export interface HostEntry {
	hostId: string;
	locality: Locality;
	capabilities?: Capability[];
	/** Static concurrency ceiling for routed work; compared with runtime `inFlight`. */
	maxConcurrency?: number;
	/** Overrides for HostCapacity thresholds (MiB); else the snapshot's own thresholds/pressure flags decide. */
	minFreeMemMiB?: number;
	minFreeDiskMiB?: number;
	/** If set, data of only these boundaries may be placed here. */
	allowedBoundaries?: OrgBoundary[];
}

/** A binding of model × payer onto allowed hosts: the unit the planner chooses between. */
export interface RouteEntry {
	routeId: string;
	modelId: string;
	payerId: string;
	hostIds: string[];
}

/** Axis 6: the data domain / goal and its policy. */
export interface DomainPolicy {
	domainId: string;
	orgBoundary: OrgBoundary;
	sensitivity: Sensitivity;
	allowedAccounts: string[];
	/** Policy order: the first entry is the domain's default requested payer. */
	allowedPayers: string[];
	allowPaidFallback: boolean;
	requiredCapabilities?: Capability[];
	/** Other boundaries this domain explicitly authorizes (e.g. "local" for a host-local model). */
	crossBoundaryAuthorized?: OrgBoundary[];
	preferredRoutes?: string[];
	billingPreference?: BillingKind[];
	localityPreference?: Locality[];
	requireKnownCapacity?: boolean;
	requireKnownQuota?: boolean;
}

export interface RoutingRegistry {
	version: 1;
	accounts: AccountEntry[];
	payers: PayerEntry[];
	models: ModelEntry[];
	hosts: HostEntry[];
	routes: RouteEntry[];
	domains: DomainPolicy[];
}

// ---------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------

export type RegistryErrorCode =
	| "invalid_version"
	| "missing_id"
	| "duplicate_id"
	| "dangling_reference"
	| "missing_auth_slot"
	| "secret_like_auth_slot"
	| "invalid_billing_kind"
	| "invalid_locality"
	| "invalid_concurrency"
	| "empty_route_hosts"
	| "provider_mismatch"
	| "cross_boundary_leak"
	| "payer_domain_mismatch"
	| "host_boundary_leak"
	| "paid_fallback_without_metered_payer"
	| "metered_only_without_paid_consent";

export interface RegistryError {
	code: RegistryErrorCode;
	path: string;
	message: string;
}

export interface RegistryValidation {
	ok: boolean;
	errors: RegistryError[];
}

const SECRET_LIKE = [/^sk-/i, /^AIza/, /^ghp_/, /^xox[abp]-/, /^eyJ[A-Za-z0-9_-]{10,}\./, /^[A-Za-z0-9+/_=-]{40,}$/];
const isSecretLike = (s: string) => SECRET_LIKE.some((r) => r.test(s));

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortErrors = (errors: RegistryError[]) =>
	errors.sort((a, b) => cmp(a.path, b.path) || cmp(a.code, b.code) || cmp(a.message, b.message));

const indexBy = <T>(items: T[], id: (t: T) => string) => {
	const map = new Map<string, T>();
	for (const t of items) if (!map.has(id(t))) map.set(id(t), t);
	return map;
};

/** Pure, deterministic: same registry in, same sorted error list out. */
export const validateRoutingRegistry = (registry: RoutingRegistry): RegistryValidation => {
	const errors: RegistryError[] = [];
	const err = (code: RegistryErrorCode, path: string, message: string) => errors.push({ code, path, message });
	if (registry?.version !== 1) err("invalid_version", "version", `unsupported registry version ${String(registry?.version)}`);
	const r: RoutingRegistry = {
		version: 1,
		accounts: registry?.accounts ?? [],
		payers: registry?.payers ?? [],
		models: registry?.models ?? [],
		hosts: registry?.hosts ?? [],
		routes: registry?.routes ?? [],
		domains: registry?.domains ?? [],
	};

	const ids = <T>(kind: string, items: T[], id: (t: T) => string) => {
		const seen = new Set<string>();
		items.forEach((t, i) => {
			const v = id(t);
			if (!v) err("missing_id", `${kind}[${i}]`, `${kind}[${i}] has no id`);
			else if (seen.has(v)) err("duplicate_id", `${kind}[${i}]`, `duplicate ${kind} id '${v}'`);
			seen.add(v);
		});
	};
	ids("accounts", r.accounts, (a) => a.accountId);
	ids("payers", r.payers, (p) => p.payerId);
	ids("models", r.models, (m) => m.modelId);
	ids("hosts", r.hosts, (h) => h.hostId);
	ids("routes", r.routes, (x) => x.routeId);
	ids("domains", r.domains, (d) => d.domainId);

	const accounts = indexBy(r.accounts, (a) => a.accountId);
	const payers = indexBy(r.payers, (p) => p.payerId);
	const models = indexBy(r.models, (m) => m.modelId);
	const hosts = indexBy(r.hosts, (h) => h.hostId);
	const routes = indexBy(r.routes, (x) => x.routeId);
	const domains = indexBy(r.domains, (d) => d.domainId);
	const dangling = (path: string, kind: string, id: string) => err("dangling_reference", path, `unknown ${kind} '${id}'`);

	r.payers.forEach((p, i) => {
		const path = `payers[${i}]`;
		if (!accounts.has(p.accountId)) dangling(`${path}.accountId`, "account", p.accountId);
		if (!BILLING_KINDS.includes(p.billingKind)) err("invalid_billing_kind", `${path}.billingKind`, `invalid billing kind '${String(p.billingKind)}'`);
		if (!p.authSlot || !String(p.authSlot).trim()) err("missing_auth_slot", `${path}.authSlot`, `payer '${p.payerId}' has no auth slot`);
		else if (isSecretLike(p.authSlot)) err("secret_like_auth_slot", `${path}.authSlot`, `payer '${p.payerId}' auth slot looks like a raw secret; reference a slot name instead`);
		(p.allowedDomains ?? []).forEach((d, j) => {
			if (!domains.has(d)) dangling(`${path}.allowedDomains[${j}]`, "domain", d);
		});
	});

	r.hosts.forEach((h, i) => {
		const path = `hosts[${i}]`;
		if (!LOCALITIES.includes(h.locality)) err("invalid_locality", `${path}.locality`, `invalid locality '${String(h.locality)}'`);
		if (h.maxConcurrency !== undefined && !(Number.isInteger(h.maxConcurrency) && h.maxConcurrency > 0))
			err("invalid_concurrency", `${path}.maxConcurrency`, `maxConcurrency must be a positive integer`);
	});

	r.routes.forEach((x, i) => {
		const path = `routes[${i}]`;
		const model = models.get(x.modelId);
		const payer = payers.get(x.payerId);
		if (!model) dangling(`${path}.modelId`, "model", x.modelId);
		if (!payer) dangling(`${path}.payerId`, "payer", x.payerId);
		if (!x.hostIds?.length) err("empty_route_hosts", `${path}.hostIds`, `route '${x.routeId}' has no hosts`);
		(x.hostIds ?? []).forEach((h, j) => {
			if (!hosts.has(h)) dangling(`${path}.hostIds[${j}]`, "host", h);
		});
		if (model && payer && model.modelRef.provider !== payer.provider)
			err("provider_mismatch", path, `route '${x.routeId}' runs ${model.modelRef.provider} model '${model.modelId}' on ${payer.provider} payer '${payer.payerId}'`);
	});

	r.domains.forEach((d, i) => {
		const path = `domains[${i}]`;
		const authorized = new Set<string>([d.orgBoundary, ...(d.crossBoundaryAuthorized ?? [])]);
		(d.allowedAccounts ?? []).forEach((a, j) => {
			const acct = accounts.get(a);
			if (!acct) return dangling(`${path}.allowedAccounts[${j}]`, "account", a);
			if (!authorized.has(acct.orgBoundary))
				err("cross_boundary_leak", `${path}.allowedAccounts[${j}]`, `${d.orgBoundary} domain '${d.domainId}' allows ${acct.orgBoundary} account '${a}' without explicit authorization`);
		});
		const allowedAccounts = new Set(d.allowedAccounts ?? []);
		const kinds: BillingKind[] = [];
		(d.allowedPayers ?? []).forEach((pid, j) => {
			const p = payers.get(pid);
			if (!p) return dangling(`${path}.allowedPayers[${j}]`, "payer", pid);
			kinds.push(p.billingKind);
			const acct = accounts.get(p.accountId);
			if (acct && (!authorized.has(acct.orgBoundary) || !allowedAccounts.has(acct.accountId)))
				err("cross_boundary_leak", `${path}.allowedPayers[${j}]`, `domain '${d.domainId}' allows payer '${pid}' of ${acct.orgBoundary} account '${acct.accountId}' that the domain does not authorize`);
			if (p.allowedDomains && !p.allowedDomains.includes(d.domainId))
				err("payer_domain_mismatch", `${path}.allowedPayers[${j}]`, `payer '${pid}' is restricted to [${p.allowedDomains.join(", ")}]`);
		});
		(d.preferredRoutes ?? []).forEach((rid, j) => {
			if (!routes.has(rid)) dangling(`${path}.preferredRoutes[${j}]`, "route", rid);
		});
		if (d.allowPaidFallback && kinds.length && !kinds.includes("metered_api"))
			err("paid_fallback_without_metered_payer", `${path}.allowPaidFallback`, `domain '${d.domainId}' allows paid fallback but authorizes no metered payer`);
		if (!d.allowPaidFallback && kinds.length && kinds.every((k) => k === "metered_api") && (d.allowedPayers?.length ?? 0) > 1)
			err("metered_only_without_paid_consent", `${path}.allowPaidFallback`, `domain '${d.domainId}' has only metered payers, so any fallback would be paid, but allowPaidFallback is false`);
		// Hosts that refuse this boundary but sit on a route this domain prefers.
		(d.preferredRoutes ?? []).forEach((rid, j) => {
			for (const hid of routes.get(rid)?.hostIds ?? []) {
				const h = hosts.get(hid);
				if (h?.allowedBoundaries && !h.allowedBoundaries.includes(d.orgBoundary))
					err("host_boundary_leak", `${path}.preferredRoutes[${j}]`, `preferred route '${rid}' places ${d.orgBoundary} data on host '${hid}' (allows ${h.allowedBoundaries.join(", ")})`);
			}
		});
	});

	sortErrors(errors);
	return { ok: errors.length === 0, errors };
};

// ---------------------------------------------------------------------------------------------------------------
// Dry-run planner
// ---------------------------------------------------------------------------------------------------------------

export interface RouteRequest {
	domainId: string;
	requiredCapabilities?: Capability[];
	requestedPayer?: string;
	requestedModel?: string;
	requestedHost?: string;
	/** May only tighten policy: `false` forbids paid fallback; `true` never grants what the domain does not. */
	allowPaidFallbackOverride?: boolean;
}

export interface RuntimeState {
	/** Epoch ms used for health cooldowns and quota resets. Without it, a tripped provider stays tripped. */
	now?: number;
	/** failover.ts health map, keyed by provider. Absent = health unknown (providers not known to be tripped). */
	health?: Record<string, ProviderHealthEntry>;
	failover?: Pick<FailoverPolicy, "cooldownMs">;
	/** workers/capacity.ts hostCapacity() snapshots, keyed by hostId. A host without one has unknown capacity. */
	hosts?: Record<string, HostCapacity>;
	/** Routed work already placed per host, compared with HostEntry.maxConcurrency. */
	inFlight?: Record<string, number>;
	/** readQuotaPressure() map (active pressure only). Present = quota known for every key; absent = unknown. */
	quotas?: Record<string, QuotaPressureEntry>;
	/** Strict modes that apply on top of each domain's own requireKnown* flags. */
	requireKnownCapacity?: boolean;
	requireKnownQuota?: boolean;
}

export type KnownState = "known" | "unknown";

export type RejectionCode =
	| "requested_model_mismatch"
	| "requested_host_mismatch"
	| "account_not_allowed"
	| "cross_boundary"
	| "payer_not_allowed"
	| "payer_domain_restricted"
	| "missing_auth_slot"
	| "paid_fallback_disallowed"
	| "host_boundary"
	| "missing_capability"
	| "provider_tripped"
	| "quota_pressure"
	| "quota_unknown"
	| "capacity_unknown"
	| "host_memory_pressure"
	| "host_disk_pressure"
	| "host_saturated";

export interface Rejection {
	code: RejectionCode;
	reason: string;
}

export interface RouteCandidate {
	routeId: string;
	modelId: string;
	modelRef: ModelRef;
	harness: HarnessKind;
	payerId: string;
	accountId: string;
	billingKind: BillingKind;
	hostId: string;
	locality: Locality;
	capacityState: KnownState;
	quotaState: KnownState;
	healthState: KnownState;
	viable: boolean;
	selected: boolean;
	/** 1-based position among viable candidates; null when rejected. */
	rank: number | null;
	rejections: Rejection[];
}

export type BlockReason =
	| "invalid_registry"
	| "unknown_domain"
	| "unknown_requested_payer"
	| "requested_payer_not_authorized"
	| "unknown_requested_model"
	| "unknown_requested_host"
	| "no_routes"
	| "no_viable_candidate";

export interface SelectedRoute {
	routeId: string;
	modelId: string;
	modelRef: ModelRef;
	harness: HarnessKind;
	payerId: string;
	accountId: string;
	billingKind: BillingKind;
	hostId: string;
	locality: Locality;
}

export interface RoutePlan {
	ok: boolean;
	dryRun: true;
	domainId: string;
	route: SelectedRoute | null;
	blockReason: BlockReason | null;
	/** Sorted unique rejection codes across candidates, when blocked by them. */
	blockCodes: RejectionCode[];
	requestedPayer: string | null;
	requestedPayerSource: "request" | "domain_default" | null;
	effectivePayer: string | null;
	fallbackUsed: boolean;
	paidFallbackUsed: boolean;
	paidFallbackAllowed: boolean;
	capacityState: KnownState;
	quotaState: KnownState;
	healthState: KnownState;
	candidates: RouteCandidate[];
	registryErrors: RegistryError[];
}

const quotaFor = (quotas: Record<string, QuotaPressureEntry>, key: string): QuotaPressureEntry | undefined =>
	quotas[key] ?? (key === "google" ? quotas.agy : undefined); // admissionBlockers' google→agy alias

/** Pure, deterministic, no spend: evaluates every route × host candidate and returns the auditable decision. */
export const planRoute = (registry: RoutingRegistry, request: RouteRequest, runtime: RuntimeState = {}): RoutePlan => {
	const validation = validateRoutingRegistry(registry);
	const base = {
		dryRun: true as const,
		domainId: request.domainId,
		route: null,
		blockCodes: [] as RejectionCode[],
		requestedPayer: request.requestedPayer ?? null,
		requestedPayerSource: request.requestedPayer ? ("request" as const) : null,
		effectivePayer: null,
		fallbackUsed: false,
		paidFallbackUsed: false,
		paidFallbackAllowed: false,
		capacityState: "unknown" as KnownState,
		quotaState: (runtime.quotas ? "known" : "unknown") as KnownState,
		healthState: (runtime.health ? "known" : "unknown") as KnownState,
		candidates: [] as RouteCandidate[],
		registryErrors: validation.errors,
	};
	const block = (blockReason: BlockReason, extra: Partial<RoutePlan> = {}): RoutePlan => ({ ...base, ok: false, blockReason, ...extra });
	if (!validation.ok) return block("invalid_registry");

	const accounts = indexBy(registry.accounts, (a) => a.accountId);
	const payers = indexBy(registry.payers, (p) => p.payerId);
	const models = indexBy(registry.models, (m) => m.modelId);
	const hosts = indexBy(registry.hosts, (h) => h.hostId);
	const domain = registry.domains.find((d) => d.domainId === request.domainId);
	if (!domain) return block("unknown_domain");

	const authorized = new Set<string>([domain.orgBoundary, ...(domain.crossBoundaryAuthorized ?? [])]);
	const allowedAccounts = new Set(domain.allowedAccounts);
	const allowedPayers = new Set(domain.allowedPayers);
	const payerAuthorized = (p: PayerEntry) => {
		const acct = accounts.get(p.accountId);
		return !!acct && authorized.has(acct.orgBoundary) && allowedAccounts.has(acct.accountId) && allowedPayers.has(p.payerId) && (!p.allowedDomains || p.allowedDomains.includes(domain.domainId));
	};

	if (request.requestedPayer) {
		const p = payers.get(request.requestedPayer);
		if (!p) return block("unknown_requested_payer");
		// An explicit payer the domain does not authorize blocks outright: never silently re-route across a boundary.
		if (!payerAuthorized(p)) return block("requested_payer_not_authorized");
	}
	if (request.requestedModel && !models.has(request.requestedModel)) return block("unknown_requested_model");
	if (request.requestedHost && !hosts.has(request.requestedHost)) return block("unknown_requested_host");

	const requestedPayer = request.requestedPayer ?? domain.allowedPayers[0] ?? null;
	const requestedPayerSource = request.requestedPayer ? "request" : requestedPayer ? "domain_default" : null;
	const paidFallbackAllowed = domain.allowPaidFallback === true && request.allowPaidFallbackOverride !== false;
	const requireCapacity = !!(runtime.requireKnownCapacity || domain.requireKnownCapacity);
	const requireQuota = !!(runtime.requireKnownQuota || domain.requireKnownQuota);
	const needCaps = [...new Set([...(domain.requiredCapabilities ?? []), ...(request.requiredCapabilities ?? [])])].sort(cmp);
	const pref = domain.preferredRoutes ?? [];
	const prefIndex = (id: string) => (pref.includes(id) ? pref.indexOf(id) : pref.length);
	const billingPref = domain.billingPreference ?? DEFAULT_BILLING_PREFERENCE;
	const localityPref = domain.localityPreference ?? DEFAULT_LOCALITY_PREFERENCE;
	const rankOf = <T>(list: readonly T[], v: T) => (list.includes(v) ? list.indexOf(v) : list.length);

	const routes = [...registry.routes].sort((a, b) => prefIndex(a.routeId) - prefIndex(b.routeId) || cmp(a.routeId, b.routeId));
	if (!routes.length) return block("no_routes", { requestedPayer, requestedPayerSource, paidFallbackAllowed });

	const candidates: RouteCandidate[] = [];
	for (const route of routes) {
		const model = models.get(route.modelId)!;
		const payer = payers.get(route.payerId)!;
		const acct = accounts.get(payer.accountId)!;
		for (const hostId of route.hostIds) {
			const host = hosts.get(hostId)!;
			const rej: Rejection[] = [];
			const no = (code: RejectionCode, reason: string) => rej.push({ code, reason });

			if (request.requestedModel && route.modelId !== request.requestedModel) no("requested_model_mismatch", `model '${route.modelId}' is not the requested '${request.requestedModel}'`);
			if (request.requestedHost && hostId !== request.requestedHost) no("requested_host_mismatch", `host '${hostId}' is not the requested '${request.requestedHost}'`);

			// Authorization: boundary first, then the domain's explicit lists.
			if (!authorized.has(acct.orgBoundary)) no("cross_boundary", `${acct.orgBoundary} account '${acct.accountId}' may not serve ${domain.orgBoundary} domain '${domain.domainId}'`);
			if (!allowedAccounts.has(acct.accountId)) no("account_not_allowed", `account '${acct.accountId}' is not in domain '${domain.domainId}' allowedAccounts`);
			if (!allowedPayers.has(payer.payerId)) no("payer_not_allowed", `payer '${payer.payerId}' is not in domain '${domain.domainId}' allowedPayers`);
			if (payer.allowedDomains && !payer.allowedDomains.includes(domain.domainId)) no("payer_domain_restricted", `payer '${payer.payerId}' serves only [${payer.allowedDomains.join(", ")}]`);
			if (!payer.authSlot) no("missing_auth_slot", `payer '${payer.payerId}' has no auth slot`);

			// Billing: a metered payer is fine as the requested payer; as a fallback only with explicit consent.
			if (payer.billingKind === "metered_api" && payer.payerId !== requestedPayer && !paidFallbackAllowed)
				no("paid_fallback_disallowed", `payer '${payer.payerId}' is metered and domain '${domain.domainId}' does not allow paid fallback${domain.allowPaidFallback ? " (request override)" : ""}`);

			if (host.allowedBoundaries && !host.allowedBoundaries.includes(domain.orgBoundary))
				no("host_boundary", `host '${hostId}' does not accept ${domain.orgBoundary} data`);

			const have = new Set<string>([...model.capabilities, ...(host.capabilities ?? [])]);
			const missing = needCaps.filter((c) => !have.has(c));
			if (missing.length) no("missing_capability", `missing ${missing.join(", ")}`);

			// Provider health (failover.ts). A tripped entry without a clock to expire it stays tripped.
			const hk = payer.healthKey ?? payer.provider;
			const h = runtime.health?.[hk];
			if (h?.status === "tripped") {
				const cooldown = h.cooldownMs ?? runtime.failover?.cooldownMs;
				const expired = runtime.now !== undefined && h.trippedAt !== undefined && cooldown !== undefined && runtime.now >= h.trippedAt + cooldown;
				if (!expired) no("provider_tripped", `provider '${hk}' is tripped${h.reason ? ` (${h.reason})` : ""}`);
			}

			// Quota. Local models have no quota; otherwise prefer the global map, else the host snapshot's own.
			const cap = runtime.hosts?.[hostId];
			const quotaMap = runtime.quotas ?? cap?.pressure.quotas;
			const quotaState: KnownState = payer.billingKind === "free_local" || quotaMap ? "known" : "unknown";
			if (payer.billingKind !== "free_local") {
				const qk = payer.quotaKey ?? payer.provider;
				const q = quotaMap ? quotaFor(quotaMap, qk) : undefined;
				const reset = q !== undefined && runtime.now !== undefined && q.resetsAt !== undefined && q.resetsAt <= runtime.now;
				if (q && !reset) no("quota_pressure", `quota '${qk}' under pressure (${q.reason})`);
				if (quotaState === "unknown" && requireQuota) no("quota_unknown", `no quota snapshot for '${qk}' and policy requires known quota`);
			}

			// Capacity (workers/capacity.ts HostCapacity).
			const capacityState: KnownState = cap ? "known" : "unknown";
			if (cap) {
				const memLow = host.minFreeMemMiB !== undefined ? cap.freeMiB < host.minFreeMemMiB : cap.pressure.memory;
				const diskLow = host.minFreeDiskMiB !== undefined ? cap.diskFreeMiB !== undefined && cap.diskFreeMiB < host.minFreeDiskMiB : cap.pressure.disk;
				if (memLow) no("host_memory_pressure", `host '${hostId}' memory pressure (${cap.freeMiB} MiB free)`);
				if (diskLow) no("host_disk_pressure", `host '${hostId}' disk pressure (${cap.diskFreeMiB ?? "?"} MiB free)`);
			} else if (requireCapacity) no("capacity_unknown", `no capacity snapshot for host '${hostId}' and policy requires known capacity`);
			const inFlight = runtime.inFlight?.[hostId];
			if (host.maxConcurrency !== undefined && inFlight !== undefined && inFlight >= host.maxConcurrency)
				no("host_saturated", `host '${hostId}' at ${inFlight}/${host.maxConcurrency} concurrent`);

			candidates.push({
				routeId: route.routeId,
				modelId: model.modelId,
				modelRef: model.modelRef,
				harness: model.harness,
				payerId: payer.payerId,
				accountId: acct.accountId,
				billingKind: payer.billingKind,
				hostId,
				locality: host.locality,
				capacityState,
				quotaState,
				healthState: runtime.health ? "known" : "unknown",
				viable: rej.length === 0,
				selected: false,
				rank: null,
				rejections: rej,
			});
		}
	}

	// Rank viable candidates: requested payer, billing preference, domain route preference, known capacity,
	// host locality preference, free headroom, then ids. Every key is total, so ties cannot reorder.
	const headroom = (c: RouteCandidate) => {
		const host = hosts.get(c.hostId)!;
		return host.maxConcurrency !== undefined ? host.maxConcurrency - (runtime.inFlight?.[c.hostId] ?? 0) : 0;
	};
	const viable = candidates.filter((c) => c.viable);
	viable.sort(
		(a, b) =>
			Number(a.payerId !== requestedPayer) - Number(b.payerId !== requestedPayer) ||
			rankOf(billingPref, a.billingKind) - rankOf(billingPref, b.billingKind) ||
			prefIndex(a.routeId) - prefIndex(b.routeId) ||
			Number(a.capacityState === "unknown") - Number(b.capacityState === "unknown") ||
			Number(a.quotaState === "unknown") - Number(b.quotaState === "unknown") ||
			rankOf(localityPref, a.locality) - rankOf(localityPref, b.locality) ||
			headroom(b) - headroom(a) ||
			cmp(a.routeId, b.routeId) ||
			cmp(a.hostId, b.hostId),
	);
	viable.forEach((c, i) => (c.rank = i + 1));

	const top = viable[0];
	if (!top) {
		const blockCodes = [...new Set(candidates.flatMap((c) => c.rejections.map((x) => x.code)))].sort(cmp);
		const all = (s: "capacityState" | "quotaState"): KnownState => (candidates.length && candidates.every((c) => c[s] === "known") ? "known" : "unknown");
		return block("no_viable_candidate", { blockCodes, candidates, requestedPayer, requestedPayerSource, paidFallbackAllowed, capacityState: all("capacityState"), quotaState: all("quotaState") });
	}
	top.selected = true;
	const fallbackUsed = top.payerId !== requestedPayer;
	return {
		...base,
		ok: true,
		blockReason: null,
		route: {
			routeId: top.routeId,
			modelId: top.modelId,
			modelRef: top.modelRef,
			harness: top.harness,
			payerId: top.payerId,
			accountId: top.accountId,
			billingKind: top.billingKind,
			hostId: top.hostId,
			locality: top.locality,
		},
		requestedPayer,
		requestedPayerSource,
		effectivePayer: top.payerId,
		fallbackUsed,
		paidFallbackUsed: fallbackUsed && top.billingKind === "metered_api",
		paidFallbackAllowed,
		capacityState: top.capacityState,
		quotaState: top.quotaState,
		healthState: top.healthState,
		candidates,
	};
};

// ---------------------------------------------------------------------------------------------------------------
// Bridges from existing state
// ---------------------------------------------------------------------------------------------------------------

/** usage/quota.ts planStates() → QuotaPressureEntry map: a "capped …" plan is active pressure. Other plans are known-clear. */
export const quotaPressureFromPlanStates = (plans: Record<string, string | undefined>): Record<string, QuotaPressureEntry> => {
	const key: Record<string, string> = { claude: "anthropic", "ai-pro": "agy" };
	const out: Record<string, QuotaPressureEntry> = {};
	for (const id of Object.keys(plans).sort(cmp)) {
		const s = plans[id];
		if (key[id] && typeof s === "string" && s.startsWith("capped")) out[key[id]] = { reason: s };
	}
	return out;
};

// The existing slots, mapped declaratively. Nothing here reads config, auth.json or Keychain: an auth slot is the name
// the existing credential path already uses (pi auth.json provider ids; anthropic-personal; Claude Code / Gemini
// worker accounts by AnthropicAccount), so routing references credentials without holding them.
const ACCOUNT_OF: Record<AnthropicAccount, { accountId: string; orgBoundary: OrgBoundary }> = {
	ap: { accountId: "work", orgBoundary: "work" },
	personal: { accountId: "personal", orgBoundary: "personal" },
};
const THREAD_CAPS: Record<string, Capability[]> = {
	anthropic: ["chat", "codemode", "vision"],
	google: ["chat", "codemode", "vision"],
	openai: ["chat", "codemode", "vision"],
	agy: ["chat", "codemode"],
	[LOCAL_PROVIDER_ID]: ["chat"],
};
const THREAD_HARNESS: Record<string, HarnessKind> = { anthropic: "pi", google: "pi", openai: "pi", agy: "agy", [LOCAL_PROVIDER_ID]: "local" };
// drivers.ts: Claude workers run through WORKER_HARNESS (Claude Code); Gemini workers through pi on an API key.
const HARNESS_ID: Record<string, HarnessKind> = { "Claude Code": "claude-code" };
const workerHarness = (id: string): HarnessKind => (isGeminiWorkerModel(id) ? "pi" : (HARNESS_ID[WORKER_HARNESS] ?? WORKER_HARNESS));

export const buildDefaultRegistrySnapshot = (): RoutingRegistry => {
	const accounts: AccountEntry[] = [
		{ accountId: "work", principal: "work", orgBoundary: "work", anthropicAccount: "ap" },
		{ accountId: "personal", principal: "personal", orgBoundary: "personal", anthropicAccount: "personal" },
		{ accountId: "local", principal: "this-host", orgBoundary: "local" },
		// GPT's ChatGPT sign-in has no declared owner; drivers.ts reads it at runtime. No domain authorizes it yet.
		{ accountId: "unassigned", principal: "unassigned", orgBoundary: "unassigned" },
	];
	const payers: PayerEntry[] = [
		{ payerId: "work-sub", accountId: "work", billingKind: "subscription", provider: "anthropic", authSlot: "anthropic" },
		{ payerId: "personal-sub", accountId: "personal", billingKind: "subscription", provider: "anthropic", authSlot: ANTHROPIC_PERSONAL_KEY },
		{ payerId: "work-api", accountId: "work", billingKind: "metered_api", provider: "google", authSlot: "google" },
		{ payerId: "personal-agy-sub", accountId: "personal", billingKind: "subscription", provider: MODELS.Neon.provider, authSlot: "agy:pro", quotaKey: "agy" },
		{ payerId: "unassigned-openai-sub", accountId: "unassigned", billingKind: "subscription", provider: "openai", authSlot: "openai" },
		{ payerId: "local", accountId: "local", billingKind: "free_local", provider: LOCAL_PROVIDER_ID, authSlot: LOCAL_PROVIDER_ID },
	];
	for (const acct of ["ap", "personal"] as const) {
		const { accountId } = ACCOUNT_OF[acct];
		payers.push(
			{ payerId: `${accountId}-worker-sub`, accountId, billingKind: "subscription", provider: "anthropic", authSlot: `claude-code:${acct}` },
			{ payerId: `${accountId}-worker-api`, accountId, billingKind: "metered_api", provider: "google", authSlot: `gemini-worker:${acct}` },
		);
	}

	const models: ModelEntry[] = (Object.keys(MODELS) as Array<keyof typeof MODELS>).map((alias) => {
		const ref = MODELS[alias];
		return { modelId: alias, alias, modelRef: { ...ref }, harness: THREAD_HARNESS[ref.provider] ?? ref.provider, capabilities: [...(THREAD_CAPS[ref.provider] ?? ["chat"])] };
	});
	models.push({ modelId: "Local", alias: "Local", modelRef: { provider: LOCAL_PROVIDER_ID, modelId: "local" }, harness: "local", capabilities: ["chat"] });
	for (const w of WORKER_MODELS) {
		const gemini = w.provider === "gemini";
		models.push({
			modelId: `worker:${w.id}`,
			workerId: w.id,
			modelRef: gemini ? { provider: "google", modelId: geminiWorkerModelId(w.id) } : { provider: "anthropic", modelId: w.id },
			harness: workerHarness(w.id),
			capabilities: gemini ? ["worker", "codemode"] : ["worker", "codemode", "vision"],
		});
	}

	const hosts: HostEntry[] = [
		{ hostId: "local", locality: "local" },
		{ hostId: "contained", locality: "contained", capabilities: ["contained"] },
		{ hostId: "remote-rex", locality: "remote_rex" },
		{ hostId: "cloud", locality: "cloud" },
	];

	const routes: RouteEntry[] = [];
	const payerFor = (provider: string, accountId: string) =>
		payers.find((p) => p.provider === provider && p.accountId === accountId && !p.payerId.includes("worker"));
	for (const m of models.filter((x) => !x.workerId)) {
		const p = m.modelRef.provider;
		const owners = p === "anthropic" ? ["work", "personal"] : p === "google" ? ["work"] : p === "agy" ? ["personal"] : p === "openai" ? ["unassigned"] : ["local"];
		for (const owner of owners) {
			const payer = payerFor(p, owner);
			if (payer) routes.push({ routeId: `${m.modelId}:${owner}`, modelId: m.modelId, payerId: payer.payerId, hostIds: ["local"] });
		}
	}
	for (const m of models.filter((x) => x.workerId)) {
		for (const acct of ["ap", "personal"] as const) {
			const { accountId } = ACCOUNT_OF[acct];
			const payerId = `${accountId}-worker-${m.modelRef.provider === "google" ? "api" : "sub"}`;
			routes.push({ routeId: `${m.modelId}:${accountId}`, modelId: m.modelId, payerId, hostIds: ["contained", "local", "remote-rex"] });
		}
	}

	const domainFor = (boundary: "work" | "personal"): DomainPolicy => {
		const accountId = boundary;
		const own = payers.filter((p) => p.accountId === accountId);
		const ordered = [...own.filter((p) => p.billingKind !== "metered_api"), ...own.filter((p) => p.billingKind === "metered_api")].map((p) => p.payerId);
		return {
			domainId: boundary,
			orgBoundary: boundary,
			sensitivity: boundary === "work" ? "confidential" : "internal",
			allowedAccounts: [accountId, "local"],
			allowedPayers: [...ordered, "local"],
			allowPaidFallback: false,
			crossBoundaryAuthorized: ["local"],
		};
	};

	return { version: 1, accounts, payers, models, hosts, routes, domains: [domainFor("work"), domainFor("personal")] };
};
export const registryFromExistingSlots = buildDefaultRegistrySnapshot;
