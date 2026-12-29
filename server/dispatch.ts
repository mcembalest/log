// Feedback from a screen goes to its owner. The Log room gets a short copy
// unless it or Main already owns the request. See web/src/lib/dispatch.ts.
// Organ threads (and the Log room) are passive views, not serial coordinators: feedback from an organ's
// app screen (not from inside an artifact's own chat) goes to Main, tagged with the related organ, and
// leaves a plugged blackboard receipt for that organ instead of waking it (threads.organFeedback, "direct" restores).
import { InboxDoc, type Conversation } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { THIRD, thirdInput } from "../artifacts/docs.ts";
import { randomUUID } from "node:crypto";
import { get, stateDb } from "./state.ts";
import { publish, query } from "./blackboard.ts";
import { inputReceipt, inputReceiptIn, payloadHash, scopedRequestId, validNonce, submitOnce } from "./nonce.ts";

type Feedback = {
	to: number; text: string; screen: string; title?: string; item?: string;
	tab?: string; url?: string; at?: number; nonce?: string;
};
type Routing = {
	indexMode?: "copy" | "passive"; home?: string;
	root: Conversation; room: number; ctx: Context; sender?: string;
	// Organ thread ids, and how their screens' feedback goes: "main" (default) keeps the organ passive.
	organs?: ReadonlySet<number>; organMode?: "main" | "direct";
	title: (id: number) => string | undefined;
	find: (id: number) => Promise<Conversation | undefined>;
};

// Whether a report addressed to `to` from `screen` goes to Main with `to` as a passive related organ.
export const organSurface = (to: number, screen: unknown, { root, room, organs, organMode }: Pick<Routing, "root" | "room" | "organs" | "organMode">) =>
	organMode !== "direct" && to !== root.id && screen !== "an artifact" && (to === room || !!organs?.has(to));

// The original input is the routing receipt even while queued. Read its metadata and
// submission in one snapshot, so a concurrent placement cannot lose the index policy.
async function feedbackReceipt(root: Conversation, thread: Conversation["id"], requestId: string, ctx: Context, retry: boolean) {
	return root.commit(async tx => {
		const receipt = await inputReceiptIn(tx, thread, requestId);
		if (!retry) return { receipt };
		const entry = receipt.entry !== undefined ? await tx.entry(receipt.entry)
			: (await tx.doc(InboxDoc, thread)).items.find(item => item.id === receipt.submissionId)?.entry;
		const data = entry?.data;
		if (entry?.kind !== THIRD || !data || typeof data !== "object" || Array.isArray(data)) return { receipt };
		return { receipt, at: data.at, room: data.feedbackRoom, index: data.feedbackIndex };
	}, ctx);
}

export async function dispatchFeedback(r: Feedback, routing: Routing) {
	const { root, room, ctx, sender, title, find, indexMode, home } = routing;
	const text = typeof r.text === "string" ? r.text.trim() : "";
	const to = Number(r.to);
	const main = to === root.id;
	const name = main ? "the main chat" : title(to);
	if (!text) return { status: 400, error: "no text" } as const;
	if (!name || typeof r.screen !== "string") return { status: 400, error: `no thread ${r.to}` } as const;
	const nonce = validNonce(r.nonce);
	if (r.nonce !== undefined && !nonce) return { status: 400, error: "invalid nonce" } as const;
	const related = organSurface(to, r.screen, routing);
	const owner = main || related ? root : await find(to);
	if (!owner) return { status: 400, error: `no thread ${r.to}` } as const;
	const at = Number(r.at) || Date.now();
	const screen = r.screen === "an artifact" ? `artifact ${to} "${name}"` : r.title && r.title !== r.screen ? `${r.screen}, ${r.title}` : r.screen;
	const on = `${screen}${r.item && r.screen !== "an artifact" ? ` (${r.item})` : ""}${r.tab ? `, tab ${r.tab}` : ""}`;
	const role = to === room ? "the Log room" : name;
	const where = main ? "" : related
		? `\n\n(Screen: ${r.url ?? "?"}. Related organ: ${role} (${to}) — passive view; do not wake it to coordinate. ` +
			"Answer the user here; delegate directly to a worker if coding or tests are needed. A read-only receipt is on its blackboard.)"
		: indexMode === "passive" ? `\n\n(Screen: ${r.url ?? "?"}. Answer the user there.)` : `\n\n(Screen: ${r.url ?? "?"}. Answer the user there; pass it to the Log room ${room} with artifact tell when it isn't yours or spans systems.)`;
	const payload = { to, text, screen: r.screen, title: r.title ?? null, item: r.item ?? null, tab: r.tab ?? null, url: r.url ?? null };
	const input = thirdInput(`From the user, on ${on}: ${text}${where}`, "Something's wrong", at);
	const entry = nonce ? { ...input.entry, data: { ...input.entry.data, feedbackRoom: room, feedbackIndex: indexMode ?? "copy" } } : input.entry;
	const alternate = related ? (to as Conversation["id"]) : root.id;
	const sub = await submitOnce(owner, { ...input, entry, whenBusy: "followUp" },
		{ scope: "feedback", sender, nonce, payload, ctx, alternate });
	if (sub.status === "conflict") return { status: 409, error: "nonce reused with different payload" } as const;

	// Only the winning destination gets its projection, even if the current policy disagrees.
	const thread = sub.replayedIn ?? owner.id;
	const requestId = nonce && scopedRequestId("feedback", sender, nonce);
	const saved = requestId ? await feedbackReceipt(root, thread, requestId, ctx, sub.status === "duplicate") : undefined;
	const ownerReceipt = saved?.receipt;
	const admittedAt = typeof saved?.at === "number" ? saved.at : at;
	if (!main && thread === root.id) {
		const key = `feedback:${requestId ? payloadHash([to, requestId]) : randomUUID()}`;
		const receipt = query({ topic: "feedback", key, limit: 1 }, home)[0] ?? publish({
			topic: "feedback", key, fromThread: root.id, toThread: to, kind: "fyi",
			text: `Something's wrong on ${on} → Main (${root.id}): ${text.replace(/\s+/g, " ").slice(0, 160)}`,
			payload: { screen: r.screen, item: r.item ?? null, tab: r.tab ?? null, at: admittedAt, handledBy: root.id }, refs: [`thread:${root.id}`, `organ:${to}`],
		}, { home, status: "plugged" });
		return { status: 200, value: { to: root.id, name: "the main chat", organ: to, organName: name, receipt: receipt.id, ...(ownerReceipt && { ownerReceipt }) } } as const;
	}

	const value = { to, name, ...(ownerReceipt && { ownerReceipt }) };
	if (main || to === room || (saved?.room !== undefined && saved.room !== room)) return { status: 200, value } as const;
	if (sub.status === "duplicate" && saved?.at === undefined) return { status: 200, value } as const;
	const key = payloadHash([room, to, requestId ?? randomUUID()]);
	// Pre-upgrade direct inputs may have only the pointer as evidence of passive delivery.
	if (saved?.index === "passive" || indexMode === "passive" ||
		(sub.status === "duplicate" && saved?.index === undefined && get("feedback-index", key, undefined, home))) {
		stateDb(home).prepare("INSERT OR IGNORE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)")
			.run("feedback-index", key, JSON.stringify({ room, to, at: admittedAt }), Date.now());
		return { status: 200, value: { ...value, indexed: room } } as const;
	}
	const copy = await find(room);
	if (!copy) return { status: 200, value: { ...value, copyStatus: "unavailable" } } as const;
	const message = `Copy: the user on ${on} → ${name} (${to}): ${text.replace(/\s+/g, " ").slice(0, 160)}`;
	const result = await submitOnce(copy, { ...thirdInput(message, "Something's wrong", admittedAt), whenBusy: "followUp" },
		{ scope: "feedback-copy", sender, nonce, payload, ctx });
	if (result.status === "conflict") return { status: 409, error: "copy nonce reused with different payload" } as const;
	const copyReceipt = nonce ? await inputReceipt(copy, scopedRequestId("feedback-copy", sender, nonce), ctx) : undefined;
	return { status: 200, value: { ...value, copy: room, copyStatus: result.status, ...(copyReceipt && { copyReceipt }) } } as const;
}
