import test from "node:test";
import assert from "node:assert/strict";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { boundary, buildView, currentTurnStart, KEEP, STEP } from "./view.ts";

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

test("boundary stays frozen across a multi-step tool loop that crosses STEP", () => {
	const msgs: any[] = [
		sys({ keys: "k1" }, 1),
		usr(pad(35_000), 2),
		asst("stop", "ok1", 3),
		usr(pad(44_000), 4),
		asst("stop", "ok2", 5),
		usr(pad(40_000), 6),
		asst("stop", "ok3", 7),
		usr("start turn", 8),
	];
	assert.equal(currentTurnStart(msgs), 7);
	const b0 = boundary(msgs);
	assert.ok(b0 > 0);
	const v0 = buildView(msgs);

	// Add 80k tokens of in-flight tool loops + a mid-turn steer (well past STEP)
	msgs.push(asst("toolUse", "", 9, "c1"), tres("c1", pad(30_000), 10));
	msgs.push(asst("toolUse", "", 11, "c2"), tres("c2", pad(30_000), 12));
	msgs.push(usr("mid-turn steer", 13));
	msgs.push(asst("toolUse", "", 14, "c3"), tres("c3", pad(20_000), 15));

	assert.equal(currentTurnStart(msgs), 7);
	assert.equal(boundary(msgs), b0);
	const v1 = buildView(msgs);
	// Prefix up to v0.length is byte-for-byte identical: 100% KV cache hit mid-turn.
	assert.deepEqual(v1.slice(0, v0.length), v0);
});

test("advancing boundary across system updates never mutates out[0] and preserves latest sections", () => {
	const toolA = { name: "a", description: "A", parameters: { type: "object" } };
	const toolB = { name: "b", description: "B", parameters: { type: "object" } };
	const msgs: any[] = [
		sys({ keys: "k1", standing: "s1" }, 1, [toolA]),
		usr(pad(50_000), 2),
		asst("stop", "ok1", 3),
		sys({ keys: "k2" }, 4),
		usr(pad(50_000), 5),
		asst("stop", "ok2", 6),
		sys({ keys: "k3" }, 7, [toolB]),
		usr(pad(50_000), 8),
		asst("stop", "ok3", 9),
		usr(pad(50_000), 10),
		asst("stop", "ok4", 11),
		usr("turn now", 12),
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
	assert.equal(STEP, 40_000);
});
