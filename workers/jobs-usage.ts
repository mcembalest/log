// A job's tokens and cost, and its result, from the Claude Code session it ran in (see the head of jobs-store.ts).
import { readFileSync } from "node:fs";
import { readSession, sessionsSince } from "../usage/claudecode.ts";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { JobLike } from "./jobs-shared.ts";

export { PRICES, price } from "../usage/claudecode.ts";

// ---- A job's result from its Claude Code transcript ----
// Claude Code's last redraw can break (a frozen spinner, the final message never drawn, its DONE:
// line wrapped or missing), so the screen can lose a result its transcript has. events.ts reads an agent job's result
// here first and falls back to the screen only when this finds no transcript.
//
// The session is the one whose transcript holds the cel's block id (REX_BLOCK, from Rex's SessionStart hook) and, among
// its typed prompts, the job's message, sent no earlier than the job was set (resultFrom). Both are required: a
// result taken from the wrong session would be worse than the screen. Of several, the newest such prompt wins (a /clear
// starts a new session file; a message sent again in the same session is the later one). Only what follows that
// prompt is the job's: a mark quoted earlier, or an earlier job's in the same session, never counts. The result is the
// last assistant text after it (at or before `until`, for a re-read of an old record), and the mark is that text's last
// line if it starts with DONE:, FAILED: or VERIFIED:. The job's text ends at the next job's message (`others`: the
// formulas of the block's other jobs); other prompts typed into the cel (an answer from log, a background task's news)
// don't end it: the job's run goes on across them.
//   transcriptResult(job, { root, until, others }) -> undefined (no transcript) |
//     { session, path (its .jsonl), text, mark, ended (a turn_duration entry follows the last text: Claude Code finished writing the turn),
//       textAt, endedAt (the times of that text and that turn end) }
// Claude Code records a long typed message wrapped in <pasted_content id="N"> tags (unread, the
// formula would never match and its result go unheard); the words inside are the message.
const collapse = (s: unknown) =>
	String(s ?? "")
		.replace(/<\/?pasted_content(?:\s[^>]*)?>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
const messageWords = (formula: unknown) =>
	collapse(
		String(formula ?? "")
			.replace(/^>\s*/, "")
			.replace(/^\/clear\s*\|\s*/, ""),
	).slice(0, 60);
// A transcript entry's field, by its path (the JSON is read, not trusted).
const at = (v: unknown, ...path: string[]): unknown => path.reduce<unknown>((o, k) => (typeof o === "object" && o !== null ? Reflect.get(o, k) : undefined), v);
const textOf = (content: unknown): string =>
	typeof content === "string"
		? content
		: Array.isArray(content)
			? content
					.map((b: unknown) => (at(b, "type") === "text" ? at(b, "text") : undefined))
					.filter((t) => typeof t === "string")
					.join("\n")
			: "";
const MARK_LINE = /^(?:DONE|VERIFIED|FAILED):/;
// A verdict opening the final text instead, bold or not, "**FAILED.** PLAN.md . has 9 factual errors." (
// the PLAN-check: its verdict led its reply, which ended on a remark): read as "FAILED: PLAN.md ... errors.".
const LEAD_MARK = /^\**(DONE|VERIFIED|FAILED)\**[.:]\**\s*(.*)$/;
export const markOf = (text: unknown) => {
	const lines = String(text ?? "")
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);
	const last = lines.at(-1);
	if (last && MARK_LINE.test(last) && !/^VERIFIED: or FAILED:/.test(last)) return last.slice(0, 400);
	const lead = lines[0]?.match(LEAD_MARK);
	if (lead && !/^or FAILED/.test(lead[2])) return `${lead[1]}: ${lead[2]}`.trim().slice(0, 400);
	// Else a mark line of its own amid the text, the last one (vet-memos 12-08: a lead sentence, DONE:, then its checks).
	return lines.findLast((l) => MARK_LINE.test(l) && !/^(?:VERIFIED|DONE): or FAILED:/.test(l))?.slice(0, 400);
};
// One session file, read whole: what follows the last typed prompt starting with `words` sent in [from, until].
const turnAfter = (path: string, words: string, from: number, until: number, others: string[]) => {
	let lines: string[];
	try {
		lines = readFileSync(path, "utf8").split("\n");
	} catch {
		return undefined;
	}
	let found = false;
	let text: string | undefined;
	let textAt: number | undefined;
	let ended = false;
	let endedAt: number | undefined;
	for (const line of lines) {
		const user = line.includes('"type":"user"');
		const assistant = line.includes('"type":"assistant"');
		const turnEnd = line.includes('"turn_duration"');
		if (!user && !assistant && !turnEnd) continue;
		let j: unknown;
		try {
			j = JSON.parse(line);
		} catch {
			continue;
		}
		const type = at(j, "type");
		const content = at(j, "message", "content");
		const when = Date.parse(String(at(j, "timestamp")));
		if (when > until) break;
		if (type === "user" && !at(j, "isMeta") && typeof content === "string" && when >= from && collapse(content).startsWith(words)) {
			found = true;
			text = undefined;
			textAt = undefined;
			ended = false;
			endedAt = undefined;
			continue;
		}
		if (!found) continue;
		if (type === "user" && !at(j, "isMeta") && typeof content === "string" && others.some((w) => collapse(content).startsWith(w))) break;
		if (type === "assistant") {
			const t = textOf(content);
			if (t.trim()) {
				text = t;
				textAt = when;
				ended = false;
				endedAt = undefined;
			}
		} else if (type === "system" && at(j, "subtype") === "turn_duration" && text !== undefined) {
			ended = true;
			endedAt = when;
		}
	}
	return found ? { text, mark: markOf(text), ended, textAt, endedAt } : undefined;
};
// The oldest moment a job's result can come from: its set
// time. `rexcel set` writes the record before the formula, and the engine delivers the message only after reading the
// formula (its "cwds" record's at, in whole seconds, is never before set), so nothing of the job's own is older than set. A
// job the watcher opened itself (setBy "macros": a formula typed in the macro bar or by hand) has the time the watcher
// noticed it, a poll or more after the engine may have delivered it: a minute's slack before that. A job with no set
// time (adopted at the watcher's first read) keeps the old minute before its start.
export const SET_SLACK = 60_000;
export const resultFrom = (job: JobLike) => {
	if (job.set) return job.setBy === "macros" ? job.set - SET_SLACK : job.set;
	return job.start ? job.start - SET_SLACK : undefined;
};
export const transcriptResult = (job: JobLike, { root = join(homedir(), ".claude", "projects"), until = Infinity, others = [] }: { root?: string; until?: number; others?: string[] } = {}) => {
	const from = resultFrom(job);
	if (job.kind !== "agent" || !job.block || !from) return undefined;
	const words = messageWords(job.formula);
	if (!words) return undefined;
	let best: { path: string; at: number } | undefined;
	for (const f of sessionsSince(root, from)) {
		const s = readSession(f.path);
		if (!s?.blocks.has(job.block)) continue;
		const p = s.prompts.findLast((q) => q.at >= from && q.at <= until && collapse(q.text).startsWith(words));
		if (p && (!best || p.at > best.at)) best = { path: f.path, at: p.at };
	}
	if (!best) return undefined;
	const theirs = others.map(messageWords).filter((w) => w && w !== words);
	const turn = turnAfter(best.path, words, best.at, until, theirs);
	return turn && { session: basename(best.path, ".jsonl"), path: best.path, ...turn };
};

// ---- What a list shows ----
// engine.lua's "waits" records (log_state; address -> { formula, on, since }) is the truth about waiting; a record's
// outcome follows it within a couple of seconds (events.ts), or not at all for a record events.ts never matched.
