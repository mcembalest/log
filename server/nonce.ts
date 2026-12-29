// Persistent send-once idempotency via pi-durable's native `requestId` (committed atomically with submission).
// Scope + sender identity prevents cross-endpoint / cross-sender collisions, and a conversation-scoped RequestIndex
// document written in the same commit validates payload equality on retries (409 on reuse with a different payload).
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, type Conversation, type ConversationId, type Tx } from "@earendil-works/pi-durable";

const MAX_NONCE = 64;
const MAX_HASHES = 512;

export const RequestIndex = defineDoc<{ hashes: Record<string, string> }>({
	kind: "log.requests",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ hashes: {} }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

// Keep the hot index bounded. Retain only a digest per displaced native request,
// with the same conversation and fork semantics as the index.
const ArchivedHash = defineDocFamily<{ hash: string }, null>({
	kind: "log.requestHash",
	version: 1,
	family: true,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ hash: "" }),
	checkpointWhen: () => true,
});

async function retryStatus(tx: Tx, id: ConversationId, key: string, hot: string | undefined, hash: string) {
	// Pre-upgrade evictions cannot prove equality. Never acknowledge an unknown payload.
	const previous = hot ?? (await tx.doc(ArchivedHash, id, key, null)).hash;
	return previous === hash ? "duplicate" as const : "conflict" as const;
}

const stableJson = (v: unknown): string => {
	if (v === null || typeof v !== "object") return JSON.stringify(v);
	if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
	const keys = Object.keys(v as Record<string, unknown>).sort();
	return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
};

const sha = (s: string, len = 24): string => createHash("sha256").update(s).digest("hex").slice(0, len);

export const validNonce = (nonce: unknown): string | undefined => {
	if (typeof nonce !== "string" || !nonce || nonce.length > MAX_NONCE) return undefined;
	if (!nonce.isWellFormed() || nonce.includes("\0")) return undefined;
	return nonce;
};

export const senderScope = (req: IncomingMessage): string => {
	const raw = req.headers["tailscale-user-login"] ?? req.headers["x-forwarded-for"] ?? req.socket?.remoteAddress ?? "local";
	const val = Array.isArray(raw) ? raw[0] : raw;
	return String(val || "local").trim().toLowerCase() || "local";
};

export const scopedRequestId = (scope: string, sender: string | undefined, nonce: string): string =>
	`log:${scope}:${sha((sender || "local").trim().toLowerCase(), 12)}:${nonce}`;

export const payloadHash = (payload: unknown): string => sha(stableJson(payload), 24);

export type IdempotencyOpts = {
	scope: string;
	authorize?: () => void;
	beforeAdmit?: (tx: Tx) => Promise<void>;
	sender?: string;
	nonce?: unknown;
	payload: unknown;
	ctx: Context;
};

export type SubmitOnceResult = { status: "submitted" | "duplicate" | "conflict"; replayedIn?: ConversationId };

// Checks whether a requestId was already committed without admitting anything (useful before side effects like abort).
export const checkSubmitted = async (conv: Conversation, opts: IdempotencyOpts): Promise<"new" | "duplicate" | "conflict"> => {
	const key = validNonce(opts.nonce);
	if (!key) return "new";
	const requestId = scopedRequestId(opts.scope, opts.sender, key);
	const hash = payloadHash(opts.payload);
	return conv.commit(async (tx) => {
		const existing = await tx.submissionByRequest(conv.id, requestId);
		if (existing === undefined) return "new";
		const doc = await tx.doc(RequestIndex, conv.id);
		const prev = doc.hashes[requestId];
		return retryStatus(tx, conv.id, requestId, prev, hash);
	}, opts.ctx);
};

// Durably admits `draft` once per (conversation, scope, sender, nonce) in a single pi-durable commit.
// Nothing is remembered before commit: interrupted attempts retry cleanly; post-commit retries (even across restarts)
// deduplicate cleanly; reusing a nonce with a different payload returns `{ status: "conflict" }`.
export const submitOnce = async (conv: Conversation, draft: any, opts: IdempotencyOpts & { alternate?: ConversationId }): Promise<SubmitOnceResult> => {
	const key = validNonce(opts.nonce);
	if (!key) {
		if (opts.beforeAdmit) throw Error("Admission guard requires a nonce");
		opts.authorize?.();
		await conv.submit(draft, opts.ctx);
		return { status: "submitted" };
	}
	const requestId = scopedRequestId(opts.scope, opts.sender, key);
	const hash = payloadHash(opts.payload);
	return conv.commit(async (tx) => {
		const existing = await tx.submissionByRequest(conv.id, requestId);
		// A server-routed input may have been committed to either destination. Inspect both
		// in the admission transaction. If older code sent both, keep the first.
		if (opts.alternate !== undefined && opts.alternate !== conv.id) {
			const other = await tx.submissionByRequest(opts.alternate, requestId);
			if (other && (!existing || other.id < existing.id)) {
				const previous = (await tx.doc(RequestIndex, opts.alternate)).hashes[requestId];
				const status = await retryStatus(tx, opts.alternate, requestId, previous, hash);
				return { status, replayedIn: opts.alternate };
			}
		}
		const doc = await tx.doc(RequestIndex, conv.id);
		const prev = doc.hashes[requestId];
		if (existing !== undefined) {
			return { status: await retryStatus(tx, conv.id, requestId, prev, hash) };
		}
		if (prev !== undefined && prev !== hash) return { status: "conflict" };
		if (opts.beforeAdmit) await opts.beforeAdmit(tx);
		opts.authorize?.();
		await conv.admit(tx, { ...draft, requestId });
		doc.hashes[requestId] = hash;
		const keys = Object.keys(doc.hashes);
		if (keys.length > MAX_HASHES) {
			for (const old of keys.slice(0, keys.length - MAX_HASHES)) {
				(await tx.doc(ArchivedHash, conv.id, old, null)).hash = doc.hashes[old]!;
				delete doc.hashes[old];
			}
		}
		return { status: "submitted" };
	}, opts.ctx);
};

// Reconcile against Pi's committed input, never a cached HTTP acknowledgement.
// Project identifiers only. An answer does not prove review or task completion.
export async function inputReceipt(conv: Conversation, requestId: string, ctx: Context) {
	return conv.commit(tx => inputReceiptIn(tx, conv.id, requestId), ctx);
}

export async function inputReceiptIn(tx: Tx, thread: ConversationId, requestId: string) {
	const row = await tx.submissionByRequest(thread, requestId);
	if (row?.type !== "input") throw Error("Input receipt unavailable");
	return { thread, submissionId: row.id, delivery: row.status, entry: row.entry,
		answer: row.answer, review: "unknown" as const, completion: "unknown" as const };
}
