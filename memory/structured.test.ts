import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { keysTool, openKeys } from "./keys.ts";
import { deleteTopic, memoryDb, memoryTool, onTopicWrite, writeTopic } from "./memtable.ts";
import { standingTool } from "./standing.ts";

test("keysTool emits schema-valid structuredOutput and outcome-aware subject", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-keys-"));
	try {
		const db = openKeys(join(dir, "log.sqlite"));
		db.exec("CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL)");
		const tool = keysTool({ db }) as any;
		const validator = compile(tool.structuredOutputSchema);

		const res = await tool.execute(
			{ set: [{ name: "k1", kind: "constraint", value: "use bun", scope: "log" }] },
			{ conversationId: 17437 },
			{},
		);
		assert.equal(validator.check(res.structuredOutput), true);
		assert.equal(res.structuredOutput.count, 1);
		assert.equal(res.structuredOutput.keys[0].name, "k1");
		assert.deepEqual(tool.subject({ set: [{ name: "k1" }] }, { structuredOutput: res.structuredOutput }), {
			action: "set",
			names: ["k1"],
			count: 1,
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("memoryTool emits schema-valid structuredOutput across write/read/list/search/delete", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-mem-"));
	try {
		const db = memoryDb(dir);
		const tool = memoryTool({ db }) as any;
		const validator = compile(tool.structuredOutputSchema);

		const w = await tool.execute(
			{ write: { topic: "infra/test", text: "hello world", cites: [42] } },
			{ conversationId: 17437 },
			{},
		);
		assert.equal(validator.check(w.structuredOutput), true);
		assert.equal(w.structuredOutput.action, "write");
		assert.equal(w.structuredOutput.topic, "infra/test");
		assert.equal(tool.subject({ write: { topic: "infra/test" } }, { structuredOutput: w.structuredOutput }).version, w.structuredOutput.version);

		const r = await tool.execute({ read: "infra/test" }, { conversationId: 17437 }, {});
		assert.equal(validator.check(r.structuredOutput), true);
		assert.equal(r.structuredOutput.found, true);
		assert.equal(r.structuredOutput.text, "hello world");

		const l = await tool.execute({ list: true }, { conversationId: 17437 }, {});
		assert.equal(validator.check(l.structuredOutput), true);
		assert.equal(l.structuredOutput.topics.length, 1);

		const s = await tool.execute({ search: "hello" }, { conversationId: 17437 }, {});
		assert.equal(validator.check(s.structuredOutput), true);
		assert.equal(s.structuredOutput.hits.length, 1);

		const d = await tool.execute({ delete: "infra/test", cites: [43] }, { conversationId: 17437 }, {});
		assert.equal(validator.check(d.structuredOutput), true);
		assert.equal(d.structuredOutput.action, "delete");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("standingTool list emits schema-valid structuredOutput", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-stand-"));
	try {
		const tool = standingTool({ harness: () => ({}), home: dir }) as any;
		const validator = compile(tool.structuredOutputSchema);

		const res = await tool.execute({ list: true }, { conversationId: 17437 }, {});
		assert.equal(validator.check(res.structuredOutput), true);
		assert.equal(res.structuredOutput.action, "list");
		assert.deepEqual(res.structuredOutput.asks, []);
		assert.deepEqual(tool.subject({ list: true }, { structuredOutput: res.structuredOutput }), { action: "list", count: 0 });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("onTopicWrite fires on committed writes and deletes, skips conflicts, isolates throws, and unsubscribes", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-mem-hook-"));
	const events: Array<{ topic: string; version: number }> = [];
	const offThrow = onTopicWrite(() => {
		throw new Error("boom");
	});
	const off = onTopicWrite((topic, version) => {
		events.push({ topic, version });
	});
	try {
		const db = memoryDb(dir);
		const w1 = writeTopic(db, { topic: "goals/index", text: "- **Austrian citizenship**", by: "max" });
		assert.equal(w1.conflict, undefined);
		assert.equal(events.length, 1);
		assert.deepEqual(events[0], { topic: "goals/index", version: w1.version });

		// Base-version conflict must NOT emit
		const conflict = writeTopic(db, { topic: "goals/index", text: "stale", by: "max", base: 9999 });
		assert.equal(conflict.conflict, true);
		assert.equal(events.length, 1);

		// Delete delegates to writeTopic and emits
		const del = deleteTopic(db, { topic: "goals/index", by: "max" });
		assert.equal(del.conflict, undefined);
		assert.equal(events.length, 2);
		assert.deepEqual(events[1], { topic: "goals/index", version: del.version });

		// Unsubscribed listener receives no further events
		off();
		const w2 = writeTopic(db, { topic: "goals/index", text: "recreated", by: "max" });
		assert.equal(w2.conflict, undefined);
		assert.equal(events.length, 2);
	} finally {
		off();
		offThrow();
		rmSync(dir, { recursive: true, force: true });
	}
});
