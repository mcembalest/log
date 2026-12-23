import test from "node:test";
import assert from "node:assert/strict";
import { compactionHook, compactionText, HISTORY_LINE, threadTodos, todoBrief, verbatimBlock } from "./compaction.ts";

test("verbatimBlock excludes non-the user relays and strips any embedded <recall> blocks while keeping the user's words verbatim", () => {
	const entries = [
		{ kind: "log.user", data: { text: "[From Claude Code on laptop] giant automated relay\n" + "x".repeat(8000), at: 1_700_000_000_000 } },
		{ kind: "log.user", data: { text: "keep context lean during holiday break\n\n<recall>\nstale\n</recall>", at: 1_700_000_060_000, from: "MacBook" } },
		{ kind: "log.third", data: { text: "from another thread" } },
		{ kind: "log.user", data: { text: "[Handoff] old handoff text", at: 1_700_000_120_000 } },
	];
	const b = verbatimBlock(entries);
	assert.equal(b.messages, 1);
	assert.equal(b.kept, 1);
	assert.equal(b.omitted, 0);
	assert.match(b.text, /keep context lean during holiday break/);
	assert.doesNotMatch(b.text, /From Claude Code/);
	assert.doesNotMatch(b.text, /<recall>/);
	assert.doesNotMatch(b.text, /Handoff/);
});

test("todoBrief caps verbose fields and threadTodos deduplicates open owned items", () => {
	const long = "a".repeat(400);
	const line = todoBrief({ id: "t1", status: "active", text: long, next: long });
	assert.ok(line.length < 530);
	assert.match(line, /…/);

	const mine = threadTodos({
		cid: 29753,
		rootId: 1,
		main: [
			{ id: "a", owner: "29753", status: "active", text: "open" },
			{ id: "b", owner: "29753", status: "done", text: "closed" },
			{ id: "c", owner: "17437", status: "active", text: "other" },
		],
		own: [
			{ id: "a", status: "active", text: "dup" },
			{ id: "d", status: "pending", text: "local" },
		],
	});
	assert.deepEqual(mine.map((x: any) => x.id), ["a", "d"]);
});

test("compactionHook declines mid-turn threshold compaction and falls back safely on text error", async () => {
	const h = compactionHook({
		text: () => { throw new Error("boom"); },
		midTurn: (cid) => Number(cid) === 99,
	});
	const decBusy = await (h.handlers as any).beforeCompact({ reason: "threshold" }, { conversationId: "99" }, {});
	assert.deepEqual(decBusy, { kind: "decline" });

	const decIdle = await (h.handlers as any).beforeCompact({ reason: "threshold" }, { conversationId: "1" }, {});
	assert.deepEqual(decIdle, { kind: "summary", summary: HISTORY_LINE });
	assert.match(compactionText({ todos: [], entries: [] }), /Open todos owned by this thread: none\./);
});
