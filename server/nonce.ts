// Persistent send-once idempotency via pi-durable's native `requestId` (committed atomically with submission).
// Scope + sender identity prevents cross-endpoint / cross-sender collisions, and a conversation-scoped RequestIndex
// document written in the same commit validates payload equality on retries (409 on reuse with a different payload).
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Conversation } from "@earendil-works/pi-durable";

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
	sender?: string;
	nonce?: unknown;
	payload: unknown;
	ctx: Context;
};

export type SubmitOnceResult = { status: "submitted" | "duplicate" | "conflict" };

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
		return prev !== undefined && prev !== hash ? "conflict" : "duplicate";
	}, opts.ctx);
};

// Durably admits `draft` once per (conversation, scope, sender, nonce) in a single pi-durable commit.
// Nothing is remembered before commit: interrupted attempts retry cleanly; post-commit retries (even across restarts)
// deduplicate cleanly; reusing a nonce with a different payload returns `{ status: "conflict" }`.
export const submitOnce = async (conv: Conversation, draft: any, opts: IdempotencyOpts): Promise<SubmitOnceResult> => {
	const key = validNonce(opts.nonce);
	if (!key) {
		opts.authorize?.();
		await conv.submit(draft, opts.ctx);
		return { status: "submitted" };
	}
	const requestId = scopedRequestId(opts.scope, opts.sender, key);
	const hash = payloadHash(opts.payload);
	return conv.commit(async (tx) => {
		const existing = await tx.submissionByRequest(conv.id, requestId);
		const doc = await tx.doc(RequestIndex, conv.id);
		const prev = doc.hashes[requestId];
		if (existing !== undefined) {
			return prev !== undefined && prev !== hash ? { status: "conflict" } : { status: "duplicate" };
		}
		if (prev !== undefined && prev !== hash) return { status: "conflict" };
		opts.authorize?.();
		await conv.admit(tx, { ...draft, requestId });
		doc.hashes[requestId] = hash;
		const keys = Object.keys(doc.hashes);
		if (keys.length > MAX_HASHES) {
			for (const old of keys.slice(0, keys.length - MAX_HASHES)) delete doc.hashes[old];
		}
		return { status: "submitted" };
	}, opts.ctx);
};
