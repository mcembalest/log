// Steering at once. Pi Durable places a steer only after the current tool round, and aborting the run's generation
// task ends the run, so log interrupts just the step in progress instead:
// - a running tool call is aborted as its own task; the model sees an aborted result and the round ends at once;
// - a streaming answer is cut: the stream ends early and is handed back as a finished answer of what had streamed
//   (text only), so the run's final boundary places the steer and the next run starts with it.

// Wrap models.streamSimple so the current generation can be cut. Pi's completeSimple (compaction summaries) also goes
// through streamSimple, so it is pointed at the unwrapped one: a steer must never cut a summary. Returns cut().
export const cuttable = (models: any): (() => boolean) => {
	const streams = new Set<AbortController>();
	const streamSimple = models.streamSimple.bind(models);
	models.completeSimple = (model: any, context: any, options?: any) => streamSimple(model, context, options).result(); // summaries are never cut (a cut would truncate one)
	models.streamSimple = (model: any, context: any, options?: any) => {
		const cut = new AbortController();
		const signal = options?.signal ? AbortSignal.any([options.signal, cut.signal]) : cut.signal;
		const events = streamSimple(model, context, { ...options, signal });
		streams.add(cut);
		return {
			[Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
			result: async () => {
				try {
					const message = await events.result();
					// Only a cut (not a Stop or a close, which abort the task's own signal) becomes an answer.
					if (!cut.signal.aborted || options?.signal?.aborted || message.stopReason !== "aborted") return message;
					const { errorMessage: _errorMessage, ...rest } = message;
					return { ...rest, stopReason: "stop", content: message.content.filter((c: any) => c.type === "text") };
				} finally {
					streams.delete(cut);
				}
			},
		};
	};
	return () => {
		for (const cut of streams) cut.abort();
		return streams.size > 0;
	};
};

// Interrupt the current step of the run in `live` (the pi.live doc): abort its running tool calls, or cut its
// generation. Returns what it interrupted.
export const interrupt = async (harness: any, live: any, cut: () => boolean, ctx: any): Promise<"tools" | "generation" | undefined> => {
	const tools = (live?.tools ?? []).filter((slot: any) => slot.taskId !== undefined && slot.status !== "done");
	if (tools.length > 0) {
		await Promise.all(tools.map((slot: any) => harness.abortTask(slot.taskId, ctx)));
		return "tools";
	}
	if (live?.run !== undefined && cut()) return "generation";
	return undefined;
};

export type SteerQueuedResult = "interrupted" | "placed_meanwhile" | "not_found" | "conflict";

// Act on a user's Steer click for an inbox item:
// - if queued as "followUp": withdraw it, resubmit as "steer", and interrupt the current step;
// - if already queued as "steer" (the default for userInput since 8c0bdaa): leave the queued
//   submission untouched and interrupt the current step so Pi Durable places it immediately.
export const steerQueued = async (opts: {
	item: { id: number | string; mode?: string; content?: unknown; entry?: unknown } | undefined;
	harness: any;
	conversationId: number;
	ctx: any;
	resubmit: (item: any) => Promise<"conflict" | unknown>;
	getLive: () => Promise<any> | any;
	cut: () => boolean;
}): Promise<SteerQueuedResult> => {
	const { item, harness, conversationId, ctx, resubmit, getLive, cut } = opts;
	if (!item || (item.mode !== "followUp" && item.mode !== "steer")) return "not_found";
	if (item.mode === "followUp") {
		if ((await harness.abortSubmission(item.id, ctx, conversationId)) !== "aborted") return "placed_meanwhile";
		if ((await resubmit(item)) === "conflict") return "conflict";
	}
	await interrupt(harness, await getLive(), cut, ctx);
	return "interrupted";
};
