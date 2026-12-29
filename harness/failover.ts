// Multi-provider health, holiday failover, and zero-friction switching (Pi Durable 1.11 GenerationTask onRunEnd).
// When a provider hits a fatal auth/quota/billing halt (e.g. AP's Gemini key halting Dec 23 – Jan 1), this trips
// a persistent circuit breaker, switches to the first verified, authorized and signed-in fallback, continues the
// interrupted turn automatically, and notifies the user once instead of failing silently.
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineExtension, GenerationTask, hook, type Extension } from "@earendil-works/pi-durable";
import { conf } from "../server/config.ts";
import { get, set } from "../server/state.ts";
import { readShadowDomainConfig, resolveThreadDomain } from "../usage/shadow-routing.ts";
import type { WorkspaceTree } from "../server/activity.ts";
import { buildDefaultRegistrySnapshot, guardFailoverChain, providerAccountsForSelection, type FailoverHopDomain, type RuntimeState } from "./account-routing.ts";
import { signedIn } from "./drivers.ts";
import { LOCAL_PROVIDER_ID, localModelRef, readLocalConfig } from "./local.ts";
import { authPath as defaultAuthPath, anthropicAccount, threadAuthSlot, ANTHROPIC_PERSONAL_KEY, type AnthropicAccount, modelName, MODELS, type ModelRef } from "./models.ts";

export type ProviderHealthEntry = {
	status: "healthy" | "tripped";
	reason?: string;
	trippedAt?: number;
	cooldownMs?: number;
	failures: number;
	lastOkAt?: number;
};

export type FailoverPolicy = {
	chain: string[];
	autoFailover: boolean;
	switchAll: boolean;
	cooldownMs: number;
	retryGuardMs: number;
};

const HEALTH_STORE = "provider_health";

const HALT_PATTERNS: readonly RegExp[] = [
	/\b(401|402|403)\b/,
	/\b(PERMISSION_DENIED|API_KEY_INVALID|API_KEY_EXPIRED|UNAUTHENTICATED|BILLING_DISABLED|QUOTA_EXCEEDED|INSUFFICIENT_QUOTA|ACCOUNT_SUSPENDED|SPENDING_LIMIT|BUDGET_EXCEEDED)\b/i,
	/credit balance is too low/i,
	/api[ _-]?key.{0,40}(invalid|expired|revoked|disabled|suspended|halted|not valid|blocked)/i,
	/billing.{0,40}(disabled|suspended|limit|halted|inactive|required)/i,
	/(quota|budget|spending limit|usage limit|monthly limit|daily limit).{0,40}(exceeded|exhausted|reached|suspended|halted|0)/i,
	/RESOURCE_EXHAUSTED.{0,80}(quota|billing|limit|daily|monthly|suspended|exhausted|budget|key)/i,
	/account.{0,30}(suspended|disabled|halted|deactivated)/i,
];

const NON_HALT_PATTERNS: readonly RegExp[] = [
	/\b(aborted|cancelled|canceled|interrupted)\b/i,
	/context (length|window)|prompt is too long|too many tokens|maximum context/i,
];

export const isProviderHaltError = (detail?: string | null, reason?: string | null): boolean => {
	const r = String(reason ?? "").toLowerCase();
	if (r === "aborted" || r === "nothing_to_answer" || r === "overflow") return false;
	const text = String(detail ?? "");
	if (!text.trim()) return false;
	if (NON_HALT_PATTERNS.some((p) => p.test(text))) return false;
	if (HALT_PATTERNS.some((p) => p.test(text))) return true;
	// 429 / rate-limit that still failed after Pi's own retry budget is exhausted.
	if (/\b429\b|too many requests|rate.?limit/i.test(text) && (r === "provider_error" || r === "retry_exhausted" || r === "error")) {
		return true;
	}
	return false;
};

export type ResolvedModel =
	| { ok: true; alias: string; ref: ModelRef }
	| { ok: false; error: string };

export const resolveModelChoice = (
	spec: string,
	{ authPath = defaultAuthPath, home, account }: { authPath?: string; home?: string; account?: AnthropicAccount } = {},
): ResolvedModel => {
	const s = String(spec ?? "").trim();
	if (!s) return { ok: false, error: "model name is required" };
	if (s === "Local" || s.toLowerCase() === "local") {
		const ref = localModelRef(home);
		if (!ref) return { ok: false, error: "Local endpoint is not configured (POST /api/providers/local or set LOCAL_LLM_URL + LOCAL_LLM_MODEL)" };
		return { ok: true, alias: "Local", ref };
	}
	if (Object.hasOwn(MODELS, s)) {
		const ref = MODELS[s as keyof typeof MODELS];
		if (ref.provider !== "agy" && !signedIn(authPath, threadAuthSlot(ref.provider, home, account), home)) {
			return { ok: false, error: `provider '${ref.provider}' (${s}) is not signed in` };
		}
		return { ok: true, alias: s, ref };
	}
	const slash = s.indexOf("/");
	if (slash > 0) {
		if (s.slice(0, slash) === ANTHROPIC_PERSONAL_KEY) return { ok: false, error: "Select the Claude account separately" };
		const ref: ModelRef = { provider: s.slice(0, slash), modelId: s.slice(slash + 1) };
		if (ref.provider !== "agy" && !signedIn(authPath, threadAuthSlot(ref.provider, home, account), home)) {
			return { ok: false, error: `provider '${ref.provider}' is not signed in` };
		}
		return { ok: true, alias: modelName(ref) || s, ref };
	}
	return { ok: false, error: `unknown model '${s}' (expected one of ${[...Object.keys(MODELS), "Local"].join(", ")} or provider/modelId)` };
};

export type FailoverSwitchEvent = {
	fromProvider: string;
	to: { alias: string; ref: ModelRef; evidence: FailoverHopDomain[] };
	scope: "all" | "thread";
	threadId: number;
	reason: string;
};

export type FailoverControllerOptions = {
	tree?: () => WorkspaceTree;
	/** Trusted payer-specific observations only. Sign-in and provider quota are not evidence. */
	entitlements?: () => RuntimeState["entitlements"];
	home?: string;
	authPath?: string;
	now?: () => number;
	currentModel: () => ModelRef | undefined;
	switchAll: (ref: ModelRef) => Promise<void>;
	switchThread: (threadId: number, ref: ModelRef) => Promise<boolean>;
	continueThread: (threadId: number, expected: ModelRef) => Promise<void | boolean>;
	notify?: (text: string) => void | Promise<void>;
};

export const createFailoverController = (opts: FailoverControllerOptions) => {
	const home = opts.home;
	const authPath = opts.authPath ?? defaultAuthPath;
	const clock = opts.now ?? (() => Date.now());
	const lastFailoverByConv = new Map<number, number>();
	const lastNotifyByProvider = new Map<string, number>();

	const readPolicy = (): FailoverPolicy => {
		return {
			chain: conf("backup.chain", home),
			autoFailover: conf("backup.on", home),
			switchAll: conf("backup.all", home),
			cooldownMs: conf("backup.cooldown", home) * 60_000,
			retryGuardMs: conf("backup.retryGuardSec", home) * 1_000,
		};
	};

	const readHealthMap = (): Record<string, ProviderHealthEntry> => {
		const raw = get(HEALTH_STORE, "all", null, home);
		return raw && typeof raw === "object" ? (raw as Record<string, ProviderHealthEntry>) : {};
	};

	const writeHealthMap = (map: Record<string, ProviderHealthEntry>) => set(HEALTH_STORE, "all", map, home, clock());

	const isTripped = (provider: string, at = clock()): boolean => {
		const h = readHealthMap()[provider];
		if (!h || h.status !== "tripped") return false;
		const until = (h.trippedAt ?? 0) + (h.cooldownMs ?? readPolicy().cooldownMs);
		return at < until;
	};

	const recordFailure = (provider: string, reason: string, at = clock()): ProviderHealthEntry => {
		const map = readHealthMap();
		const prev = map[provider];
		const entry: ProviderHealthEntry = {
			status: "tripped",
			reason: reason.slice(0, 300),
			trippedAt: at,
			cooldownMs: readPolicy().cooldownMs,
			failures: (prev?.failures ?? 0) + 1,
			...(prev?.lastOkAt ? { lastOkAt: prev.lastOkAt } : {}),
		};
		map[provider] = entry;
		writeHealthMap(map);
		return entry;
	};

	const recordSuccess = (provider: string, at = clock()): void => {
		if (!provider) return;
		const map = readHealthMap();
		const prev = map[provider];
		if (prev?.status === "tripped" || !prev) {
			map[provider] = { status: "healthy", failures: 0, lastOkAt: at };
			writeHealthMap(map);
		}
	};

	const resetProvider = (provider?: string): void => {
		const map = readHealthMap();
		if (!provider) {
			writeHealthMap({});
			return;
		}
		delete map[provider];
		writeHealthMap(map);
	};

	const pickFallback = (failedProvider: string, at = clock(), conversationId?: number, policy = readPolicy()) => {
		const cfg = readShadowDomainConfig(home);
		const domains = new Set<string>();
		if (policy.switchAll) {
			// Conservative superset, including new threads and configured overrides.
			domains.add(cfg.defaultDomain);
			if (cfg.workRooms.length || cfg.workThreads.length) domains.add("work");
			if (cfg.personalRooms.length || cfg.personalThreads.length) domains.add("personal");
		} else {
			if (!conversationId || !Number.isSafeInteger(conversationId)) return;
			const tree = cfg.workRooms.length || cfg.personalRooms.length ? opts.tree?.() : undefined;
			if (!tree && (cfg.workRooms.length || cfg.personalRooms.length)) return;
			const domain = resolveThreadDomain(conversationId, cfg, tree);
			if (domain.conflict) return;
			domains.add(domain.domainId);
		}
		const guard = guardFailoverChain(buildDefaultRegistrySnapshot(), {
			chain: policy.chain, fallbackOnly: true, role: "thread",
			switchAll: policy.switchAll, domainIds: [...domains],
			providerAccounts: providerAccountsForSelection("thread", anthropicAccount(home)),
		}, { now: at, entitlements: opts.entitlements?.(), health: readHealthMap(), failover: policy });
		for (const hop of guard.hops) {
			if (!hop.allowed) continue;
			const resolved = resolveModelChoice(hop.modelId, { authPath, home });
			if (!resolved.ok || resolved.ref.provider === failedProvider || isTripped(resolved.ref.provider, at)) continue;
			// Local is registry-verified only for owned hardware, not arbitrary compatible remote APIs.
			if (resolved.ref.provider === LOCAL_PROVIDER_ID) {
				const url = URL.parse(conf("local.url", home));
				if (!url || !["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "[::1]"].includes(url.hostname)) continue;
			}
			return { alias: resolved.alias, ref: resolved.ref, evidence: hop.domains };
		}
	};

	const handleRunFailure = async ({
		conversationId,
		provider,
		reason,
		detail,
	}: {
		conversationId: number;
		provider?: string;
		reason?: string;
		detail?: string;
	}): Promise<FailoverSwitchEvent | undefined> => {
		const policy = readPolicy();
		if (!policy.autoFailover) return undefined;
		if (!isProviderHaltError(detail, reason)) return undefined;

		const at = clock();
		const prevAt = lastFailoverByConv.get(conversationId) ?? 0;
		if (at - prevAt < policy.retryGuardMs) return undefined;

		const failedProvider = provider || opts.currentModel()?.provider || "";
		if (!failedProvider) return undefined;

		recordFailure(failedProvider, String(detail ?? reason ?? "provider halt"), at);
		const target = pickFallback(failedProvider, at, conversationId, policy);
		const canNotify = (p: string) => !lastNotifyByProvider.has(p) || at - lastNotifyByProvider.get(p)! > policy.cooldownMs;
		if (!target) {
			const msg = `[event · provider halt] ${failedProvider} halted (${String(detail ?? reason).slice(0, 140)}), and no verified, domain-authorized, healthy signed-in fallback is available.`;
			if (canNotify(failedProvider)) {
				lastNotifyByProvider.set(failedProvider, at);
				await opts.notify?.(msg);
			}
			return undefined;
		}

		lastFailoverByConv.set(conversationId, at);
		const scope: "all" | "thread" = policy.switchAll ? "all" : "thread";
		if (scope === "all") await opts.switchAll(target.ref);
		else if (!await opts.switchThread(conversationId, target.ref)) return undefined;

		const continued = await opts.continueThread(conversationId, target.ref).catch(() => false);
		if (continued === false) {
			if (canNotify(failedProvider)) {
				lastNotifyByProvider.set(failedProvider, at);
				await opts.notify?.(`[event · provider halt] Could not confirm continuation of thread ${conversationId} on ${target.alias}. Check the thread before retrying.`);
			}
			return undefined;
		}

		if (canNotify(failedProvider)) {
			lastNotifyByProvider.set(failedProvider, at);
			const shortErr = String(detail ?? reason ?? "provider halt").replace(/\s+/g, " ").slice(0, 140);
			await opts.notify?.(
				`[event · provider failover] ${failedProvider} halted (${shortErr}); submitted continuation of thread ${conversationId} on ${target.alias} (${target.ref.provider}/${target.ref.modelId}). Reset at POST /api/providers/reset.`,
			);
		}
		return { fromProvider: failedProvider, to: target, scope, threadId: conversationId, reason: String(detail ?? reason ?? "") };
	};

	const status = (at = clock()) => {
		const health = readHealthMap();
		const policy = readPolicy();
		const local = readLocalConfig(home);
		const cur = opts.currentModel();
		const aliasMap = new Map<string, string[]>();
		for (const [alias, ref] of Object.entries(MODELS)) {
			aliasMap.set(ref.provider, [...(aliasMap.get(ref.provider) ?? []), alias]);
		}
		aliasMap.set(LOCAL_PROVIDER_ID, ["Local"]);
		const providers = [...aliasMap.entries()].map(([id, aliases]) => {
			const h = health[id];
			const tripped = isTripped(id, at);
			const cooldownUntil = tripped && h?.trippedAt ? h.trippedAt + (h.cooldownMs ?? policy.cooldownMs) : undefined;
			return {
				id,
				aliases,
				signedIn: id === "agy" ? true : signedIn(authPath, threadAuthSlot(id, home), home),
				status: tripped ? ("tripped" as const) : ("healthy" as const),
				...(tripped && h?.reason ? { reason: h.reason } : {}),
				...(tripped && h?.trippedAt ? { trippedAt: h.trippedAt } : {}),
				...(cooldownUntil ? { cooldownUntil } : {}),
				failures: tripped ? (h?.failures ?? 0) : 0,
			};
		});
		return {
			current: cur ? { alias: modelName(cur) || `${cur.provider}/${cur.modelId}`, ...cur } : undefined,
			fallback: policy,
			local: local ? { baseUrl: local.baseUrl, modelId: local.modelId, name: local.name, contextWindow: local.contextWindow, hasKey: Boolean(local.apiKey) } : null,
			providers,
		};
	};

	const extension = (): Extension =>
		defineExtension({
			name: "failover",
			hooks: [
				hook(GenerationTask, {
					afterResponse(message) {
						if (message && message.stopReason !== "error" && message.provider) {
							recordSuccess(String(message.provider));
						}
					},
					async onRunEnd(end, api, callCtx) {
						if (end.kind !== "unanswered") return;
						let detail = end.detail;
						let provider: string | undefined;
						if (end.last !== undefined) {
							const entry = await api.entry(end.last, callCtx).catch(() => undefined);
							const msg = (entry as any)?.model?.[0];
							if (msg?.provider) provider = String(msg.provider);
							if (msg?.errorMessage) detail = detail ? `${detail} (${msg.errorMessage})` : String(msg.errorMessage);
						}
						await handleRunFailure({
							conversationId: Number(api.conversationId),
							provider,
							reason: end.reason,
							detail,
						});
					},
				}),
			],
		});

	const handle = async (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
		helpers: { json: (req: IncomingMessage, res: ServerResponse, value: unknown) => void; body: (req: IncomingMessage) => Promise<string> },
	): Promise<boolean> => {
		if (req.method === "GET" && url.pathname === "/api/providers") {
			helpers.json(req, res, status());
			return true;
		}
		if (req.method === "POST" && url.pathname === "/api/providers/switch") {
			let b: any;
			try {
				b = JSON.parse((await helpers.body(req)) || "{}");
			} catch {
				res.writeHead(400, { "content-type": "application/json" }).end('{"error":"invalid JSON"}');
				return true;
			}
			const resolved = resolveModelChoice(b.model, { authPath, home });
			if (!resolved.ok) {
				res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: resolved.error }));
				return true;
			}
			const scope: "all" | "thread" = b.scope === "thread" ? "thread" : "all";
			if (scope === "thread") {
				const tid = Number(b.threadId);
				if (!Number.isFinite(tid)) {
					res.writeHead(400, { "content-type": "application/json" }).end('{"error":"threadId required when scope is thread"}');
					return true;
				}
				const ok = await opts.switchThread(tid, resolved.ref);
				if (!ok) {
					res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: `thread ${tid} not found` }));
					return true;
				}
			} else {
				await opts.switchAll(resolved.ref);
			}
			resetProvider(resolved.ref.provider);
			helpers.json(req, res, { ok: true, alias: resolved.alias, model: resolved.ref, scope });
			return true;
		}
		if (req.method === "POST" && url.pathname === "/api/providers/reset") {
			let b: any = {};
			try {
				b = JSON.parse((await helpers.body(req)) || "{}");
			} catch {}
			resetProvider(b.provider ? String(b.provider) : undefined);
			helpers.json(req, res, { ok: true, ...status() });
			return true;
		}
		return false;
	};

	return {
		extension,
		status,
		readPolicy,
		isTripped,
		recordFailure,
		recordSuccess,
		resetProvider,
		pickFallback,
		handleRunFailure,
		handle,
	};
};
