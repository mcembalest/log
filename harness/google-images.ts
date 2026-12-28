// Google Gemini native image-generation provider for pi-ai (`POST /v1beta/models/<id>:generateContent`).
// Registers Nano Banana 3 (`gemini-nano-banana-3`), Gemini 3.1 Flash Image (`gemini-3.1-flash-image`), and
// Gemini 3 Pro Image (`gemini-3-pro-image`) so `models.getAvailableOfType("image")` and `models.generateImages(...)`
// work natively inside codemode without raw Python/curl wrappers.
import { calculateCost } from "@earendil-works/pi-ai";
import type {
	AssistantImages,
	ImageModel,
	ImagesContext,
	ImagesOptions,
	ImagesOutputContent,
	ProviderImages,
} from "@earendil-works/pi-ai";

const LABEL = "Google Gemini Images";
const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
export const GOOGLE_IMAGES_API = "google-gemini-images" as const;

const mkImageModel = (
	id: string,
	name: string,
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number },
): ImageModel<typeof GOOGLE_IMAGES_API> => ({
	type: "image",
	id,
	name,
	api: GOOGLE_IMAGES_API,
	provider: "google",
	baseUrl: BASE_URL,
	input: ["text", "image"],
	output: ["text", "image"],
	cost,
});

export const GEMINI_IMAGE_MODELS: readonly ImageModel<typeof GOOGLE_IMAGES_API>[] = [
	mkImageModel("gemini-nano-banana-3", "Gemini Nano Banana 3", { input: 2.0, output: 120.0, cacheRead: 0, cacheWrite: 0 }),
	mkImageModel("gemini-3.1-flash-image", "Gemini 3.1 Flash Image (Nano Banana 2)", { input: 0.5, output: 60.0, cacheRead: 0, cacheWrite: 0 }),
	mkImageModel("gemini-3-pro-image", "Gemini 3 Pro Image (Nano Banana Pro)", { input: 2.0, output: 120.0, cacheRead: 0, cacheWrite: 0 }),
];

export const buildGeminiImagePayload = (context: ImagesContext, options?: ImagesOptions) => {
	const parts: Record<string, unknown>[] = [];
	for (const item of context.input ?? []) {
		if (item.type === "text" && item.text) {
			parts.push({ text: item.text });
		} else if (item.type === "image" && item.data && item.mimeType) {
			parts.push({ inlineData: { mimeType: item.mimeType, data: item.data } });
		}
	}
	if (parts.length === 0) throw new Error(`${LABEL}: input must include at least one text or image block`);

	const imageConfig: Record<string, unknown> = {};
	if (typeof options?.aspectRatio === "string" && options.aspectRatio.trim()) {
		imageConfig.aspectRatio = options.aspectRatio.trim();
	}
	if (typeof options?.size === "string" && options.size.trim()) {
		imageConfig.imageSize = options.size.trim();
	}
	const generationConfig: Record<string, unknown> = {
		responseModalities: ["TEXT", "IMAGE"],
		...(Object.keys(imageConfig).length > 0 ? { imageConfig } : {}),
	};

	return {
		contents: [{ role: "user", parts }],
		generationConfig,
	};
};

export const parseGeminiImageResponse = (
	body: any,
	model: ImageModel<any>,
): { output: ImagesOutputContent[]; responseId?: string; usage?: AssistantImages["usage"] } => {
	const output: ImagesOutputContent[] = [];
	const candidates = Array.isArray(body?.candidates) ? body.candidates : [];
	for (const cand of candidates) {
		const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
		for (const part of parts) {
			if (!part || typeof part !== "object" || part.thought === true) continue;
			const inline = part.inlineData ?? part.inline_data;
			if (inline && typeof inline.data === "string" && inline.data.length > 0) {
				const mimeType = typeof inline.mimeType === "string"
					? inline.mimeType
					: typeof inline.mime_type === "string"
						? inline.mime_type
						: "image/png";
				output.push({ type: "image", data: inline.data, mimeType });
			} else if (typeof part.text === "string" && part.text.trim()) {
				output.push({ type: "text", text: part.text });
			}
		}
	}

	let usage: AssistantImages["usage"];
	const um = body?.usageMetadata;
	if (um && typeof um === "object") {
		const input = typeof um.promptTokenCount === "number" ? um.promptTokenCount : 0;
		const outTok = typeof um.candidatesTokenCount === "number" ? um.candidatesTokenCount : 0;
		const total = typeof um.totalTokenCount === "number" ? um.totalTokenCount : input + outTok;
		const u = {
			input,
			output: outTok,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: total,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		calculateCost(model as any, u);
		usage = u;
	}

	const responseId = typeof body?.responseId === "string" ? body.responseId : undefined;
	return { output, ...(responseId ? { responseId } : {}), ...(usage ? { usage } : {}) };
};

export const googleImagesApi: ProviderImages = {
	generateImages: async (model, context, options?: ImagesOptions): Promise<AssistantImages> => {
		const baseResult: AssistantImages = {
			api: model.api,
			provider: model.provider,
			model: model.id,
			output: [],
			stopReason: "stop",
			timestamp: Date.now(),
		};
		try {
			if (model.api !== GOOGLE_IMAGES_API) throw new Error(`Unsupported image API: ${model.api}`);
			const apiKey = options?.apiKey;
			if (!apiKey) throw new Error(`No API key for provider: ${model.provider}`);
			const payload = buildGeminiImagePayload(context, options);
			const url = `${(model.baseUrl || BASE_URL).replace(/\/+$/, "")}/models/${encodeURIComponent(model.id)}:generateContent`;
			const headers: Record<string, string> = {
				"content-type": "application/json",
				"x-goog-api-key": apiKey,
				...(options?.headers ?? {}),
			};
			const fetchImpl = (options as any)?.fetch ?? globalThis.fetch;
			const res = await fetchImpl(url, {
				method: "POST",
				headers,
				body: JSON.stringify(payload),
				signal: options?.signal,
			});
			if (!res.ok) {
				const errText = await res.text().catch(() => "");
				throw new Error(`${LABEL} (${model.id}) HTTP ${res.status}: ${errText.slice(0, 400)}`);
			}
			const json = await res.json();
			const parsed = parseGeminiImageResponse(json, model);
			if (parsed.output.length === 0) {
				const blockReason = json?.promptFeedback?.blockReason ?? json?.candidates?.[0]?.finishReason;
				throw new Error(`${LABEL} (${model.id}) returned no image or text blocks${blockReason ? ` (${blockReason})` : ""}`);
			}
			return {
				...baseResult,
				output: parsed.output,
				...(parsed.responseId ? { responseId: parsed.responseId } : {}),
				...(parsed.usage ? { usage: parsed.usage } : {}),
				timestamp: Date.now(),
			};
		} catch (err: any) {
			const aborted = options?.signal?.aborted || err?.name === "AbortError";
			return {
				...baseResult,
				stopReason: aborted ? "aborted" : "error",
				errorMessage: err instanceof Error ? err.message : String(err),
				timestamp: Date.now(),
			};
		}
	},
};
