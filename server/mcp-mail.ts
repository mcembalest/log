import { z } from "zod";
import { thirdInput, type ThirdAttachment } from "../files/docs.ts";
import {
	AttachmentError,
	loadStoredAttachment,
	MCP_ATTACHMENT_MIMES,
	MCP_MAX_FILE,
	MCP_MAX_TOTAL,
	prepareInlineAttachment,
	storePreparedAttachment,
	type AttachmentMeta,
	type PreparedAttachment,
	type StoredAttachment,
} from "../files/media.ts";
import { entryText } from "../memory/history.ts";
import { checkSubmitted, scopedRequestId, submitOnce } from "./nonce.ts";
import type { Context } from "@earendil-works/chord/context";
import { defineDocFamily, InboxDoc, type Conversation, type EntryId, type Tx } from "@earendil-works/pi-durable";

export type VisibleRole = "user" | "assistant" | "third_person";
export type VisibleAttachment = AttachmentMeta & { uri: string };
export type VisibleMessage = {
	id: number;
	at?: string;
	role: VisibleRole;
	source: "log.user" | "pi.user" | "pi.assistant" | "log.third";
	thirdPerson?: true;
	by?: string;
	via?: string;
	text: string;
	attachments?: VisibleAttachment[];
};

const safeAttachmentName = z.string().min(1).max(120)
	.regex(/^[^\/\\\p{Cc}\p{Cf}]+$/u)
	.refine(s => s === s.trim() && !s.startsWith("."));

const storedMetaSchema = z.strictObject({
	name: safeAttachmentName,
	mimeType: z.enum(MCP_ATTACHMENT_MIMES),
	bytes: z.int().positive().max(MCP_MAX_FILE),
	sha256: z.string().regex(/^[a-f0-9]{64}$/),
	sourceSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

export const MEDIA_URI_RE = /^log:\/\/threads\/([1-9]\d*)\/entries\/([1-9]\d*)\/media\/([a-f0-9]{64})$/;

export function mediaUri(thread: number, entryId: number, sha256: string): string {
	return `log://threads/${thread}/entries/${entryId}/media/${sha256}`;
}

export function visibleAttachments(e: any, thread: number): VisibleAttachment[] {
	if (!e || typeof e.id !== "number" || !Array.isArray(e.data?.attachments) || !e.data.attachments.length) return [];
	const out: VisibleAttachment[] = [];
	for (const raw of e.data.attachments) {
		const parsed = storedMetaSchema.safeParse(raw);
		if (!parsed.success) continue;
		out.push({ ...parsed.data, uri: mediaUri(thread, e.id, parsed.data.sha256) });
	}
	return out;
}

export function visibleMessage(e: any): VisibleMessage | undefined {
	if (!e || !["log.user", "pi.user", "pi.assistant", "log.third"].includes(e.kind)) return undefined;
	const source = e.kind as VisibleMessage["source"];
	const role: VisibleRole = source === "pi.assistant" ? "assistant" : source === "log.third" ? "third_person" : "user";
	const hasStoredAttachments = source === "log.third" && Array.isArray(e.data?.attachments) && e.data.attachments.length > 0;
	let row: { id: number; at?: string; kind: string; via?: string; text: string } | undefined;
	if (hasStoredAttachments && typeof e.data?.text === "string" && e.data.text) {
		// Never read model text when log.third carries attachments: non-image files embed host paths in model content.
		const at = Number.isFinite(e.data?.at) ? new Date(e.data.at).toISOString() : undefined;
		row = { id: e.id, ...(at !== undefined && { at }), kind: source, text: e.data.text };
	} else {
		const modelRole = source === "pi.assistant" ? "assistant" : "user";
		const model = (e.model ?? [])
			.filter((m: any) => m?.role === modelRole)
			.map((m: any) => ({
				...m,
				content: typeof m.content === "string"
					? m.content
					: (m.content ?? []).filter((x: any) => x?.type === "text"),
			}));
		row = entryText({ ...e, model });
		if (!row && source === "log.third" && typeof e.data?.text === "string" && e.data.text) {
			const at = Number.isFinite(e.data?.at) ? new Date(e.data.at).toISOString() : undefined;
			row = { id: e.id, ...(at !== undefined && { at }), kind: source, text: e.data.text };
		}
	}
	if (!row) return undefined;
	const by = source === "log.third" && typeof e.data?.by === "string" && e.data.by ? e.data.by : undefined;
	return {
		id: row.id,
		...(row.at !== undefined && { at: row.at }),
		role,
		source,
		...(source === "log.third" && { thirdPerson: true as const }),
		...(by !== undefined && { by }),
		...(row.via !== undefined && { via: row.via }),
		text: row.text,
	};
}

export const receipt = z.strictObject({ thread: z.int().positive(), nonce: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const messageBase = receipt.extend({
	kind: z.enum(["send", "request", "reply"]),
	wake: z.boolean().optional().describe("False writes to the transcript only, without model context or a turn. Cannot steer. True or omitted submits the usual input."),
	text: z.string().trim().min(1).max(4000),
	replyTo: z.int().positive().optional(),
});
export const message = messageBase.refine(a => (a.kind === "reply") === (a.replyTo !== undefined));

export const attachmentInput = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("inline"),
		name: safeAttachmentName,
		mimeType: z.enum(MCP_ATTACHMENT_MIMES),
		data: z.string().min(4).max(Math.ceil(MCP_MAX_FILE / 3) * 4 + 4),
	}),
	z.strictObject({
		type: z.literal("media"),
		name: safeAttachmentName.optional(),
		uri: z.string().max(200).regex(MEDIA_URI_RE),
	}),
]);

export const messageWithAttachments = messageBase.extend({
	attachments: z.array(attachmentInput).min(1).max(4).optional(),
}).refine(a => (a.kind === "reply") === (a.replyTo !== undefined));

export type MailboxAttachmentContext = {
	mediaDir: string;
	authorizeAttach: () => void;
	authorizeSourceRead: (sourceThread: number) => void;
	resolveHandle: (sourceThread: number, entryId: number, sha256: string) => Promise<AttachmentMeta>;
};

const MAX_REPLY_DEPTH = 6;
const MAX_CONSECUTIVE_MCP = 6;
const MAX_APP_PER_MINUTE = 10;
export const MCP_BY = /^MCP app ([a-z0-9_-]{1,64}) \/ (?:send|request|reply(?: to entry (\d+))?)$/;

// One bounded admission window per app and thread, on the same commit line as the inbox.
const AdmissionWindow = defineDocFamily<{ times: number[] }, null>({
	kind: "log.mcpAdmissions", version: 1, family: true,
	scope: "conversation", history: "latest", fork: "initial",
	initial: () => ({ times: [] }), checkpointWhen: () => true,
});

async function guardAdmission(tx: Tx, conv: Conversation, app: string, passive: boolean) {
	const inbox = await tx.doc(InboxDoc, conv.id);
	// Behind a reset Pi may apply an idle inbox boundary and start other queued inputs.
	if (passive && inbox.items.some(item => item.mode === "write" && item.entry.head === "self")) throw Error("Pending reset");
	const query = { conversationId: conv.id, order: "descending" as const };
	const window = await tx.doc(AdmissionWindow, conv.id, app, null);
	const now = Date.now();
	const fresh = (at: number) => Number.isFinite(at) && now - at < 60_000;
	const times = window.times.filter(fresh);
	const prior: number[] = [];
	let consecutive = 0;
	let interrupted = false;
	function count(entry: any, queued: boolean) {
		const sender = entry?.kind === "log.third" && MCP_BY.exec(entry.data?.by ?? "");
		if (sender) {
			if (!interrupted) consecutive++;
			if (sender[1] === app && fresh(entry.data.at)) prior.push(entry.data.at);
		} else if (!queued && entry.kind !== "log.third" && visibleMessage(entry)) interrupted = true;
	}
	// Queued work reserves capacity. Only a placed intervening message resets the loop.
	for (const item of inbox.items) count(item.entry, true);
	// A page of invisible tool activity cannot reset a consecutive-message run.
	let page = await tx.scanEntries(query, 32);
	while (true) {
		for (const entry of page.items) count(entry, false);
		if (consecutive >= MAX_CONSECUTIVE_MCP) throw Error("MCP loop limit reached");
		if (interrupted || !page.next) break;
		page = await tx.scanEntries(query, 32, page.next);
	}
	// Seed from existing history on upgrade, without double counting later placements.
	if (!window.times.length) times.push(...prior);
	if (times.length >= MAX_APP_PER_MINUTE) throw Error("Follow-up rate limit reached");
	window.times = [...times, now];
}

async function replyChainDepth(conv: Conversation, startId: number, ctx: Context): Promise<number> {
	let cur: number | undefined = startId;
	let depth = 0;
	const seen = new Set<number>();
	while (cur !== undefined && depth < MAX_REPLY_DEPTH && !seen.has(cur)) {
		seen.add(cur);
		const page = await conv.entries({ minEntryId: cur as EntryId, maxEntryId: cur as EntryId }, 1, undefined, ctx);
		const entry = page.items.find(e => e.id === cur);
		const by = entry?.kind === "log.third" && typeof (entry.data as any)?.by === "string" ? String((entry.data as any).by) : "";
		const m = MCP_BY.exec(by);
		if (!m) break;
		depth++;
		cur = m[2] ? Number(m[2]) : undefined;
	}
	return depth;
}

type PreparedItem =
	| { mode: "inline"; prepared: PreparedAttachment }
	| { mode: "media"; sourceThread: number; entryId: number; meta: AttachmentMeta; loaded: StoredAttachment };

export async function mailbox(
	conv: Conversation,
	ctx: Context,
	app: string,
	input: z.output<typeof receipt> | z.output<typeof message> | z.output<typeof messageWithAttachments>,
	authorize: () => void,
	attachCtx?: MailboxAttachmentContext,
	opts?: { whenBusy?: "followUp" | "steer" },
) {
	const a = receipt.parse({ thread: input.thread, nonce: input.nonce });
	if (conv.id !== a.thread) throw Error();
	const scope = "mcp";
	const requestId = scopedRequestId(scope, app, a.nonce);
	let acceptance;
	if ("kind" in input) {
		const rawAttachments = "attachments" in input ? input.attachments : undefined;
		const parsed = rawAttachments !== undefined ? messageWithAttachments.parse(input) : message.parse(input);
		const passive = parsed.wake === false;
		if (passive && opts?.whenBusy === "steer") throw Error("Passive mail cannot steer");
		const basePayload = {
			thread: parsed.thread,
			nonce: parsed.nonce,
			kind: parsed.kind,
			// Omitted and explicit true share the legacy nonce digest.
			...(passive && { wake: false }),
			...(opts?.whenBusy === "steer" && { steer: true }),
			text: parsed.text,
			...(parsed.replyTo !== undefined && { replyTo: parsed.replyTo }),
		};
		const hasAttachments = Array.isArray(rawAttachments) && rawAttachments.length > 0;
		// 1. Authorize target (including attach sub-capability) BEFORE decoding any attachment bytes.
		authorize();
		if (hasAttachments) {
			if (!attachCtx) throw Error();
			attachCtx.authorizeAttach();
		}
		if (parsed.replyTo) {
			const page = await conv.entries({ minEntryId: parsed.replyTo as EntryId, maxEntryId: parsed.replyTo as EntryId }, 1, undefined, ctx);
			if (!page.items.some(e => e.id === parsed.replyTo && visibleMessage(e) !== undefined)) throw Error();
		}
		// 2. Validate inline items and resolve entry-scoped handles in memory (no media writes yet).
		const preparedItems: PreparedItem[] = [];
		if (hasAttachments && attachCtx) {
			let totalBytes = 0;
			for (const item of rawAttachments!) {
				if (item.type === "inline") {
					const prepared = prepareInlineAttachment(item);
					totalBytes += prepared.bytes;
					if (totalBytes > MCP_MAX_TOTAL) throw new AttachmentError("attachment_too_large");
					preparedItems.push({ mode: "inline", prepared });
				} else {
					const m = MEDIA_URI_RE.exec(item.uri);
					if (!m) throw Error();
					const sourceThread = Number(m[1]);
					const entryId = Number(m[2]);
					const sha256 = m[3];
					const meta = await attachCtx.resolveHandle(sourceThread, entryId, sha256);
					const resolvedMeta: AttachmentMeta = {
						name: item.name ?? meta.name,
						mimeType: meta.mimeType,
						bytes: meta.bytes,
						sha256: meta.sha256,
					};
					const loaded = await loadStoredAttachment(attachCtx.mediaDir, resolvedMeta);
					totalBytes += loaded.meta.bytes;
					if (totalBytes > MCP_MAX_TOTAL) throw new AttachmentError("attachment_too_large");
					preparedItems.push({ mode: "media", sourceThread, entryId, meta: loaded.meta, loaded });
				}
			}
		}
		// Canonical tiny idempotency payload (omits `attachments` key when absent for golden backward parity).
		const idempotencyPayload = hasAttachments
			? {
				...basePayload,
				attachments: preparedItems.map((p) =>
					p.mode === "inline"
						? { sha256: p.prepared.sourceSha256 ?? p.prepared.sha256, mimeType: p.prepared.mimeType, name: p.prepared.name }
						: { sha256: p.meta.sha256, mimeType: p.meta.mimeType, name: p.meta.name },
				),
			}
			: basePayload;

		const reauthorizeAll = () => {
			authorize();
			if (hasAttachments && attachCtx) {
				attachCtx.authorizeAttach();
				for (const item of preparedItems) {
					if (item.mode === "media") attachCtx.authorizeSourceRead(item.sourceThread);
				}
			}
		};
		reauthorizeAll();

		// 3. Check idempotency BEFORE any disk writes or loop/rate mutations.
		const prior = await checkSubmitted(conv, { scope, sender: app, nonce: parsed.nonce, payload: idempotencyPayload, ctx });
		if (prior === "conflict") return { acceptance: "conflict" };
		if (prior === "new") {
			// 4. Reply chains are immutable. Mutable limits are checked atomically below.
			if (parsed.replyTo && await replyChainDepth(conv, parsed.replyTo, ctx) >= MAX_REPLY_DEPTH) throw Error("Reply loop limit reached");
			// 5. Reauthorize target + handle sources before writing media.
			reauthorizeAll();
			if (hasAttachments && attachCtx) {
				for (const item of preparedItems) {
					if (item.mode === "media") await attachCtx.resolveHandle(item.sourceThread, item.entryId, item.meta.sha256);
				}
			}
			const storedAttachments: ThirdAttachment[] | undefined = hasAttachments && attachCtx
				? await Promise.all(
					preparedItems.map(async (item) => {
						const stored = item.mode === "inline"
							? await storePreparedAttachment(attachCtx.mediaDir, item.prepared)
							: item.loaded;
						return { meta: stored.meta, image: stored.image, doc: stored.doc };
					}),
				)
				: undefined;

			// 6. Commit submission durably with final authorization recheck inside the commit transaction.
			const by = "MCP app " + app + " / " + parsed.kind + (parsed.replyTo ? " to entry " + parsed.replyTo : "");
			const draft = thirdInput(parsed.text, by, Date.now(), storedAttachments);
			const result = await submitOnce(
				conv,
				passive ? { type: "write", entry: draft.entry } : { ...draft, whenBusy: opts?.whenBusy ?? "followUp" },
				{ scope, sender: app, nonce: parsed.nonce, payload: idempotencyPayload, ctx, authorize: reauthorizeAll,
					beforeAdmit: tx => guardAdmission(tx, conv, app, passive) },
			);
			if (result.status === "conflict") return { acceptance: "conflict" };
			acceptance = result.status;
		} else {
			acceptance = "duplicate";
		}
	}
	authorize();
	// A passive write settles when appended. Neither placement nor an answer proves review.
	const row = await conv.commit(tx => tx.submissionByRequest(conv.id, requestId), ctx);
	authorize();
	if (row?.type !== "input" && row?.type !== "write") throw Error("Message receipt unavailable");
	return { submissionId: row.id, acceptance: acceptance ?? "accepted", thread: conv.id,
		wake: row.type === "write" ? false : undefined, delivery: row.status, entry: row.entry, answer: row.answer,
		review: "unknown" as const, completion: "unknown" as const };
}
