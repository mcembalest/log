import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { putJobRun } from "../server/runs.ts";
import { set, stateDb } from "../server/state.ts";
import { startSheet } from "./sheet.ts";

test("the sheet and active window count agree on failures, prompts and shell state", async t => {
	const home = mkdtempSync(join(tmpdir(), "sheet-state-"));
	const path = process.env.PATH;
	t.after(() => {
		if (path === undefined) delete process.env.PATH;
		else process.env.PATH = path;
		rmSync(home, { recursive: true, force: true });
	});
	// Exercise both HTTP handlers through their normal Lua snapshot boundary, with no Rex session.
	writeFileSync(join(home, "rex"), '#!/bin/sh\n/bin/cat "$0.json"\n', { mode: 0o700 });
	process.env.PATH = home;
	const spinner = "─────────\n❯ prompt\n─────────\nesc to interrupt";
	const terminal = (state: string, text = "", app = "agent", argv0 = "tool") => ({
		status: { records: [{ id: "child", state: "blocked" }, { state, app, updated_at: "2026-01-01T00:00:00Z" }] },
		proc: { foreground: { argv0 } }, text,
	});
	const blocks = {
		login: terminal("working", spinner, "formula", "-zsh"),
		command: terminal("working", "", "formula"),
		spinner: terminal("idle", spinner),
		old: terminal("idle", spinner + "\n─────────\n❯ new\n─────────"),
		blocked: terminal("blocked", spinner),
		failed: terminal("idle", spinner),
		followed: terminal("error"),
		replaced: terminal("idle"),
		queued: {}, address: {}, hidden: terminal("blocked"),
	};
	const window = (window_id: string, ids: string[]) => ({
		window_id, layers: ids.map(block_id => ({ kind: "tiled", layout: { block_id } })),
		blocks: ids.map(block_id => ({ block_id, label: block_id })),
	});
	const windows = [window("other", ["hidden"]), window("active", Object.keys(blocks).filter(id => id !== "hidden"))];
	writeFileSync(join(home, "rex.json"), JSON.stringify({ view: { active_window_id: "active", windows }, blocks }));
	const jobs = [
		{ block: "login", name: "shell", outcome: "running", start: 100 },
		{ block: "failed", name: "cycle", outcome: "#CYCLE" },
		{ block: "followed", name: "build", outcome: "FAILED", set: 1 },
		{ block: "queued", name: "build-check", outcome: "queued", set: 2 },
		{ block: "replaced", name: "prior", outcome: "running" },
		{ block: "replaced", name: "removed", closedBy: "replaced", outcome: "FAILED" },
		{ addr: "address", name: "unplaced", outcome: "FAILED" },
	];
	const sheet = startSheet({ home, jobs: () => jobs });
	async function get(path: string) {
		let data: unknown;
		assert.equal(await sheet.handle({ method: "GET" }, {}, new URL(path, "http://localhost"), {
			json: (_req: unknown, _res: unknown, value: unknown) => { data = value; },
		}), true);
		return data;
	}
	const full = await get("/api/sheet") as NonNullable<Awaited<ReturnType<typeof sheet.sheet>>>;
	assert.deepEqual(Object.fromEntries(Object.entries(full.blocks).map(([k, v]) => [k, v.state])), {
		login: "idle", command: "working", spinner: "working", old: "idle", blocked: "needs", failed: "needs",
		followed: "idle", replaced: "idle", queued: "waiting", address: "needs", hidden: "needs",
	});
	assert.deepEqual(full.blocks.login.job, { name: "shell", title: "shell", start: 100,
		outcome: "ended (record not closed)", stale: true, end: Date.parse("2026-01-01T00:00:00Z") });
	assert.equal(full.blocks.replaced.job, undefined);
	assert.deepEqual(full.blocks.replaced.runs, [
		{ name: "removed", outcome: "FAILED", start: undefined },
		{ name: "prior", outcome: "ended (record not closed)", stale: true, start: undefined },
	]);
	// Needs has no label lookup, so the address-only record (and the other window) cannot raise the count.
	assert.deepEqual(await get("/api/sheet/needs"), { needs: 2, blocked: 1, working: 2 });
});

test("GET /api/runs reads a bounded page and its attempts in one SQLite snapshot", async t => {
	const home = mkdtempSync(join(tmpdir(), "sheet-runs-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const db = stateDb(home);
	for (const [i, job] of [
		{ id: "legacy", runner: "other", end: 5 },
		{ id: "running", pid: 12 },
		{ id: "queued", outcome: "queued" },
		{ id: "closed", outcome: "DONE", end: 9 },
		{ id: "resuming", outcome: "DONE", end: 9 },
		{ id: "invalid", outcome: "waiting" },
	].entries()) putJobRun({ runner: "structured", outcome: "running", set: Math.floor(i / 2), runs: [{}], ...job }, home);
	set("run_attempt", "resuming", { state: "pending", attempt: 2, at: 10 }, home);
	set("run_attempt", "invalid", { state: "invalid", attempt: 7 }, home);
	db.exec("UPDATE log_state SET value='{' WHERE key='invalid'");
	const sheet = startSheet({ home });
	const prepare = db.prepare.bind(db);
	let queries = 0;
	db.prepare = (sql: string) => { queries++; return prepare(sql); };
	t.after(() => { db.prepare = prepare; });
	async function get(query: string) {
		queries = 0;
		let rows: { id: string; attempt?: number }[] = [];
		await sheet.handle({ method: "GET" }, {}, new URL("http://localhost/api/runs?" + query), {
			json: (_req: unknown, _res: unknown, data: { runs: typeof rows }) => { rows = data.runs; },
		});
		assert.equal(queries, 1);
		return rows.map(r => [r.id, r.attempt]);
	}
	assert.deepEqual(await get("limit=500"), [["resuming", 2], ["invalid", 2], ["queued", 2], ["closed", 1], ["legacy", undefined], ["running", undefined]]);
	assert.deepEqual(await get("kind=run&status=DONE&limit=1"), [["resuming", 2]]);
	assert.deepEqual(await get("kind=job"), [["legacy", undefined]]);
});
