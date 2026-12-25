import { z } from "zod";
import { thirdInput } from "../artifacts/docs.ts";
import { entryText } from "../memory/history.ts";
import { scopedRequestId, submitOnce } from "./nonce.ts";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, EntryId } from "@earendil-works/pi-durable";

export type VisibleRole = "user" | "assistant" | "third_person";
export type VisibleMessage = {
	id: number;
	at?: string;
	role: VisibleRole;
	source: "log.user" | "pi.user" | "pi.assistant" | "log.third";
	thirdPerson?: true;
	by?: string;
	via?: string;
	text: string;
};

export function visibleMessage(e: any): VisibleMessage | undefined {
	if (!e || !["log.user", "pi.user", "pi.assistant", "log.third"].includes(e.kind)) return undefined;
	const source = e.kind as VisibleMessage["source"];
	const role: VisibleRole = source === "pi.assistant" ? "assistant" : source === "log.third" ? "third_person" : "user";
	const modelRole = source === "pi.assistant" ? "assistant" : "user";
	const model = (e.model ?? [])
		.filter((m: any) => m?.role === modelRole)
		.map((m: any) => ({
			...m,
			content: typeof m.content === "string"
				? m.content
				: (m.content ?? []).filter((x: any) => x?.type === "text"),
		}));
	let row = entryText({ ...e, model });
	if (!row && source === "log.third" && typeof e.data?.text === "string" && e.data.text) {
		const at = Number.isFinite(e.data?.at) ? new Date(e.data.at).toISOString() : undefined;
		row = { id: e.id, ...(at !== undefined && { at }), kind: source, text: e.data.text };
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
			if (!page.items.some(e => e.id === a.replyTo && visibleMessage(e) !== undefined)) throw Error();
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
