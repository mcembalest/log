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

test("stop->set: shell job after externally stopped shell job transitions queued -> running -> DONE", async () => {
	const home = mkdtempSync(join(tmpdir(), "events-stop-shell-"));
	try {
		const list = { blocks: [{ block_id: "block:b1", label: ".01", placement: "placed" }] };
		const w = startEvents({
			home,
			listen: false,
			deliver: () => {},
			log: () => {},
			rex: undefined,
			onError: undefined,
			onOk: undefined,
			claude: undefined,
			exec: async (args: string[]) => {
				if (args.includes("session.list_blocks")) return JSON.stringify(list);
				if (args.includes("capture")) return "DONE: finished cleanly\ncel(.01) %\n";
				return "";
			},
		});
		const f1 = "python bench_v1.py";
		const f2 = "python bench_v2.py";
		w.store.write({ id: "20261222-105457-.01", formula: f1, kind: "shell", addr: ".01", block: "block:b1", set: 1000, outcome: "queued", runs: [], events: [] });
		writeFileSync(join(home, "macros"), `.01 = ${f1}\n`);
		await w.tick();
		// First job starts working
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b1", name: "program_status_changed", payload: { record: { state: "working", app: "formula" } } } } } });
		assert.equal(w.store.read("20261222-105457-.01")?.outcome, "running");
		// Externally stopped by rexcel stop (closed on disk while live map still holds working!)
		const j1 = w.store.read("20261222-105457-.01");
		w.store.write({ ...j1, outcome: "stopped", closed: 2000, closedBy: "stopped", end: 2000 });
		// New shell job set on same cel
		w.store.write({ id: "20261222-110137-.01", formula: f2, kind: "shell", addr: ".01", block: "block:b1", set: 3000, outcome: "queued", runs: [], events: [] });
		writeFileSync(join(home, "macros"), `.01 = ${f2}\n`);
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b1", name: "program_status_changed", payload: { record: { state: "working", app: "formula" } } } } } });
		assert.equal(w.store.read("20261222-110137-.01")?.outcome, "running");
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b1", name: "program_status_changed", payload: { record: { state: "done", app: "formula" } } } } } });
		const j2 = w.store.read("20261222-110137-.01");
		assert.equal(j2?.outcome, "DONE");
		assert.equal(j2?.result, "DONE: finished cleanly");
		w.stop();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("syncMacros: detached running job stays open when its formula leaves macros", async () => {
	const home = mkdtempSync(join(tmpdir(), "events-detached-"));
	try {
		const list = { blocks: [{ block_id: "block:b9", label: ".01", placement: "detached" }] };
		const w = startEvents({
			home,
			listen: false,
			deliver: () => {},
			log: () => {},
			rex: undefined,
			onError: undefined,
			onOk: undefined,
			claude: undefined,
			exec: async (args: string[]) => (args.includes("session.list_blocks") ? JSON.stringify(list) : ""),
		});
		w.store.write({ id: "20261222-111500-.01", formula: "sleep 60", kind: "shell", addr: ".01", block: "block:b9", set: 1000, outcome: "running", runs: [{ start: 1000 }], events: [] });
		writeFileSync(join(home, "macros"), "");
		await w.tick();
		assert.equal(w.store.open().length, 1);
		assert.equal(w.store.read("20261222-111500-.01")?.closed, undefined);
		w.stop();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("replace running shell job: old job's trailing done does not prematurely close new queued job", async () => {
	const home = mkdtempSync(join(tmpdir(), "events-replace-shell-"));
	try {
		let screen = "old-run/summary.json\n";
		const list = { blocks: [{ block_id: "block:b2", label: "10.00", placement: "placed" }] };
		const w = startEvents({
			home,
			listen: false,
			deliver: () => {},
			log: () => {},
			rex: undefined,
			onError: undefined,
			onOk: undefined,
			claude: undefined,
			exec: async (args: string[]) => {
				if (args.includes("session.list_blocks")) return JSON.stringify(list);
				if (args.includes("capture")) return screen;
				return "";
			},
		});
		const f1 = "python bench.py --tag v1";
		const f2 = "python bench.py --tag v2";
		w.store.write({ id: "20261223-002144-10.00", formula: f1, kind: "shell", addr: "10.00", block: "block:b2", set: 1000, outcome: "queued", runs: [], events: [] });
		writeFileSync(join(home, "macros"), `10.00 = ${f1}\n`);
		await w.tick();
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b2", name: "program_status_changed", payload: { record: { state: "working", app: "formula" } } } } } });
		assert.equal(w.store.read("20261223-002144-10.00")?.outcome, "running");

		// rexcel set --replace writes new queued job + macros while old process still runs
		const j1 = w.store.read("20261223-002144-10.00");
		w.store.write({ ...j1, replacedBy: { job: "20261223-002536-10.00", name: "cel-10.00", at: 2000 } });
		w.store.write({ id: "20261223-002536-10.00", formula: f2, kind: "shell", addr: "10.00", block: "block:b2", set: 2000, outcome: "queued", runs: [], events: [] });
		writeFileSync(join(home, "macros"), `10.00 = ${f2}\n`);
		await w.tick();
		assert.equal(w.store.read("20261223-002144-10.00")?.outcome, "replaced");
		assert.equal(w.store.read("20261223-002536-10.00")?.outcome, "queued");

		// Old process exits -> bare shell process_changed + old job's trailing app=formula done
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b2", name: "process_changed", payload: { foreground: { name: "zsh" } } } } } });
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b2", name: "program_status_changed", payload: { record: { state: "done", app: "formula" } } } } } });
		assert.equal(w.store.read("20261223-002536-10.00")?.outcome, "queued");
		assert.equal(w.store.read("20261223-002536-10.00")?.closed, undefined);

		// Engine now starts the new shell job -> working -> done
		screen = "new-run-v2/summary.json\n";
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b2", name: "program_status_changed", payload: { record: { state: "working", app: "formula" } } } } } });
		assert.equal(w.store.read("20261223-002536-10.00")?.outcome, "running");
		await w.handle({ type: "session_event", payload: { event: { type: "block_event", payload: { block_id: "block:b2", name: "program_status_changed", payload: { record: { state: "done", app: "formula" } } } } } });
		const j2 = w.store.read("20261223-002536-10.00");
		assert.equal(j2?.outcome, "DONE");
		assert.equal(j2?.result, "new-run-v2/summary.json");
		w.stop();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("block_closed preserves a transferred job and defers uncertain closes", async () => {
	const home = mkdtempSync(join(tmpdir(), "events-transfer-"));
	let state = "moved";
	const w = startEvents({
		home, listen: false, deliver: () => {}, log: () => {},
		rex: undefined, onError: undefined, onOk: undefined, claude: undefined,
		exec: async (args: string[]) => {
			if (args[0] === "ls") return JSON.stringify({ sessions: [{session_id:"s1"}, {session_id:"s2"}] });
			if (args[0] !== "block") return "";
			if (state === "unknown") return "";
			return JSON.stringify({ blocks: args.includes("s2") && state === "moved" ? [{block_id:"block:b1"}] : [] });
		},
	});
	try {
		const id = "20261220-165801-.11", block = "block:b1", formula = "echo test";
		writeFileSync(join(home, "macros"), ".11 = echo test\n");
		w.store.write({ id, formula, kind:"shell", addr:".11", block, set:1000, outcome:"running", runs:[], events:[] });
		const close = {type:"session_event", payload:{event:{type:"block_closed",payload:{block_id:block}}}};
		await w.handle(close);
		assert.equal(w.store.read(id)?.outcome, "running");
		assert.equal(w.store.read(id)?.rexDeparture, "moved");
		writeFileSync(join(home, "macros"), "");
		await w.tick();
		assert.equal(w.store.read(id)?.outcome, "running");
		state = "unknown";
		await w.handle(close);
		assert.equal(w.store.read(id)?.outcome, "running");
		state = "gone";
		await w.tick();
		assert.equal(w.store.read(id)?.closedBy, "closed");
	} finally { w.stop(); rmSync(home, {recursive:true,force:true}); }
});

test("reconcile closes restored block sitting at bare root shell despite stale working status", async () => {
	const home = mkdtempSync(join(tmpdir(), "events-restored-"));
	let now = 100_000;
	const w = startEvents({
		home, listen: false, deliver: () => {}, log: () => {},
		rex: undefined, onError: undefined, onOk: undefined, claude: undefined,
		now: () => now,
		exec: async (args: string[]) => {
			if (args.includes("session.list_blocks")) return JSON.stringify({ blocks: [{ block_id: "block:r1", label: ".11", placement: "tiled" }] });
			if (args.includes("com.superlogical.terminal.program_status")) {
				// Stale persisted "working" formula status from before Rex restart
				return JSON.stringify({ records: [{ app: "formula", state: "working" }] });
			}
			if (args.includes("com.superlogical.terminal.process")) {
				// Bare login shell: foreground.pid === child.pid (no job command running)
				return JSON.stringify({ child: { pid: 4200, name: "zsh" }, foreground: { pid: 4200, name: "-zsh", argv0: "-zsh" } });
			}
			return "";
		},
	});
	try {
		const id = "20261223-070000-.11", block = "block:r1", formula = "sleep 60";
		writeFileSync(join(home, "macros"), ".11 = sleep 60\n");
		w.store.write({ id, formula, kind: "shell", addr: ".11", block, set: 1000, start: 2000, outcome: "running", runs: [], events: [] });
		await w.tick();
		assert.equal(w.store.read(id)?.outcome, "running"); // first observation starts SHELL_MS timer
		now += 15_000;
		await w.tick();
		assert.equal(w.store.read(id)?.outcome, "ended");
	} finally { w.stop(); rmSync(home, { recursive: true, force: true }); }
});
