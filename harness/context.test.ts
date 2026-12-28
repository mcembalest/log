import assert from "node:assert/strict";
import test from "node:test";
import { contextView } from "./context.ts";

const pad = (chars: number) => "x".repeat(chars);

test("contextView keeps completed lean wakes lean so scale stays ~1 and tools/rules are not shrunk", async () => {
	const t0 = 1_700_000_000_000;
	const messages: any[] = [
		{ role: "system", content: "", timestamp: t0, sections: { preamble: "You are Log.", pinned: "old-pin", "pinned-changes": pad(8_000), keys: "old-keys" } },
		{ role: "user", timestamp: t0 + 60_000, content: [{ type: "text", text: "build feature" }] },
		{ role: "assistant", timestamp: t0 + 120_000, stopReason: "toolUse", content: [{ type: "toolCall", id: "c0", name: "bash", arguments: { command: "ls" } }] },
		{ role: "toolResult", timestamp: t0 + 121_000, toolCallId: "c0", toolName: "bash", content: [{ type: "text", text: pad(800_000) }] },
		{ role: "assistant", timestamp: t0 + 180_000, stopReason: "stop", content: [{ type: "text", text: "built" }] },
		// Idle after a lean job wake: last call read ~13k tokens, while full transcript is ~200k+.
		{ role: "user", timestamp: t0 + 90 * 60_000, content: [{ type: "text", text: "[job · 07:21:37 · cel(10.011)] done: ok" }] },
		{ role: "assistant", timestamp: t0 + 91 * 60_000, stopReason: "stop", content: [{ type: "text", text: "·" }] },
	];
	const toolDesc = pad(16_000); // ~4k tokens of tool defs
	const conv = {
		id: 16685,
		context: async () => ({ messages, head: { id: 100 } }),
		agent: async () => ({ model: { id: "gemini-4-neon" }, tools: [{ name: "codemode", description: toolDesc, parameters: {} }] }),
		entries: async () => ({
			items: [
				{ kind: "pi.assistant", at: t0 + 91 * 60_000, model: [{ timestamp: t0 + 91 * 60_000, usage: { input: 5000, cacheRead: 0, cacheWrite: 0 } }] },
			],
		}),
	};

	const out = await contextView(conv, {}, {
		compactAt: 400_000,
		limit: 1_000_000,
		leanSections: () => ({ pinned: "live-pin", "pinned-changes": null, keys: "live-keys" }),
	});

	assert.equal(out.lean, true);
	assert.ok((out.fullEstimated ?? 0) > 150_000, `expected fullEstimated > 150k, got ${out.fullEstimated}`);
	assert.ok(out.estimated < 10_000, `expected lean estimated < 10k, got ${out.estimated}`);
	const toolsPart = out.parts.find((p: any) => p.key === "tools");
	assert.ok(toolsPart && toolsPart.tokens > 3_500, `expected tools tokens > 3500 (not shrunk by 20x), got ${toolsPart?.tokens}`);
	assert.equal(out.parts.some((p: any) => p.key === "rule:pinned-changes"), false, "cleared pinned-changes should not appear");
	const pinnedPart = out.parts.find((p: any) => p.key === "rule:pinned");
	assert.equal(pinnedPart?.text, "live-pin");
});

test("contextView stays full-view after a normal user turn (lean: false, no fullEstimated)", async () => {
	const t0 = 1_700_000_000_000;
	const messages: any[] = [
		{ role: "system", content: "", timestamp: t0, sections: { preamble: "You are Log." } },
		{ role: "user", timestamp: t0 + 60_000, content: [{ type: "text", text: "hi max here" }] },
		{ role: "assistant", timestamp: t0 + 70_000, stopReason: "stop", content: [{ type: "text", text: "hello!" }] },
	];
	const conv = {
		id: 1,
		context: async () => ({ messages, head: { id: 1 } }),
		agent: async () => ({ model: { id: "gemini-4-neon" }, tools: [] }),
		entries: async () => ({
			items: [{ kind: "pi.assistant", at: t0 + 70_000, model: [{ timestamp: t0 + 70_000, usage: { input: 200, cacheRead: 0, cacheWrite: 0 } }] }],
		}),
	};
	const out = await contextView(conv, {}, { compactAt: 400_000, limit: 1_000_000 });
	assert.equal(out.lean, false);
	assert.equal("fullEstimated" in out, false);
});

test("contextView preserves full readable text up to 16k chars, head+tail with metadata beyond 16k, and lists collapsed rest items", async () => {
	const t0 = 1_700_000_000_000;
	const mediumReply = `HEAD-MED ${"m".repeat(5_000)} TAIL-MED`;
	const hugeOutput = `HEAD-HUGE ${"h".repeat(25_000)} TAIL-HUGE`;
	const smallReplies = Array.from({ length: 65 }, (_, i) => ({
		role: "assistant",
		timestamp: t0 + (i + 3) * 1000,
		stopReason: "stop",
		content: [{ type: "text", text: `reply-${i}: ${"a".repeat(20 + i)}` }],
	}));
	const messages: any[] = [
		{ role: "system", content: "", timestamp: t0, sections: { preamble: "You are Log." } },
		{ role: "user", timestamp: t0 + 1000, content: [{ type: "text", text: "inspect context" }] },
		{ role: "assistant", timestamp: t0 + 2000, stopReason: "stop", content: [{ type: "text", text: mediumReply }] },
		{ role: "toolResult", timestamp: t0 + 2500, toolCallId: "c1", toolName: "codemode", content: [{ type: "text", text: hugeOutput }] },
		...smallReplies,
	];
	const conv = {
		id: 267519,
		context: async () => ({ messages, head: { id: 99 } }),
		agent: async () => ({ model: { id: "gemini-4-neon" }, tools: [] }),
		entries: async () => ({
			items: [{ kind: "pi.assistant", at: t0 + 70_000, model: [{ timestamp: t0 + 70_000, usage: { input: 10_000, cacheRead: 0, cacheWrite: 0 } }] }],
		}),
	};

	const out = await contextView(conv, {}, { compactAt: 400_000, limit: 1_000_000 });
	const saidPart = out.parts.find((p: any) => p.key === "said");
	assert.ok(saidPart, "expected said part");
	const medItem = saidPart.items.find((it: any) => it.text?.startsWith("HEAD-MED"));
	assert.ok(medItem, "expected medium reply item");
	assert.equal(medItem.text, mediumReply, "medium reply (~5k chars) must not be truncated");
	assert.equal(medItem.truncated, undefined);

	const restItem = saidPart.items.find((it: any) => it.rest);
	assert.ok(restItem, "expected collapsed smaller-ones tile");
	assert.equal(restItem.label, "7 smaller ones");
	assert.ok(restItem.text?.includes("reply-0:"), "collapsed rest tile should list its constituent items");

	const resPart = out.parts.find((p: any) => p.key === "results: codemode");
	assert.ok(resPart, "expected codemode toolResult part");
	const hugeItem = resPart.items[0];
	assert.equal(hugeItem.truncated, true);
	assert.equal(hugeItem.fullChars, hugeOutput.length);
	assert.ok(hugeItem.text.startsWith("HEAD-HUGE"), "huge item keeps head");
	assert.ok(hugeItem.text.endsWith("TAIL-HUGE"), "huge item keeps tail");
	assert.ok(hugeItem.text.includes("chars omitted"), "huge item marks omission explicitly");
});
