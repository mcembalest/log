import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEvents } from "./events.ts";

test("syncMacros: renamed closed job is not shadowed by a later dead job at its new address", async () => {
	const home = mkdtempSync(join(tmpdir(), "events-rename-"));
	try {
		let view = [{ block_id: "block:b1", label: ".11" }];
		const w = startEvents({
			home,
			listen: false,
			deliver: () => {},
			log: () => {},
			rex: undefined,
			onError: undefined,
			onOk: undefined,
			claude: undefined,
			exec: async (args: string[]) => (args.includes("session.view") ? JSON.stringify(view) : ""),
		});
		const formula = "> /clear | E49 task";
		w.store.write({
			id: "20261220-165801-.11",
			formula,
			kind: "agent",
			addr: ".11",
			block: "block:b1",
			set: 1000,
			outcome: "DONE",
			closed: 5000,
			closedBy: "DONE",
			runs: [],
			events: [],
		});
		w.store.write({
			id: "20261220-183951-.110",
			formula: "> other",
			kind: "agent",
			addr: ".110",
			block: "block:b2",
			set: 2000,
			outcome: "removed",
			closed: 3000,
			closedBy: "removed",
			runs: [],
			events: [],
		});
		writeFileSync(join(home, "macros"), `.11 = ${formula}\n`);
		await w.tick();
		view = [{ block_id: "block:b1", label: ".110" }];
		writeFileSync(join(home, "macros"), `.110 = ${formula}\n`);
		await w.tick();
		await w.tick();
		assert.deepEqual(w.store.open(), []);
		assert.equal(w.store.read("20261220-165801-.11")?.addr, ".110");
		w.stop();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("syncMacros: re-typing an old formula on a block after a later removed job opens a new job", async () => {
	const home = mkdtempSync(join(tmpdir(), "events-retype-"));
	try {
		const view = [{ block_id: "block:b1", label: ".110" }];
		const w = startEvents({
			home,
			listen: false,
			deliver: () => {},
			log: () => {},
			rex: undefined,
			onError: undefined,
			onOk: undefined,
			claude: undefined,
			exec: async (args: string[]) => (args.includes("session.view") ? JSON.stringify(view) : ""),
		});
		const formula = "> /clear | E49 task";
		w.store.write({
			id: "20261220-165801-.11",
			formula,
			kind: "agent",
			addr: ".110",
			block: "block:b1",
			set: 1000,
			outcome: "DONE",
			closed: 5000,
			closedBy: "DONE",
			runs: [],
			events: [],
		});
		w.store.write({
			id: "20261220-183951-.110",
			formula: "> other",
			kind: "agent",
			addr: ".110",
			block: "block:b1",
			set: 6000,
			outcome: "removed",
			closed: 7000,
			closedBy: "removed",
			runs: [],
			events: [],
		});
		writeFileSync(join(home, "macros"), "");
		await w.tick();
		writeFileSync(join(home, "macros"), `.110 = ${formula}\n`);
		await w.tick();
		assert.equal(w.store.open().length, 1);
		assert.equal(w.store.open()[0].setBy, "macros");
		w.stop();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
