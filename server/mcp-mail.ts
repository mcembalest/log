import { z } from "zod";
import { thirdInput } from "../artifacts/docs.ts";
import { entryText } from "../memory/history.ts";
import { checkSubmitted, scopedRequestId, submitOnce } from "./nonce.ts";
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

const MAX_REPLY_DEPTH = 6;
const MAX_CONSECUTIVE_MCP = 6;
const MAX_APP_PER_MINUTE = 10;
const MCP_BY = /^MCP app ([a-z0-9_-]{1,64}) \/ (?:send|request|reply(?: to entry (\d+))?)$/;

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
		const prior = await checkSubmitted(conv, { scope, sender: app, nonce: a.nonce, payload: a, ctx });
		if (prior === "new") {
			if (a.replyTo && await replyChainDepth(conv, a.replyTo, ctx) >= MAX_REPLY_DEPTH) throw Error("Reply loop limit reached");
			const recent = await conv.entries({ order: "descending" }, 32, undefined, ctx);
			let consecutiveMcp = 0;
			for (const entry of recent.items) {
				const vis = visibleMessage(entry);
				if (!vis) continue;
				if (vis.source === "log.third" && MCP_BY.test(vis.by ?? "")) consecutiveMcp++;
				else break;
			}
			if (consecutiveMcp >= MAX_CONSECUTIVE_MCP) throw Error("MCP loop limit reached");
			const now = Date.now();
			const prefix = "MCP app " + app + " / ";
			const count = recent.items.filter(e => e.kind === "log.third" &&
				typeof (e.data as any)?.by === "string" && String((e.data as any).by).startsWith(prefix) &&
				Number.isFinite((e.data as any)?.at) && now - Number((e.data as any).at) < 60_000).length;
			if (count >= MAX_APP_PER_MINUTE) throw Error("Follow-up rate limit reached");
		}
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
