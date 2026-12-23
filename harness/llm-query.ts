// Fresh-context System Two sub-calls inside Log's codemode sandbox (`tools.llm_query` and `models.complete`).
// Gives scripts single-step Dual-RLM: bulk System One sweeps (`models.classify`, 16 concurrent) paired with
// fresh-context System Two synthesis/extraction (`llm_query` / `models.complete`) that stays out of the outer
// thread's context window, meters tokens + USD into Pi Durable's `pi.usage`, enforces concurrency + per-script
// spend budgets, and skips halted providers (failover-aware).
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage, Context as ModelContext, ImageContent, Model, Api, Models, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { defineExtension, defineTool, wrapTool, type Extension, type JsonObject, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME, type CodemodeGlobal } from "@earendil-works/pi-durable/codemode";
import { arr, bool, lit, num, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { localModelRef, LOCAL_PROVIDER_ID } from "./local.ts";
import { MODELS } from "./models.ts";

export const LLM_QUERY_TOOL = "llm_query";
export const LLM_QUERY_CONCURRENCY_DEFAULT = 8;
export const LLM_QUERY_CONCURRENCY_MAX = 16;
export const LLM_QUERY_MAX_CALLS_DEFAULT = 32;
export const LLM_QUERY_MAX_USD_DEFAULT = 2.0;
export const LLM_QUERY_MAX_TOKENS_DEFAULT = 2048;
export const LLM_QUERY_MAX_TOKENS_CAP = 16_384;
export const LLM_QUERY_MAX_INPUT_CHARS = 200_000;

export type LiveSys2Stream = {
	callId: string;
	model: string;
	chars: number;
	thinkingChars: number;
	tail: string;
	thinkingTail: string;
	startedAt: number;
	updatedAt: number;
};

/** In-memory live streaming telemetry for in-flight `llm_query` / `models.complete` sub-calls. */
export const liveSys2Streams = new Map<string, LiveSys2Stream>();

const REASONING_LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh"]);
const PREFERRED_FALLBACK_ORDER = ["Fable", "Opus", "NeonApi", "GPT", "Local"] as const;

const envInt = (raw: string | undefined, fallback: number, min: number, max: number): number => {
	const n = raw !== undefined && raw.trim() !== "" ? Number(raw) : fallback;
	return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
};

const envFloat = (raw: string | undefined, fallback: number, min: number, max: number): number => {
	const n = raw !== undefined && raw.trim() !== "" ? Number(raw) : fallback;
	return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

export const llmQueryConcurrency = (raw = process.env.LOG_LLM_QUERY_CONCURRENCY): number =>
	envInt(raw, LLM_QUERY_CONCURRENCY_DEFAULT, 1, LLM_QUERY_CONCURRENCY_MAX);

export const llmQueryMaxCalls = (raw = process.env.LOG_LLM_QUERY_MAX_CALLS): number =>
	envInt(raw, LLM_QUERY_MAX_CALLS_DEFAULT, 1, 128);

export const llmQueryMaxUsd = (raw = process.env.LOG_LLM_QUERY_MAX_USD): number =>
	envFloat(raw, LLM_QUERY_MAX_USD_DEFAULT, 0.05, 25);

const ImageBlockSchema = obj({
	type: lit("image"),
	data: str(),
	mimeType: str(),
});

const LlmQueryParams = obj(
	{
		prompt: str({ description: "User prompt for the fresh-context System Two call." }),
		system: opt(str({ description: "Optional system instruction." })),
		model: opt(
			unknown({
				description:
					"Chat model: alias ('Opus', 'Fable', 'NeonApi', 'GPT', 'Local'), 'provider/id', bare id, or { provider, id } from models.getAvailableOfType('chat'). Defaults to thread's active model (skipping tripped providers).",
			}),
		),
		reasoning: opt(str({ description: "Reasoning effort: minimal | low | medium | high | xhigh." })),
		maxTokens: opt(num({ description: `The user output tokens (default ${LLM_QUERY_MAX_TOKENS_DEFAULT}, cap ${LLM_QUERY_MAX_TOKENS_CAP}).` })),
		temperature: opt(num({ description: "Sampling temperature (0..2)." })),
		json: opt(bool({ description: "When true, strip optional code fences and parse JSON into `parsed`." })),
		images: opt(arr(ImageBlockSchema, { description: "Optional image blocks ({ type: 'image', data, mimeType })." })),
	},
	{ open: true },
);

const LlmQueryOutput = obj(
	{
		text: str(),
		thinking: opt(str()),
		parsed: opt(unknown()),
		model: str(),
		stopReason: str(),
		maxTokens: opt(num()),
		errorMessage: opt(str()),
		usage: opt(
			obj({
				input: num(),
				output: num(),
				cacheRead: num(),
				cacheWrite: num(),
				totalTokens: num(),
				costUsd: num(),
			}),
		),
	},
	{ open: true },
);

export type LlmQueryOptions = {
	isTripped?: (provider: string) => boolean;
	concurrency?: () => number;
	maxCalls?: () => number;
	maxUsd?: () => number;
};

type ScriptBudget = { calls: number; usd: number; touchedAt: number };

const createSemaphore = (limitOf: () => number) => {
	let active = 0;
	const waiters: Array<() => void> = [];
	const acquire = async (signal?: AbortSignal): Promise<void> => {
		if (signal?.aborted) throw new Error("Aborted");
		if (active < limitOf()) {
			active++;
			return;
		}
		await new Promise<void>((resolve, reject) => {
			const onAbort = () => {
				const idx = waiters.indexOf(wake);
				if (idx >= 0) waiters.splice(idx, 1);
				reject(new Error("Aborted"));
			};
			const wake = () => {
				signal?.removeEventListener("abort", onAbort);
				active++;
				resolve();
			};
			signal?.addEventListener("abort", onAbort, { once: true });
			waiters.push(wake);
		});
	};
	const release = () => {
		active = Math.max(0, active - 1);
		while (active < limitOf() && waiters.length > 0) {
			waiters.shift()?.();
		}
	};
	return { acquire, release };
};

const extractReplyText = (msg: AssistantMessage): string =>
	(msg.content ?? [])
		.filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
		.map((b) => b.text)
		.join("\n")
		.trim();

export const parseJsonReply = (raw: string): { ok: true; value: JsonValue } | { ok: false; error: string } => {
	const trimmed = raw.trim();
	const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
	const body = (fenced ? fenced[1] : trimmed).trim();
	try {
		return { ok: true, value: JSON.parse(body) as JsonValue };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e) };
	}
};

const lookupAlias = (spec: string): { provider: string; id: string } | undefined => {
	const low = spec.trim().toLowerCase();
	if (low === "local") {
		const loc = localModelRef();
		return loc ? { provider: loc.provider, id: loc.modelId } : undefined;
	}
	for (const [k, v] of Object.entries(MODELS)) {
		if (k.toLowerCase() === low && v.provider !== "agy") {
			return { provider: v.provider, id: v.modelId };
		}
	}
	return undefined;
};

export const resolveChatModel = async (
	spec: unknown,
	models: Models,
	opts: {
		threadModel?: { provider?: string; modelId?: string };
		isTripped?: (provider: string) => boolean;
		signal?: AbortSignal;
	},
): Promise<Model<Api>> => {
	const isTripped = opts.isTripped ?? (() => false);
	const available = await models.getAvailableOfType("chat", undefined, opts.signal ? { signal: opts.signal } : undefined);
	const healthy = available.filter((m) => !isTripped(m.provider));
	const hint = () =>
		healthy.length
			? `Healthy chat models: ${healthy.slice(0, 6).map((m) => `${m.provider}/${m.id}`).join(", ")}.`
			: "No healthy chat models configured; check models.getAvailableOfType('chat').";

	// Explicit model specification: honor exact provider/id (never trust script-supplied baseUrl/headers).
	if (spec !== undefined && spec !== null && spec !== "") {
		let provider: string | undefined;
		let id: string | undefined;
		if (typeof spec === "object" && !Array.isArray(spec)) {
			const objSpec = spec as Record<string, unknown>;
			if (typeof objSpec.provider === "string" && typeof objSpec.id === "string") {
				provider = objSpec.provider;
				id = objSpec.id;
			} else if (typeof objSpec.provider === "string" && typeof objSpec.modelId === "string") {
				provider = objSpec.provider;
				id = objSpec.modelId;
			}
		} else if (typeof spec === "string") {
			const trimmed = spec.trim();
			const alias = lookupAlias(trimmed);
			if (alias) {
				provider = alias.provider;
				id = alias.id;
			} else if (trimmed.includes("/")) {
				const slash = trimmed.indexOf("/");
				provider = trimmed.slice(0, slash);
				id = trimmed.slice(slash + 1);
			} else {
				const match =
					healthy.find((m) => m.id === trimmed) ??
					available.find((m) => m.id === trimmed) ??
					models.getModelsOfType("chat").find((m) => m.id === trimmed);
				if (match) {
					provider = match.provider;
					id = match.id;
				}
			}
		}
		if (!provider || !id) {
			throw new Error(`llm_query: unknown chat model ${JSON.stringify(spec)}. ${hint()}`);
		}
		const resolved = models.getModelOfType("chat", provider, id);
		if (!resolved) {
			throw new Error(`llm_query: unknown chat model "${provider}/${id}". ${hint()}`);
		}
		if (isTripped(resolved.provider)) {
			throw new Error(`llm_query: provider "${resolved.provider}" is currently tripped/halted. ${hint()}`);
		}
		return resolved;
	}

	// Default model: conversation's active model (if direct pi-ai chat & healthy), else first healthy in fallback order.
	if (opts.threadModel?.provider && opts.threadModel?.modelId && !isTripped(opts.threadModel.provider)) {
		const active = models.getModelOfType("chat", opts.threadModel.provider, opts.threadModel.modelId);
		if (active && available.some((m) => m.provider === active.provider && m.id === active.id)) return active;
	}
	for (const alias of PREFERRED_FALLBACK_ORDER) {
		const ref = lookupAlias(alias);
		if (!ref || isTripped(ref.provider)) continue;
		const found = healthy.find((m) => m.provider === ref.provider && m.id === ref.id);
		if (found) return found;
	}
	if (healthy.length > 0) return healthy[0];
	if (available.length > 0) return available[0];
	throw new Error("llm_query: no configured chat models available.");
};

const flattenContent = (content: unknown): { text: string; images: ImageContent[] } => {
	if (typeof content === "string") return { text: content, images: [] };
	if (!Array.isArray(content)) return { text: content == null ? "" : JSON.stringify(content), images: [] };
	const parts: string[] = [];
	const images: ImageContent[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const b = block as Record<string, unknown>;
		if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
		else if (b.type === "image" && typeof b.data === "string" && typeof b.mimeType === "string") {
			images.push({ type: "image", data: b.data, mimeType: b.mimeType });
		}
	}
	return { text: parts.join("\n"), images };
};

/** Normalize `models.complete(...)` positional arguments into `llm_query` tool args. */
export const normalizeModelsCompleteArgs = (rawArgs: unknown): JsonObject => {
	const list = Array.isArray(rawArgs) ? rawArgs : [rawArgs];
	const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
	const secondIsInput =
		list.length >= 2 && (typeof list[1] === "string" || (isObj(list[1]) && ("prompt" in list[1] || "messages" in list[1])));
	let model: unknown;
	let input: unknown;
	let extra: Record<string, unknown> | undefined;

	if (typeof list[0] === "string" && !secondIsInput) {
		// Ergonomic shorthand: models.complete("Summarize ...", { model?, system?, json? })
		input = list[0];
		extra = isObj(list[1]) ? list[1] : undefined;
		model = extra?.model;
	} else {
		// Standard Pi `models.*` signature: models.complete(model, promptOrContext, options?)
		model = list[0];
		input = list[1];
		extra = isObj(list[2]) ? list[2] : undefined;
	}

	let prompt = "";
	let system: string | undefined = typeof extra?.system === "string" ? extra.system : undefined;
	const images: ImageContent[] = [];
	const mergedOpts: Record<string, unknown> = { ...(extra ?? {}) };

	if (typeof input === "string") {
		prompt = input;
	} else if (input && typeof input === "object" && !Array.isArray(input)) {
		const objIn = input as Record<string, unknown>;
		if (typeof objIn.systemPrompt === "string" && !system) system = objIn.systemPrompt;
		if (typeof objIn.system === "string" && !system) system = objIn.system;
		if (typeof objIn.prompt === "string") {
			prompt = objIn.prompt;
		} else if (Array.isArray(objIn.messages)) {
			const lines: string[] = [];
			for (const m of objIn.messages) {
				if (!m || typeof m !== "object") continue;
				const msg = m as Record<string, unknown>;
				const flat = flattenContent(msg.content);
				images.push(...flat.images);
				if (flat.text) {
					const role = typeof msg.role === "string" && msg.role !== "user" ? `${msg.role}: ` : "";
					lines.push(`${role}${flat.text}`);
				}
			}
			prompt = lines.join("\n\n");
		}
		if (Array.isArray(objIn.images)) {
			for (const img of objIn.images) {
				if (img && typeof img === "object") {
					const i = img as Record<string, unknown>;
					if (i.type === "image" && typeof i.data === "string" && typeof i.mimeType === "string") {
						images.push({ type: "image", data: i.data, mimeType: i.mimeType });
					}
				}
			}
		}
		for (const k of ["reasoning", "maxTokens", "temperature", "json"] as const) {
			if (mergedOpts[k] === undefined && objIn[k] !== undefined) mergedOpts[k] = objIn[k];
		}
	}

	if (!prompt.trim()) {
		throw new Error(
			"models.complete() requires a non-empty prompt string or { prompt, system?, images? } / { systemPrompt?, messages } object.",
		);
	}

	const out: Record<string, JsonValue> = { prompt };
	if (model !== undefined && model !== null) out.model = JSON.parse(JSON.stringify(model)) as JsonValue;
	if (system !== undefined) out.system = system;
	if (images.length > 0) out.images = images as unknown as JsonValue;
	if (typeof mergedOpts.reasoning === "string") out.reasoning = mergedOpts.reasoning;
	if (typeof mergedOpts.maxTokens === "number") out.maxTokens = mergedOpts.maxTokens;
	if (typeof mergedOpts.temperature === "number") out.temperature = mergedOpts.temperature;
	if (typeof mergedOpts.json === "boolean") out.json = mergedOpts.json;
	return out;
};

export const createLlmQuery = (options: LlmQueryOptions = {}) => {
	const concurrency = options.concurrency ?? (() => llmQueryConcurrency());
	const maxCalls = options.maxCalls ?? (() => llmQueryMaxCalls());
	const maxUsd = options.maxUsd ?? (() => llmQueryMaxUsd());
	const sem = createSemaphore(concurrency);
	const budgets = new Map<string, ScriptBudget>();

	const pruneBudgets = (now: number) => {
		if (budgets.size <= 64) return;
		for (const [k, b] of budgets) {
			if (now - b.touchedAt > 30 * 60_000) budgets.delete(k);
		}
	};

	const scriptKey = (api: ToolExecutionApi): string => {
		const cid = api.callId ?? "";
		const slash = cid.indexOf("/");
		return slash > 0 ? cid.slice(0, slash) : cid || `task:${api.taskId}`;
	};

	const tool = defineTool({
		name: LLM_QUERY_TOOL,
		description:
			"Fresh-context System Two chat completion inside codemode (metered into pi.usage, concurrency + per-script budget guarded, failover-aware). Use for synthesis, extraction, or deep reasoning on chunks filtered out of context.",
		parameters: LlmQueryParams,
		structuredOutputSchema: LlmQueryOutput,
		callers: ["tools"],
		subject: (args, outcome) => {
			const preview = (args.prompt ?? "").trim().replace(/\s+/g, " ").slice(0, 64);
			const out = outcome?.structuredOutput as Record<string, any> | undefined;
			return {
				...(typeof out?.model === "string" ? { model: out.model } : {}),
				prompt: preview,
				...(typeof out?.usage?.totalTokens === "number" ? { tokens: out.usage.totalTokens } : {}),
				...(typeof out?.usage?.costUsd === "number" ? { costUsd: Math.round(out.usage.costUsd * 1e5) / 1e5 } : {}),
			};
		},
		execute: async (args, api, context) => {
			const prompt = (args.prompt ?? "").trim();
			if (!prompt) throw new Error("llm_query: prompt must be a non-empty string.");
			const inputChars = prompt.length + (args.system?.length ?? 0);
			if (inputChars > LLM_QUERY_MAX_INPUT_CHARS) {
				throw new Error(`llm_query: input is ${inputChars} chars, over the ${LLM_QUERY_MAX_INPUT_CHARS}-char per-call cap; chunk or filter before calling.`);
			}

			const now = api.now();
			pruneBudgets(now);
			const key = scriptKey(api);
			const budget = budgets.get(key) ?? { calls: 0, usd: 0, touchedAt: now };
			budget.touchedAt = now;
			const callLimit = maxCalls();
			const usdLimit = maxUsd();
			if (budget.calls >= callLimit) {
				throw new Error(`llm_query: script call budget exceeded (${budget.calls}/${callLimit} calls).`);
			}
			if (budget.usd >= usdLimit) {
				throw new Error(`llm_query: script spend budget exceeded ($${budget.usd.toFixed(3)}/$${usdLimit.toFixed(2)}).`);
			}
			budget.calls++;
			budgets.set(key, budget);

			let threadModel: { provider?: string; modelId?: string } | undefined;
			if (args.model === undefined || args.model === null || args.model === "") {
				const agent = await api.agent(context).catch(() => undefined);
				if (agent?.model) threadModel = { provider: agent.model.provider, modelId: agent.model.modelId };
			}
			const resolved = await resolveChatModel(args.model, api.models, {
				threadModel,
				isTripped: options.isTripped,
				signal: context.abortSignal,
			});

			const maxTokens =
				typeof args.maxTokens === "number" && Number.isFinite(args.maxTokens)
					? Math.max(1, Math.min(LLM_QUERY_MAX_TOKENS_CAP, Math.floor(args.maxTokens)))
					: LLM_QUERY_MAX_TOKENS_DEFAULT;
			const reasoning =
				typeof args.reasoning === "string" && REASONING_LEVELS.has(args.reasoning)
					? (args.reasoning as SimpleStreamOptions["reasoning"])
					: undefined;
			const temperature =
				typeof args.temperature === "number" && Number.isFinite(args.temperature)
					? Math.max(0, Math.min(2, args.temperature))
					: undefined;

			const userContent =
				Array.isArray(args.images) && args.images.length > 0
					? [{ type: "text" as const, text: prompt }, ...args.images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType }))]
					: prompt;
			const modelContext: ModelContext = {
				...(args.system ? { systemPrompt: args.system } : {}),
				messages: [{ role: "user", content: userContent, timestamp: now }],
			};

			await sem.acquire(context.abortSignal);
			let msg: AssistantMessage;
			const liveKey = api.callId || `task:${api.taskId}`;
			const streamModelLabel = `${resolved.provider}/${resolved.id}`;
			const streamOpts = {
				maxTokens,
				...(reasoning !== undefined ? { reasoning } : {}),
				...(temperature !== undefined ? { temperature } : {}),
				...(context.abortSignal !== undefined ? { signal: context.abortSignal } : {}),
				telemetry: context.telemetry,
			};
			try {
				if (typeof api.models.streamSimple === "function") {
					const startedAt = Date.now();
					const liveEntry: LiveSys2Stream = {
						callId: liveKey,
						model: streamModelLabel,
						chars: 0,
						thinkingChars: 0,
						tail: "",
						thinkingTail: "",
						startedAt,
						updatedAt: startedAt,
					};
					liveSys2Streams.set(liveKey, liveEntry);
					const evStream = api.models.streamSimple(resolved, modelContext, streamOpts);
					for await (const ev of evStream) {
						if (ev.type === "text_delta" && ev.delta) {
							liveEntry.chars += ev.delta.length;
							liveEntry.tail = (liveEntry.tail + ev.delta).slice(-320);
							liveEntry.updatedAt = Date.now();
						} else if (ev.type === "thinking_delta" && ev.delta) {
							liveEntry.thinkingChars += ev.delta.length;
							liveEntry.thinkingTail = (liveEntry.thinkingTail + ev.delta).slice(-200);
							liveEntry.updatedAt = Date.now();
						}
					}
					msg = await evStream.result();
				} else {
					msg = await api.models.completeSimple(resolved, modelContext, streamOpts);
				}
			} finally {
				liveSys2Streams.delete(liveKey);
				sem.release();
			}

			const costUsd = msg.usage?.cost?.total ?? 0;
			budget.usd += costUsd;
			budget.touchedAt = api.now();

			const replyText = extractReplyText(msg);
			const thinkingText = (msg.content ?? [])
				.filter((b: any) => b?.type === "thinking" && typeof b?.thinking === "string")
				.map((b: any) => b.thinking)
				.join("\n")
				.trim();
			const modelLabel = `${resolved.provider}/${resolved.id}`;
			const usageSummary = msg.usage
				? {
						input: msg.usage.input,
						output: msg.usage.output,
						cacheRead: msg.usage.cacheRead,
						cacheWrite: msg.usage.cacheWrite,
						totalTokens: msg.usage.totalTokens,
						costUsd,
					}
				: undefined;

			let parsed: JsonValue | undefined;
			let parseError: string | undefined;
			if (args.json && msg.stopReason !== "error" && msg.stopReason !== "aborted") {
				const p = parseJsonReply(replyText);
				if (p.ok) parsed = p.value;
				else parseError = `JSON parse failed: ${p.error}`;
			}

			const isError = msg.stopReason === "error" || msg.stopReason === "aborted" || parseError !== undefined;
			const errorMessage = parseError ?? msg.errorMessage;
			const structuredOutput = {
				text: replyText,
				...(thinkingText ? { thinking: thinkingText.slice(0, 2400) } : {}),
				...(parsed !== undefined ? { parsed } : {}),
				model: modelLabel,
				stopReason: msg.stopReason,
				maxTokens,
				...(errorMessage !== undefined ? { errorMessage } : {}),
				...(usageSummary !== undefined ? { usage: usageSummary } : {}),
			};

			return {
				output: [
					{
						type: "text",
						text: isError ? `llm_query ${modelLabel} ${msg.stopReason}: ${errorMessage ?? ""}`.trim() : `llm_query ${modelLabel} (${usageSummary?.totalTokens ?? 0} tok)`,
					},
				],
				structuredOutput,
				...(isError ? { isError: true } : {}),
				...(msg.usage !== undefined ? { usage: msg.usage } : {}),
			};
		},
	});

	const global: CodemodeGlobal = {
		name: "models.complete",
		spread: true,
		execute: async (rawArgs: unknown, api: ToolExecutionApi, context: ChordContext): Promise<JsonValue | undefined> => {
			const normalized = normalizeModelsCompleteArgs(rawArgs);
			const nested = await api.executeTool(LLM_QUERY_TOOL, normalized, context);
			if (nested.structuredOutput !== undefined && (!nested.isError || nested.structured === true)) {
				return nested.structuredOutput;
			}
			const diag = nested.diagnostics
				.filter((d) => d.severity === "error")
				.map((d) => d.message)
				.join("\n");
			throw new Error(diag || "models.complete() failed");
		},
	};

	const extension = (): Extension =>
		defineExtension({
			name: "dual-rlm",
			tools: [tool],
			wraps: [
				wrapTool({ name: CODEMODE_TOOL_NAME } as any, (cmTool: any) => ({
					...cmTool,
					description: `${cmTool.description}\n- \`models.complete(model, promptOrContext, options?)\` / \`tools.llm_query({ prompt, system?, model?, reasoning?, maxTokens?, temperature?, json?, images? })\`: fresh-context System Two chat call (metered, budgeted; up to ${concurrency()} concurrent).`,
				})),
			],
		});

	return { tool, global, extension, LOCAL_PROVIDER_ID };
};
