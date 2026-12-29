// What a thread's model reads on each call is a view of its record, not the record as it grew (docs/threads.md).
// pi-durable's beforeRequest hook replaces one request's messages and leaves the transcript as it is, so the record
// stays verbatim (log.sqlite) and only the view changes:
// - while a thread is warm (consecutive full-view turns within COLD_GAP_MS), the boundary NEVER moves — the view is
//   strictly append-only so the KV cache holds at ~99% hit rate (on Neon's 20x cacheRead discount, moving the boundary
//   while warm costs $0.40-$1.20 to save $0.002-$0.007/call);
// - across a cold gap (> COLD_GAP_MS idle, when the cache has already expired), the boundary advances so at most KEEP
//   tokens before the cold turn's start stay verbatim, then locks again for the entire new warm session;
// - before the boundary:
//   - all pre-boundary system updates fold into ONE clean leading system message (out[0]), eliminating duplicate
//     toolsAdded/harness/rexcel copies and refreshing live pinned/standing/keys (snapshotted per cold session so the
//     warm prefix stays byte-identical);
//   - the user's and other threads' messages stay verbatim (minus stale auto-injected <recall> blocks);
//   - thinking is dropped; completed pre-boundary toolCall/toolResult chains collapse into a compact one-line trace
//     naming the tool counts and entry IDs (`tools.history({ id, full: true })` returns any verbatim result), while
//     the thread's own text replies stay verbatim, except that a ```live card's HTML becomes a one-line label, and adjacent assistant spans merge for strict alternation.
// Each request rebuilds it deterministically from the persisted message timestamps alone, so the cached prefix
// survives turns, steers, letters and server restarts.
// The config's threads.trim turns it off.
import { conf } from "../server/config.ts";
import { GenerationTask, hook } from "@earendil-works/pi-durable";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";

const applyLiveSections = (head: any, extraSections?: Record<string, string | null>) => {
	if (!head) return undefined;
	if (!extraSections || !Object.keys(extraSections).length) return head;
	const sections: Record<string, string> = { ...(head.sections ?? {}) };
	for (const [k, v] of Object.entries(extraSections)) {
		if (v === null) delete sections[k];
		else sections[k] = v;
	}
	return { ...head, sections };
};

const stripRecall = (content: any): any => {
	const strip = (s: string) => s.replace(/\n*<recall>[\s\S]*?<\/recall>/g, "").trimEnd();
	if (typeof content === "string") return strip(content);
	if (!Array.isArray(content)) return content;
	return content.map((p: any) => (p?.type === "text" && typeof p.text === "string" ? { ...p, text: strip(p.text) } : p));
};

// Routine wakes without the transcript (MindRoom's history_limit 0 for scheduled runs; docs/threads.md): a turn started
// by a daily round, a job/event note or swept mail reads the system prompt (rules, todos, standing asks, keys) and this turn only.
// 61% of such turns ended in "·" (Usage wake-cost-by-cause, 1-8 Dec), each having reloaded ~115-174k tokens. A lean
// turn that finds real work reads what it needs with tools.history. The config's threads.lean turns it off.
export const leanOn = (): boolean => conf("threads.lean");
// Routine wakes: direct `[event · …]` / `[mail · …]`, thirdInput-wrapped `[job · …]`, or `Copy: ` feedback copies (server/dispatch.ts).
const ROUTINE = /^(?:\[[^\]]* · third person: [^\]]*\]\s*)?(?:\[(event|job|mail) · |Copy:\s)/;
// Standalone `(fyi)` / `(report)` tells run lean when the full-view cache is cold (or right after a lean wake) so they
// do not reload 200-450k uncached tokens just to reply `·`, while warm full-view sessions keep their cheap cache hit.
const ROUTINE_TELL = /^\[[^\]]* · third person: [^\]]*\]\s*\((?:fyi|report)\)\s/;
const textOf = (c: any): string => (typeof c === "string" ? c : (c ?? []).map((p: any) => (p.type === "text" ? p.text : "")).join(""));
const NOTE = "(Routine wake: your transcript is out of view to save cost; your rules, todos, standing asks and keys are above, and tools.history reads anything earlier. If this needs real work, read what you need first.)\n\n";
// The run's messages from its routine trigger on, or undefined when the run was not started by one. Mail steered into a
// routine run keeps it lean; the user joining it, or a note steered into a run they started, gets the full view.
const MAIL = /^(\d+ messages from other threads|\[[^\]]* · third person: )/;

const coldGapMs = () => conf("threads.coldGapMin") * 60_000;

const scanTurns = (messages: readonly any[], endInclusive: number, gapMs: number) => {
	let lastFullAsstTs: number | undefined;
	let lastAsstStop: string | undefined;
	let inRoutine = false;
	let prevTurnRoutine = false;
	let turnStart = -1;
	let cut = -1;
	const routineSpans: Array<[number, number]> = [];
	const end = Math.min(endInclusive, messages.length - 1);
	for (let i = 0; i <= end; i++) {
		const m = messages[i];
		if (m.role === "user") {
			const t = textOf(m.content).trimStart();
			if (lastAsstStop !== "toolUse") {
				const cold: boolean = prevTurnRoutine || lastFullAsstTs === undefined || (typeof m.timestamp === "number" && m.timestamp - lastFullAsstTs > gapMs);
				inRoutine = ROUTINE.test(t) || (cold && ROUTINE_TELL.test(t));
				turnStart = i;
				if (!inRoutine && lastFullAsstTs !== undefined && typeof m.timestamp === "number" && m.timestamp - lastFullAsstTs > gapMs) {
					cut = i;
				}
			} else if (inRoutine && !ROUTINE.test(t) && !MAIL.test(t)) {
				inRoutine = false;
			}
		} else if (m.role === "assistant") {
			lastAsstStop = m.stopReason;
			if (m.stopReason !== "toolUse") {
				prevTurnRoutine = inRoutine;
				if (inRoutine && turnStart >= 0 && m.stopReason !== "aborted" && m.stopReason !== "error") {
					routineSpans.push([turnStart, i]);
				}
				turnStart = -1;
			}
			if (!inRoutine && typeof m.timestamp === "number") lastFullAsstTs = m.timestamp;
		}
	}
	return { cut, lastFullAsstTs, prevTurnRoutine, routineSpans };
};

// Index of the routine trigger that started the current (or, with includeCompleted, the latest finished) turn,
// or -1 if that turn is not a lean wake.
export const leanStart = (messages: readonly any[], { includeCompleted = false }: { includeCompleted?: boolean } = {}) => {
	let i = messages.length - 1;
	if (includeCompleted) {
		while (i >= 0 && (messages[i].role === "system" || (messages[i].role === "assistant" && messages[i].stopReason !== "toolUse"))) i--;
	}
	let start = -1;
	for (; i >= 0; i--) {
		const m = messages[i];
		if (m.role === "assistant" && m.stopReason !== "toolUse") break; // the previous run's last answer
		if (m.role === "user") start = i;
	}
	if (start < 0) return -1;
	const startText = textOf(messages[start].content).trimStart();
	if (!ROUTINE.test(startText)) {
		if (!ROUTINE_TELL.test(startText)) return -1;
		const gapMs = coldGapMs();
		const { lastFullAsstTs, prevTurnRoutine } = scanTurns(messages, start - 1, gapMs);
		const ts = messages[start]?.timestamp;
		const cold = prevTurnRoutine || lastFullAsstTs === undefined || (typeof ts === "number" && ts - lastFullAsstTs > gapMs);
		if (!cold) return -1;
	}
	for (let j = start + 1; j < messages.length; j++) {
		const t = textOf(messages[j].content).trimStart();
		if (messages[j].role === "user" && !ROUTINE.test(t) && !MAIL.test(t)) return -1;
	}
	return start;
};
export const leanView = (
	messages: readonly any[],
	extraSections?: Record<string, string | null>,
	opts?: { includeCompleted?: boolean },
) => {
	const start = leanStart(messages, opts);
	if (start < 0) return undefined;
	const m = messages[start];
	const content = typeof m.content === "string" ? NOTE + m.content : [{ type: "text", text: NOTE }, ...(m.content ?? [])];
	const head = foldSystem(messages.slice(0, start), extraSections);
	return [...head, { ...m, content }, ...messages.slice(start + 1)];
};
export const viewOn = (): boolean => conf("threads.trim");

const tok = (s: unknown) => Math.round(String(s ?? "").length / 4);
export const STUB_MIN = 200; // tokens: fallback stub floor for any boundary-straddling toolResult
const ARG_MAX = 600; // characters: fallback arg clip for any boundary-straddling toolCall
export const KEEP = 12_000; // default tokens kept verbatim before a cold gap
export const COLD_GAP_MS = 30 * 60_000; // default cold gap (30 min; empirical Neon cache hit rate drops to ~50% past 30m)
const keepTokens = () => conf("threads.trimKeep");

// Every "Updated system prompt section" since the last compaction stays in the transcript; folding them into one
// leading system message removes duplicate toolsAdded/section snapshots with zero warm cache busts (cold-gap only).
const foldSystem = (messages: readonly any[], extraSections?: Record<string, string | null>) => {
	const head = getCurrentSystemMessage(messages.filter((m) => m.role === "system"));
	if (!head) return [];
	return [applyLiveSections(head, extraSections)];
};

// The start of the current in-flight turn: the first user message after the last finished assistant turn.
export const currentTurnStart = (messages: readonly any[]) => {
	let start = messages.length;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role === "assistant" && m.stopReason !== "toolUse") break;
		if (m.role === "user") start = i;
	}
	return start;
};

// The index of the latest full-view turn that started after > COLD_GAP_MS idle (when the cache was already cold),
// or -1 if no cold gap has occurred since the last compaction. Routine lean wakes do not touch the full-view cache,
// so they do not reset lastFullAsstTs; mid-turn steers (after stopReason === "toolUse") never advance the cut.
export const coldLimit = (messages: readonly any[], limit = currentTurnStart(messages)) =>
	scanTurns(messages, limit, coldGapMs()).cut;

const sizeOf = (m: any) => tok(m.role === "toolResult" ? resultText(m.content) : typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));
// The first message sent whole: walk back from the latest cold gap `cut` keeping at most threads.trimKeep tokens of pre-cut raw
// tool outputs verbatim; if even the single turn before `cut` exceeds it, `start = cut` (its user message and final
// assistant reply still stay verbatim, while its stale tool calls/results collapse). Never lands mid-tool-loop.
// Frozen across all warm turns and tool loops; only advances when a new turn starts after > threads.coldGapMin idle.
export const boundary = (messages: readonly any[]) => {
	const keep = keepTokens();
	const cut = coldLimit(messages);
	if (cut <= 0) return -1;
	const pos: number[] = [];
	let total = 0;
	for (let i = 0; i < cut; i++) pos.push(total), (total += sizeOf(messages[i]));
	if (total <= keep) return -1;
	// Track open toolCall IDs so we never pick a mid-turn steer user message while a tool call is still unresolved.
	const cleanUser = new Set<number>();
	const openCalls = new Set<string>();
	for (let i = 0; i < cut; i++) {
		const m = messages[i];
		if (m.role === "user" && openCalls.size === 0) cleanUser.add(i);
		else if (m.role === "assistant") {
			for (const p of m.content ?? []) if (p.type === "toolCall") openCalls.add(p.id);
		} else if (m.role === "toolResult" && m.toolCallId) {
			openCalls.delete(m.toolCallId);
		}
	}
	let start = cut;
	for (let i = cut - 1; i >= 0; i--) {
		if (total - pos[i] > keep) break;
		if (cleanUser.has(i)) start = i;
	}
	return start;
};

const resultText = (content: any): string =>
	typeof content === "string" ? content : (content ?? []).map((c: any) => (c.type === "text" ? c.text : c.type === "image" ? "x".repeat(6000) : "")).join("\n");
const what = (a: Record<string, any> = {}): string =>
	String(a.command ?? a.path ?? a.code ?? a.query ?? a.text ?? JSON.stringify(a))
		.split("\n")
		.find((l) => l.trim() && !/^\s*\/\//.test(l))
		?.slice(0, 120) ?? "";
const clipArgs = (v: any): any =>
	typeof v === "string" ? (v.length > ARG_MAX ? `${v.slice(0, ARG_MAX / 2)}…[clipped from ${v.length} chars]` : v)
	: Array.isArray(v) ? v.map(clipArgs)
	: v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clipArgs(x)]))
	: v;

// A shown card is markup and script for the user's screen; its opening visible text is enough to find it again.
const stubCards = (text: string): string =>
	text.replace(/```live\n([\s\S]*?)\n```/g, (_, html: string) => {
		const seen = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
		return `[live card the user was shown: "${seen.slice(0, 160)}"; its HTML is left out of view, tools.history finds it]`;
	});

const spanHasCollapsible = (messages: readonly any[], from: number, toExclusive: number): boolean => {
	for (let i = from; i < toExclusive; i++) {
		const m = messages[i];
		if (m.role === "toolResult") return true;
		if (m.role === "assistant") {
			for (const p of m.content ?? []) {
				if (p.type === "toolCall" || p.type === "thinking" || p.type === "redactedThinking") return true;
			}
		}
	}
	return false;
};

// Collapse completed paired toolCall/toolResult chains and thinking within [from, toExclusive), keeping user
// messages (minus stale <recall>) and final assistant text (with live cards stubbed) verbatim.
const collapseRange = (
	messages: readonly any[],
	from: number,
	toExclusive: number,
	entryOf: (id: string) => number | undefined,
	{ dropSystem, out }: { dropSystem: boolean; out: any[] },
) => {
	const preCalls = new Set<string>();
	const preResults = new Set<string>();
	for (let i = from; i < toExclusive; i++) {
		const m = messages[i];
		if (m.role === "assistant") {
			for (const p of m.content ?? []) if (p.type === "toolCall") preCalls.add(p.id);
		} else if (m.role === "toolResult" && m.toolCallId) {
			preResults.add(m.toolCallId);
		}
	}
	const paired = new Set([...preCalls].filter((id) => preResults.has(id)));
	const calls = new Map<string, string>(); // fallback labels for any unpaired toolCall

	let spanCounts = new Map<string, number>();
	let spanIds: number[] = [];
	let spanTexts: string[] = [];
	let spanTemplate: any = null;
	const flushSpan = () => {
		if (!spanTemplate && !spanTexts.length && !spanCounts.size) return;
		const parts: any[] = [];
		if (spanCounts.size) {
			const total = [...spanCounts.values()].reduce((a, b) => a + b, 0);
			const byName = [...spanCounts.entries()]
				.sort((a, b) => b[1] - a[1])
				.map(([k, v]) => (v > 1 ? `${k}×${v}` : k))
				.join(", ");
			const range = spanIds.length
				? spanIds.length <= 3
					? spanIds.map((x) => `e${x}`).join(",")
					: `e${Math.min(...spanIds)}..e${Math.max(...spanIds)}`
				: "log.sqlite";
			parts.push({ type: "text", text: `[earlier tools: ${total} (${byName}; ${range}), tools.history reads them]` });
		}
		for (const t of spanTexts) parts.push({ type: "text", text: t });
		if (parts.length) out.push({ ...(spanTemplate ?? { role: "assistant" }), content: parts, stopReason: "stop" });
		spanCounts = new Map();
		spanIds = [];
		spanTexts = [];
		spanTemplate = null;
	};

	for (let i = from; i < toExclusive; i++) {
		const m = messages[i];
		if (m.role === "system") {
			if (!dropSystem) { flushSpan(); out.push(m); }
			continue;
		}
		if (m.role === "user") {
			flushSpan();
			out.push({ ...m, content: stripRecall(m.content) });
			continue;
		}
		if (m.role === "assistant") {
			const keptCalls: any[] = [];
			for (const p of m.content ?? []) {
				if (p.type === "thinking" || p.type === "redactedThinking") continue;
				if (p.type === "toolCall" && paired.has(p.id)) {
					spanCounts.set(p.name, (spanCounts.get(p.name) ?? 0) + 1);
					const eid = entryOf(p.id);
					if (eid) spanIds.push(eid);
					spanTemplate ??= m;
				} else if (p.type === "text") {
					if (p.text?.trim()) {
						spanTexts.push(stubCards(p.text));
						spanTemplate ??= m;
					}
				} else if (p.type === "toolCall") {
					calls.set(p.id, `${p.name}: ${what(p.arguments)}`);
					keptCalls.push({ ...p, arguments: clipArgs(p.arguments) });
				} else {
					keptCalls.push(p);
				}
			}
			if (keptCalls.length) {
				flushSpan();
				out.push({ ...m, content: keptCalls });
			}
			continue;
		}
		if (m.role === "toolResult") {
			if (paired.has(m.toolCallId)) continue;
			flushSpan();
			const text = resultText(m.content);
			const t = tok(text);
			if (t <= STUB_MIN) { out.push(m); continue; }
			const id = entryOf(m.toolCallId);
			const where = id ? `tools.history({ id: ${id}, full: true }) returns it` : "it is verbatim in log.sqlite (tools.history)";
			out.push({ ...m, content: [{ type: "text", text: `[earlier result of ${calls.get(m.toolCallId) ?? m.toolName}, ~${t} tokens, left out of view; ${where}]` }] });
			continue;
		}
		flushSpan();
		out.push(m);
	}
	flushSpan();
};

const emitTail = (
	messages: readonly any[],
	from: number,
	toExclusive: number,
	routineByStart: ReadonlyMap<number, number>,
	entryOf: (id: string) => number | undefined,
	out: any[],
	dropSystem = false,
) => {
	for (let i = from; i < toExclusive; i++) {
		const rEnd = routineByStart.get(i);
		if (rEnd !== undefined && rEnd < toExclusive) {
			collapseRange(messages, i, rEnd + 1, entryOf, { dropSystem, out });
			i = rEnd;
			continue;
		}
		if (dropSystem && messages[i].role === "system") continue;
		out.push(messages[i]);
	}
};

// messages: pi-ai messages as pi-durable built them; entryOf(toolCallId) -> the result's entry id, if known.
// extraSections: optional live sections (pinned/standing/keys) applied to the folded leading system message at cold
// boundaries so collapsed pre-boundary tool calls never cause standing/key/pin drift.
// Completed routine/lean turns after the boundary were never in the full-view KV cache; collapsing their tool chains
// keeps prior and subsequent full-view prefixes byte-identical while stopping 100k+ lean tool/image bloat.
export const buildView = (
	messages: readonly any[],
	entryOf: (id: string) => number | undefined = () => undefined,
	extraSections?: Record<string, string | null>,
): any[] => {
	const start = boundary(messages);
	const routineByStart = new Map<number, number>();
	if (leanOn()) {
		const minIdx = Math.max(0, start);
		const { routineSpans } = scanTurns(messages, messages.length - 1, coldGapMs());
		for (const [rStart, rEnd] of routineSpans) {
			if (rStart >= minIdx && spanHasCollapsible(messages, rStart, rEnd + 1)) {
				routineByStart.set(rStart, rEnd);
			}
		}
	}
	if (start <= 0) {
		const cut = coldLimit(messages);
		const hasExtra = cut > 0 && !!extraSections && Object.keys(extraSections).length > 0;
		if (!hasExtra && routineByStart.size === 0) return messages as any[];
		const out: any[] = [];
		if (hasExtra) {
			out.push(...foldSystem(messages.slice(0, cut), extraSections));
			emitTail(messages, 0, cut, routineByStart, entryOf, out, true);
			emitTail(messages, cut, messages.length, routineByStart, entryOf, out, false);
		} else {
			emitTail(messages, 0, messages.length, routineByStart, entryOf, out, false);
		}
		return out;
	}
	// Fold all pre-boundary system updates into one clean leading system message (start only moves across cold gaps).
	const out: any[] = foldSystem(messages.slice(0, start), extraSections);
	collapseRange(messages, 0, start, entryOf, { dropSystem: true, out });
	emitTail(messages, start, messages.length, routineByStart, entryOf, out, false);
	return out;
};

// toolCallId -> entry id, per conversation: the whole record is scanned once, then only entries newer than the last
// scan, so a stub's text is the same before and after a server restart.
const ids = new Map<number, Map<string, number>>();
const entryIndex = async (api: any, context: any): Promise<Map<string, number>> => {
	const cid = Number(api.conversationId);
	let known = ids.get(cid);
	const fresh = !known;
	if (fresh) ids.set(cid, (known = new Map<string, number>()));
	let cursor: any;
	for (let pages = 0; pages < (fresh ? 1000 : 1); pages++) {
		const page: any = await api.entries({ order: "descending" }, 500, cursor, context);
		let seen = false;
		for (const e of page.items ?? []) {
			const m = e.model?.[0];
			if (m?.role !== "toolResult" || !m.toolCallId) continue;
			if (known!.has(m.toolCallId)) seen = true;
			else known!.set(m.toolCallId, e.id);
		}
		if (!page.next || (!fresh && seen)) break;
		cursor = page.next;
	}
	return known!;
};

export type ViewSnap = { key: string; extra?: Record<string, string | null> };
export type ViewSnapRecord = { full?: ViewSnap; lean?: ViewSnap };
export type ViewSnapStore = {
	get: (cid: number) => ViewSnapRecord | undefined;
	set: (cid: number, value: ViewSnapRecord) => void;
	del: (cid: number) => void;
};

export const viewHook = ({
	leanSections,
	store,
}: {
	leanSections?: (cid: number) => Promise<Record<string, string | null>> | Record<string, string | null>;
	store?: ViewSnapStore;
} = {}) => {
	// Snapshot live sections once per lean turn and once per cold-gap full-view session so mid-turn tools.keys /
	// tools.standing / tools.memory writes never mutate out[0] and bust the KV cache during a warm session.
	// When `store` is provided (log_state "view-snap"), snapshots survive server deploys/restarts unchanged.
	const cache = new Map<number, ViewSnapRecord>();
	const load = (cid: number): ViewSnapRecord => {
		let rec = cache.get(cid);
		if (rec) return rec;
		try {
			const saved = store?.get(cid);
			rec = saved && typeof saved === "object" ? { ...saved } : {};
		} catch {
			rec = {};
		}
		cache.set(cid, rec);
		return rec;
	};
	const save = (cid: number, rec: ViewSnapRecord) => {
		if (!rec.full && !rec.lean) {
			cache.set(cid, {});
			try { store?.del(cid); } catch {}
			return;
		}
		cache.set(cid, rec);
		try { store?.set(cid, rec); } catch {}
	};
	return hook(GenerationTask, {
		beforeRequest: async ({ messages }, api, context) => {
			const cid = Number(api.conversationId);
			const rec = load(cid);
			if (leanOn()) {
				const start = leanStart(messages);
				if (start >= 0) {
					const m: any = messages[start];
					const key = `${start}:${m.timestamp ?? ""}:${textOf(m.content).slice(0, 80)}`;
					let snap = rec.lean;
					if (!snap || snap.key !== key) {
						snap = { key, extra: await leanSections?.(cid) };
						save(cid, { ...rec, lean: snap });
					}
					return { messages: leanView(messages, snap.extra)! };
				}
			}
			let nextRec = rec;
			let dirty = false;
			if (nextRec.lean) {
				nextRec = { full: nextRec.full };
				dirty = true;
			}
			if (!viewOn()) {
				if (dirty) save(cid, nextRec);
				return undefined;
			}
			try {
				const start = boundary(messages);
				const coldCut = coldLimit(messages);
				const cut = start > 0 ? start : coldCut;
				let extra: Record<string, string | null> | undefined;
				if (cut > 0 && leanSections) {
					const m: any = messages[coldCut > 0 ? coldCut : cut];
					const key = `${start}:${coldCut}:${m?.timestamp ?? ""}`;
					let snap = nextRec.full;
					if (!snap || snap.key !== key) {
						snap = { key, extra: await leanSections(cid) };
						nextRec = { ...nextRec, full: snap };
						dirty = true;
					}
					extra = snap.extra;
				} else if (nextRec.full) {
					nextRec = { lean: nextRec.lean };
					dirty = true;
				}
				if (dirty) save(cid, nextRec);
				const index = await entryIndex(api, context);
				return { messages: buildView(messages, (id) => index.get(id), extra) };
			} catch (e: unknown) {
				console.error(`log: view for ${api.conversationId} failed; sent the plain context:`, e instanceof Error ? e.message : e);
				return undefined;
			}
		},
	});
};
