import { z } from "zod";
import { thirdInput } from "../artifacts/docs.ts";
import { scopedRequestId, submitOnce } from "./nonce.ts";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, EntryId } from "@earendil-works/pi-durable";

export const receipt = z.strictObject({ thread: z.int().positive(), nonce: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
export const message = receipt.extend({
	kind: z.enum(["send", "request", "reply"]),
	text: z.string().trim().min(1).max(4000),
	replyTo: z.int().positive().optional(),
}).refine(a => (a.kind === "reply") === (a.replyTo !== undefined));

export async function mailbox(conv: Conversation, ctx: Context, app: string,
	input: z.output<typeof receipt> | z.output<typeof message>, authorize: () => void) {
	const a = receipt.parse({ thread: input.thread, nonce: input.nonce });
	if (conv.id !== a.thread) throw Error();
	const scope = "mcp";
	const requestId = scopedRequestId(scope, app, a.nonce);
	let acceptance;
	if ("kind" in input) {
		const a = message.parse(input);
		if (a.replyTo) {
			const page = await conv.entries({ minEntryId: a.replyTo as EntryId, maxEntryId: a.replyTo as EntryId }, 1, undefined, ctx);
			if (!page.items.some(e => e.id === a.replyTo && ["log.user","pi.user","pi.assistant","log.third"].includes(e.kind))) throw Error();
		}
		authorize();
		const by = "MCP app " + app + " / " + a.kind + (a.replyTo ? " to entry " + a.replyTo : "");
		const result = await submitOnce(conv, { ...thirdInput(a.text, by), whenBusy: "followUp" },
			{ scope, sender: app, nonce: a.nonce, payload: a, ctx, authorize });
		if (result.status === "conflict") return { acceptance: "conflict" };
		acceptance = result.status;
	}
	const row = await conv.commit(tx => tx.submissionByRequest(conv.id, requestId), ctx);
	authorize();
	if (row?.type !== "input") throw Error();
	return { thread: conv.id, submissionId: row.id, acceptance: acceptance ?? "accepted",
		delivery: row.status, entry: row.entry, answer: row.answer, review: "unknown", completion: "unknown" };
}
