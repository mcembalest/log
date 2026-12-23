import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { DEFAULT_EFFORT, NEON, neonEffort } from "./agy.ts";

const piDir = `${homedir()}/.pi/agent`;
export const authPath = `${piDir}/auth.json`;
export const GOOGLE_KEY_ITEM = "gemini-api-work";
export const TYPESAFE_KEY_ITEM = "typesafe-api";
export const CLOUDFLARE_KEY_ITEM = "cloudflare-api";
export const CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || "1e3b5ee960fd520d0dc33dac07133878";

const keychainCache = new Map<string, string | null>();
const keychainSecret = (item: string): string | undefined => {
	if (keychainCache.has(item)) return keychainCache.get(item) ?? undefined;
	try {
		const k = execFileSync("security", ["find-generic-password", "-s", item, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		keychainCache.set(item, k || null);
	} catch {
		keychainCache.set(item, null);
	}
	return keychainCache.get(item) ?? undefined;
};
export const googleApiKey = (): string | undefined => keychainSecret(GOOGLE_KEY_ITEM);
export const typesafeApiKey = (): string | undefined => {
	if (process.env.TYPESAFE_API_KEY?.trim()) return process.env.TYPESAFE_API_KEY.trim();
	const direct = keychainSecret(TYPESAFE_KEY_ITEM);
	if (direct) return direct;
	const cacheKey = "typesafe:jev";
	if (keychainCache.has(cacheKey)) return keychainCache.get(cacheKey) ?? undefined;
	try {
		const k = execFileSync("security", ["find-generic-password", "-s", "typesafe", "-a", "jev", "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		keychainCache.set(cacheKey, k || null);
	} catch {
		keychainCache.set(cacheKey, null);
	}
	return keychainCache.get(cacheKey) ?? undefined;
};
export const cloudflareApiKey = (): string | undefined => process.env.CLOUDFLARE_API_KEY?.trim() || process.env.CLOUDFLARE_API_TOKEN?.trim() || keychainSecret(CLOUDFLARE_KEY_ITEM);

// The models the view's toggle offers, by the alias it shows ("Opus", "Fable", "NeonApi", "Neon", "GPT").
// NeonApi is Gemini 4 Neon direct via pi-ai on AP's paid Gemini API key (Keychain gemini-api-work);
// Neon is Gemini 4 Neon via Antigravity CLI (agy-pro acp) on personal AI Pro subscription quota.
export type ModelRef = { provider: string; modelId: string };
export const MODELS: Record<"Opus" | "Fable" | "NeonApi" | "Neon" | "GPT", ModelRef> = {
	Opus: { provider: "anthropic", modelId: "claude-opus-5-6" },
	Fable: { provider: "anthropic", modelId: "claude-fable-5-2" },
	NeonApi: { provider: "google", modelId: "gemini-4-neon" },
	Neon: NEON,
	// Through pi's "Sign in with ChatGPT" (scripts/login.ts openai); offered only once that sign-in is in auth.json.
	GPT: { provider: "openai", modelId: "gpt-6.2-sol" },
};
export const modelName = (m?: Partial<ModelRef> | null): string =>
	(Object.keys(MODELS) as Array<keyof typeof MODELS>).find((k) => MODELS[k].provider === m?.provider && MODELS[k].modelId === m?.modelId) ?? m?.modelId ?? "";
// REXCEL_MODEL, when set, overrides the conversation's stored model at startup; otherwise the stored one (the
// toggle's last choice) stays, and Opus is only the first run's default.
// It names a MODELS key (Opus, Neon), "<provider>/<modelId>", or a bare model id of Opus's provider.
const parseModel = (s?: string): ModelRef | undefined => {
	if (!s) return undefined;
	if (Object.hasOwn(MODELS, s)) return MODELS[s as keyof typeof MODELS];
	const i = s.indexOf("/");
	return i > 0 ? { provider: s.slice(0, i), modelId: s.slice(i + 1) } : { provider: MODELS.Opus.provider, modelId: s };
};
export const envModel = parseModel(process.env.REXCEL_MODEL);

import { get as getState, set as setState } from "../server/state.ts";

export const ANTHROPIC_PERSONAL_KEY = "anthropic-personal";
export type AnthropicAccount = "ap" | "personal";
export const anthropicAccount = (home?: string): AnthropicAccount =>
	getState("anthropic", "account", null, home)?.account === "personal" ? "personal" : "ap";
export const setAnthropicAccount = (home: string | undefined, account: AnthropicAccount): AnthropicAccount => {
	const prev = anthropicAccount(home);
	const at = Date.now();
	setState("anthropic", "account", { account, at }, home);
	if (prev !== account) setState("anthropic", `switch:${at}`, { at, from: prev, to: account }, home);
	return account;
};
const authSlot = (id: string) => (id === "anthropic" && anthropicAccount() === "personal" ? ANTHROPIC_PERSONAL_KEY : id);

// Share pi's auth.json, so refreshed tokens reach pi too; AP's Gemini key stays in Keychain (never written to disk).
const loadAuth = () => JSON.parse(readFileSync(authPath, "utf8"));
export const credentials = {
	read: async (id: string) => {
		const auth = loadAuth();
		const saved = auth[authSlot(id)];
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
			if (key) return { type: "api_key", key, env: { CLOUDFLARE_ACCOUNT_ID } };
		}
		if (id === LOCAL_PROVIDER_ID) {
			const cfg = readLocalConfig();
			if (cfg) return { type: "api_key", key: cfg.apiKey ?? "local" };
		}
		return undefined;
	},
	list: async () => {
		const auth = loadAuth();
		const list = Object.entries(auth).map(([providerId, c]: [string, any]) => ({ providerId, type: c.type }));
		if (!auth.google && googleApiKey()) list.push({ providerId: "google", type: "api_key" });
		if (!auth.typesafe && typesafeApiKey()) list.push({ providerId: "typesafe", type: "api_key" });
		if (!auth["cloudflare-workers-ai"] && cloudflareApiKey()) list.push({ providerId: "cloudflare-workers-ai", type: "api_key" });
		if (!auth[LOCAL_PROVIDER_ID] && readLocalConfig()) list.push({ providerId: LOCAL_PROVIDER_ID, type: "api_key" });
		return list;
	},
	modify: async (id: string, fn: (c: any) => any) => {
		const slot = authSlot(id);
		const auth = loadAuth();
		const next = await fn(auth[slot]);
		if (next === undefined) delete auth[slot];
		else auth[slot] = next;
		writeFileSync(authPath, JSON.stringify(auth, null, 2), { mode: 0o600 });
		return next;
	},
	delete: async (id: string) => credentials.modify(id, async () => undefined),
};

// The direct-API providers log's threads run on, each a pi-ai adapter for harness.ts's registry: Anthropic, Google
// (Gemini API key in Keychain, with neonEffort reasoning default), and OpenAI through Sign in with ChatGPT.
import { createProvider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { cloudflareWorkersAIProvider } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
import { GEMINI_4_HELIUM, GEMINI_DECISION_2, googleDecisionsApi } from "./google-decisions.ts";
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
export const piAdapters = (home?: string): any[] => {
	const google = googleProvider();
	const innerSimple = google.streamSimple;
	const baseModels = google.getAllModels?.() ?? [];
	const hasHelium = baseModels.some((m: any) => m.id === GEMINI_4_HELIUM.id);
	const hasDecision = baseModels.some((m: any) => m.id === GEMINI_DECISION_2.id);
	const googleWithExtras = createProvider({
		id: google.id,
		name: google.name,
		baseUrl: google.baseUrl,
		auth: google.auth,
		models: [...baseModels, ...(hasHelium ? [] : [GEMINI_4_HELIUM]), ...(hasDecision ? [] : [GEMINI_DECISION_2])],
		api: {
			stream: (model: any, context: any, options: any = {}) => google.stream(model, signForeignCalls(model, context), options),
			streamSimple: (model: any, context: any, options: any = {}) =>
				innerSimple(model, signForeignCalls(model, context), options?.reasoning ? options : { ...options, reasoning: home ? neonEffort(home) : DEFAULT_EFFORT }),
		},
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
		piAiAdapter({ provider: anthropicProvider(), models: [{ alias: "Opus", ...MODELS.Opus }, { alias: "Fable", ...MODELS.Fable }] } as any),
		piAiAdapter({
			id: "pi-ai-google",
			provider: googleWithExtras,
			models: [{ alias: "NeonApi", ...MODELS.NeonApi }],
			capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "implicit" },
			describe: (m: any) =>
				`Model: Gemini 4 Neon (${m?.modelId ?? "gemini-4-neon"}), direct via pi-ai on AP's paid Gemini API key (Keychain ${GOOGLE_KEY_ITEM}, billed per token). `,
		} as any),
		piAiAdapter({ id: "pi-ai-openai", provider: openaiProvider(), models: [{ alias: "GPT", ...MODELS.GPT }], capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "implicit" } } as any),
		piAiAdapter({ id: "pi-ai-typesafe", provider: typesafe, models: [], capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "none" } } as any),
		piAiAdapter({ id: "pi-ai-cloudflare", provider: cloudflareWorkersAIProvider(), models: [], capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "none" } } as any),
		createLocalAdapter(home),
	];
};
