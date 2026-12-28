// What fills a thread's context, for the Context modal: GET /api/context (the main chat) and
// GET /api/artifacts/<id>/context (a thread). Read-only.
// - now: the tokens the model read on its last call (input + cache), the exact number, and where compaction starts.
// - parts: what makes up the context the next call will send (pi's ContextView, plus the tool definitions), each part
//   sized by its characters / 4 and scaled so the parts add up to `now`. Rules are the system prompt's sections.
// - calls: the context size of each recent model call, oldest first, so filling and compactions show as a line.

import { buildView, leanOn, leanView, viewOn } from "./view.ts";

const tok = (s: unknown) => Math.round(String(s ?? "").length / 4);
const textOf = (c: any): string =>
	typeof c === "string" ? c : (c ?? []).map((p: any) => (p.type === "text" ? p.text : p.type === "thinking" ? p.thinking : p.type === "toolCall" ? JSON.stringify(p.arguments ?? {}) : p.type === "image" ? "x".repeat(6000) : "")).join("\n");

// Who a user message is from: a compaction's carried-over text, a watcher's note, another thread, or the user.
const userKind = (t: string) =>
	/^The conversation history before this point was compacted/.test(t) ? "summary"
	: /^\[(job|event|night|timer|listener|update)\b|^\[[^\]]*· (job|event|listener)/.test(t) ? "notes"
	: /third person/.test(t.slice(0, 200)) ? "threads"
	: "max";

const LABEL: Record<string, string> = {
	max: "The user's messages", threads: "Other threads' messages", notes: "Job and event notes", summary: "Carried over by compaction",
	said: "The thread's replies", thinking: "The thread's thinking", calls: "Tool calls (arguments)", tools: "Tool definitions",
};

// ---- Items: each part broken into the pieces the user can question (a pinned rule, a standing ask, a key, a sentence of
// harness text, a tool's definition, one tool result) with where it comes from, so the map shows every token's source.
const clip = (s: unknown, n: number) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const plain = (s: string) => s.replace(/[*`#>]/g, "").replace(/^\s*-\s*/, "");
const blocks = (text: unknown, starts: RegExp) => {
	const out: string[] = [];
	for (const line of String(text).split("\n")) {
		if (!out.length || starts.test(line)) out.push(line);
		else out[out.length - 1] += `\n${line}`;
	}
	return out.filter((b) => b.trim());
};
const sentences = (text: unknown) => {
	const out: string[] = [];
	for (const s of String(text).split(/(?<=[.!?:])\s+(?=[A-Z`(\[])/)) {
		if (out.length && tok(out.at(-1)) < 25) out[out.length - 1] += ` ${s}`;
		else out.push(s);
	}
	return out.filter((s) => s.trim());
};
const ITEM_TEXT_MAX = 16_000;
const ITEM_HEAD_CHARS = 12_000;
const ITEM_TAIL_CHARS = 4_000;
const SAMPLE_MAX = 4_000;
const LABEL_MAX = 140;

const previewText = (raw: string): { text: string; fullChars?: number; truncated?: boolean } => {
	if (raw.length <= ITEM_TEXT_MAX) return { text: raw };
	const omitted = raw.length - ITEM_HEAD_CHARS - ITEM_TAIL_CHARS;
	return {
		text: `${raw.slice(0, ITEM_HEAD_CHARS)}\n\n… [${omitted.toLocaleString("en-US")} chars omitted] …\n\n${raw.slice(-ITEM_TAIL_CHARS)}`,
		fullChars: raw.length,
		truncated: true,
	};
};

export const sectionItems = (name: string, text: unknown) => {
	const body = String(text).replace(/^<[\w-]+>\n?|\n?<\/[\w-]+>\s*$/g, "");
	if (name === "pinned" || name === "pinned-changes") {
		let topic: string | undefined;
		return blocks(body, /^(### |- \*\*|[-+]- \*\*|--- )/).map((b) => {
			const m = /^(?:### |--- )(\S+?)(?:\.md)?\s*$/m.exec(b.split("\n")[0]);
			if (m) topic = m[1];
			const bold = /\*\*(.+?)\*\*/.exec(b);
			return { label: clip(bold ? `${topic ? `${topic}: ` : ""}${bold[1].replace(/:$/, "")}` : plain(b.split("\n").find((l) => l.trim()) ?? ""), LABEL_MAX), tokens: tok(b), text: b, source: topic ? { kind: "memory", topic } : undefined };
		});
	}
	if (name === "standing")
		return blocks(body, /^- \[/).map((b) => {
			const m = /^- \[([^\s·\]]+)[^\]]*· ([^\]·]+)\]/.exec(b);
			return m ? { label: clip(m[2], LABEL_MAX), tokens: tok(b), text: b, source: { kind: "standing", key: m[1] } } : { label: "How the ledger works", tokens: tok(b), text: b };
		});
	if (name === "keys")
		return blocks(body, /^- \[/).map((b) => {
			const m = /^- \[[^\]]*\] ([^:]+):/.exec(b);
			return m ? { label: clip(m[1], LABEL_MAX), tokens: tok(b), text: b, source: { kind: "key", name: m[1] } } : { label: "How keys work", tokens: tok(b), text: b };
		});
	if (name === "codemode")
		return blocks(body, /^### /).map((b) => ({ label: clip(plain(b.split("\n")[0]) || "codemode", LABEL_MAX), tokens: tok(b), text: b }));
	return sentences(body).map((s) => ({ label: clip(plain(s), LABEL_MAX), tokens: tok(s), text: s }));
};
const ITEMS_MAX = 60; // per part: the heaviest, then one line for the rest
const capItems = (items: any[]) => {
	if (items.length <= ITEMS_MAX) return items;
	const sorted = [...items].sort((a, b) => b.tokens - a.tokens);
	const rest = sorted.slice(ITEMS_MAX - 1);
	const restText = rest.map((x, i) => `${i + 1}. [${x.tokens} tok] ${x.label}`).join("\n");
	return [...sorted.slice(0, ITEMS_MAX - 1), { label: `${rest.length} smaller ones`, tokens: rest.reduce((s, x) => s + x.tokens, 0), rest: true, text: restText }];
};

const callWhat = (a: Record<string, any> = {}) => String(a.command ?? a.path ?? a.code ?? a.query ?? a.text ?? JSON.stringify(a)).split("\n").find((l) => l.trim() && !/^\s*\/\//.test(l)) ?? "";

const estimateMessages = (messages: readonly any[], toolsTokens: number) => {
	const sections = new Map<string, unknown>();
	let total = toolsTokens;
	for (const m of messages) {
		if (m.role === "system") {
			for (const [k, v] of Object.entries(m.sections ?? {})) sections.set(k, v);
			if (m.content) sections.set("system", m.content);
		} else if (m.role === "user" || m.role === "toolResult") total += tok(textOf(m.content));
		else if (m.role === "assistant") for (const p of m.content ?? []) total += tok(textOf([p]));
	}
	for (const v of sections.values()) if (v) total += tok(v);
	return total;
};

export const contextView = async (
	conv: any,
	ctx: any,
	{ compactAt, limit, leanSections }: {
		compactAt: number;
		limit: number;
		leanSections?: (cid: number) => Promise<Record<string, string | null>> | Record<string, string | null>;
	},
) => {
	const raw = await conv.context(ctx);
	const extra = leanSections ? await Promise.resolve(leanSections(Number(conv.id))).catch(() => undefined) : undefined;
	// What the last call read, as harness/view.ts's hook decides: a lean wake's system prompt and this run only
	// (including when the thread is idle right after a lean wake finished), else the view in a thread that has it on,
	// else the plain context.
	const lean = leanOn() && leanView(raw.messages, extra, { includeCompleted: true });
	const fullMessages = viewOn() ? buildView(raw.messages, undefined, extra) : raw.messages;
	const view = lean ? { ...raw, messages: lean } : { ...raw, messages: fullMessages };
	const callOf = new Map<string, string>(); // toolCallId -> "name: what", so a result is labelled by the call that made it
	const sections = new Map<string, unknown>(); // name -> text, the newest value wins (only changes are re-sent)
	const groups = new Map<string, any>(); // name -> {tokens, n, last}
	const add = (key: string, text: unknown, group = "conversation", label?: string) => {
		const raw = String(text ?? "");
		const g = groups.get(key) ?? { key, group, label: LABEL[key] ?? key, tokens: 0, n: 0, last: "", items: [] };
		g.tokens += tok(raw), g.n++, (g.last = raw.slice(-SAMPLE_MAX));
		g.items.push({ label: clip(label ?? raw, LABEL_MAX), tokens: tok(raw), ...previewText(raw) });
		groups.set(key, g);
	};
	for (const m of view.messages) {
		if (m.role === "system") {
			for (const [k, v] of Object.entries(m.sections ?? {})) sections.set(k, v);
			if (m.content) sections.set("system", m.content);
		} else if (m.role === "user") add(userKind(textOf(m.content)), textOf(m.content));
		else if (m.role === "assistant")
			for (const p of m.content ?? []) {
				if (p.type === "toolCall") callOf.set(p.id, `${p.name}: ${callWhat(p.arguments)}`);
				add(p.type === "thinking" ? "thinking" : p.type === "toolCall" ? "calls" : "said", textOf([p]), "conversation", p.type === "toolCall" ? callOf.get(p.id) : undefined);
			}
		else if (m.role === "toolResult") add(`results: ${m.toolName ?? "?"}`, textOf(m.content), "conversation", callOf.get(m.toolCallId) ?? ((m.content ?? []).some?.((c: any) => c.type === "image") ? "image" : undefined));
	}
	for (const [k, v] of sections) {
		if (!v) continue;
		const g = { key: `rule:${k}`, group: "rules", label: k, tokens: tok(v), n: 1, text: v, items: sectionItems(k, v) };
		groups.set(g.key, g);
	}
	const agent = await conv.agent(ctx).catch(() => undefined);
	for (const t of agent?.tools ?? []) add("tools", JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }), "tools", t.name);
	for (const g of groups.values()) if (g.key.startsWith("results: ")) (g.group = "results"), (g.label = g.key.slice(9));
	const toolsTokens = groups.get("tools")?.tokens ?? 0;

	// The model's own count: recent calls' input, oldest first.
	const page = await conv.entries({ order: "descending" }, 600, undefined, ctx);
	const calls = page.items
		.filter((e: any) => e.kind === "pi.assistant" && e.model?.[0]?.usage)
		.map((e: any) => { const u = e.model[0].usage; return { at: e.model[0].timestamp ?? e.at, tokens: (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) }; })
		.filter((c: any) => c.tokens > 0)
		.reverse();
	const estimate = [...groups.values()].reduce((s, g) => s + g.tokens, 0);
	const now = calls.at(-1)?.tokens ?? estimate;
	const scale = estimate ? now / estimate : 1;
	const parts = [...groups.values()]
		.map(({ last, items, ...g }) => ({ ...g, tokens: Math.round(g.tokens * scale), ...(g.text ? {} : { sample: last }), items: capItems((items ?? []).map((x: any) => ({ ...x, tokens: Math.round(x.tokens * scale) }))) }))
		.sort((a, b) => b.tokens - a.tokens);
	const fullEstimated = lean ? estimateMessages(fullMessages, toolsTokens) : undefined;
	return { now, estimated: estimate, ...(fullEstimated !== undefined ? { fullEstimated } : {}), compactAt, limit, model: agent?.model, parts, calls: calls.slice(-200), since: view.head?.id ?? null, lean: !!lean };
};
