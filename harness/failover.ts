// Multi-provider health, holiday failover, and zero-friction switching (Pi Durable 1.11 GenerationTask onRunEnd).
// When a provider hits a fatal auth/quota/billing halt (e.g. AP's Gemini key halting Dec 23 – Jan 1), this trips
// a persistent circuit breaker, switches to the first healthy signed-in fallback (e.g. Opus), continues the
// interrupted turn automatically, and notifies the user once instead of failing silently.
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineExtension, GenerationTask, hook, type Extension } from "@earendil-works/pi-durable";
import { get, set } from "../server/state.ts";
import { signedIn } from "./drivers.ts";
import { LOCAL_PROVIDER_ID, localModelRef, readLocalConfig, saveLocalConfig } from "./local.ts";
import { authPath as defaultAuthPath, modelName, MODELS, type ModelRef } from "./models.ts";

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
};

export const DEFAULT_FALLBACK_CHAIN = ["NeonApi", "Opus", "Fable", "Neon", "GPT", "Local"];
export const DEFAULT_COOLDOWN_MS = 30 * 60_000;
const HEALTH_STORE = "provider_health";
const POLICY_KEY = "provider_fallback";
const RETRY_GUARD_MS = 60_000;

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
	{ authPath = defaultAuthPath, home }: { authPath?: string; home?: string } = {},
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
		if (ref.provider !== "agy" && !signedIn(authPath, ref.provider, home)) {
			return { ok: false, error: `provider '${ref.provider}' (${s}) is not signed in` };
		}
		return { ok: true, alias: s, ref };
	}
	const slash = s.indexOf("/");
	if (slash > 0) {
		const ref: ModelRef = { provider: s.slice(0, slash), modelId: s.slice(slash + 1) };
		if (ref.provider !== "agy" && !signedIn(authPath, ref.provider, home)) {
			return { ok: false, error: `provider '${ref.provider}' is not signed in` };
		}
		return { ok: true, alias: modelName(ref) || s, ref };
	}
	return { ok: false, error: `unknown model '${s}' (expected one of ${[...Object.keys(MODELS), "Local"].join(", ")} or provider/modelId)` };
};

export type FailoverSwitchEvent = {
	fromProvider: string;
	to: { alias: string; ref: ModelRef };
	scope: "all" | "thread";
	threadId: number;
	reason: string;
};

export type FailoverControllerOptions = {
	home?: string;
	authPath?: string;
	now?: () => number;
	currentModel: () => ModelRef | undefined;
	switchAll: (ref: ModelRef) => Promise<void>;
	switchThread: (threadId: number, ref: ModelRef) => Promise<boolean>;
	continueThread: (threadId: number) => Promise<void>;
	notify?: (text: string) => void | Promise<void>;
};

export const createFailoverController = (opts: FailoverControllerOptions) => {
	const home = opts.home;
	const authPath = opts.authPath ?? defaultAuthPath;
	const clock = opts.now ?? (() => Date.now());
	const lastFailoverByConv = new Map<number, number>();
	const lastNotifyByProvider = new Map<string, number>();

	const readPolicy = (): FailoverPolicy => {
		const saved = get("config", POLICY_KEY, null, home) as Partial<FailoverPolicy> | null;
		return {
			chain: Array.isArray(saved?.chain) && saved.chain.length ? saved.chain.map(String) : [...DEFAULT_FALLBACK_CHAIN],
			autoFailover: typeof saved?.autoFailover === "boolean" ? saved.autoFailover : true,
			switchAll: typeof saved?.switchAll === "boolean" ? saved.switchAll : true,
			cooldownMs: typeof saved?.cooldownMs === "number" && saved.cooldownMs >= 5_000 ? saved.cooldownMs : DEFAULT_COOLDOWN_MS,
		};
	};

	const savePolicy = (patch: Partial<FailoverPolicy>): FailoverPolicy => {
		const cur = readPolicy();
		const next: FailoverPolicy = {
			chain: Array.isArray(patch.chain) && patch.chain.length ? patch.chain.map(String) : cur.chain,
			autoFailover: typeof patch.autoFailover === "boolean" ? patch.autoFailover : cur.autoFailover,
			switchAll: typeof patch.switchAll === "boolean" ? patch.switchAll : cur.switchAll,
			cooldownMs: typeof patch.cooldownMs === "number" && patch.cooldownMs >= 5_000 ? patch.cooldownMs : cur.cooldownMs,
		};
		set("config", POLICY_KEY, next, home, clock());
		return next;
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

	const pickFallback = (failedProvider: string, at = clock()): { alias: string; ref: ModelRef } | undefined => {
		const policy = readPolicy();
		for (const candidate of policy.chain) {
			const resolved = resolveModelChoice(candidate, { authPath, home });
			if (!resolved.ok) continue;
			if (resolved.ref.provider === failedProvider) continue;
			if (isTripped(resolved.ref.provider, at)) continue;
			return { alias: resolved.alias, ref: resolved.ref };
		}
		return undefined;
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
		if (at - prevAt < RETRY_GUARD_MS) return undefined;

		const failedProvider = provider || opts.currentModel()?.provider || "";
		if (!failedProvider) return undefined;

		recordFailure(failedProvider, String(detail ?? reason ?? "provider halt"), at);
		const target = pickFallback(failedProvider, at);
		const canNotify = (p: string) => !lastNotifyByProvider.has(p) || at - lastNotifyByProvider.get(p)! > policy.cooldownMs;
		if (!target) {
			const msg = `[event · provider halt] ${failedProvider} halted (${String(detail ?? reason).slice(0, 140)}), and no healthy signed-in fallback is available.`;
			if (canNotify(failedProvider)) {
				lastNotifyByProvider.set(failedProvider, at);
				await opts.notify?.(msg);
			}
			return undefined;
		}

		lastFailoverByConv.set(conversationId, at);
		const scope: "all" | "thread" = policy.switchAll ? "all" : "thread";
		if (scope === "all") await opts.switchAll(target.ref);
		else await opts.switchThread(conversationId, target.ref);

		await opts.continueThread(conversationId).catch((e: unknown) => {
			console.error(`failover: continue thread ${conversationId} failed:`, e instanceof Error ? e.message : String(e));
		});

		if (canNotify(failedProvider)) {
			lastNotifyByProvider.set(failedProvider, at);
			const shortErr = String(detail ?? reason ?? "provider halt").replace(/\s+/g, " ").slice(0, 140);
			await opts.notify?.(
				`[event · provider failover] ${failedProvider} halted (${shortErr}); switched ${scope === "all" ? "all threads" : `thread ${conversationId}`} to ${target.alias} (${target.ref.provider}/${target.ref.modelId}) and continued the turn. Reset at POST /api/providers/reset.`,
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
				signedIn: id === "agy" ? true : signedIn(authPath, id, home),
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
		if (req.method === "POST" && url.pathname === "/api/providers/fallback") {
			let b: any;
			try {
				b = JSON.parse((await helpers.body(req)) || "{}");
			} catch {
				res.writeHead(400, { "content-type": "application/json" }).end('{"error":"invalid JSON"}');
				return true;
			}
			const next = savePolicy(b);
			helpers.json(req, res, { ok: true, fallback: next });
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
		if (req.method === "POST" && url.pathname === "/api/providers/local") {
			let b: any;
			try {
				b = JSON.parse((await helpers.body(req)) || "{}");
			} catch {
				res.writeHead(400, { "content-type": "application/json" }).end('{"error":"invalid JSON"}');
				return true;
			}
			const saved = saveLocalConfig(home, b.baseUrl ? b : null);
			helpers.json(req, res, {
				ok: true,
				local: saved ? { baseUrl: saved.baseUrl, modelId: saved.modelId, name: saved.name, contextWindow: saved.contextWindow, hasKey: Boolean(saved.apiKey) } : null,
			});
			return true;
		}
		return false;
	};

	return {
		extension,
		status,
		readPolicy,
		savePolicy,
		isTripped,
		recordFailure,
		recordSuccess,
		resetProvider,
		pickFallback,
		handleRunFailure,
		handle,
	};
};
