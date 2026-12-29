import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { change } from "../server/config.ts";
import { set } from "../server/state.ts";
import { startFlow } from "./daily-flow.ts";
import { dayStartMs, localDay } from "../server/organs.ts";
import { read, triggers } from "./flow.ts";

const DAY = 86_400_000;

const setupFlowHome = () => {
	const dir = mkdtempSync(join(tmpdir(), "usage-flow-test-"));
	mkdirSync(join(dir, "jobs"), { recursive: true });
	const db = new DatabaseSync(join(dir, "log.sqlite"));
	db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, record TEXT NOT NULL)`);
	return {
		dir,
		db,
		cleanup: () => {
			db.close();
			rmSync(dir, { recursive: true, force: true });
		},
	};
};

test("daily flow needs an explicit Usage thread before running or scheduling work", () => {
	const { dir: home, cleanup } = setupFlowHome();
	try {
		// A completed report prevents a real render in the enabled case, regardless of local time.
		set("flow", localDay(), {}, home);
		const opts = { dir: home, home, harness: { conversation: async () => assert.fail("unexpected wake") }, ctx };
		assert.equal(startFlow(opts), undefined);
		change({ set: { "organs.usage": 7 } }, "test", home);
		const timer = startFlow(opts);
		assert.ok(timer);
		clearInterval(timer);
	} finally {
		cleanup();
	}
});

test("flow.read + triggers: folded daily wakes with real work are not flagged as found nothing", () => {
	const { dir, db, cleanup } = setupFlowHome();
	try {
		const now = dayStartMs(localDay(Date.now())) + 12 * 3_600_000;
		const today = dayStartMs(localDay(now));
		const insert = db.prepare("INSERT INTO entries (id, conversation_id, record) VALUES (?, ?, ?)");
		let id = 2800;

		// Thread 50001: 3 daily wakes over last 7 days, all ended '·', each edited a file + sent a tell.
		for (let i = 1; i <= 3; i++) {
			const at = today - i * DAY + 3_600_000;
			insert.run(id++, 50001, JSON.stringify({ kind: "log.event", data: { at, text: "[event · daily round] check" } }));
			insert.run(
				id++,
				50001,
				JSON.stringify({
					kind: "pi.assistant",
					model: [
						{
							timestamp: at + 1000,
							stopReason: "toolUse",
							usage: { cost: { total: 1.1 } },
							content: [{ type: "toolCall", name: "edit", arguments: { path: "foo.ts" } }],
						},
					],
				}),
			);
			insert.run(
				id++,
				50001,
				JSON.stringify({
					kind: "pi.assistant",
					model: [
						{
							timestamp: at + 2000,
							stopReason: "stop",
							usage: { cost: { total: 0.2 } },
							content: [{ type: "text", text: "·" }],
						},
					],
				}),
			);
		}

		// Thread 50002: 3 daily wakes over last 7 days, all ended '·' with only read-only checks.
		for (let i = 1; i <= 3; i++) {
			const at = today - i * DAY + 7_200_000;
			insert.run(id++, 50002, JSON.stringify({ kind: "log.event", data: { at, text: "[event · daily round] check" } }));
			insert.run(
				id++,
				50002,
				JSON.stringify({
					kind: "pi.assistant",
					model: [
						{
							timestamp: at + 1000,
							stopReason: "toolUse",
							usage: { cost: { total: 0.9 } },
							content: [{ type: "toolCall", name: "read", arguments: { path: "README.md" } }],
						},
					],
				}),
			);
			insert.run(
				id++,
				50002,
				JSON.stringify({
					kind: "pi.assistant",
					model: [
						{
							timestamp: at + 2000,
							stopReason: "stop",
							usage: { cost: { total: 0.1 } },
							content: [{ type: "text", text: "·" }],
						},
					],
				}),
			);
		}

		const data = read(dir, today - 14 * DAY, today + DAY);
		const workedTurns = data.turns.filter((t) => t.c === 50001);
		const idleTurns = data.turns.filter((t) => t.c === 50002);
		assert.equal(workedTurns.length, 3);
		assert.equal(workedTurns.every((t) => t.folded && t.worked), true);
		assert.equal(idleTurns.length, 3);
		assert.equal(idleTurns.every((t) => t.folded && !t.worked), true);

		const notes = triggers(data, now, "/tmp/flow.png");
		const wakeNote = notes.find((n) => n.includes("daily wakes that cost money and found nothing"));
		assert.ok(wakeNote, "expected idle read-only thread to trigger daily wake note");
		assert.match(wakeNote, /thread 50002/);
		assert.doesNotMatch(wakeNote, /thread 50001/);
	} finally {
		cleanup();
	}
});

test("flow.triggers: talk trigger separates empty folded turns from productive folded turns", () => {
	const now = dayStartMs(localDay(Date.now())) + 12 * 3_600_000;
	const today = dayStartMs(localDay(now));
	const data = {
		msgs: [],
		calls: [],
		jobs: [],
		turns: [
			// Prior 7 days: $10 talk
			{ t: today - 10 * DAY, c: 25243, cost: 10, folded: false, worked: true, cls: "talk", src: "main" },
			// Current 7 days: $30 talk — 2 folded turns, 1 worked + 1 empty
			{ t: today - 2 * DAY, c: 25243, cost: 20, folded: true, worked: true, cls: "talk", src: "main" },
			{ t: today - 1 * DAY, c: 25243, cost: 10, folded: true, worked: false, cls: "talk", src: "main" },
		],
	};
	const notes = triggers(data, now, "/tmp/flow.png");
	const talkNote = notes.find((n) => n.includes("talk-triggered turns"));
	assert.ok(talkNote, "expected talk trigger to fire");
	assert.match(talkNote, /2 turns, 2 folded \(1 empty\)/);
});
