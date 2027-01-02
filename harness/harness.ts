// Log's harness seam: what runs a thread's model turns, declared once, so the rest of
// log (log.ts, telemetry.ts, compaction.ts, the view) asks capabilities instead of comparing provider strings.
//
// A HarnessAdapter grafts one way of running turns onto pi-durable:
//   { id, providerId, provider (a pi-ai provider for Models), models?, capabilities, billing(info), describe(model),
//     midTurn(thread), stop?(thread), mcp?(req), drainOwnTools?(thread), beforeProviderRequest?(req, runtime), close?() }
// HarnessCapabilities:
//   {
//     loop: "pi-durable" | "external",   // who runs the tool loop: pi-durable's tasks, or the harness itself
//     ownsSession: boolean,               // the harness keeps its own session per thread (needs the thread id)
//     caching: "explicit" | "implicit" | "none", // explicit: Log's cache_control prefixes are read back
//     measuresModelCalls: boolean,        // each pi.ai.request span is one real model call
//     nativeTools: boolean,               // the harness runs tools of its own (recorded as log.harness.tool spans)
//   }
// Two kinds today: piAiAdapter (a direct-API pi-ai provider: Anthropic) and acp.ts's createAcpAdapter (an ACP agent
// CLI: agy.ts's Neon). The registry routes by provider id and gives pi-durable one extension for all of them.
import { AssistantEntry, defineExtension, GenerationTask, hook, LiveDoc, ToolResultEntry } from "@earendil-works/pi-durable";

export interface HarnessCapabilities {
	loop: "pi-durable" | "external";
	ownsSession: boolean;
	caching: "explicit" | "implicit" | "none";
	measuresModelCalls: boolean;
	nativeTools: boolean;
}

export interface HarnessAdapter {
	id: string;
	providerId?: string;
	provider?: any;
	modelId?: string;
	api?: string;
	models?: any[];
	capabilities: HarnessCapabilities;
	billing?: (info?: any) => any;
	describe?: (model?: any) => string;
	midTurn?: (cid: any) => boolean;
	stop?: (cid: any) => void;
	mcp?: (req: any) => Promise<any> | any;
	drainOwnTools?: (cid: any) => any[];
	beforeProviderRequest?: (req: any, runtime: any) => Promise<any> | any;
	close?: () => void;
}

export const DEFAULT_PI_AI_CAPABILITIES: Readonly<HarnessCapabilities> = Object.freeze({ loop: "pi-durable", ownsSession: false, caching: "explicit", measuresModelCalls: true, nativeTools: false });

export const ZERO = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

const genericDescribe = (model?: { provider?: string; modelId?: string }) => `Model: ${model?.provider}/${model?.modelId}.`;

// A direct-API pi-ai provider (anthropicProvider(), a faux one in tests): pi-durable runs its loop and its tools.
export const piAiAdapter = ({
	id = "pi-ai",
	provider,
	models = [],
	capabilities = DEFAULT_PI_AI_CAPABILITIES,
	billing,
	describe,
}: {
	id?: string;
	provider?: any;
	models?: any[];
	capabilities?: Readonly<HarnessCapabilities>;
	billing?: (info?: any) => any;
	describe?: (model?: any) => string;
} = {}): HarnessAdapter => ({
	id,
	providerId: provider?.id,
	provider,
	models,
	capabilities,
	billing: billing ?? (() => ({ kind: "metered" })),
	describe: describe ?? ((model?: any) => `Model: ${model?.provider}/${model?.modelId}, signed in through pi's ~/.pi/agent/auth.json.`),
	midTurn: () => false,
});

// The paired entries a harness's own tool call becomes in log.sqlite: a pi.assistant with the tool call (no usage: the
// model call that asked for it is counted on the answer) and its pi.tool-result. `t`: { id, name, args, output, isError,
// startedAt, endedAt, durationMs }; `message`: the answer they belong to (its api, provider and model are reused).
export const commitOwnTools = (runtime: any, context: any, message: any, own: any[]) =>
	runtime.commit(async (tx: any) => {
		for (const t of own) {
			const call = {
				role: "assistant",
				content: [{ type: "toolCall", id: t.id, name: t.name, arguments: t.args }],
				api: message.api,
				provider: message.provider,
				model: message.model,
				usage: ZERO(),
				stopReason: "toolUse",
				timestamp: t.startedAt,
			};
			// A cut turn's calls drained by a later answer on another model keep the model that made them.
			if (t.provider) Object.assign(call, { api: t.api ?? call.api, provider: t.provider, model: t.model ?? call.model });
			const result = {
				role: "toolResult",
				toolCallId: t.id,
				toolName: t.name,
				content: [{ type: "text", text: t.output }],
				isError: t.isError,
				durationMs: t.durationMs,
				timestamp: t.endedAt,
			};
			await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [call] });
			await tx.appendEntry(ToolResultEntry, runtime.conversationId, { model: [result] });
		}
		return undefined;
	}, context);

// GenerationTask hooks over whatever adapters `adaptersFor(providerId)` returns:
// - beforeProviderRequest: an adapter that owns its session learns the thread (payload.thread), since pi-ai passes a
//   provider only the conversation's session UUID, and which run asks (payload.run: pi.live's run.first, the run's
//   first entry, fixed while its generation is handed from one tool round to the next), so a turn left live by a
//   stopped run is never continued by the next one; an adapter's own beforeProviderRequest replaces that.
// - afterResponse: the adapter's own tool calls of this thread that finished (acp.ts spools each as it ends, so those of
//   a response cut by a restart are drained by the reopened run's answer) become durable entries. adaptersFor(null)
//   names every adapter that spools, drained on any answer: a Stopped Neon turn records no answer of its own, and if
//   The user then switches the thread to Opus, only an Opus answer comes next (seen 12-20: 38 Neon steps stranded).
export const harnessHooks = (adaptersFor: (providerId: string | null | undefined) => HarnessAdapter[]) =>
	hook(GenerationTask, {
		beforeProviderRequest: async (req, runtime, context) => {
			const { model, payload } = req;
			for (const a of adaptersFor(model?.provider)) {
				if (a.beforeProviderRequest) return a.beforeProviderRequest(req, runtime);
				if (a.capabilities?.ownsSession && payload && typeof payload === "object") {
					const run = (await runtime.snapshot?.(LiveDoc, runtime.conversationId, context)?.catch(() => undefined))?.run?.first;
					return { payload: { ...payload, thread: runtime.conversationId, ...(run === undefined ? {} : { run }) } };
				}
			}
			return undefined;
		},
		afterResponse: async (message, runtime, context) => {
			const mine = adaptersFor(message?.provider);
			const others = adaptersFor(null).filter((a) => !mine.includes(a));
			const own = [
				...mine.flatMap((a) => a.drainOwnTools?.(runtime.conversationId) ?? []),
				...others.flatMap((a) => (a.drainOwnTools?.(runtime.conversationId) ?? []).map((t: any) => ({ provider: a.providerId, model: a.modelId, api: a.api, ...t }))),
			];
			if (own.length) await commitOwnTools(runtime, context, message, own);
		},
		// pi-durable 1.11 observe-only run-end hook: logs unanswered failures (restart_limit, faulted, orphaned, model_error)
		// and cut after-answer phases without extra polling or watch overhead.
		onRunEnd: (end, api) => {
			if (end.kind === "unanswered" && end.reason !== "aborted" && end.reason !== "reset") {
				console.log(`log: run ${api.conversationId} (task ${end.taskId}) ended unanswered (${end.reason})${end.detail ? `: ${String(end.detail).slice(0, 200)}` : ""}`);
			} else if (end.kind === "answered" && end.cut) {
				console.log(`log: run ${api.conversationId} (task ${end.taskId}) answered, afterRun cut (${end.cut})`);
			}
		},
	});

export const createHarnessRegistry = () => {
	const byId = new Map<string, HarnessAdapter>();
	const byProvider = new Map<string, HarnessAdapter>();
	const fallbackCaps = { id: "pi-ai", ...DEFAULT_PI_AI_CAPABILITIES };
	const registry = {
		register(adapter: HarnessAdapter) {
			if (!adapter?.id) throw new Error("a harness adapter needs an id");
			byId.set(adapter.id, adapter);
			const pid = adapter.providerId ?? adapter.provider?.id;
			if (pid) byProvider.set(pid, adapter);
			return adapter;
		},
		all: () => [...byId.values()],
		forId: (id: string) => byId.get(id),
		forProvider: (providerId: string) => byProvider.get(providerId),
		installModels(models: any) {
			for (const a of byId.values()) if (a.provider) models.setProvider(a.provider);
			return models;
		},
		// Historical providers in telemetry.sqlite (no adapter now) read as direct-API pi-ai calls, as does a span that
		// recorded no provider (undefined is never a key: register skips an adapter without one).
		capabilitiesOf: (providerId: string | undefined) => {
			const a = providerId === undefined ? undefined : byProvider.get(providerId);
			return a ? { id: a.id, ...DEFAULT_PI_AI_CAPABILITIES, ...a.capabilities } : fallbackCaps;
		},
		billingOf: (info: { provider?: string; [k: string]: any } = {}) => (info.provider ? byProvider.get(info.provider)?.billing?.(info) : undefined) ?? { kind: "metered" },
		describe: (model?: { provider?: string; modelId?: string }) => {
			const a = model?.provider ? byProvider.get(model.provider) : undefined;
			return a?.describe ? a.describe(model) : genericDescribe(model);
		},
		midTurn: (cid: any) => [...byId.values()].some((a) => a.capabilities?.ownsSession && a.midTurn?.(cid)),
		// Stop pressed in a conversation (after its run was aborted): a harness turn waiting on one of Log's tools is not
		// told by pi (the run never calls the provider again), so each adapter ends and cancels it here.
		stop: (cid: any) => {
			for (const a of byId.values()) a.stop?.(cid);
		},
		// POST /api/mcp from a harness's MCP shim: { harness?, thread, turn?, method, params }.
		mcp: async (req: { harness?: string; thread?: any; turn?: string; method?: string; params?: any } = {}) => {
			const all = [...byId.values()];
			const named = req.harness ? (byId.get(req.harness) ?? byProvider.get(req.harness)) : undefined;
			const a = (named?.mcp && named) ?? all.find((x) => x.mcp && x.midTurn?.(req.thread)) ?? all.find((x) => x.mcp);
			if (!a) return { error: "no harness serves MCP" };
			return a.mcp!(req);
		},
		extension: () =>
			defineExtension({
				name: "log-harnesses",
				hooks: [
					harnessHooks((providerId) => {
						if (providerId === null) return [...byProvider.values()].filter((a) => a.drainOwnTools);
						const a = providerId ? byProvider.get(providerId) : undefined;
						return a ? [a] : [];
					}),
				],
			}),
		close() {
			for (const a of byId.values()) a.close?.();
		},
	};
	return registry;
};
