import { currentInstallation } from "../server/installation.ts";
import { readSecretSync } from "../server/secrets.ts";
import { readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { DEFAULT_EFFORT, neonEffort } from "./agy.ts";

const piDir = `${homedir()}/.pi/agent`;
export const authPath = `${piDir}/auth.json`;
// Payer and credential names come from the adopted installation snapshot at use time (installation.ts), so they can't
// be frozen at import from a stale profile. The constants below are kept for older callers: they hold the snapshot
// this process booted on. Prefer the functions.
export const googleKeyItem = (): string => currentInstallation().geminiWork;
export const anthropicWorkKeyItem = (): string => currentInstallation().claudeWork;
export const anthropicPersonalKeyItem = (): string => currentInstallation().claudePersonal;
export const cloudflareKeyItem = (): string => currentInstallation().cloudflareItem;
export const cloudflareAccountId = (): string => process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || currentInstallation().cloudflareAccount;
/** @deprecated boot snapshot; use googleKeyItem() */
export const GOOGLE_KEY_ITEM = googleKeyItem();
/** @deprecated boot snapshot; use anthropicWorkKeyItem() */
export const ANTHROPIC_WORK_KEY_ITEM = anthropicWorkKeyItem();
/** @deprecated boot snapshot; use anthropicPersonalKeyItem() */
export const ANTHROPIC_PERSONAL_KEY_ITEM = anthropicPersonalKeyItem();
export const TYPESAFE_KEY_ITEM = "typesafe-api";
/** @deprecated boot snapshot; use cloudflareKeyItem() */
export const CLOUDFLARE_KEY_ITEM = cloudflareKeyItem();
/** @deprecated boot snapshot; use cloudflareAccountId() */
export const CLOUDFLARE_ACCOUNT_ID = cloudflareAccountId();

const keychainCache = new Map<string, string | null>();
export const keychainSecret = (item: string, account?: string): string | undefined => {
	const cacheKey = account ? `${item}:${account}` : item;
	if (keychainCache.has(cacheKey)) return keychainCache.get(cacheKey) ?? undefined;
	const k = readSecretSync(item, account);
	keychainCache.set(cacheKey, k ?? null);
	return k;
};
export const googleApiKey = (): string | undefined => keychainSecret(googleKeyItem());
export const typesafeApiKey = (): string | undefined =>
	process.env.TYPESAFE_API_KEY?.trim() || keychainSecret(TYPESAFE_KEY_ITEM) || keychainSecret("typesafe", "jev");
export const cloudflareApiKey = (): string | undefined => process.env.CLOUDFLARE_API_KEY?.trim() || process.env.CLOUDFLARE_API_TOKEN?.trim() || keychainSecret(cloudflareKeyItem());

import { MODELS, type ModelRef } from "./model-catalog.ts";
export { MODELS, type ModelRef };
export const modelName = (m?: Partial<ModelRef> | null): string =>
	(Object.keys(MODELS) as Array<keyof typeof MODELS>).find((k) => MODELS[k].provider === m?.provider && MODELS[k].modelId === m?.modelId) ?? m?.modelId ?? "";
import { conf } from "../server/config.ts";

export const ANTHROPIC_PERSONAL_KEY = "anthropic-personal";
export type AnthropicAccount = "ap" | "personal";
export const anthropicAccount = (home?: string): AnthropicAccount =>
	conf("threads.account", home) === "personal" ? "personal" : "ap";
export type AnthropicCredentialSource =
	| "auth_oauth"
	| "auth_api_key"
	| "keychain_fallback"
	| "auth_oauth_expired"
	| "none";

export interface EffectiveAnthropicAuth {
	account: AnthropicAccount;
	slot: "anthropic" | typeof ANTHROPIC_PERSONAL_KEY;
	keychainItem: string;
	/** Selected non-secret credential source (distinct from principal/org, payer, quota, or verification). */
	source: AnthropicCredentialSource;
	/** True when an immediately usable credential exists without waiting on refresh or interactive login. */
	ready: boolean;
	/** True when runtime has any credential to attempt (including expired OAuth that pi-ai may try to refresh). */
	signedIn: boolean;
	oauthExpired: boolean;
	/** Honest non-secret source label; never implies verified Console API billing or plan entitlement. */
	label: string;
	payerUnverified: boolean;
}

export const anthropicKeychainItem = (account: AnthropicAccount): string =>
	account === "personal" ? anthropicPersonalKeyItem() : anthropicWorkKeyItem();
export const anthropicKeychainToken = (account: AnthropicAccount = anthropicAccount()): string | undefined =>
	keychainSecret(anthropicKeychainItem(account));
export const isExpiredOAuth = (cred: any, now = Date.now()): boolean =>
	cred?.type === "oauth" && typeof cred.expires === "number" && cred.expires <= now;

// Single shared non-secret projection of Anthropic credential source and readiness for AP & Personal.
// Keeps credential source strictly separate from principal/org, payer, quota, and verification/staleness.
export const effectiveAnthropicAuth = ({
	account,
	saved,
	hasKeychainFallback,
	keychainItem = anthropicKeychainItem(account),
	now = Date.now(),
}: {
	account: AnthropicAccount;
	saved: any;
	hasKeychainFallback: boolean;
	keychainItem?: string;
	now?: number;
}): EffectiveAnthropicAuth => {
	const slot = account === "personal" ? ANTHROPIC_PERSONAL_KEY : "anthropic";
	const value = saved?.type === "oauth" ? saved.access : saved?.type === "api_key" ? saved.key : undefined;
	if (typeof value !== "string" || !value.trim()) saved = undefined;
	const oauthExpired = isExpiredOAuth(saved, now);
	if (saved && !oauthExpired) {
		const isOAuth = saved.type === "oauth";
		return {
			account,
			slot,
			keychainItem,
			source: isOAuth ? "auth_oauth" : "auth_api_key",
			ready: true,
			signedIn: true,
			oauthExpired: false,
			label: isOAuth ? "OAuth (payer unverified)" : "auth.json key (payer unverified)",
			payerUnverified: true,
		};
	}
	if (hasKeychainFallback) {
		return {
			account,
			slot,
			keychainItem,
			source: "keychain_fallback",
			ready: true,
			signedIn: true,
			oauthExpired,
			label: oauthExpired ? "Keychain token (OAuth expired, payer unverified)" : "Keychain token (fallback, payer unverified)",
			payerUnverified: true,
		};
	}
	if (oauthExpired) {
		return {
			account,
			slot,
			keychainItem,
			source: "auth_oauth_expired",
			ready: false,
			signedIn: true,
			oauthExpired: true,
			label: "OAuth expired (refresh needed)",
			payerUnverified: true,
		};
	}
	return {
		account,
		slot,
		keychainItem,
		source: "none",
		ready: false,
		signedIn: false,
		oauthExpired: false,
		label: "sign in needed",
		payerUnverified: true,
	};
};

// Resolve Anthropic credentials per account without crossing domains: live auth.json wins; when missing or its OAuth
// token is expired, fall back to that account's non-rotating Keychain token (pi-ai's internal `api_key` transport
// shape handles `sk-ant-oat` tokens, without implying Console API billing or plan entitlement).
export const resolveAnthropicCredential = (saved: any, keychainToken: string | undefined, now = Date.now()): any => {
	const eff = effectiveAnthropicAuth({ account: "ap", saved, hasKeychainFallback: Boolean(keychainToken), now });
	if (eff.source === "keychain_fallback" && keychainToken) return { type: "api_key", key: keychainToken };
	return eff.signedIn ? saved : undefined;
};
export const threadAuthSlot = (id: string, home?: string, proposed?: AnthropicAccount) =>
	id === "anthropic" && (proposed ?? anthropicAccount(home)) === "personal" ? ANTHROPIC_PERSONAL_KEY : id;

// Share pi's auth.json, so refreshed tokens reach pi too; Keychain keys/setup-tokens never touch disk.
const loadAuth = (path: string): Record<string, any> => {
	try {
		const data = JSON.parse(readFileSync(path, "utf8"));
		if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid Pi credential store");
		return data;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw new Error("Cannot read Pi credential store");
	}
};

// Pi's modify callback returns undefined for a no-op (including when another refresh won).
// Serialize refreshes in this process. Hold the short file lock only for the final compare and replace.
let writes: Promise<unknown> = Promise.resolve();
export const credentialStore = (account?: AnthropicAccount, path = authPath) => {
	const selectedAnthropic = (auth: Record<string, any>) => {
		const selected = account ?? anthropicAccount();
		const saved = auth[threadAuthSlot("anthropic", undefined, selected)];
		return account ? saved : resolveAnthropicCredential(saved, anthropicKeychainToken(selected));
	};
	const update = (id: string, fn?: (c: any) => any, signal?: AbortSignal) => {
		if (id === ANTHROPIC_PERSONAL_KEY) return Promise.reject(new Error("Expected a provider, not a credential slot"));
		const slot = threadAuthSlot(id, undefined, account);
		const op = writes.then(async () => {
			signal?.throwIfAborted();
			const current = loadAuth(path)[slot];
			const before = JSON.stringify(current);
			const next = await fn?.(current);
			signal?.throwIfAborted();
			if (slot !== threadAuthSlot(id, undefined, account)) throw new Error("Selected account changed during credential update");
			if (fn && next === undefined) return loadAuth(path)[slot];
			const tmp = path + ".log-update";
			writeFileSync(tmp, "", { flag: "wx", mode: 0o600 });
			try {
				const auth = loadAuth(path);
				if (JSON.stringify(auth[slot]) !== before) throw new Error("Pi credential changed during update");
				if (fn) auth[slot] = next;
				else delete auth[slot];
				writeFileSync(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 });
				renameSync(tmp, path);
			} catch (error) {
				unlinkSync(tmp);
				throw error;
			}
			return next;
		});
		writes = op.catch(() => {});
		return op;
	};
	return {
		read: async (id: string) => {
			const auth = loadAuth(path);
			if (id === "anthropic") return selectedAnthropic(auth);
			if (id === ANTHROPIC_PERSONAL_KEY) return undefined;
			const saved = auth[id];
			if (saved) return saved;
			if (id === "google") {
				const key = googleApiKey();
				if (key) return { type: "api_key", key };
			}
			if (id === "typesafe") {
				const key = typesafeApiKey();
				if (key) return { type: "api_key", key };
			}
			if (id === "cloudflare-workers-ai") {
				const key = cloudflareApiKey();
				if (key) return { type: "api_key", key, env: { CLOUDFLARE_ACCOUNT_ID: cloudflareAccountId() } };
			}
			if (id === LOCAL_PROVIDER_ID) {
				const cfg = readLocalConfig();
				if (cfg) return { type: "api_key", key: cfg.apiKey ?? "local" };
			}
			return undefined;
		},
		list: async () => {
			const auth = loadAuth(path);
			// Pi requests the logical provider. Never advertise the sibling account as available.
			const selected = selectedAnthropic(auth);
			delete auth.anthropic;
			delete auth[ANTHROPIC_PERSONAL_KEY];
			if (selected) auth.anthropic = selected;
			const list = Object.entries(auth).map(([providerId, c]: [string, any]) => ({ providerId, type: c.type }));
			if (!auth.google && googleApiKey()) list.push({ providerId: "google", type: "api_key" });
			if (!auth.typesafe && typesafeApiKey()) list.push({ providerId: "typesafe", type: "api_key" });
			if (!auth["cloudflare-workers-ai"] && cloudflareApiKey()) list.push({ providerId: "cloudflare-workers-ai", type: "api_key" });
			if (!auth[LOCAL_PROVIDER_ID] && readLocalConfig()) list.push({ providerId: LOCAL_PROVIDER_ID, type: "api_key" });
			return list;
		},
		modify: (id: string, fn: (c: any) => any, opts?: { signal?: AbortSignal }) => update(id, fn, opts?.signal),
		delete: async (id: string, opts?: { signal?: AbortSignal }) => { await update(id, undefined, opts?.signal); },
	};
};
export const credentials = credentialStore();

// The direct-API providers log's threads run on, each a pi-ai adapter for harness.ts's registry: Anthropic, Google
// (Gemini API key in Keychain, with neonEffort reasoning default), and OpenAI through Sign in with ChatGPT.
import { createProvider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { cloudflareWorkersAIProvider } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
import { GEMINI_4_HELIUM, GEMINI_DECISION_2, googleDecisionsApi } from "./google-decisions.ts";
import { GEMINI_IMAGE_MODELS, GOOGLE_IMAGES_API, googleImagesApi } from "./google-images.ts";
import { DEFAULT_PI_AI_CAPABILITIES, piAiAdapter } from "./harness.ts";
import { createLocalAdapter, LOCAL_PROVIDER_ID, readLocalConfig } from "./local.ts";
// Gemini 3+ rejects a function call it did not sign (another model's, e.g. Opus's before a switch to Neon): "Function
// call is missing a thought_signature". pi-ai 1.9.1's generative-ai path drops foreign signatures and sends
// none; Google documents a sentinel that skips the check (pi-ai's interactions path uses it). So another model's
// assistant message is re-sent as this model's, its calls carrying the sentinel and its thinking dropped.
const SKIP_SIGNATURE = "skip_thought_signature_validator";
export const signForeignCalls = (model: any, context: any) => {
	const msgs = context?.messages;
	if (!Array.isArray(msgs)) return context;
	const messages = msgs.map((m: any) => {
		if (m?.role !== "assistant" || (m.provider === model.provider && m.model === model.id)) return m;
		if (!m.content?.some?.((c: any) => c.type === "toolCall")) return m;
		const content = m.content
			.filter((c: any) => c.type !== "thinking" && c.type !== "redactedThinking")
			.map((c: any) => (c.type === "toolCall" ? { ...c, thoughtSignature: SKIP_SIGNATURE } : c.type === "text" ? { ...c, textSignature: undefined } : c));
		return { ...m, provider: model.provider, model: model.id, api: model.api, content };
	});
	return { ...context, messages };
};
// Pi normally checks ambient env / federation when the store has no credential.
// Those sources have no Log account binding and must not rescue a missing slot.
const slotOnly = (provider: ReturnType<typeof anthropicProvider | typeof googleProvider>) => {
	const apiKey = provider.auth.apiKey!;
	return {
		...provider,
		auth: {
			...provider.auth,
			apiKey: {
				...apiKey,
				resolve: async (input: Parameters<typeof apiKey.resolve>[0]) =>
					input.credential?.key?.trim() ? apiKey.resolve(input) : undefined,
			},
		},
	};
};

export const piAdapters = (home?: string): any[] => {
	const google = googleProvider();
	const innerSimple = google.streamSimple;
	const baseModels = google.getAllModels?.() ?? [];
	const hasHelium = baseModels.some((m: any) => m.id === GEMINI_4_HELIUM.id);
	const hasDecision = baseModels.some((m: any) => m.id === GEMINI_DECISION_2.id);
	const extraImages = GEMINI_IMAGE_MODELS.filter((im) => !baseModels.some((m: any) => m.id === im.id && m.type === "image"));
	const googleWithExtras = createProvider({
		id: google.id,
		name: google.name,
		baseUrl: google.baseUrl,
		auth: slotOnly(google).auth,
		models: [...baseModels, ...(hasHelium ? [] : [GEMINI_4_HELIUM]), ...(hasDecision ? [] : [GEMINI_DECISION_2]), ...extraImages],
		api: {
			stream: (model: any, context: any, options: any = {}) => google.stream(model, signForeignCalls(model, context), options),
			streamSimple: (model: any, context: any, options: any = {}) =>
				innerSimple(model, signForeignCalls(model, context), options?.reasoning ? options : { ...options, reasoning: home ? neonEffort(home) : DEFAULT_EFFORT }),
		},
		images: { [GOOGLE_IMAGES_API]: googleImagesApi },
		classifiers: { "google-decisions": googleDecisionsApi },
	});
	const tsBase = typesafeProvider();
	const tsModels = tsBase.getAllModels?.() ?? [];
	const jevLatest = tsModels.find((m: any) => m.id === "jev-latest");
	const hasJev116 = tsModels.some((m: any) => m.id === "jev-1.16.0");
	const typesafe = jevLatest && !hasJev116
		? createProvider({
				id: tsBase.id,
				name: tsBase.name,
				baseUrl: tsBase.baseUrl,
				auth: tsBase.auth,
				models: [...tsModels, { ...jevLatest, id: "jev-1.16.0", name: "Jev 1.16 (LTSafe)", cost: { input: 0.042, output: 0, cacheRead: 0.042, cacheWrite: 0 } }],
				classifiers: { "typesafe-system-one": { classify: (model, context, options) => tsBase.classify!(model, context, options) } },
			})
		: tsBase;
	return [
		piAiAdapter({ provider: slotOnly(anthropicProvider()), models: [{ alias: "Opus", ...MODELS.Opus }, { alias: "Fable", ...MODELS.Fable }] } as any),
		piAiAdapter({
			id: "pi-ai-google",
			provider: googleWithExtras,
			models: [{ alias: "NeonApi", ...MODELS.NeonApi }],
			capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "implicit" },
			describe: (m: any) =>
				`Model: Gemini 4 Neon (${m?.modelId ?? "gemini-4-neon"}), direct via pi-ai on AP's paid Gemini API key (Keychain ${googleKeyItem()}, billed per token). `,
		} as any),
		piAiAdapter({ id: "pi-ai-openai", provider: openaiProvider(), models: [{ alias: "GPT", ...MODELS.GPT }], capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "implicit" } } as any),
		piAiAdapter({ id: "pi-ai-typesafe", provider: typesafe, models: [], capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "none" } } as any),
		piAiAdapter({ id: "pi-ai-cloudflare", provider: cloudflareWorkersAIProvider(), models: [], capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "none" } } as any),
		createLocalAdapter(home),
	];
};
