// Local / OpenAI-compatible endpoint adapter (pi-roam compatible-requests pattern on pi-ai's lazy openAICompletionsApi).
// Supports Ollama (http://127.0.0.1:11434/v1), LM Studio (http://127.0.0.1:1234/v1), MLX, vLLM, or any OpenAI-compatible
// server via env (LOCAL_LLM_URL, LOCAL_LLM_MODEL, LOCAL_LLM_KEY, LOCAL_LLM_CONTEXT) or log_state "config" "local-llm".
// Zero overhead when unconfigured: lazily loads openai-completions only on first stream call.
import { createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { conf } from "../server/config.ts";
import { keychainSecret } from "./models.ts";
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
const DEFAULT_CONTEXT_WINDOW = 131_072;
const DEFAULT_MAX_TOKENS = 16_384;

const normalizeBaseUrl = (raw?: string): string => String(raw ?? "").trim().replace(/\/+$/, "");

export const readLocalConfig = (home?: string): LocalEndpointConfig | undefined => {
	const baseUrl = normalizeBaseUrl(conf("local.url", home)), modelId = conf("local.model", home), keyItem = conf("local.keyItem", home);
	if (!baseUrl || !modelId) return undefined;
	return {
		baseUrl,
		modelId,
		name: conf("local.name", home) || modelId,
		apiKey: (keyItem && keychainSecret(keyItem)) || "local",
		contextWindow: conf("local.context", home),
		maxTokens: conf("local.maxTokens", home),
		reasoning: conf("local.reasoning", home),
	};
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
