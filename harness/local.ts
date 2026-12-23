// Local / OpenAI-compatible endpoint adapter (pi-roam compatible-requests pattern on pi-ai's lazy openAICompletionsApi).
// Supports Ollama (http://127.0.0.1:11434/v1), LM Studio (http://127.0.0.1:1234/v1), MLX, vLLM, or any OpenAI-compatible
// server via env (LOCAL_LLM_URL, LOCAL_LLM_MODEL, LOCAL_LLM_KEY, LOCAL_LLM_CONTEXT) or log_state "config" "local-llm".
// Zero overhead when unconfigured: lazily loads openai-completions only on first stream call.
import { createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { get, set } from "../server/state.ts";
import { DEFAULT_PI_AI_CAPABILITIES, piAiAdapter, type HarnessAdapter } from "./harness.ts";

export type LocalEndpointConfig = {
	baseUrl: string;
	modelId: string;
	name?: string;
	apiKey?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
};

export const LOCAL_PROVIDER_ID = "local";
const CONFIG_KEY = "local-llm";
const DEFAULT_CONTEXT_WINDOW = 131_072;
const DEFAULT_MAX_TOKENS = 16_384;

const normalizeBaseUrl = (raw?: string): string => String(raw ?? "").trim().replace(/\/+$/, "");

export const readLocalConfig = (home?: string): LocalEndpointConfig | undefined => {
	const envUrl = normalizeBaseUrl(process.env.LOCAL_LLM_URL);
	const envModel = String(process.env.LOCAL_LLM_MODEL ?? "").trim();
	if (envUrl && envModel) {
		const ctxWin = Number(process.env.LOCAL_LLM_CONTEXT);
		return {
			baseUrl: envUrl,
			modelId: envModel,
			name: process.env.LOCAL_LLM_NAME?.trim() || envModel,
			apiKey: process.env.LOCAL_LLM_KEY?.trim() || "local",
			contextWindow: Number.isFinite(ctxWin) && ctxWin >= 4096 ? ctxWin : DEFAULT_CONTEXT_WINDOW,
			maxTokens: DEFAULT_MAX_TOKENS,
			reasoning: process.env.LOCAL_LLM_REASONING === "1",
		};
	}
	try {
		const saved = get("config", CONFIG_KEY, null, home) as Partial<LocalEndpointConfig> | null;
		const baseUrl = normalizeBaseUrl(saved?.baseUrl);
		const modelId = String(saved?.modelId ?? "").trim();
		if (!baseUrl || !modelId) return undefined;
		return {
			baseUrl,
			modelId,
			name: saved?.name?.trim() || modelId,
			apiKey: saved?.apiKey?.trim() || "local",
			contextWindow: typeof saved?.contextWindow === "number" && saved.contextWindow >= 4096 ? saved.contextWindow : DEFAULT_CONTEXT_WINDOW,
			maxTokens: typeof saved?.maxTokens === "number" && saved.maxTokens >= 512 ? saved.maxTokens : DEFAULT_MAX_TOKENS,
			reasoning: Boolean(saved?.reasoning),
		};
	} catch {
		return undefined;
	}
};

export const saveLocalConfig = (home: string | undefined, cfg: Partial<LocalEndpointConfig> | null): LocalEndpointConfig | undefined => {
	const baseUrl = normalizeBaseUrl(cfg?.baseUrl);
	const modelId = String(cfg?.modelId ?? "").trim();
	if (!cfg || !baseUrl || !modelId) {
		set("config", CONFIG_KEY, null, home);
		return undefined;
	}
	const next: LocalEndpointConfig = {
		baseUrl,
		modelId,
		name: cfg.name?.trim() || modelId,
		...(cfg.apiKey?.trim() ? { apiKey: cfg.apiKey.trim() } : {}),
		contextWindow: typeof cfg.contextWindow === "number" && cfg.contextWindow >= 4096 ? cfg.contextWindow : DEFAULT_CONTEXT_WINDOW,
		maxTokens: typeof cfg.maxTokens === "number" && cfg.maxTokens >= 512 ? cfg.maxTokens : DEFAULT_MAX_TOKENS,
		reasoning: Boolean(cfg.reasoning),
	};
	set("config", CONFIG_KEY, next, home);
	return next;
};

export const localModelRef = (home?: string): { provider: string; modelId: string } | undefined => {
	const cfg = readLocalConfig(home);
	return cfg ? { provider: LOCAL_PROVIDER_ID, modelId: cfg.modelId } : undefined;
};

export const createLocalAdapter = (home?: string): HarnessAdapter => {
	const api = openAICompletionsApi();
	const cfg = readLocalConfig(home);
	const baseUrl = cfg?.baseUrl ?? "http://127.0.0.1:11434/v1";
	const modelId = cfg?.modelId ?? "local-default";
	const modelDef = {
		id: modelId,
		name: cfg?.name ?? modelId,
		api: "openai-completions" as const,
		provider: LOCAL_PROVIDER_ID,
		baseUrl,
		reasoning: Boolean(cfg?.reasoning),
		input: ["text"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: cfg?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
		maxTokens: cfg?.maxTokens ?? DEFAULT_MAX_TOKENS,
	};
	const provider = createProvider({
		id: LOCAL_PROVIDER_ID,
		name: "Local OpenAI-Compatible",
		baseUrl,
		auth: {
			mode: "api_key",
			resolve: async () => ({ type: "api_key", key: readLocalConfig(home)?.apiKey ?? "local" }),
		} as any,
		models: cfg ? [modelDef] : [],
		api: {
			stream: (model: any, context: any, options: any = {}) => {
				const live = readLocalConfig(home);
				const resolved = live ? { ...model, baseUrl: live.baseUrl, id: live.modelId || model.id } : model;
				return api.stream(resolved, context, { apiKey: live?.apiKey ?? "local", ...options });
			},
			streamSimple: (model: any, context: any, options: any = {}) => {
				const live = readLocalConfig(home);
				const resolved = live ? { ...model, baseUrl: live.baseUrl, id: live.modelId || model.id } : model;
				return api.streamSimple(resolved, context, { apiKey: live?.apiKey ?? "local", ...options });
			},
		},
	});
	return piAiAdapter({
		id: "pi-ai-local",
		provider,
		models: cfg ? [{ alias: "Local", provider: LOCAL_PROVIDER_ID, modelId: cfg.modelId }] : [],
		capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "none" },
		billing: () => ({ kind: "local", cost: 0 }),
		describe: (m: any) => {
			const live = readLocalConfig(home);
			return `Model: Local (${m?.modelId ?? live?.modelId ?? "unconfigured"}) via ${live?.baseUrl ?? "unconfigured"}. `;
		},
	});
};
