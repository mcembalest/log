import test from "node:test";
import assert from "node:assert/strict";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { boundary, buildView, COLD_GAP_MS, coldLimit, currentTurnStart, KEEP, leanView, viewHook } from "./view.ts";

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
	const v0 = buildView(msgs);
	// Old big tool result before boundary is stubbed on the cold reload
	const tr = v0.find((m) => m.role === "toolResult" && m.toolCallId === "c1");
	assert.match(tr.content[0].text, /left out of view/);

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
	const v1 = buildView(msgs);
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

test("advancing boundary across system updates never mutates out[0] and preserves latest sections", () => {
	const t0 = 1_700_000_000_000;
	const toolA = { name: "a", description: "A", parameters: { type: "object" } };
	const toolB = { name: "b", description: "B", parameters: { type: "object" } };
	const msgs: any[] = [
		sys({ keys: "k1", standing: "s1" }, t0, [toolA]),
		usr(pad(50_000), t0 + 1 * MIN),
		asst("stop", "ok1", t0 + 2 * MIN),
		sys({ keys: "k2" }, t0 + 3 * MIN),
		usr(pad(50_000), t0 + 4 * MIN),
		asst("stop", "ok2", t0 + 5 * MIN),
		sys({ keys: "k3" }, t0 + 6 * MIN, [toolB]),
		usr(pad(50_000), t0 + 7 * MIN),
		asst("stop", "ok3", t0 + 8 * MIN),
		usr(pad(50_000), t0 + 9 * MIN),
		asst("stop", "ok4", t0 + 10 * MIN),
		// Cold gap so boundary advances across the system updates
		usr("turn now", t0 + 10 * MIN + COLD_GAP_MS + 10 * MIN),
	];
	const v = buildView(msgs);
	assert.deepEqual(v[0], msgs[0]);
	const sysMsgs = v.filter((m) => m.role === "system");
	assert.equal(sysMsgs.length, 2);
	assert.deepEqual(sysMsgs[1].sections, { keys: "k3" });
	assert.deepEqual(sysMsgs[1].toolsAdded, [toolB]);
	const effRaw = getCurrentSystemMessage(msgs.filter((m) => m.role === "system") as any);
	const effView = getCurrentSystemMessage(sysMsgs as any);
	assert.deepEqual(effView?.sections, effRaw?.sections);
	assert.deepEqual(effView?.toolsAdded, effRaw?.toolsAdded);
	assert.equal(KEEP, 40_000);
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

	// Regular third-person tells are NOT routine triggers on their own.
	assert.equal(leanView([...msgs.slice(0, -1), usr(tellMsg, t0 + 46 * MIN)]), undefined);

	// Job wake during idle does not reset full-view cold gap clock.
	msgs.push(asst("stop", "·", t0 + 47 * MIN), usr("hi again", t0 + 76 * MIN));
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
