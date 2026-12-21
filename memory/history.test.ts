import { test } from "node:test";
import assert from "node:assert/strict";
import { historyTool } from "./history.ts";

const makeHarness = (rows: any[]) => ({
	conversation: async () => ({
		entries: async (opts: any = {}, limit = 500) => {
			let list = rows.slice();
			if (opts.minEntryId !== undefined) list = list.filter((e) => e.id >= opts.minEntryId);
			if (opts.maxEntryId !== undefined) list = list.filter((e) => e.id <= opts.maxEntryId);
			if (opts.order === "descending") list.reverse();
			return { items: list.slice(0, limit), next: undefined };
		},
	}),
});

const SAMPLE = [
	{ id: 1, kind: "log.user", data: { text: "first ask", at: 1000 } },
	{ id: 2, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "first answer" }], timestamp: 2000 }] },
	{ id: 3, kind: "log.user", data: { text: "before compaction detail", at: 3000 } },
	{ id: 4, kind: "pi.compaction", model: [{ role: "user", content: [{ type: "text", text: "summary" }], timestamp: 4000 }] },
	{ id: 5, kind: "log.user", data: { text: "after compaction ask", at: 5000 } },
	{ id: 6, kind: "pi.reset", model: [{ role: "user", content: [{ type: "text", text: "handoff pivot" }], timestamp: 6000 }] },
	{ id: 7, kind: "log.user", data: { text: "after handoff ask", at: 7000 } },
];

test("history tail reads entries just before the newest compaction or reset", async () => {
	const tool = historyTool({ harness: () => makeHarness(SAMPLE) });
	const res: any = await tool.execute({ tail: 2 }, { conversationId: 1 } as any, {} as any);
	assert.deepEqual(res.structuredOutput.entries.map((e: any) => e.id), [4, 5]);
});

test("history around returns neighboring entries around id", async () => {
	const tool = historyTool({ harness: () => makeHarness(SAMPLE) });
	const res: any = await tool.execute({ id: 3, full: true, around: 1 }, { conversationId: 1 } as any, {} as any);
	assert.deepEqual(res.structuredOutput.entries.map((e: any) => e.id), [2, 3, 4]);
	assert.equal(res.structuredOutput.entry.id, 3);
});

test("history before bounds search and kind reset finds pi.reset", async () => {
	const tool = historyTool({ harness: () => makeHarness(SAMPLE) });
	const r1: any = await tool.execute({ query: "ask", before: 5 }, { conversationId: 1 } as any, {} as any);
	assert.deepEqual(r1.structuredOutput.matches.map((m: any) => m.id), [1]);
	const r2: any = await tool.execute({ kind: "reset" }, { conversationId: 1 } as any, {} as any);
	assert.deepEqual(r2.structuredOutput.matches.map((m: any) => m.id), [6]);
});
