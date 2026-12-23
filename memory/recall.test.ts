import test from "node:test";
import assert from "node:assert/strict";
import { selectDiverse, shouldSkipRecall, withRecall } from "./recall.ts";

test("shouldSkipRecall skips short replies, todo gate clicks, and agent relays", () => {
	assert.equal(shouldSkipRecall("ok thanks"), true);
	assert.equal(shouldSkipRecall("[todo pin-core] Do it right now"), true);
	assert.equal(shouldSkipRecall("[From Claude Code on laptop] please check this file"), true);
	assert.equal(shouldSkipRecall("[Handoff] continuing work on context management"), true);
	assert.equal(shouldSkipRecall("Can we check how recall handles duplicate topics today?"), false);
});

test("selectDiverse caps memory hits to 1 per topic unless exceptional and deduplicates near-identical the user hits", () => {
	const v1 = new Float32Array([1, 0, 0]);
	const v1Near = new Float32Array([0.98, 0.199, 0]); // dot = 0.98 >= 0.90
	const v2 = new Float32Array([0, 1, 0]);
	const ranked = [
		{ kind: "memory", ref: "projects/log", text: "para A about recall", p: 0.92 },
		{ kind: "memory", ref: "projects/log", text: "para B about recall (mediocre)", p: 0.74 },
		{ kind: "memory", ref: "projects/log", text: "para C about recall (exceptional)", p: 0.91 },
		{ kind: "memory", ref: "projects/log", text: "para D third from same topic", p: 0.90 },
		{ kind: "memory", ref: "infra", text: "para E infra", p: 0.80 },
		{ kind: "max", ref: "e100", text: "check context bloat across threads", p: 0.93, v: v1 },
		{ kind: "max", ref: "e101", text: "please check context bloat across threads", p: 0.90, v: v1Near },
		{ kind: "max", ref: "e102", text: "ap company break starts tomorrow", p: 0.85, v: v2 },
	];
	const picked = selectDiverse(ranked);
	const mem = picked.filter((x) => x.kind === "memory");
	const max = picked.filter((x) => x.kind === "max");
	assert.deepEqual(
		mem.map((x) => x.text),
		["para A about recall", "para C about recall (exceptional)", "para E infra"],
	);
	assert.deepEqual(
		max.map((x) => x.ref),
		["e100", "e102"],
	);
});

test("withRecall appends cleanly to string or content array", () => {
	assert.equal(withRecall("hello", "\n\n<recall>x</recall>"), "hello\n\n<recall>x</recall>");
	assert.deepEqual(withRecall([{ type: "text", text: "hi" }], "\n<recall>y</recall>"), [{ type: "text", text: "hi\n<recall>y</recall>" }]);
});
