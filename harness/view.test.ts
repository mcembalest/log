import test from "node:test";
import assert from "node:assert/strict";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { boundary, buildView, COLD_GAP_MS, coldLimit, currentTurnStart, KEEP, leanView, viewHook, type ViewSnapRecord, type ViewSnapStore } from "./view.ts";
import { frozenSection } from "./prompt.ts";
import { pinnedLivePatch } from "../memory/memory.ts";

const MIN = 60_000;
const pad = (tokens: number) => "x".repeat(tokens * 4);
const sys = (sections: Record<string, string | null>, timestamp: number, toolsAdded?: any[]) => ({
	role: "system",
	content: timestamp === 1 ? "base prompt" : "",
	sections,
	...(toolsAdded ? { toolsAdded } : {}),
	timestamp,
});
const usr = (text: string, timestamp: number) => ({ role: "user", content: text, timestamp });
const asst = (stopReason: string, text: string, timestamp: number, toolCallId?: string) => ({
	role: "assistant",
	stopReason,
	content: toolCallId ? [{ type: "toolCall", id: toolCallId, name: "bash", arguments: { command: "ls" } }] : [{ type: "text", text }],
	timestamp,
});
const tres = (toolCallId: string, text: string, timestamp: number) => ({
	role: "toolResult",
	toolCallId,
	toolName: "bash",
	content: [{ type: "text", text }],
	timestamp,
});

test("warm session stays strictly append-only across multiple turns and tool loops (0 warm cache busts)", () => {
	const t0 = 1_700_000_000_000;
	const msgs: any[] = [
		sys({ keys: "k1" }, t0),
		usr(pad(35_000), t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
		usr(pad(44_000), t0 + 5 * MIN),
		asst("stop", "ok2", t0 + 6 * MIN),
		usr(pad(40_000), t0 + 10 * MIN),
		asst("stop", "ok3", t0 + 11 * MIN),
		usr("turn 4", t0 + 15 * MIN),
	];
	assert.equal(coldLimit(msgs), -1);
	assert.equal(boundary(msgs), -1);
	const v0 = buildView(msgs);

	// Grow well past 150k across tool calls, steers, and another warm turn 5 min later
	msgs.push(asst("toolUse", "", t0 + 16 * MIN, "c1"), tres("c1", pad(40_000), t0 + 17 * MIN));
	msgs.push(usr("mid-turn steer", t0 + 18 * MIN));
	msgs.push(asst("stop", "ok4", t0 + 19 * MIN));
	msgs.push(usr("turn 5", t0 + 24 * MIN));

	assert.equal(coldLimit(msgs), -1);
	assert.equal(boundary(msgs), -1);
	const v1 = buildView(msgs);
	// Prefix up to v0.length is byte-for-byte identical across turns: 100% warm KV cache hit.
	assert.deepEqual(v1.slice(0, v0.length), v0);
});

test("cold gap (>1h) advances boundary once to shrink cold reload, then locks for the entire next warm session", () => {
	const t0 = 1_700_000_000_000;
	const msgs: any[] = [
		sys({ keys: "k1" }, t0),
		usr("turn 1", t0 + 1 * MIN),
		asst("toolUse", "", t0 + 2 * MIN, "c1"),
		tres("c1", pad(50_000), t0 + 3 * MIN),
		asst("stop", "ok1", t0 + 4 * MIN),
		usr(pad(45_000), t0 + 10 * MIN),
		asst("stop", "ok2", t0 + 11 * MIN),
		// 2-hour idle gap -> cache is already cold
		usr("back after 2h", t0 + 11 * MIN + COLD_GAP_MS + 60 * MIN),
	];
	const cut = coldLimit(msgs);
	assert.equal(cut, 7);
	const b0 = boundary(msgs);
	assert.ok(b0 > 0);
	const v0 = buildView(msgs, (id) => (id === "c1" ? 9001 : undefined));
	// Old big tool call + result before boundary collapse into a compact 1-line trace citing the entry id
	assert.equal(v0.some((m) => m.role === "toolResult" && m.toolCallId === "c1"), false);
	const collapsed = v0.find((m) => m.role === "assistant" && (m.content ?? []).some((p: any) => p.type === "text" && /earlier tools: 1 \(bash; e9001\)/.test(p.text)));
	assert.ok(collapsed);
	// Verbatim assistant reply stays intact beside the tool trace
	assert.ok(collapsed.content.some((p: any) => p.type === "text" && p.text === "ok1"));

	// Subsequent warm turns (even adding 80k more tokens!) keep the exact same boundary and prefix
	const t1 = t0 + 11 * MIN + COLD_GAP_MS + 60 * MIN;
	msgs.push(asst("toolUse", "", t1 + 1 * MIN, "c2"), tres("c2", pad(45_000), t1 + 2 * MIN));
	msgs.push(asst("stop", "ok3", t1 + 3 * MIN));
	msgs.push(usr("next warm turn", t1 + 8 * MIN));
	msgs.push(asst("toolUse", "", t1 + 9 * MIN, "c3"), tres("c3", pad(45_000), t1 + 10 * MIN));
	msgs.push(asst("stop", "ok4", t1 + 11 * MIN));
	msgs.push(usr("another warm turn", t1 + 15 * MIN));

	assert.equal(coldLimit(msgs), cut);
	assert.equal(boundary(msgs), b0);
	const v1 = buildView(msgs, (id) => (id === "c1" ? 9001 : undefined));
	assert.deepEqual(v1.slice(0, v0.length), v0);
	assert.equal(currentTurnStart(msgs), msgs.length - 1);
});

test("routine lean wake during idle does not reset the full-view cold gap clock", () => {
	const t0 = 1_700_000_000_000;
	const msgs: any[] = [
		sys({ keys: "k1" }, t0),
		usr(pad(50_000), t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
		usr(pad(50_000), t0 + 5 * MIN),
		asst("stop", "ok2", t0 + 6 * MIN),
		// Routine lean wake 40m later (never loaded the full transcript)
		usr("[event · daily round] routine check", t0 + 46 * MIN),
		asst("stop", "·", t0 + 47 * MIN),
		// The user returns 70m after ok2 (only 29m after the routine wake, but >60m since full-view cache!)
		usr("hi again", t0 + 76 * MIN),
	];
	assert.equal(coldLimit(msgs), 7);
	assert.ok(boundary(msgs) > 0);
});

test("cold-gap boundary folds pre-boundary system updates into one clean leading system message and drops stale <recall>", () => {
	const t0 = 1_700_000_000_000;
	const toolA = { name: "a", description: "A", parameters: { type: "object" } };
	const toolB = { name: "b", description: "B", parameters: { type: "object" } };
	const msgs: any[] = [
		sys({ keys: "k1", standing: "s1", pinned: "old-pin", "pinned-changes": "old-diff" }, t0, [toolA]),
		usr("hello\n\n<recall>\nAuto-recall: stale stuff\n</recall>", t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
		sys({ keys: "k2" }, t0 + 3 * MIN),
		usr(pad(20_000), t0 + 4 * MIN),
		asst("stop", "ok2", t0 + 5 * MIN),
		sys({ keys: "k3" }, t0 + 6 * MIN, [toolB]),
		usr(pad(20_000), t0 + 7 * MIN),
		asst("stop", "ok3", t0 + 8 * MIN),
		// Cold gap so boundary advances across the system updates
		usr("turn now\n\n<recall>\nfresh recall\n</recall>", t0 + 8 * MIN + COLD_GAP_MS + 10 * MIN),
	];
	const v = buildView(msgs, () => undefined, { pinned: "<pinned>\ncore\n</pinned>", "pinned-changes": null, keys: "<keys>\nlive\n</keys>" });
	const sysMsgs = v.filter((m) => m.role === "system");
	assert.equal(sysMsgs.length, 1);
	assert.equal(sysMsgs[0].sections.pinned, "<pinned>\ncore\n</pinned>");
	assert.equal("pinned-changes" in sysMsgs[0].sections, false);
	assert.equal(sysMsgs[0].sections.keys, "<keys>\nlive\n</keys>");
	assert.equal(sysMsgs[0].sections.standing, "s1");
	const effRaw = getCurrentSystemMessage(msgs.filter((m) => m.role === "system") as any);
	assert.deepEqual(sysMsgs[0].toolsAdded, effRaw?.toolsAdded);
	// Pre-boundary user message keeps the user's text verbatim, minus stale <recall>
	assert.equal(v[1].content, "hello");
	// Post-boundary user message keeps its fresh <recall> intact
	assert.match(v.at(-1).content, /fresh recall/);
	assert.equal(KEEP, 12_000);
});

test("viewHook snapshots live sections for the whole cold-gap warm session so mid-session keys/standing writes never bust KV prefix", async () => {
	const t0 = 1_700_000_000_000;
	let keysVal = "<keys>\nk1\n</keys>";
	let calls = 0;
	const h = viewHook({
		leanSections: () => {
			calls++;
			return { pinned: "<pinned>\ncore\n</pinned>", "pinned-changes": null, keys: keysVal };
		},
	});
	const api = { conversationId: "16670", entries: async () => ({ items: [] }) } as any;
	const msgs: any[] = [
		sys({ keys: "old", pinned: "ancient" }, t0),
		usr("turn 1", t0 + 1 * MIN),
		asst("toolUse", "", t0 + 2 * MIN, "c1"),
		tres("c1", pad(25_000), t0 + 3 * MIN),
		asst("stop", "ok1", t0 + 4 * MIN),
		usr("back after break", t0 + 4 * MIN + COLD_GAP_MS + 10 * MIN),
	];
	const r1 = (await (h.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 1);
	assert.equal(r1.messages[0].sections.keys, "<keys>\nk1\n</keys>");

	// Mid-session keys mutation must NOT change out[0] on warm follow-ups
	keysVal = "<keys>\nk2\n</keys>";
	msgs.push(asst("stop", "ok2", t0 + 4 * MIN + COLD_GAP_MS + 12 * MIN));
	msgs.push(usr("warm follow-up", t0 + 4 * MIN + COLD_GAP_MS + 15 * MIN));
	const r2 = (await (h.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 1);
	assert.deepEqual(r2.messages.slice(0, r1.messages.length), r1.messages);
});

test("leanView refreshes live sections (standing, keys) on routine wakes", () => {
	const t0 = 1_700_000_000_000;
	const msgs: any[] = [
		sys({ standing: "<standing>\nold\n</standing>", keys: "<keys>\nold\n</keys>" }, t0),
		usr("earlier turn", t0 + 1 * MIN),
		asst("stop", "done", t0 + 2 * MIN),
		usr("[event · daily round] check in", t0 + 120 * MIN),
	];
	const lean = leanView(msgs, { standing: "<standing>\nnew\n</standing>", keys: "<keys>\nnew\n</keys>" });
	assert.ok(lean);
	assert.equal(lean.length, 2);
	assert.equal(lean[0].sections.standing, "<standing>\nnew\n</standing>");
	assert.equal(lean[0].sections.keys, "<keys>\nnew\n</keys>");
});

test("thirdInput-wrapped [job · …] wakes run lean and do not reset the cold gap clock", () => {
	const t0 = 1_700_000_000_000;
	const jobMsg = "[Dec 21, 2026 at 8:15 AM · third person: from Rexcel jobs, not the user] [job · 08:15:12 · cel(.11) · l4-validator] done: DONE";
	const tellMsg = '[Dec 21, 2026 at 8:20 AM · third person: from artifact 16103 "Usage", not the user] (report) hello';
	const msgs: any[] = [
		sys({ keys: "k1" }, t0),
		usr(pad(50_000), t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
		usr(pad(50_000), t0 + 5 * MIN),
		asst("stop", "ok2", t0 + 6 * MIN),
		usr(jobMsg, t0 + 46 * MIN),
	];
	const lean = leanView(msgs);
	assert.ok(lean);
	assert.equal(lean.length, 2);

	// Regular third-person tells while warm (< COLD_GAP_MS) are NOT routine triggers on their own.
	assert.equal(leanView([...msgs.slice(0, -1), usr(tellMsg, t0 + 20 * MIN)]), undefined);

	// Job wake during idle does not reset full-view cold gap clock.
	msgs.push(asst("stop", "·", t0 + 47 * MIN), usr("hi again", t0 + 6 * MIN + COLD_GAP_MS + 10 * MIN));
	assert.equal(coldLimit(msgs), 7);
	assert.ok(boundary(msgs) > 0);
});

test("viewHook snapshots leanSections for the whole lean turn so mid-turn keys/standing writes keep the KV prefix intact", async () => {
	const t0 = 1_700_000_000_000;
	let keysVal = "<keys>\nk1\n</keys>";
	let calls = 0;
	const h = viewHook({
		leanSections: () => {
			calls++;
			return { standing: "<standing>\ns1\n</standing>", keys: keysVal };
		},
	});
	const api = { conversationId: "16670" } as any;
	const msgs: any[] = [
		sys({ standing: "<standing>\nold\n</standing>", keys: "<keys>\nold\n</keys>" }, t0),
		usr("earlier", t0 + 1 * MIN),
		asst("stop", "done", t0 + 2 * MIN),
		usr("[event · daily round] check", t0 + 120 * MIN),
	];
	const r1 = (await (h.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 1);
	assert.equal(r1.messages[0].sections.keys, "<keys>\nk1\n</keys>");

	// Simulate tools.keys mutating SQLite mid-turn before the next LLM call of the same lean turn.
	keysVal = "<keys>\nk2\n</keys>";
	msgs.push(asst("toolUse", "", t0 + 121 * MIN, "c1"), tres("c1", "ok", t0 + 121 * MIN));
	const r2 = (await (h.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 1);
	assert.deepEqual(r2.messages.slice(0, r1.messages.length), r1.messages);

	// The next lean turn gets a fresh snapshot with the updated keys.
	msgs.push(asst("stop", "·", t0 + 122 * MIN), usr("[event · daily round] next day", t0 + 240 * MIN));
	const r3 = (await (h.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 2);
	assert.equal(r3.messages[0].sections.keys, "<keys>\nk2\n</keys>");
});

test("leanView with includeCompleted matches just-finished lean wakes (for Context modal) without changing live leanStart", () => {
	const t0 = 1_700_000_000_000;
	const base: any[] = [
		sys({ pinned: "old-pin", "pinned-changes": "diff", keys: "k0" }, t0),
		usr(pad(40_000), t0 + 1 * MIN),
		asst("stop", "older reply", t0 + 2 * MIN),
		usr("[event · daily round] check", t0 + 120 * MIN),
		asst("toolUse", "", t0 + 121 * MIN, "c1"),
		tres("c1", "ok", t0 + 121 * MIN),
		asst("stop", "·", t0 + 122 * MIN),
	];
	// Default (in-flight viewHook): idle completed turn is NOT an in-flight lean wake.
	assert.equal(leanView(base), undefined);
	// Completed lean wake (contextView): detects the finished lean wake and applies live extraSections.
	const done = leanView(base, { pinned: "new-pin", "pinned-changes": null }, { includeCompleted: true });
	assert.ok(done);
	assert.equal(done.length, 5); // folded system + [event] + toolUse + toolResult + final stop
	assert.equal(done[0].sections.pinned, "new-pin");
	assert.equal("pinned-changes" in done[0].sections, false);

	// Trailing system update after a finished lean wake still matches the completed lean wake.
	const withTrailSys = [...base, sys({ keys: "k1" }, t0 + 123 * MIN)];
	assert.ok(leanView(withTrailSys, undefined, { includeCompleted: true }));

	// Mail steered into a finished lean wake stays lean.
	const withMail = [
		...base.slice(0, -1),
		usr('[Dec 23, 2026 at 6:59 AM · third person: from artifact 16694 "Todos", not the user] (fyi) done', t0 + 122 * MIN),
		asst("stop", "·", t0 + 123 * MIN),
	];
	assert.ok(leanView(withMail, undefined, { includeCompleted: true }));

	// A finished turn where the user jumped in mid-turn or started it is NOT lean.
	const maxJoined = [...base.slice(0, -1), usr("hey what happened", t0 + 122 * MIN), asst("stop", "here", t0 + 123 * MIN)];
	assert.equal(leanView(maxJoined, undefined, { includeCompleted: true }), undefined);
	const normalTurn = [...base, usr("hi", t0 + 130 * MIN), asst("stop", "hello", t0 + 131 * MIN)];
	assert.equal(leanView(normalTurn, undefined, { includeCompleted: true }), undefined);
});

test("a live card before the boundary becomes a one-line label; the prose around it and later cards stay whole", () => {
	const t0 = 1_700_000_000_000;
	const card = (title: string) => "Before\n\n```live\n<b>" + title + "</b><script>const a = 1;</script>\n```\n\nAfter";
	const back = t0 + 5 * MIN + COLD_GAP_MS;
	const v = buildView([
		sys({ keys: "k1" }, t0),
		usr("turn 1", t0 + MIN),
		asst("stop", card("Old plan"), t0 + 2 * MIN),
		usr(pad(KEEP + 1000), t0 + 3 * MIN),
		asst("stop", "ok", t0 + 4 * MIN),
		usr("back", back),
		asst("stop", card("New plan"), back + MIN),
		usr("next", back + 2 * MIN),
	]);
	const texts = v.filter((m) => m.role === "assistant").map((m) => m.content[0].text);
	assert.match(texts[0], /^Before\n\n\[live card the user was shown: "Old plan"; .*\]\n\nAfter$/);
	assert.equal(texts.at(-1), card("New plan"));
});

test("Copy: feedback-copy wakes run lean and do not reset the full-view cold gap clock", () => {
	const t0 = 1_700_000_000_000;
	const copyMsg = '[Dec 26, 2026 at 9:00 AM · third person: from Something\'s wrong, not the user] Copy: the user on Usage → Usage (42): quick note';
	const msgs: any[] = [
		sys({ keys: "k1" }, t0),
		usr(pad(50_000), t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
		usr(pad(50_000), t0 + 5 * MIN),
		asst("stop", "ok2", t0 + 6 * MIN),
		usr(copyMsg, t0 + 46 * MIN),
	];
	const lean = leanView(msgs);
	assert.ok(lean, "Copy: wake should take the lean view");
	assert.equal(lean.length, 2, "lean view omits prior transcript");
	assert.match(lean[1].content, /Routine wake:/);

	// After the Copy: wake ends quietly, a user turn >1h after ok2 still crosses the full-view cold gap.
	msgs.push(asst("stop", "·", t0 + 47 * MIN));
	msgs.push(usr("hi again", t0 + 76 * MIN));
	assert.equal(coldLimit(msgs), 7);
});

test("cold or post-lean (report)/(fyi) tells run lean while warm full-view tells and (ask) tells keep full view", () => {
	const t0 = 1_700_000_000_000;
	const report = '[Dec 27, 2026 at 6:42 PM · third person: from artifact 17437 "Log", not the user] (report) PR merged';
	const fyi = '[Dec 27, 2026 at 6:43 PM · third person: from artifact 17437 "Log", not the user] (fyi) deploy note';
	const ask = '[Dec 27, 2026 at 6:44 PM · third person: from artifact 17437 "Log", not the user] (ask) please check';
	const job = "[Dec 27, 2026 at 6:40 PM · third person: from Rexcel jobs, not the user] [job · 18:40:00 · check] done: DONE";

	// Warm full-view: (report) and (fyi) stay full-view (cheap warm cache hit).
	const warmBase: any[] = [
		sys({ keys: "k1" }, t0),
		usr("turn 1", t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
	];
	assert.equal(leanView([...warmBase, usr(report, t0 + 20 * MIN)]), undefined);
	assert.equal(leanView([...warmBase, usr(fyi, t0 + 20 * MIN)]), undefined);

	// Cold full-view (>1h idle): (report) and (fyi) run lean and do not reset the cold gap clock; (ask) stays full-view.
	const coldReport = [...warmBase, usr(report, t0 + 2 * MIN + COLD_GAP_MS + 5 * MIN)];
	assert.ok(leanView(coldReport), "cold (report) should run lean");
	assert.ok(leanView([...warmBase, usr(fyi, t0 + 2 * MIN + COLD_GAP_MS + 5 * MIN)]), "cold (fyi) should run lean");
	assert.equal(leanView([...warmBase, usr(ask, t0 + 2 * MIN + COLD_GAP_MS + 5 * MIN)]), undefined, "(ask) keeps full view");

	// Cold (report) does not reset the full-view cold gap clock for a subsequent user turn.
	const afterColdReport = [
		...coldReport,
		asst("stop", "·", t0 + 2 * MIN + COLD_GAP_MS + 6 * MIN),
		usr("user back", t0 + 2 * MIN + COLD_GAP_MS + 10 * MIN),
	];
	assert.equal(coldLimit(afterColdReport), 5);

	// Immediately after a lean wake (even if last full-view was <1h ago): (report)/(fyi) stay lean; (ask) keeps full view.
	const postLeanBase = [...warmBase, usr(job, t0 + 10 * MIN), asst("stop", "·", t0 + 11 * MIN)];
	assert.ok(leanView([...postLeanBase, usr(report, t0 + 12 * MIN)]), "post-lean (report) stays lean");
	assert.ok(leanView([...postLeanBase, usr(fyi, t0 + 12 * MIN)]), "post-lean (fyi) stays lean");
	assert.equal(leanView([...postLeanBase, usr(ask, t0 + 12 * MIN)]), undefined, "post-lean (ask) keeps full view");

	// First turn in a conversation (no prior full-view turn): (report) runs lean.
	assert.ok(leanView([sys({ keys: "k1" }, t0), usr(report, t0 + 1 * MIN)]));
});

test("short cold-gap threads still refresh snapshotted liveSections once and hold prefix across warm follow-ups", async () => {
	const t0 = 1_700_000_000_000;
	let harnessVal = "<harness>\nv2\n</harness>";
	let calls = 0;
	const h = viewHook({
		leanSections: () => {
			calls++;
			return { harness: harnessVal, pinned: "<pinned>\nnew-pin\n</pinned>", "pinned-changes": null };
		},
	});
	const api = { conversationId: "267519", entries: async () => ({ items: [] }) } as any;
	const msgs: any[] = [
		sys({ harness: "<harness>\nv1\n</harness>", pinned: "<pinned>\nold-pin\n</pinned>", "pinned-changes": "old-diff" }, t0),
		usr("short turn", t0 + 1 * MIN),
		asst("stop", "ok", t0 + 2 * MIN),
		usr("back after cold gap", t0 + 2 * MIN + COLD_GAP_MS + 5 * MIN),
	];
	assert.equal(boundary(msgs), -1, "short conversation stays below trimKeep");
	const r1 = (await (h.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 1);
	assert.equal(r1.messages[0].sections.harness, "<harness>\nv2\n</harness>");
	assert.equal(r1.messages[0].sections.pinned, "<pinned>\nnew-pin\n</pinned>");
	assert.equal("pinned-changes" in r1.messages[0].sections, false);

	// Warm follow-up reuses the exact snapshot without calling liveSections again.
	harnessVal = "<harness>\nv3\n</harness>";
	msgs.push(asst("stop", "ok2", t0 + 2 * MIN + COLD_GAP_MS + 6 * MIN), usr("warm follow-up", t0 + 2 * MIN + COLD_GAP_MS + 8 * MIN));
	const r2 = (await (h.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 1);
	assert.deepEqual(r2.messages.slice(0, r1.messages.length), r1.messages);
});

test("frozenSection holds shown text while warm and refreshes on fresh or keep() false", () => {
	// Tagged section frozen while warm
	assert.equal(
		frozenSection({ name: "harness", shown: { harness: "<harness>\nold text\n</harness>" }, fresh: false, compute: () => "new text" }),
		"old text",
	);
	// Untagged section frozen while warm
	assert.equal(
		frozenSection({ name: "preamble", shown: { preamble: "old preamble" }, fresh: false, tag: false, compute: () => "new preamble" }),
		"old preamble",
	);
	// Refreshes when fresh === true (compaction / reset)
	assert.equal(
		frozenSection({ name: "harness", shown: { harness: "<harness>\nold text\n</harness>" }, fresh: true, compute: () => "new text" }),
		"new text",
	);
	// Refreshes when keep() returns false (e.g. model switch)
	assert.equal(
		frozenSection({
			name: "harness",
			shown: { harness: "<harness>\nModel: Gemini 4 Neon\n</harness>" },
			fresh: false,
			compute: () => "Model: Opus",
			keep: (s) => s.includes("Model: Opus"),
		}),
		"Model: Opus",
	);
	// Computes when not yet shown
	assert.equal(frozenSection({ name: "harness", shown: {}, fresh: false, compute: () => "initial" }), "initial");
});

test("viewHook persists snapshots across simulated server restart and intervening lean wakes", async () => {
	const t0 = 1_700_000_000_000;
	const backing = new Map<number, ViewSnapRecord>();
	const store: ViewSnapStore = {
		get: (cid) => backing.get(cid),
		set: (cid, v) => { backing.set(cid, structuredClone(v)); },
		del: (cid) => { backing.delete(cid); },
	};
	let keysVal = "<keys>\nk1\n</keys>";
	let calls = 0;
	const makeHook = () => viewHook({
		leanSections: () => {
			calls++;
			return { pinned: "<pinned>\np1\n</pinned>", "pinned-changes": null, keys: keysVal };
		},
		store,
	});
	const api = { conversationId: "25243", entries: async () => ({ items: [] }) } as any;
	const msgs: any[] = [
		sys({ keys: "old", pinned: "ancient" }, t0),
		usr(pad(15_000), t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
		usr("back after cold gap", t0 + 2 * MIN + COLD_GAP_MS + 5 * MIN),
	];

	// First server instance takes full snapshot at cold gap.
	const h1 = makeHook();
	const r1 = (await (h1.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 1);
	assert.equal(r1.messages[0].sections.keys, "<keys>\nk1\n</keys>");

	// Mid-session keys mutation + intervening lean wake.
	keysVal = "<keys>\nk2\n</keys>";
	msgs.push(
		asst("stop", "ok2", t0 + 2 * MIN + COLD_GAP_MS + 6 * MIN),
		usr("[job · 19:05 · check] done", t0 + 2 * MIN + COLD_GAP_MS + 7 * MIN),
	);
	const rLean = (await (h1.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 2, "lean wake takes its own fresh snapshot");
	assert.equal(rLean.messages[0].sections.keys, "<keys>\nk2\n</keys>");
	msgs.push(
		asst("stop", "·", t0 + 2 * MIN + COLD_GAP_MS + 8 * MIN),
		usr("warm follow-up after deploy", t0 + 2 * MIN + COLD_GAP_MS + 10 * MIN),
	);

	// Simulated server restart: brand-new viewHook instance shares only persisted store.
	const h2 = makeHook();
	const r2 = (await (h2.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 2, "restart must reuse persisted full snapshot without calling leanSections");
	assert.equal(r2.messages[0].sections.keys, "<keys>\nk1\n</keys>");
	assert.deepEqual(r2.messages[0], r1.messages[0], "leading system message stays byte-identical across restart");

	// Next cold gap advances cut and refreshes to k2 cleanly.
	msgs.push(
		asst("stop", "ok3", t0 + 2 * MIN + COLD_GAP_MS + 11 * MIN),
		usr("after second cold gap", t0 + 2 * MIN + 2 * COLD_GAP_MS + 20 * MIN),
	);
	const r3 = (await (h2.handlers as any).beforeRequest({ messages: msgs }, api, {})) as any;
	assert.equal(calls, 3);
	assert.equal(r3.messages[0].sections.keys, "<keys>\nk2\n</keys>");
});

test("buildView collapses completed routine-turn tool chains/images while keeping full-view prefixes byte-identical", () => {
	const t0 = 1_700_000_000_000;
	const imgResult = (id: string, ts: number) => ({
		role: "toolResult",
		toolCallId: id,
		toolName: "read",
		content: [{ type: "image", data: "A".repeat(200_000), mimeType: "image/png" }],
		timestamp: ts,
	});
	const base: any[] = [
		sys({ keys: "k1" }, t0),
		usr("full turn 1", t0 + 1 * MIN),
		asst("toolUse", "", t0 + 1 * MIN + 5_000, "full_c1"),
		tres("full_c1", "full result 1", t0 + 1 * MIN + 10_000),
		asst("stop", "full answer 1", t0 + 2 * MIN),
	];
	const v1 = buildView(base);

	// Completed routine lean turn with giant PNG toolResult + thinking, followed by full turn 2.
	const withLean: any[] = [
		...base,
		usr("[job · 19:40 · render] DONE", t0 + 5 * MIN),
		{
			role: "assistant",
			stopReason: "toolUse",
			content: [
				{ type: "thinking", thinking: "inspecting screenshots" },
				{ type: "toolCall", id: "lean_c1", name: "read", arguments: { path: "shot.png" } },
			],
			timestamp: t0 + 5 * MIN + 5_000,
		},
		imgResult("lean_c1", t0 + 5 * MIN + 10_000),
		asst("stop", "checked screenshot ok", t0 + 6 * MIN),
		usr("full turn 2", t0 + 8 * MIN),
	];
	const v2 = buildView(withLean, (id) => (id === "lean_c1" ? 426126 : undefined));

	// Prior full-view prefix stays byte-identical (0 warm cache bust).
	assert.deepEqual(v2.slice(0, v1.length), v1);
	// Giant image toolResult and thinking from completed lean turn are collapsed; trigger and final reply stay verbatim.
	assert.equal(v2.some((m: any) => m.role === "toolResult" && m.toolCallId === "lean_c1"), false);
	const serialized = JSON.stringify(v2);
	assert.ok(serialized.includes("[earlier tools: 1 (read; e426126), tools.history reads them]"));
	assert.ok(serialized.includes("checked screenshot ok"));
	assert.equal(serialized.includes("inspecting screenshots"), false);
	assert.equal(serialized.includes("A".repeat(1000)), false);

	// Subsequent full turn 3 keeps v2 prefix byte-identical.
	const withNext = [...withLean, asst("stop", "full answer 2", t0 + 9 * MIN), usr("full turn 3", t0 + 10 * MIN)];
	const v3 = buildView(withNext, (id) => (id === "lean_c1" ? 426126 : undefined));
	assert.deepEqual(v3.slice(0, v2.length), v2);

	// An escalated routine turn (user joined mid-tool-loop) is NOT collapsed.
	const escalated: any[] = [
		...base,
		usr("[job · 19:50 · build] DONE", t0 + 12 * MIN),
		asst("toolUse", "", t0 + 12 * MIN + 5_000, "esc_c1"),
		tres("esc_c1", "escalated tool output", t0 + 12 * MIN + 10_000),
		usr("wait stop and explain that output", t0 + 12 * MIN + 12_000),
		asst("stop", "here is the explanation", t0 + 13 * MIN),
		usr("next turn", t0 + 14 * MIN),
	];
	const vEsc = buildView(escalated);
	assert.ok(vEsc.some((m: any) => m.role === "toolResult" && m.toolCallId === "esc_c1"));
});

test("pinnedLivePatch clears obsolete pins on initialized-empty (undefined) and preserves them before import (null)", () => {
	const t0 = 1_700_000_000_000;
	assert.deepEqual(pinnedLivePatch(null), {}, "before import: omit keys");
	assert.deepEqual(pinnedLivePatch(undefined), { pinned: null, "pinned-changes": null }, "initialized-empty: clear both");
	assert.deepEqual(pinnedLivePatch("core"), { pinned: "<pinned>\ncore\n</pinned>", "pinned-changes": null });

	const msgs: any[] = [
		sys({ pinned: "<pinned>\nold-room-pin\n</pinned>", "pinned-changes": "old-diff", keys: "k1" }, t0),
		usr("turn 1", t0 + 1 * MIN),
		asst("stop", "ok", t0 + 2 * MIN),
		usr("back after cold gap", t0 + 2 * MIN + COLD_GAP_MS + 5 * MIN),
	];
	// Cold gap with last pin removed (undefined) clears both pinned and pinned-changes.
	const vCleared = buildView(msgs, undefined, pinnedLivePatch(undefined));
	assert.equal("pinned" in vCleared[0].sections, false);
	assert.equal("pinned-changes" in vCleared[0].sections, false);
	// Cold gap before import (null) preserves existing pinned and pinned-changes.
	const vPreImport = buildView(msgs, undefined, pinnedLivePatch(null));
	assert.equal(vPreImport[0].sections.pinned, "<pinned>\nold-room-pin\n</pinned>");
	assert.equal(vPreImport[0].sections["pinned-changes"], "old-diff");
	// Lean wake with last pin removed (undefined) also clears both keys.
	const leanMsgs = [
		sys({ pinned: "<pinned>\nold-room-pin\n</pinned>", "pinned-changes": "old-diff", keys: "k1" }, t0),
		usr("[event · daily round] check", t0 + 1 * MIN),
	];
	const vLeanCleared = leanView(leanMsgs, pinnedLivePatch(undefined))!;
	assert.equal("pinned" in vLeanCleared[0].sections, false);
	assert.equal("pinned-changes" in vLeanCleared[0].sections, false);
});
