// Reactive JSON state built on @earendil-works/chord/watch (Watch<T>) + @earendil-works/chord/delta (diffRevisions).
// Replaces hand-rolled polling and race-prone SSE fan-out: each subscriber gets a serialized Chord WatchHandle whose
// intermediate updates fold automatically via minimal delta ops while slow clients drain.
import type { IncomingMessage, ServerResponse } from "node:http";
import { BACKGROUND_CONTEXT, withCancel, type Context } from "@earendil-works/chord/context";
import { diffRevisions, type JsonValue, type Op } from "@earendil-works/chord/delta";
import { Watch, type WatchHandle, type Watchable } from "@earendil-works/chord/watch";

export type ReactiveState<T extends JsonValue> = Watchable<T> & {
	readonly value: T;
	readonly subscribers: number;
	set(next: T, context?: Context): readonly Op[];
	update(fn: (current: T) => T, context?: Context): readonly Op[];
	fail(error: unknown, context?: Context): void;
	close(): void;
	attachSse(req: IncomingMessage, res: ServerResponse, options?: { event?: string; delta?: boolean }): () => void;
};

export const createReactiveState = <T extends JsonValue>(initial: T): ReactiveState<T> => {
	let current: T = initial;
	let closed = false;
	const watches = new Set<Watch<T>>();

	const set = (next: T, context: Context = BACKGROUND_CONTEXT): readonly Op[] => {
		if (closed) return [];
		const ops = diffRevisions(current, next);
		if (ops.length === 0) return [];
		current = next;
		for (const w of watches) {
			w.advance({ kind: "value", value: current, ops, retired: false }, context);
		}
		return ops;
	};

	const update = (fn: (cur: T) => T, context: Context = BACKGROUND_CONTEXT): readonly Op[] => set(fn(current), context);

	const fail = (error: unknown, context: Context = BACKGROUND_CONTEXT): void => {
		if (closed) return;
		for (const w of watches) w.fail(error, context);
	};

	const watch = async (context: Context = BACKGROUND_CONTEXT): Promise<WatchHandle<T>> => {
		if (closed) throw new Error("reactive state is closed");
		const w = new Watch<T>(
			current,
			() => {
				watches.delete(w);
			},
			(err) => {
				console.error("reactive watch listener error:", err instanceof Error ? err.message : String(err));
			},
		);
		if (context.abortSignal?.aborted) {
			w.abort();
			return w;
		}
		watches.add(w);
		if (context.abortSignal) w.observeAbort(context.abortSignal);
		return w;
	};

	const close = (): void => {
		if (closed) return;
		closed = true;
		for (const w of [...watches]) w.end({ kind: "ended" });
		watches.clear();
	};

	const attachSse = (
		req: IncomingMessage,
		res: ServerResponse,
		options: { event?: string; delta?: boolean } = {},
	): (() => void) => {
		const { event, delta = false } = options;
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		const writeFrame = (payload: unknown) => {
			if (res.writableEnded || res.destroyed) return;
			const head = event ? `event: ${event}\n` : "";
			res.write(`${head}data: ${JSON.stringify(payload)}\n\n`);
		};
		writeFrame(delta ? { kind: "snapshot", value: current } : current);

		const { context: ctx, cancel } = withCancel(BACKGROUND_CONTEXT);
		let handle: WatchHandle<T> | undefined;
		void watch(ctx).then((w) => {
			handle = w;
			w.start(async (call) => {
				if (call.kind === "failed") {
					writeFrame({ kind: "failed", error: call.error instanceof Error ? call.error.message : String(call.error) });
					return;
				}
				writeFrame(delta ? { kind: "delta", ops: call.ops, value: call.value } : call.value);
			});
		});

		const detach = () => {
			cancel();
			void handle?.stop();
		};
		req.on("close", detach);
		return detach;
	};

	return {
		get value() {
			return current;
		},
		get subscribers() {
			return watches.size;
		},
		set,
		update,
		fail,
		watch,
		close,
		attachSse,
	};
};
