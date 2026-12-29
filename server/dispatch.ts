// Feedback from a screen goes to its owner. The Log room gets a short copy
// unless it or Main already owns the request. See web/src/lib/dispatch.ts.
// Organ threads (and the Log room) are passive views, not serial coordinators: feedback from an organ's
// app screen (not from inside an artifact's own chat) goes to Main, tagged with the related organ, and
// leaves a plugged blackboard receipt for that organ instead of waking it (threads.organFeedback, "direct" restores).
import type { Conversation } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { thirdInput } from "../artifacts/docs.ts";
import { randomUUID } from "node:crypto";
import { stateDb } from "./state.ts";
import { publish, query } from "./blackboard.ts";
import { inputReceipt, payloadHash, scopedRequestId, validNonce, submitOnce } from "./nonce.ts";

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

export async function dispatchFeedback(r: Feedback, routing: Routing) {
	const { root, room, ctx, sender, title, find, indexMode, home } = routing;
	const text = typeof r.text === "string" ? r.text.trim() : "";
	const to = Number(r.to);
	const main = to === root.id;
	const name = main ? "the main chat" : title(to);
	if (!text) return { status: 400, error: "no text" } as const;
	if (typeof r.screen === "string" && name && organSurface(to, r.screen, routing)) return toMain(r, text, to, name, routing);
	const owner = name && (main ? root : await find(to));
	if (!owner || typeof r.screen !== "string") return { status: 400, error: `no thread ${r.to}` } as const;

	const nonce = validNonce(r.nonce);
	if (r.nonce !== undefined && !nonce) return { status: 400, error: "invalid nonce" } as const;
	const at = Number(r.at) || Date.now();
	const screen = r.screen === "an artifact" ? `artifact ${to} "${name}"` : r.title && r.title !== r.screen ? `${r.screen}, ${r.title}` : r.screen;
	const on = `${screen}${r.item && r.screen !== "an artifact" ? ` (${r.item})` : ""}${r.tab ? `, tab ${r.tab}` : ""}`;
	const passive = indexMode === "passive";
	const where = main ? "" : passive ? `\n\n(Screen: ${r.url ?? "?"}. Answer the user there.)` : `\n\n(Screen: ${r.url ?? "?"}. Answer the user there; pass it to the Log room ${room} with artifact tell when it isn't yours or spans systems.)`;
	const payload = { to, text, screen: r.screen, title: r.title ?? null, item: r.item ?? null, tab: r.tab ?? null, url: r.url ?? null };
	// Independent scopes let a retry repair a missing copy without repeating the owner's work.
	const send = (dest: Conversation, scope: string, message: string) =>
		submitOnce(dest, { ...thirdInput(message, "Something's wrong", at), whenBusy: "followUp" },
			{ scope, sender, nonce: r.nonce, payload, ctx });
	const sub = await send(owner, "feedback", `From the user, on ${on}: ${text}${where}`);
	if (sub.status === "conflict") return { status: 409, error: "nonce reused with different payload" } as const;
	const reconcile = (dest: Conversation, scope: string) =>
		nonce ? inputReceipt(dest, scopedRequestId(scope, sender, nonce), ctx) : undefined;
	const ownerReceipt = await reconcile(owner, "feedback");
	const value = { to, name, ...(ownerReceipt && { ownerReceipt }) };
	// Project only after owner admission. Retrying with the same nonce repairs a missing
	// pointer and never changes its original timestamp or submits a second input.
	if (passive && !main && to !== room) {
		const key = payloadHash([room, to, nonce ? scopedRequestId("feedback", sender, nonce) : randomUUID()]);
		stateDb(home).prepare("INSERT OR IGNORE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)")
			.run("feedback-index", key, JSON.stringify({ room, to, at }), Date.now());
		return { status: 200, value: { ...value, indexed: room } } as const;
	}
	if (main || to === room) return { status: 200, value } as const;
	const copy = await find(room);
	if (!copy) return { status: 200, value: { ...value, copyStatus: "unavailable" } } as const;
	const result = await send(copy, "feedback-copy", `Copy: the user on ${on} → ${name} (${to}): ${text.replace(/\s+/g, " ").slice(0, 160)}`);
	if (result.status === "conflict") return { status: 409, error: "copy nonce reused with different payload" } as const;
	const copyReceipt = await reconcile(copy, "feedback-copy");
	return { status: 200, value: { ...value, copy: room, copyStatus: result.status, ...(copyReceipt && { copyReceipt }) } } as const;
}

// An organ screen's report: Main answers it and delegates; the organ gets only a plugged (read-only) blackboard
// receipt so its view and Topos still show the report. A retry with the same nonce adds neither a second input nor
// a second receipt.
async function toMain(r: Feedback, text: string, organ: number, organName: string, { root, room, ctx, sender, home }: Routing) {
	const nonce = validNonce(r.nonce);
	if (r.nonce !== undefined && !nonce) return { status: 400, error: "invalid nonce" } as const;
	const at = Number(r.at) || Date.now();
	const screen = r.title && r.title !== r.screen ? `${r.screen}, ${r.title}` : r.screen;
	const on = `${screen}${r.item ? ` (${r.item})` : ""}${r.tab ? `, tab ${r.tab}` : ""}`;
	const role = organ === room ? "the Log room" : organName;
	const note = `\n\n(Screen: ${r.url ?? "?"}. Related organ: ${role} (${organ}) — passive view; do not wake it to coordinate. ` +
		"Answer the user here; delegate directly to a worker if coding or tests are needed. A read-only receipt is on its blackboard.)";
	const payload = { to: organ, text, screen: r.screen, title: r.title ?? null, item: r.item ?? null, tab: r.tab ?? null, url: r.url ?? null };
	const sub = await submitOnce(root, { ...thirdInput(`From the user, on ${on}: ${text}${note}`, "Something's wrong", at), whenBusy: "followUp" },
		{ scope: "feedback", sender, nonce: r.nonce, payload, ctx });
	if (sub.status === "conflict") return { status: 409, error: "nonce reused with different payload" } as const;
	const ownerReceipt = nonce ? await inputReceipt(root, scopedRequestId("feedback", sender, nonce), ctx) : undefined;
	const key = `feedback:${nonce ? payloadHash([organ, scopedRequestId("feedback", sender, nonce)]) : randomUUID()}`;
	const receipt = query({ topic: "feedback", key, limit: 1 }, home)[0] ?? publish({
		topic: "feedback", key, fromThread: root.id, toThread: organ, kind: "fyi",
		text: `Something's wrong on ${on} → Main (${root.id}): ${text.replace(/\s+/g, " ").slice(0, 160)}`,
		payload: { screen: r.screen, item: r.item ?? null, tab: r.tab ?? null, at, handledBy: root.id }, refs: [`thread:${root.id}`, `organ:${organ}`],
	}, { home, status: "plugged" });
	return { status: 200, value: { to: root.id, name: "the main chat", organ, organName, receipt: receipt.id, ...(ownerReceipt && { ownerReceipt }) } } as const;
}
