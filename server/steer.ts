// Steering & queue control. Pi Durable places a steer only after the current tool round, and aborting the run's
// generation task ends the run, so log interrupts just the step in progress instead:
// - a running tool call is aborted as its own task; the model sees an aborted result and the round ends at once;
// - a streaming answer is cut: the stream ends early and is handed back as a finished answer of what had streamed
//   (text only), so the run's final boundary places the steer and the next run starts with it.
import { DatabaseSync } from "node:sqlite";
import { InboxDoc, LiveDoc, ProviderDoc } from "@earendil-works/pi-durable";
import type { BusyMode } from "./inputs.ts";

export type CutBySession = (sessionId: string | undefined) => boolean;
export type CutConversation = (conversationId: number) => Promise<boolean>;

// Wrap models.streamSimple so a single conversation's current generation can be cut without touching other threads or
// non-conversation model calls (such as tools.llm_query, which pass no sessionId). Pi's completeSimple (compaction
// summaries) is pointed at the unwrapped streamSimple so a steer never cuts a summary.
// Returns cut(sessionId), which fails closed (aborts nothing) when sessionId is missing.
export const cuttable = (models: any): CutBySession => {
	const streams = new Map<string, Set<AbortController>>();
	const streamSimple = models.streamSimple.bind(models);
	models.completeSimple = (model: any, context: any, options?: any) => streamSimple(model, context, options).result();
	models.streamSimple = (model: any, context: any, options?: any) => {
		const sid = typeof options?.sessionId === "string" && options.sessionId ? options.sessionId : undefined;
		if (!sid) return streamSimple(model, context, options);
		const cut = new AbortController();
		const signal = options?.signal ? AbortSignal.any([options.signal, cut.signal]) : cut.signal;
		const events = streamSimple(model, context, { ...options, signal });
		let set = streams.get(sid);
		if (!set) {
			set = new Set();
			streams.set(sid, set);
		}
		set.add(cut);
		const cleanup = () => {
			set!.delete(cut);
			if (set!.size === 0) streams.delete(sid);
		};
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
					cleanup();
				}
			},
		};
	};
	return (sessionId: string | undefined): boolean => {
		if (!sessionId) return false;
		const set = streams.get(sessionId);
		if (!set || set.size === 0) return false;
		for (const cut of [...set]) cut.abort();
		return true;
	};
};

// Resolve conversationId -> pi.provider sessionId (cached once observed; forks get a new conversationId) and cut only
// that conversation's active stream(s). Fails closed when the conversation has no persisted provider session yet.
export const conversationCutter = (
	harness: any,
	cutSession: CutBySession,
	ctx: any,
): CutConversation => {
	const sessions = new Map<number, string>();
	return async (conversationId: number): Promise<boolean> => {
		let sid = sessions.get(conversationId);
		if (!sid) {
			sid = (await harness.snapshot(ProviderDoc, conversationId, ctx).catch(() => undefined))?.sessionId;
			if (sid) sessions.set(conversationId, sid);
		}
		return cutSession(sid);
	};
};

// Interrupt the current step of the run in `live` (the pi.live doc): abort its running tool calls, or cut its
// generation. Returns what it interrupted.
export const interrupt = async (
	harness: any,
	live: any,
	cut: () => boolean | Promise<boolean>,
	ctx: any,
): Promise<"tools" | "generation" | undefined> => {
	const tools = (live?.tools ?? []).filter((slot: any) => slot.taskId !== undefined && slot.status !== "done");
	if (tools.length > 0) {
		await Promise.all(tools.map((slot: any) => harness.abortTask(slot.taskId, ctx)));
		return "tools";
	}
	if (live?.run !== undefined && (await cut())) return "generation";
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
	cut: () => boolean | Promise<boolean>;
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

// Lightweight structural signature for diffing a conversation's queue on watch ticks without serializing full bodies.
export const queueSignature = (
	items: ReadonlyArray<{ id: number | string; mode?: string; text?: string; replyTo?: unknown; images?: unknown[] }>,
): string =>
	items
		.map(
			(q) =>
				`${q.id}:${q.mode ?? ""}:${typeof q.text === "string" ? q.text.length : 0}:${Array.isArray(q.images) ? q.images.length : 0}:${q.replyTo ? 1 : 0}`,
		)
		.join("|");

export const findQueuedItem = (inbox: { items?: any[] } | undefined, itemId: number | string): any | undefined =>
	(inbox?.items ?? []).find(
		(i: any) => (i.mode === "steer" || i.mode === "followUp") && (i.id === itemId || String(i.id) === String(itemId)),
	);

const rawText = (item: any): string =>
	typeof item?.content === "string"
		? item.content
		: (item?.content ?? []).flatMap((c: any) => (c?.type === "text" ? [String(c.text ?? "")] : [])).join("");

export type RecalledQueuedItem = {
	id: number | string;
	mode: BusyMode;
	text: string;
	replyTo?: any;
	images?: string[];
	event?: boolean;
	by?: string;
};

export const recallQueuedItem = (item: any): RecalledQueuedItem => {
	const kind = item?.entry?.kind;
	const data = kind === "log.user" || kind === "log.event" || kind === "log.third" ? item.entry.data : undefined;
	return {
		id: item.id,
		mode: item.mode === "followUp" ? "followUp" : "steer",
		text: data && typeof data.text === "string" ? data.text : rawText(item),
		...(data?.replyTo && { replyTo: data.replyTo }),
		...(Array.isArray(data?.images) && data.images.length ? { images: data.images } : {}),
		...(kind === "log.event" && { event: true }),
		...(kind === "log.third" && data?.by && { by: data.by }),
	};
};

export type CancelQueuedResult =
	| { status: "cancelled"; item: RecalledQueuedItem }
	| { status: "not_found" }
	| { status: "already_placed" };

// Withdraw a queued item directly from InboxDoc without hydrating a full transcript watch.
export const cancelQueued = async (opts: {
	itemId: number | string;
	harness: any;
	conversationId: number;
	ctx: any;
}): Promise<CancelQueuedResult> => {
	const { itemId, harness, conversationId, ctx } = opts;
	const inbox = await harness.snapshot(InboxDoc, conversationId, ctx).catch(() => undefined);
	const item = findQueuedItem(inbox, itemId);
	if (!item) return { status: "not_found" };
	if ((await harness.abortSubmission(item.id, ctx, conversationId)) !== "aborted") return { status: "already_placed" };
	return { status: "cancelled", item: recallQueuedItem(item) };
};

export type SwitchQueuedModeResult =
	| { status: "switched"; id: number | string; mode: BusyMode }
	| { status: "unchanged"; id: number | string; mode: BusyMode }
	| { status: "not_found" }
	| { status: "already_placed" }
	| { status: "conflict" };

// Switch a queued item between "steer" and "followUp" without interrupting the running generation or tool round.
export const switchQueuedMode = async (opts: {
	itemId: number | string;
	mode: BusyMode;
	harness: any;
	conversationId: number;
	ctx: any;
	resubmit: (item: any, mode: BusyMode) => Promise<"conflict" | unknown>;
}): Promise<SwitchQueuedModeResult> => {
	const { itemId, mode, harness, conversationId, ctx, resubmit } = opts;
	const inbox = await harness.snapshot(InboxDoc, conversationId, ctx).catch(() => undefined);
	const item = findQueuedItem(inbox, itemId);
	if (!item) return { status: "not_found" };
	if (item.mode === mode) return { status: "unchanged", id: item.id, mode };
	if ((await harness.abortSubmission(item.id, ctx, conversationId)) !== "aborted") return { status: "already_placed" };
	if ((await resubmit(item, mode)) === "conflict") return { status: "conflict" };
	return { status: "switched", id: item.id, mode };
};

// A routine message to a busy thread (thread mail, an MCP app, a note) is queued as "followUp": it waits for the whole
// turn. promoteAged turns each one still queued after `afterMs` into a "steer", so it is placed at the run's next tool
// boundary instead; nothing is interrupted. The change is made in place, in one commit per conversation: the item keeps
// its submission ID, position and receipt, and a crash can neither lose nor duplicate it. Per conversation it only acts
// while a run is in progress (it never starts a turn), walks the queue oldest first and stops at the first item not yet
// due, and leaves alone the user's own words (log.user: a followUp there was his choice) and items he held
// (entry.data.held, set when he switched one to followUp). A steer queued after an item (not one promoted here) keeps it
// waiting until that steer is placed, so routine mail never goes in ahead of it.
// It adds data.promoted = {at, waitedMs} to the entry (queryable in log.sqlite, usage/views.sql `promoted`).
// Its state is the inbox itself: running it again, or after a restart, finds nothing left to do.
// The user's own switch to followUp marks the entry held, so promoteAged leaves it until the turn ends.
export const heldEntry = (entry: any, mode: BusyMode): any =>
	mode === "followUp" && entry && typeof entry === "object" ? { ...entry, data: { ...(entry.data ?? {}), held: true } } : entry;
export type Promoted = { conversationId: number; id: number | string; waitedMs: number };

// The queued items to promote now, oldest first. `seen` gives an item without a time of its own the time first seen.
const dueItems = (items: any[], now: number, afterMs: number, limit: number, seen: Map<number | string, number>) => {
	const due: Array<{ item: any; waitedMs: number }> = [];
	const from = items.findLastIndex((i: any) => i.mode === "steer" && !i.entry?.data?.promoted) + 1;
	for (let n = from; n < items.length && due.length < limit; n++) {
		const item = items[n];
		const data = item.entry?.data;
		if (item.mode !== "followUp" || item.entry?.kind === "log.user" || data?.held === true) continue;
		if (!seen.has(item.id)) seen.set(item.id, now);
		const waitedMs = now - (typeof data?.at === "number" ? data.at : seen.get(item.id)!);
		if (waitedMs < afterMs) break;
		due.push({ item, waitedMs });
	}
	return due;
};

export const promoteAged = async (opts: {
	harness: any;
	ctx: any;
	conversations: Iterable<number>;
	afterMs: number;
	now?: number;
	limit?: number;
	seen?: Map<number | string, number>;
}): Promise<Promoted[]> => {
	const { harness, ctx, afterMs, now = Date.now(), limit = 20, seen = new Map() } = opts;
	const out: Promoted[] = [];
	if (!(afterMs > 0)) return out;
	for (const conversationId of opts.conversations) {
		const room = limit - out.length;
		if (room <= 0) break;
		// Cheap reads first; the commit below checks both again.
		const live = await harness.snapshot(LiveDoc, conversationId, ctx).catch(() => undefined);
		if (live?.run === undefined) continue;
		const queued = await harness.snapshot(InboxDoc, conversationId, ctx).catch(() => undefined);
		if (!dueItems(queued?.items ?? [], now, afterMs, room, seen).length) continue;
		const conv = await harness.conversation(conversationId, ctx);
		const done: Promoted[] = await conv.commit(async (tx: any) => {
			if ((await tx.doc(LiveDoc, conversationId)).run === undefined) return [];
			const inbox = await tx.doc(InboxDoc, conversationId);
			return dueItems(inbox.items, now, afterMs, room, seen).map(({ item, waitedMs }) => {
				item.mode = "steer";
				if (item.entry) item.entry.data = { ...(item.entry.data ?? {}), promoted: { at: now, waitedMs } };
				return { conversationId, id: item.id, waitedMs };
			});
		}, ctx);
		for (const p of done) seen.delete(p.id);
		out.push(...done);
	}
	return out;
};

// Conversations with an input queued, oldest first, read-only from log.sqlite: what promoteAged looks at.
export const queuedConversations = (dbPath: string, limit = 50): number[] => {
	const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
	try {
		return (db.prepare("select conversation_id c, min(id) m from submissions where status = 'queued' group by c order by m limit ?").all(limit) as any[]).map((r) => Number(r.c));
	} finally {
		db.close();
	}
};
