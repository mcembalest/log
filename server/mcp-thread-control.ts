// Owner-only controls over Pi's existing LiveDoc, InboxDoc and submission ledger.
import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
	defineDoc, defineDocFamily, InboxDoc, LiveDoc,
	type ConversationId, type Harness, type InboxState, type LiveState, type TaskId,
} from "@earendil-works/pi-durable";
import { z } from "zod";
import { threadRef } from "./mcp-thread-state.ts";
import { scopedRequestId } from "./nonce.ts";
import { findQueuedItem, heldEntry } from "./steer.ts";

const id = z.int().positive();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const threadStateInput = z.strictObject({
	thread: threadRef, offset: z.int().nonnegative().default(0), revision: revision.optional(),
});
export const threadControlInput = z.strictObject({
	thread: threadRef, revision, nonce: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
	command: z.discriminatedUnion("action", [
		z.strictObject({ action: z.literal("stop"), taskId: id }),
		z.strictObject({ action: z.literal("retry"), taskId: id }),
		z.strictObject({ action: z.literal("cancel"), submissionId: id }),
		z.strictObject({ action: z.literal("mode"), submissionId: id, mode: z.enum(["steer", "followUp"]) }),
	]),
});
type StateInput = Omit<z.output<typeof threadStateInput>, "thread"> & { thread: number };
type Command = Omit<z.output<typeof threadControlInput>, "thread"> & { thread: number };
type Host = { harness: Harness; ctx: Context; onThreadStopped?: (thread: number) => void };
type Receipt = {
	by: string; at: number; thread: number; action: Command["command"]["action"];
	target: number; revision: string; mode?: "steer" | "followUp"; submissionId?: number;
	status: "cancelled" | "changed" | "unchanged" | "admitted" | "stop_requested" | "stop_marked" | "already_ended";
};

const ControlReceipt = defineDocFamily<{ fingerprint: string; receipt?: Receipt }, null>({
	kind: "log.threadControlReceipt", version: 1, scope: "conversation", family: true,
	history: "latest", fork: "initial", initial: () => ({ fingerprint: "" }), checkpointWhen: () => true,
});
// Include a monotonic edit count so switching A -> B -> A still invalidates the original read.
const Edits = defineDoc<{ count: number }>({
	kind: "log.threadControlEdits", version: 1, scope: "conversation", history: "latest",
	fork: "initial", initial: () => ({ count: 0 }), checkpointWhen: () => true,
});
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const isHeld = (data: unknown) => !!data && typeof data === "object" && "held" in data && data.held === true;
function stale(): never { throw Error("conflict: stale target; read thread_state again"); }

// No message, partial generation, provider error, tool output, or credential enters a state or receipt.
function view(thread: number, live: Readonly<LiveState>, inbox: Readonly<InboxState>, head: number | undefined, edits: number) {
	const run = live.run;
	const failure = !run && live.runFailure;
	const active = run ? {
		taskId: run.taskId, turns: run.turns, firstEntryId: run.first ?? null,
		inputCount: run.inputs.length, submissionIds: run.inputs.slice(0, 50),
		phase: run.afterRun ? "afterRun" : run.yield ? "yield" : live.tools?.length ? "tools" :
			live.generation?.retry ? "backoff" : "generation",
	} : null;
	const failed = failure ? { taskId: failure.taskId, reason: failure.reason, firstEntryId: failure.first ?? null } : null;
	const queue = inbox.items.map(item => ({
		submissionId: item.id, mode: item.mode, editable: item.mode !== "write",
		held: item.mode === "followUp" && isHeld(item.entry?.data),
		source: item.mode === "write" ? "write" : item.entry?.kind === "log.event" ? "event" :
			item.entry?.kind === "log.third" ? "third_party" : item.entry?.kind === "log.user" ? "user" : "input",
	}));
	const latestEntryId = head ?? null;
	const retryable = !!failed && !queue.length && failed.reason !== "reset" && failed.reason !== "nothing_to_answer";
	return { thread, active, failed, retryable, latestEntryId, queue,
		revision: digest({ thread, active, failed, latestEntryId, queue, edits }) };
}

export async function threadState({ harness, ctx }: Host, input: StateInput, authorize: () => void) {
	authorize();
	const cid = input.thread as ConversationId;
	const conv = await harness.conversation(cid, ctx);
	if (!conv) throw Error("Unavailable");
	// snapshot() on an untouched thread never creates documents. Validate the structural view twice
	// rather than materializing missing docs with tx.doc on a read. Commands recheck on Pi's mutation line.
	const snapshot = async () => {
		const [live, inbox, edits, head] = await Promise.all([
			harness.snapshot(LiveDoc, cid, ctx), harness.snapshot(InboxDoc, cid, ctx),
			harness.snapshot(Edits, cid, ctx), conv.commit(tx => tx.latestEntryId(cid), ctx),
		]);
		return view(cid, live ?? {}, inbox ?? { items: [] }, head, edits?.count ?? 0);
	};
	let first = await snapshot();
	let next = await snapshot();
	for (let retry = 0; first.revision !== next.revision && retry < 2; retry++) {
		first = next;
		next = await snapshot();
	}
	authorize();
	const { queue, ...state } = next;
	const { offset } = input;
	if (state.revision !== first.revision || ((input.revision || offset) && input.revision !== state.revision)) stale();
	return { ...state, queue: queue.slice(offset, offset + 50), queueCount: queue.length,
		nextOffset: offset + 50 < queue.length ? offset + 50 : null };
}

export async function threadControl(host: Host, input: Command, app: string, authorize: () => void) {
	authorize();
	const { harness, ctx } = host;
	const { thread, command, nonce } = input;
	const cid = thread as ConversationId;
	const conv = await harness.conversation(cid, ctx);
	if (!conv) throw Error("Unavailable");
	const key = scopedRequestId("thread-control", app, nonce);
	const fingerprint = digest([app, thread, input.revision, command]);
	const { receipt, duplicate } = await conv.commit(async tx => {
		const record = await tx.doc(ControlReceipt, cid, key, null);
		authorize();
		if (record.receipt) {
			if (record.fingerprint !== fingerprint) throw Error("conflict: nonce already used");
			return { receipt: { ...record.receipt }, duplicate: true };
		}
		const live = await tx.doc(LiveDoc, cid);
		const inbox = await tx.doc(InboxDoc, cid);
		const edits = await tx.doc(Edits, cid);
		const current = view(cid, live, inbox, await tx.latestEntryId(cid), edits.count);
		if (current.revision !== input.revision) stale();
		const result: Receipt = {
			by: "mcp:" + app, at: Date.now(), thread, action: command.action, revision: input.revision,
			target: "taskId" in command ? command.taskId : command.submissionId, status: "unchanged",
		};
		authorize();
		if (command.action === "stop") {
			if (current.active?.taskId !== command.taskId) stale();
			result.status = "stop_requested";
		} else if (command.action === "retry") {
			// A Pi continue would also place retained inputs. Never silently dispatch the queue.
			if (!current.retryable || current.failed?.taskId !== command.taskId) stale();
			result.submissionId = await conv.admit(tx, { type: "continue", requestId: key });
			result.status = "admitted";
		} else {
			const item = findQueuedItem(inbox, command.submissionId);
			if (!item || item.id !== command.submissionId) stale();
			const row = await tx.submission(item.id);
			if (row?.conversationId !== cid || row.type !== "input" || row.status !== "queued") stale();
			authorize();
			if (command.action === "cancel") {
				// Pi's abortSubmission settlement and inbox removal, on the same commit as the CAS and receipt.
				const position = inbox.items.findIndex(q => q.id === row.id);
				if (position < 0) stale();
				tx.settleSubmission(row.id, { status: "unanswered", reason: "aborted" });
				inbox.items.splice(position, 1);
				result.status = "cancelled";
			} else {
				// The placement mode lives only in InboxDoc. Keep the original submission, nonce and media.
				result.mode = command.mode;
				// Choosing followUp explicitly holds even routine mail already in that mode.
				const hold = command.mode === "followUp" && item.entry && !isHeld(item.entry.data);
				if (item.mode !== command.mode || hold) {
					if (hold) item.entry = heldEntry(item.entry, command.mode);
					item.mode = command.mode;
					result.status = "changed";
				}
			}
		}
		if (result.status !== "unchanged") edits.count++;
		record.fingerprint = fingerprint;
		record.receipt = result;
		return { receipt: result, duplicate: false };
	}, ctx);

	// abortTask joins a running invocation and cannot be nested in a Pi transaction. Record intent
	// first, then mark only that immutable task ID. A replay can finish an interrupted stop.
	if (receipt.status === "stop_requested") {
		authorize();
		const marked = await harness.abortTask(receipt.target as TaskId, ctx);
		const settled = await conv.commit(async tx => {
			const record = await tx.doc(ControlReceipt, cid, key, null);
			if (!record.receipt || record.fingerprint !== fingerprint) stale();
			if (record.receipt.status === "stop_requested") {
				const live = await tx.doc(LiveDoc, cid);
				authorize();
				const stopped = !live.run && live.runFailure?.taskId === receipt.target && live.runFailure.reason === "aborted";
				// Mirror the Web adapter cleanup only while a successor cannot own the thread.
				if (stopped || (marked === "marked" && live.run?.taskId === receipt.target)) host.onThreadStopped?.(thread);
				record.receipt.status = marked === "marked" || stopped ? "stop_marked" : "already_ended";
			}
			return { ...record.receipt };
		}, ctx);
		return { ...settled, nonce, duplicate };
	}
	return { ...receipt, nonce, duplicate };
}
