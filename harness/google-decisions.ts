// Google Decisions API classifier for pi-ai (`POST /v1beta/decisions`, model `gemini-decision-2`).
// Single prefill forward pass, zero output tokens, up to 1,000 independent questions over up to 262k multimodal tokens.
// Pricing: $0.10 / 1M input tokens, $0 output tokens. Implements pi-ai's ProviderClassifier contract.
import { calculateCost } from "@earendil-works/pi-ai";
import type {
	ClassifierAnswer,
	ClassifierContext,
	ClassifierModel,
	ClassifierOptions,
	ClassifierQuestion,
	ClassifierResult,
	ProviderClassifier,
} from "@earendil-works/pi-ai";

const LABEL = "Google Decisions";
const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export const GEMINI_DECISION_2: ClassifierModel<"google-decisions"> = {
	type: "classifier",
	id: "gemini-decision-2",
	name: "Gemini Decision 2",
	api: "google-decisions",
	provider: "google",
	baseUrl: BASE_URL,
	input: ["text", "image"],
	cost: { input: 0.1, output: 0, cacheRead: 0.1, cacheWrite: 0 },
	contextWindow: 262_144,
};

export const GEMINI_4_HELIUM = {
	type: "chat" as const,
	id: "gemini-4-helium",
	name: "Gemini 4 Helium",
	api: "google-generative-ai" as const,
	provider: "google" as const,
	baseUrl: BASE_URL,
	reasoning: true,
	input: ["text", "image"] as ("text" | "image")[],
	cost: { input: 0.5, output: 3, cacheRead: 0.05, cacheWrite: 0 },
	contextWindow: 1_048_576,
	maxTokens: 65_536,
};

const boolInstructions = (q: Extract<ClassifierQuestion, { type: "bool" }>) => {
	const meanings = [
		q.criteria?.true ? `True means: ${q.criteria.true}` : "",
		q.criteria?.false ? `False means: ${q.criteria.false}` : "",
	].filter(Boolean);
	return meanings.length ? `${q.instructions}\n\n${meanings.join("\n")}` : q.instructions;
};

const wireQuestion = (q: ClassifierQuestion) => {
	if (q.type === "choice") return { type: "choice", instructions: q.instructions, criteria: q.criteria };
	if (q.type === "score") return { type: "score", instructions: q.instructions, criteria: q.criteria };
	return { type: "noul", instructions: boolInstructions(q) };
};

const wireInput = (context: ClassifierContext) => {
	const text = JSON.stringify(context.state);
	if (!context.images?.length) return text;
	return [
		{ type: "text", text },
		...context.images.map((img) => ({ type: "image", data: img.data, mime_type: img.mimeType })),
	];
};

const reqNum = (v: unknown, field: string): number => {
	if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${LABEL} returned invalid ${field}`);
	return v;
};

const parseAnswer = (id: string, q: ClassifierQuestion, raw: any): ClassifierAnswer => {
	if (q.type === "choice") {
		if (raw?.type !== "choice" || typeof raw.choice !== "string") throw new Error(`${LABEL} did not return a choice answer for ${id}`);
		if (!raw.probabilities || typeof raw.probabilities !== "object" || Array.isArray(raw.probabilities)) {
			throw new Error(`${LABEL} returned invalid probabilities for ${id}`);
		}
		const probabilities: Record<string, number> = {};
		for (const [k, v] of Object.entries(raw.probabilities)) probabilities[k] = reqNum(v, `probability for ${id}.${k}`);
		return { type: "choice", choice: raw.choice, probabilities, confidence: reqNum(raw.confidence, `confidence for ${id}`) };
	}
	if (q.type === "score") {
		if (raw?.type !== "score") throw new Error(`${LABEL} did not return a score answer for ${id}`);
		return { type: "score", score: reqNum(raw.score, `score for ${id}`), confidence: reqNum(raw.confidence, `confidence for ${id}`) };
	}
	if (raw?.type !== "noul") throw new Error(`${LABEL} did not return a noul answer for ${id}`);
	return { type: "bool", probability: reqNum(raw.noul, `noul for ${id}`) };
};

const parseUsage = (raw: any, model: ClassifierModel<any>) => {
	if (!raw || typeof raw !== "object") return undefined;
	const input = typeof raw.total_input_tokens === "number" && raw.total_input_tokens > 0 ? raw.total_input_tokens : 0;
	const total = typeof raw.total_tokens === "number" && raw.total_tokens > 0 ? raw.total_tokens : input;
	const usage = {
		input,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: total,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	calculateCost(model, usage);
	return usage;
};

export const googleDecisionsApi: ProviderClassifier = {
	classify: async (model, context, options?: ClassifierOptions): Promise<ClassifierResult> => {
		const output: ClassifierResult = {
			api: model.api,
			provider: model.provider,
			model: model.id,
			answers: {},
			stopReason: "stop",
			timestamp: Date.now(),
		};
		try {
			if (model.api !== "google-decisions") throw new Error(`Unsupported classifier API: ${model.api}`);
			const apiKey = options?.apiKey;
			if (!apiKey) throw new Error(`No API key for provider: ${model.provider}`);
			const url = `${(model.baseUrl || BASE_URL).replace(/\/+$/, "")}/decisions`;
			const payload = {
				model: model.id,
				input: wireInput(context),
				questions: Object.fromEntries(Object.entries(context.questions).map(([id, q]) => [id, wireQuestion(q)])),
			};
			const timeoutSignal = options?.timeoutMs !== undefined ? AbortSignal.timeout(options.timeoutMs) : undefined;
			const signal = options?.signal && timeoutSignal ? AbortSignal.any([options.signal, timeoutSignal]) : (options?.signal ?? timeoutSignal);
			const reqFetch = options?.fetch ?? globalThis.fetch;
			const res = await reqFetch(url, {
				method: "POST",
				headers: { "content-type": "application/json", "x-goog-api-key": apiKey, ...model.headers, ...options?.headers },
				body: JSON.stringify(payload),
				signal,
			});
			if (!res.ok) {
				const text = await res.text();
				throw new Error(`${LABEL} error (${res.status}): ${text.slice(0, 400)}`);
			}
			const body: any = await res.json();
			const usage = parseUsage(body?.usage, model);
			if (usage) output.usage = usage;
			const rawAnswers = body?.answers ?? {};
			const answers: Record<string, ClassifierAnswer> = {};
			for (const [id, q] of Object.entries(context.questions)) {
				const raw = rawAnswers[id];
				if (!raw) throw new Error(`${LABEL} did not return an answer for ${id}`);
				answers[id] = parseAnswer(id, q, raw);
			}
			output.answers = answers;
			return output;
		} catch (err: any) {
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = err instanceof Error ? err.message : String(err);
			return output;
		}
	},
};

// Convenience helper for Log internals (mail triage, recall filtering): runs System One classification through pi-ai's
// Models with automatic failover across Google Decisions (gemini-decision-2) -> Cloudflare Clef-2 -> TypeSafe Jev.
const PREFERRED_CLASSIFIERS = [
	{ provider: "google", id: GEMINI_DECISION_2.id },
	{ provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-2" },
	{ provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef" },
	{ provider: "typesafe", id: "jev-1.16.0" },
];
const PREFERRED_VISION_CLASSIFIERS = [
	{ provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-2" },
	{ provider: "google", id: GEMINI_DECISION_2.id },
	{ provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-omni" },
];
// Zero-output-token multimodal System One helper (prefers @cf/cloudflare/clef-2, up to 32 images/req, failing over to gemini-decision-2).
export const makeVisionClassifier = (models: any) => async (context: ClassifierContext, timeoutMs = 4000): Promise<ClassifierResult | undefined> => {
	try {
		const avail = await models.getAvailableOfType("classifier");
		if (!avail?.length) return undefined;
		const ordered = PREFERRED_VISION_CLASSIFIERS.map((p) => avail.find((x: any) => x.provider === p.provider && x.id === p.id)).filter(Boolean);
		for (const m of ordered.slice(0, 2)) {
			const res: ClassifierResult = await models.classify(m, context, { timeoutMs }).catch(() => undefined as any);
			if (res?.stopReason === "stop") return res;
		}
		return undefined;
	} catch {
		return undefined;
	}
};

export const makeDecisionClassifier = (models: any) => async (context: ClassifierContext, timeoutMs = 1500): Promise<ClassifierResult | undefined> => {
	try {
		const avail = await models.getAvailableOfType("classifier");
		if (!avail?.length) return undefined;
		const ordered = [
			...PREFERRED_CLASSIFIERS.map((p) => avail.find((x: any) => x.provider === p.provider && x.id === p.id)).filter(Boolean),
			...avail.filter((x: any) => !PREFERRED_CLASSIFIERS.some((p) => p.provider === x.provider && p.id === x.id)),
		];
		for (const m of ordered.slice(0, 2)) {
			const res: ClassifierResult = await models.classify(m, context, { timeoutMs }).catch(() => undefined as any);
			if (res?.stopReason === "stop") return res;
		}
		return undefined;
	} catch {
		return undefined;
	}
};
