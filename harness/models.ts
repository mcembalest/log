import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { DEFAULT_EFFORT, NEON, neonEffort } from "./agy.ts";

const piDir = `${homedir()}/.pi/agent`;
export const authPath = `${piDir}/auth.json`;
export const GOOGLE_KEY_ITEM = "gemini-api-work";

let cachedGoogleKey: string | null | undefined;
export const googleApiKey = (): string | undefined => {
	if (cachedGoogleKey !== undefined) return cachedGoogleKey ?? undefined;
	try {
		const k = execFileSync("security", ["find-generic-password", "-s", GOOGLE_KEY_ITEM, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		cachedGoogleKey = k || null;
	} catch {
		cachedGoogleKey = null;
	}
	return cachedGoogleKey ?? undefined;
};

// The models the view's toggle offers, by the alias it shows ("Opus", "NeonApi", "Neon", "GPT").
// NeonApi is Gemini 4 Neon direct via pi-ai on AP's paid Gemini API key (Keychain gemini-api-work);
// Neon is Gemini 4 Neon via Antigravity CLI (agy-pro acp) on personal AI Pro subscription quota.
export const MODELS = {
	Opus: { provider: "anthropic", modelId: "claude-opus-5-5" },
	NeonApi: { provider: "google", modelId: "gemini-4-neon" },
	Neon: NEON,
	// Through pi's "Sign in with ChatGPT" (scripts/login.ts openai); offered only once that sign-in is in auth.json.
	GPT: { provider: "openai", modelId: "gpt-6.2-sol" },
};
export const modelName = (m) =>
	Object.keys(MODELS).find((k) => MODELS[k].provider === m?.provider && MODELS[k].modelId === m?.modelId) ?? m?.modelId ?? "";
// REXCEL_MODEL, when set, overrides the conversation's stored model at startup; otherwise the stored one (the
// toggle's last choice) stays, and Opus is only the first run's default.
// It names a MODELS key (Opus, Neon), "<provider>/<modelId>", or a bare model id of Opus's provider.
const parseModel = (s) => {
	if (!s) return undefined;
	if (Object.hasOwn(MODELS, s)) return MODELS[s];
	const i = s.indexOf("/");
	return i > 0 ? { provider: s.slice(0, i), modelId: s.slice(i + 1) } : { provider: MODELS.Opus.provider, modelId: s };
};
export const envModel = parseModel(process.env.REXCEL_MODEL);

// Share pi's auth.json, so refreshed tokens reach pi too; AP's Gemini key stays in Keychain (never written to disk).
const loadAuth = () => JSON.parse(readFileSync(authPath, "utf8"));
export const credentials = {
	read: async (id: string) => {
		const saved = loadAuth()[id];
		if (saved) return saved;
		if (id === "google") {
			const key = googleApiKey();
			if (key) return { type: "api_key", key };
		}
		return undefined;
	},
	list: async () => {
		const auth = loadAuth();
		const list = Object.entries(auth).map(([providerId, c]: [string, any]) => ({ providerId, type: c.type }));
		if (!auth.google && googleApiKey()) list.push({ providerId: "google", type: "api_key" });
		return list;
	},
	modify: async (id: string, fn: (c: any) => any) => {
		const auth = loadAuth();
		const next = await fn(auth[id]);
		if (next === undefined) delete auth[id];
		else auth[id] = next;
		writeFileSync(authPath, JSON.stringify(auth, null, 2), { mode: 0o600 });
		return next;
	},
	delete: async (id: string) => credentials.modify(id, async () => undefined),
};

// The direct-API providers log's threads run on, each a pi-ai adapter for harness.ts's registry: Anthropic, Google
// (Gemini API key in Keychain, with neonEffort reasoning default), and OpenAI through Sign in with ChatGPT.
import { createProvider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { GEMINI_4_HELIUM, GEMINI_DECISION_2, googleDecisionsApi } from "./google-decisions.ts";
import { DEFAULT_PI_AI_CAPABILITIES, piAiAdapter } from "./harness.ts";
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
	const baseModels = google.getAllModels();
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
	return [
		piAiAdapter({ provider: anthropicProvider(), models: [{ alias: "Opus", ...MODELS.Opus }] } as any),
		piAiAdapter({
			id: "pi-ai-google",
			provider: googleWithExtras,
			models: [{ alias: "NeonApi", ...MODELS.NeonApi }],
			capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "implicit" },
			describe: (m: any) =>
				`Model: Gemini 4 Neon (${m?.modelId ?? "gemini-4-neon"}), direct via pi-ai on AP's paid Gemini API key (Keychain ${GOOGLE_KEY_ITEM}, billed per token). `,
		} as any),
		piAiAdapter({ id: "pi-ai-openai", provider: openaiProvider(), models: [{ alias: "GPT", ...MODELS.GPT }], capabilities: { ...DEFAULT_PI_AI_CAPABILITIES, caching: "implicit" } } as any),
	];
};
