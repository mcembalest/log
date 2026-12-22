// The pure text work of an ACP harness (acp.ts): the prompt an agent gets (system text, messages rendered and cut to
// fit, the resume point), a tool schema made strict, and a native tool's output.
import { createHash } from "node:crypto";

const RESULT_MAX = 4_000; // a tool result rendered into a rebuilt prompt
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const OWN_OUTPUT_MAX = 50_000; // cap stored output of one native tool call

// Bytes of UTF-8, not characters. A preset whose CLI cuts a user message sooner passes a smaller promptMax.
export const DEFAULT_PROMPT_MAX = 256_000;
// A session whose last model call read more than this is not resumed: it has outgrown the thread as Log keeps it.
export const RESUME_MAX = 200_000;

export const contentText = (content: any): string =>
	typeof content === "string" ? content : (content ?? []).map((b: any) => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : "")).join("\n");

// The thread's system instructions as the model would see them: the leading system message and every later one,
// sections replaced by name, extra content appended; and the tools offered, folded the same way.
export const systemOf = (messages: readonly any[]) => {
	const heads: string[] = [];
	const sections = new Map<string, string>();
	const tools = new Map<string, any>();
	for (const m of messages) {
		if (m.role !== "system") continue;
		const t = contentText(m.content).trim();
		if (t) heads.push(t);
		for (const [k, v] of Object.entries<any>(m.sections ?? {})) v === null ? sections.delete(k) : sections.set(k, String(v));
		for (const r of m.toolsRemoved ?? []) tools.delete(r.name);
		for (const d of m.toolsAdded ?? []) tools.set(d.name, d);
	}
	const parts: Array<[string, string]> = ([["head", heads[0] ?? ""], ...sections.entries(), ["more", heads.slice(1).join("\n\n")]] as Array<[string, string]>).filter(([, v]) => Boolean(v));
	return { text: parts.map(([, v]) => v).join("\n\n"), tools: [...tools.values()], parts };
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[… ${s.length - n} more characters]` : s);
export const bytes = (s: string) => Buffer.byteLength(s, "utf8");
// The start of s within n bytes, never splitting a character.
const clipBytes = (s: string, n: number) => {
	if (bytes(s) <= n) return s;
	const cut = Buffer.from(s, "utf8").subarray(0, Math.max(0, n)).toString("utf8").replace(/�+$/, "");
	return `${cut}\n[… ${s.length - cut.length} more characters]`;
};
const callLine = (c: any) => {
	const a = c.arguments ?? {};
	const what = String(a.command ?? a.CommandLine ?? a.path ?? a.Path ?? a.query ?? a.code ?? JSON.stringify(a)).split("\n").find((l) => l.trim()) ?? "";
	return `[called ${c.name}: ${clip(what, 200)}]`;
};
// A user message whose turn was cut before it finished (pi-durable leaves the aborted answer out of the context, so
// the message comes back with the next one): still shown to the CLI, but as stopped, never as a live request (after
// Claude Code's "[Request interrupted by user]" and pi's stopReason "aborted").
export const CUT_MARKS: Record<string, string> = {
	stopped: "[stopped by the user before it finished; do not act on it unless asked again]",
	restart: "[cut off by a server restart before it finished; do not act on it unless asked again]",
};
// `self`: the harness's provider id; its own earlier answers are "you", every other model's are named. `cut`: the
// message's turn was cut (a CUT_MARKS key).
export const renderMessage = (m: any, self?: string, cut?: string) => {
	if (m.role === "user") return `<message from="user">\n${cut ? `${CUT_MARKS[cut] ?? CUT_MARKS.stopped}\n` : ""}${contentText(m.content)}\n</message>`;
	if (m.role === "assistant") {
		const parts = (m.content ?? []).flatMap((c: any) => (c.type === "text" ? [c.text] : c.type === "toolCall" ? [callLine(c)] : []));
		const who = self !== undefined && m.provider === self ? "you" : `assistant (${m.model})`;
		return `<message from="${who}">\n${parts.join("\n") || (m.stopReason === "error" ? `[failed: ${m.errorMessage ?? "error"}]` : "")}\n</message>`;
	}
	if (m.role === "toolResult") return `<tool-result tool="${m.toolName}"${m.isError ? ' error="true"' : ""}>\n${clip(contentText(m.content), RESULT_MAX)}\n</tool-result>`;
	return "";
};
const digest = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
export const systemDigests = (parts: Array<[string, string]>): Record<string, string> => Object.fromEntries(parts.map(([k, v]) => [k, digest(v)]));
// What changed in the system instructions since a session was given the parts digested in `given`: the changed parts
// whole, and the names of those gone. "" when nothing did.
export const systemUpdate = (parts: Array<[string, string]>, given: Record<string, string>) => {
	const changed = parts.filter(([k, v]) => given[k] !== digest(v)).map(([k, v]) => `<part name="${k}">\n${v}\n</part>`);
	const gone = Object.keys(given).filter((k) => !parts.some(([n]) => n === k)).map((k) => `<part name="${k}" removed="true"/>`);
	return [...changed, ...gone].join("\n\n");
};
// The user prompt: optional system block (or update), plus `messages` (new ones on resume, or rebuilt history on a
// fresh session), newest kept within max UTF-8 bytes. When the system instructions went into session/new's _meta, pass
// `system: "", update: true` so the whole budget goes to the conversation. `cut`: { [user message timestamp]: why } of
// messages whose turn was cut; such a message is marked as stopped only when a newer user message follows it and no
// answer does (a steer's cut answer stays in the context; a retry or a restart's resume of the last message is live).
export const buildPrompt = ({
	system,
	messages,
	resumed,
	update = false,
	max = DEFAULT_PROMPT_MAX,
	self,
	cut = {},
}: {
	system?: string;
	messages: readonly any[];
	resumed?: boolean;
	update?: boolean;
	max?: number;
	self?: string;
	cut?: Record<string | number, string>;
}) => {
	const sys = system ? clipBytes(system, Math.floor(max / 2)) : "";
	const block = !update
		? sys
			? `<system>\n${sys}\n</system>\n\n`
			: ""
		: sys
			? `<system-update>\nThese parts of your system instructions changed since your last turn; each replaces its earlier version.\n\n${sys}\n</system-update>\n\n`
			: "";
	const head = `${block}${resumed ? "Messages since your last turn in this conversation:" : "The conversation so far (you are the assistant; answer its last message):"}\n\n`;
	const shown = messages.filter((m) => m.role !== "system");
	const parts = shown.map((m, i) => renderMessage(m, self, m.role === "user" && shown[i + 1]?.role !== "assistant" && shown.slice(i + 1).some((n) => n.role === "user") ? cut[m.timestamp] : undefined)).filter(Boolean);
	const room = max - 100;
	let size = bytes(head);
	let i = parts.length;
	while (i > 0 && size + bytes(parts[i - 1]) + 2 <= room) size += bytes(parts[--i]) + 2;
	if (i === parts.length && parts.length) parts[--i] = clipBytes(parts.at(-1)!, room - size - 200);
	const kept = parts.slice(i);
	return `${head}${i > 0 ? `[${i} earlier messages left out to fit]\n\n` : ""}${kept.join("\n\n")}`;
};

// How a compaction entry begins as the thread's user message: pi-durable wraps the hook's text (compaction.ts) in
// its harness/compaction.js SUMMARY_PREFIX, "The conversation history before this point was compacted into the
// following summary:\n\n<summary>\n", the same for log's fixed text as for any other. Match its stable start.
const SUMMARY = "The conversation history before this point was compacted";
// The newest answer of this harness (`self`) carrying its session id, and what came after it. None after a compaction
// that postdates the session's start, or past RESUME_MAX.
export const resumePoint = (messages: readonly any[], started?: (conversation: string) => number | undefined, self?: string) => {
	let compactedAt = 0;
	for (const m of messages) if (m.role === "user" && contentText(m.content).startsWith(SUMMARY)) compactedAt = Math.max(compactedAt, m.timestamp ?? 0);
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role === "assistant" && m.provider === self && m.responseId) {
			const began = started?.(m.responseId) ?? m.timestamp ?? Infinity;
			return began < compactedAt || (m.usage?.totalTokens ?? 0) > RESUME_MAX ? undefined : { conversation: m.responseId, after: messages.slice(i + 1) };
		}
	}
	return undefined;
};

// A tool's JSON schema as the Gemini API accepts it (and every stricter validator): a `required` name its `properties`
// does not declare fails the whole request (Error 400 "requires unspecified property"), so such names are dropped.
export const strictSchema = (s: any): any => {
	if (Array.isArray(s)) return s.map(strictSchema);
	if (!s || typeof s !== "object") return s;
	const o: Record<string, any> = {};
	for (const [k, v] of Object.entries(s)) {
		if (k === "properties" && v && typeof v === "object") o[k] = Object.fromEntries(Object.entries(v).map(([n, p]) => [n, strictSchema(p)]));
		else o[k] = ["enum", "required", "default", "const", "examples"].includes(k) ? v : strictSchema(v);
	}
	if (Array.isArray(o.required)) {
		const req = o.required.filter((n: string) => o.properties && Object.hasOwn(o.properties, n));
		if (req.length) o.required = req;
		else delete o.required;
	}
	return o;
};


export const extractToolOutput = (u: any): string => {
	if (!isObj(u)) return "";
	let out = "";
	if (typeof u.rawOutput === "string") out = u.rawOutput;
	else if (isObj(u.rawOutput)) {
		if (typeof u.rawOutput.output === "string") out = u.rawOutput.output;
		else if (typeof u.rawOutput.text === "string") out = u.rawOutput.text;
		else if (typeof u.rawOutput.content === "string") out = u.rawOutput.content;
		else out = JSON.stringify(u.rawOutput);
	} else if (Array.isArray(u.content)) {
		out = u.content.map((c: any) => c?.content?.text ?? c?.text ?? "").filter(Boolean).join("\n");
	} else if (u.rawOutput !== undefined) {
		out = String(u.rawOutput);
	}
	return out.length > OWN_OUTPUT_MAX ? `${out.slice(0, OWN_OUTPUT_MAX)}\n[… ${out.length - OWN_OUTPUT_MAX} more characters]` : out;
};
