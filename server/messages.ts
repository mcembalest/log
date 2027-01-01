import type { EntryRecord, InputSubmissionDraft } from "@earendil-works/pi-durable";
import { THIRD } from "../files/docs.ts";
import { artifactStep, tellStep } from "../files/tool.ts";
import { EVENT, USER } from "./inputs.ts";
import { conf } from "./config.ts";

export const text = (message: any): string =>
	typeof message?.content === "string"
		? message.content
		: (message?.content ?? []).flatMap((c: any) => (c.type === "text" ? [c.text] : [])).join("");

// A stopped run ends in an aborted answer (keeping what had streamed) or, when stopped mid-tool, in aborted tool results;
// either marks its turn stopped.
const ABORTED_TOOL = /^<harness>\n\[error\] Tool \S+ was aborted/;
// A message's id is its entry's id: stable, and increasing through the whole history.
// A compaction sits where it happened, as a grey line that opens to its text (todos, the user's messages, the history line).
export const COMPACTION = "pi.compaction";
export const RESET = "pi.reset";
// pi-durable wraps the text in its own prefix and <summary> tags; the line shows only the text.
const SUMMARY = /^[\s\S]*?<summary>\n?|\n?<\/summary>[\s\S]*$/g;
// Codemode display/option directives on lines 1–2 aren't meaningful as the step's one-line summary.
const CODEMODE_DIRECTIVE = /^\s*\/\/\s*@(show|options)\b/;
// A model call that failed (out of credits, overloaded, ...): the provider's own sentence, for the view's "Couldn't reply".
const failure = (raw: unknown): string => {
	const s = String(raw ?? "");
	try {
		const j = JSON.parse(s.slice(s.indexOf("{")));
		return j.error?.message ?? j.message ?? s;
	} catch {
		return s.split("\n")[0].slice(0, 200) || "the model call failed";
	}
};
export type ToolImageRef = {
	callId: string;
	toolName: string;
	index: number;
	src: string;
	mimeType: string;
};

export const toMessage = (entry: any) => {
	const message = entry.model?.[0];
	const i = entry.id;
	if (entry.kind === COMPACTION)
		return { id: i, role: "event", text: `[event · context compacted: earlier history is verbatim and searchable]\n${text(message).replace(SUMMARY, "")}` };
	if (entry.kind === RESET)
		return { id: i, role: "event", text: `[event · context handoff: earlier history is verbatim and searchable]\n${text(message)}` };
	if (entry.kind === EVENT) return { id: i, role: "event", text: entry.data.text, at: entry.data.at };
	if (entry.kind === THIRD) return { id: i, role: "third", text: entry.data.text, at: entry.data.at, by: entry.data.by };
	if (entry.kind === USER)
		return { id: i, role: "user", text: entry.data.text, at: entry.data.at, from: entry.data.from, ...(entry.data.via && { via: entry.data.via }), replyTo: entry.data.replyTo, images: entry.data.images };
	if (message?.role === "user") return { id: i, role: "user", text: text(message) };
	if (message?.role === "toolResult" && ABORTED_TOOL.test(text(message))) return { id: i, role: "assistant", text: "", tools: [], stopped: true };
	if (message?.role === "toolResult") {
		const imgs = (message.content ?? []).filter((c: any) => c?.type === "image" && typeof c.data === "string" && typeof c.mimeType === "string");
		if (imgs.length === 0) return undefined;
		const toolImages: ToolImageRef[] = imgs.map((img: any, index: number) => ({
			callId: String(message.toolCallId ?? ""),
			toolName: String(message.toolName ?? ""),
			index,
			src: `/api/tool-image/${i}/${index}`,
			mimeType: String(img.mimeType || "image/png"),
		}));
		return { id: i, role: "assistant", text: "", tools: [], toolImages, at: message.timestamp ?? entry.at };
	}
	if (message?.role !== "assistant") return undefined;
	const tools = (message.content ?? [])
		.filter((c: any) => c.type === "toolCall")
		.map((c: any) => {
			const args = c.arguments ?? {};
			if (c.name === "todo" && Array.isArray(args.items)) {
				const done = args.items.filter((t: any) => t.status === "done").length;
				const active = args.items.find((t: any) => t.status === "active");
				const summary = args.items.length ? `${done}/${args.items.length}${active ? ` · ${active.text}` : ""}` : "cleared";
				return { id: c.id, name: c.name, summary };
			}
			if (c.name === "artifact") return artifactStep(c);
			if (c.name === "tell") return tellStep(c);
			const what = String(args.command ?? args.CommandLine ?? args.path ?? args.Path ?? args.query ?? args.code ?? JSON.stringify(args));
			const lines = what.split("\n");
			const summary =
				(c.name === "codemode" ? lines.find((l: string) => l.trim() && !CODEMODE_DIRECTIVE.test(l)) : undefined) ??
				lines.find((l: string) => l.trim()) ??
				"";
			return { id: c.id, name: c.name, summary };
		});
	// parts: the reply in the order the model made it (thinking, text, tool calls), for the view's trace; only when it
	// thought, as without thinking text then tools is the order anyway. A tool part is an index into tools.
	const content = message.content ?? [];
	let n = 0;
	const parts = content.some((c: any) => c.type === "thinking")
		? content.flatMap((c: any) =>
				c.type === "thinking" ? (c.thinking?.trim() || c.redacted ? [{ k: "think", text: c.redacted ? "" : c.thinking }] : [])
				: c.type === "text" ? (c.text?.trim() ? [{ k: "text", text: c.text }] : [])
				: c.type === "toolCall" ? [{ k: "tool", i: n++ }]
				: [])
		: undefined;
	// at: when the step began, so the contact card can say how long the current tool has been running.
	return { id: i, role: "assistant", text: text(message), tools, ...(parts && { parts }), at: message.timestamp, ...(message.usage?.cost?.total > 0 && { cost: message.usage.cost.total }), ...(message.stopReason === "aborted" && { stopped: true }), ...(message.stopReason === "error" && { error: failure(message.errorMessage) }) };
};

// The view shows its last threads.initialTurns turns at first (web/src/App.tsx), so a new view is sent only those, and asks for
// older ones with GET /api/messages?before=<id> when Show earlier is tapped. A turn starts at a user message, or at
// the first assistant message after one, as the view's toTurns counts them.
export const initialTurns = (): number => conf("threads.initialTurns");
export const recent = <T extends { role: string }>(list: readonly T[], turns = initialTurns()) => {
	const starts = list.flatMap((m, i) => (i === 0 || m.role !== "assistant" || list[i - 1].role !== "assistant" ? [i] : []));
	const from = starts.length > turns ? starts[starts.length - turns] : 0;
	return { messages: list.slice(from), more: from > 0 };
};


// The thinking of the answer streaming now (a LiveDoc value), for the view's trace while it runs.
export const liveThinking = (value: any) =>
	(value?.generation?.message?.content ?? []).flatMap((c: any) => (c.type === "thinking" && c.thinking ? [c.thinking] : [])).join("\n\n");

// An empty answer (stopReason "stop", no content, a few output tokens: the user would otherwise wait for nothing) is
// retried once; a second one, or a retry that fails, says so plainly in the chat.
// Aborted answers are not empty answers (Stop, a steer, a restart), and an error has its own Retry.
const RETRY_NOTE = "[event · retry] Your last answer came back empty";
export function emptyAnswerRetry(
	submit: (input: InputSubmissionDraft) => Promise<unknown>,
	tellUser: (line: string, tag: "failed") => void,
	delay: (fn: () => void, ms: number) => void = setTimeout,
) {
	let emptyRetry: number | undefined; // the empty answer's entry id while its retry runs
	let retryPlaced = false; // the retry's input is in the chat: the next answer is the retry's
	return (entry: EntryRecord) => {
		if (entry.kind === EVENT && emptyRetry !== undefined && (entry.data as { text?: string } | undefined)?.text?.startsWith(RETRY_NOTE)) return void (retryPlaced = true);
		const m = entry.model?.[0];
		if (m?.role !== "assistant" || m.stopReason === "aborted") return;
		const said = (m.content ?? []).some((c) => (c.type === "text" && c.text?.trim()) || c.type === "toolCall");
		if (said) {
			emptyRetry = undefined;
			retryPlaced = false;
			return;
		}
		const how = `${m.stopReason}${m.errorMessage ? `: ${String(m.errorMessage).slice(0, 120)}` : ""}, ${m.usage?.output ?? "?"} output tokens${m.responseId ? `, ${m.responseId}` : ""}`;
		if (m.stopReason === "error" && !retryPlaced) return; // a plain error: its own Retry button
		if (emptyRetry !== undefined && !retryPlaced) return; // another turn answered before the retry: it covers this too
		if (emptyRetry === undefined) {
			const id = entry.id;
			emptyRetry = id;
			retryPlaced = false;
			console.log(`log: empty answer ${entry.id} (${how}); retrying once`);
			// An input, not a "continue": after a finished turn pi has nothing to continue (it sends no request).
			const note = `${RETRY_NOTE} (${how}). Answer the user's last message again.`;
			delay(() => {
				// A later answer may have cleared this retry or started a different one.
				if (emptyRetry !== id || retryPlaced) return;
				submit({ type: "input", content: note, entry: { kind: EVENT, data: { text: note, at: Date.now() } }, whenBusy: "followUp" })
					.catch((e) => console.log("log: empty-answer retry failed", e?.message ?? e));
			}, 300);
			return;
		}
		emptyRetry = undefined;
		retryPlaced = false;
		const line = `Log's answer came back empty twice (last: ${how}). Nothing was said; send your message again or tap Retry.`;
		console.log(`log: ${line}`);
		tellUser(line, "failed");
	};
}
