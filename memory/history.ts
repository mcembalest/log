// history: a script-only search of the calling conversation's own raw past. Compaction
// replaces what the model sees with a short fixed text (compaction.ts), but never changes the conversation's entries, so every message, answer
// and tool result is still there. `callers: ["tools"]`: the model is never offered it (no tool definition in any
// request); codemode scripts call `await tools.history({ query, kind?, from?, to?, limit? })` and find it with
// searchTools(). Read-only, and only the calling conversation's own (fork-aware) entries, never another's.
import { defineTool } from "@earendil-works/pi-durable";

// kind -> entry kinds. "user" is the user's own messages (log.user; pi.user for a plain input), not third-person drop-ins.
const KINDS: Record<string, string[]> = { user: ["log.user", "pi.user"], assistant: ["pi.assistant"], toolResult: ["pi.tool-result"], compaction: ["pi.compaction"], reset: ["pi.reset"] };
const KIND_OF = Object.fromEntries(Object.entries(KINDS).flatMap(([k, ks]) => ks.map((x) => [x, k])));
const SNIPPET = 300;
const PAGE = 500;
const MAX_READ_CHARS = 50_000;
const BOUNDARY_KINDS = new Set(["pi.compaction", "pi.reset"]);

const textOf = (content: any) =>
	typeof content === "string"
		? content
		: (content ?? [])
				.flatMap((c: any) => (c.type === "text" ? [c.text] : c.type === "toolCall" ? [`${c.name}(${JSON.stringify(c.arguments)})`] : []))
				.join("\n");

// One entry as the tool returns it: { id, at, kind, via?, tool?, text }. undefined for entries with nothing to search.
export const entryText = (e: any) => {
	const m = e.model?.[0];
	const kind = KIND_OF[e.kind] ?? e.kind;
	const text = e.kind === "log.user" && typeof e.data?.text === "string" ? e.data.text : (e.model ?? []).map((x: any) => textOf(x.content)).join("\n");
	if (!text) return undefined;
	const at = Number.isFinite(e.data?.at) ? e.data.at : m?.timestamp;
	const tool = m?.role === "toolResult" ? m.toolName : undefined;
	// via "card": a live block's text after the user's click, not their typing (log.ts userInput).
	const via = e.kind === "log.user" && e.data?.via ? { via: String(e.data.via) } : {};
	return { id: e.id, ...(at !== undefined && { at: new Date(at).toISOString() }), kind, ...via, ...(tool && { tool }), text };
};

const snippet = (text: string, i: number, n: number) => {
	if (i < 0) return text.length > SNIPPET ? `${text.slice(0, SNIPPET)}…` : text;
	const start = Math.max(0, i - Math.floor((SNIPPET - n) / 2));
	const end = Math.min(text.length, start + Math.max(SNIPPET, n));
	return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
};

const time = (v: any, name: string) => {
	if (v === undefined) return undefined;
	const t = typeof v === "number" ? v : Date.parse(v);
	if (!Number.isFinite(t)) throw new Error(`${name}: not a time (ms since 1970, or ISO): ${v}`);
	return t;
};

// harness: () => Harness (log's, once open).
export const historyTool = ({ harness }: { harness: () => any }) =>
	defineTool({
		name: "history",
		callers: ["tools"],
		replay: "safe",
		subject: (args: any): Record<string, string | number> =>
			args?.id != null
				? { action: "read", id: Number(args.id) }
				: args?.query
					? { action: "search", query: String(args.query).slice(0, 80) }
					: args?.tail
						? { action: "tail", tail: Number(args.tail) }
						: { action: "list" },
		description:
			"Search or read this conversation's own full raw history, including everything a compaction or handoff replaced: " +
			"The user's messages, answers, tool results, compactions and resets. Newest first for search; oldest first for reads. " +
			"Returns { matches: [{ id, at, kind, tool?, snippet }], scanned, more }; { id, full: true, around?: 0..5 } returns " +
			"an entry whole (plus optional neighbor entries on each side); { tail: 1..20 } returns the entries just before the " +
			"newest compaction or handoff (or before `before`).",
		parameters: {
			type: "object",
			properties: {
				query: { type: "string", description: "Case-insensitive text to find; empty or absent matches every entry (of `kind`)" },
				kind: { type: "string", enum: Object.keys(KINDS), description: "Only entries of this kind" },
				from: { type: ["number", "string"], description: "Oldest time: ms since 1970, or ISO" },
				to: { type: ["number", "string"], description: "Newest time: ms since 1970, or ISO" },
				before: { type: "number", description: "Exclusive upper entry id bound (only entries with id < before)" },
				limit: { type: "number", description: "Most matches to return (default 20)" },
				id: { type: "number", description: "With full: true, the entry to return whole" },
				full: { type: "boolean", description: "Return the whole text of entry `id`" },
				around: { type: "number", description: "With full: true, 0..5 neighboring text entries on each side of `id`" },
				tail: { type: "number", description: "Return 1..20 entries just before the newest compaction/reset (or `before`), oldest first" },
			},
			additionalProperties: false,
		},
		structuredOutputSchema: {
			type: "object",
			properties: { matches: { type: "array" }, scanned: { type: "number" }, more: { type: "boolean" }, entry: {}, entries: { type: "array" }, truncated: { type: "boolean" } },
		},
		execute: async (rawArgs: any, api, context): Promise<any> => {
			const args: any = rawArgs ?? {};
			const conv = await harness().conversation(api.conversationId, context);
			if (!conv) throw new Error("history: no such conversation");
			const formatEntries = (list: any[]) => {
				const out: string[] = [];
				let chars = 0;
				let truncated = false;
				for (const item of list) {
					const line = `#${item.id} ${item.at ?? ""} ${item.kind}${item.tool ? ` ${item.tool}` : ""}:\n${item.text}`;
					if (out.length > 0 && chars + line.length > MAX_READ_CHARS) {
						truncated = true;
						break;
					}
					out.push(line);
					chars += line.length;
				}
				return { text: out.length ? `${out.join("\n\n")}${truncated ? "\n(truncated at 50,000 chars)" : ""}` : "(no entries)", truncated };
			};
			if (args.full) {
				if (!Number.isFinite(args.id)) throw new Error("history: full: true needs the entry's id");
				const around = Math.max(0, Math.min(5, Math.floor(args.around ?? 0)));
				const { items } = await conv.entries({ minEntryId: args.id, maxEntryId: args.id }, 1, undefined, context);
				const entry = items[0] && entryText(items[0]);
				if (!entry) throw new Error(`history: no entry ${args.id} with text in this conversation`);
				if (around === 0) return { output: [{ type: "text" as const, text: entry.text }], structuredOutput: { entry } };
				const collect = async (opts: any, need: number) => {
					const acc: any[] = [];
					let cursor: any;
					do {
						const page: any = await conv.entries(opts, Math.max(need * 4, 20), cursor, context);
						for (const e of page.items) {
							const x = entryText(e);
							if (!x) continue;
							acc.push(x);
							if (acc.length >= need) break;
						}
						cursor = page.next;
					} while (cursor && acc.length < need);
					return acc;
				};
				const prev = (await collect({ order: "descending", maxEntryId: args.id - 1 }, around)).reverse();
				const next = await collect({ order: "ascending", minEntryId: args.id + 1 }, around);
				const entries = [...prev, entry, ...next];
				const formatted = formatEntries(entries);
				return { output: [{ type: "text" as const, text: formatted.text }], structuredOutput: { entry, entries, truncated: formatted.truncated } };
			}
			if (args.tail !== undefined) {
				const count = Math.max(1, Math.min(20, Math.floor(args.tail)));
				const kinds = args.kind ? KINDS[String(args.kind)] : undefined;
				let bound = Number.isFinite(args.before) ? Math.floor(args.before) - 1 : undefined;
				if (bound === undefined) {
					let cursor: any;
					do {
						const page: any = await conv.entries({ order: "descending" }, PAGE, cursor, context);
						for (const e of page.items) {
							if (BOUNDARY_KINDS.has(e.kind)) {
								bound = e.id - 1;
								break;
							}
						}
						cursor = page.next;
					} while (cursor && bound === undefined);
				}
				const found: any[] = [];
				let cursor: any;
				do {
					const page: any = await conv.entries({ order: "descending", ...(bound !== undefined && { maxEntryId: bound }) }, Math.max(count * 4, 40), cursor, context);
					for (const e of page.items) {
						if (kinds && !kinds.includes(e.kind)) continue;
						const x = entryText(e);
						if (!x) continue;
						found.push(x);
						if (found.length >= count) break;
					}
					cursor = page.next;
				} while (cursor && found.length < count);
				const entries = found.reverse();
				const formatted = formatEntries(entries);
				return { output: [{ type: "text" as const, text: formatted.text }], structuredOutput: { entries, truncated: formatted.truncated } };
			}
			const q = String(args.query ?? "").toLowerCase();
			const kinds = args.kind ? KINDS[String(args.kind)] : undefined;
			const from = time(args.from, "from");
			const to = time(args.to, "to");
			const before = Number.isFinite(args.before) ? Math.floor(args.before) - 1 : undefined;
			const limit = Math.max(1, Math.min(200, Math.floor(args.limit ?? 20)));
			const matches: any[] = [];
			let scanned = 0;
			let more = false;
			let cursor: any;
			do {
				const page: any = await conv.entries({ order: "descending", ...(before !== undefined && { maxEntryId: before }) }, PAGE, cursor, context);
				for (const e of page.items) {
					if (kinds && !kinds.includes(e.kind)) continue;
					const x = entryText(e);
					if (!x) continue;
					const at = x.at && Date.parse(x.at);
					if (from !== undefined && !(at >= from)) continue;
					if (to !== undefined && !(at <= to)) continue;
					scanned++;
					const i = q ? x.text.toLowerCase().indexOf(q) : -1;
					if (q && i < 0) continue;
					if (matches.length === limit) {
						more = true;
						break;
					}
					const { text, ...rest } = x;
					matches.push({ ...rest, snippet: snippet(text, i, q.length) });
				}
				cursor = page.next;
			} while (cursor && !more);
			const lines = matches.map((m) => `#${m.id} ${m.at ?? ""} ${m.kind}${m.tool ? ` ${m.tool}` : ""}: ${m.snippet}`);
			return {
				output: [{ type: "text" as const, text: lines.length ? `${lines.join("\n")}${more ? "\n(more: raise limit or narrow)" : ""}` : "(no matches)" }],
				structuredOutput: { matches, scanned, more },
			};
		},
	});
