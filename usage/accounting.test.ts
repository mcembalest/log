import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GEMINI_4_HELIUM } from "../harness/google-decisions.ts";
import { PI_MODELS_JSON } from "../workers/runner.ts";
import { PUBLISHED } from "./audit/lib.ts";
import { dailyCost } from "./costhistory.ts";
import { read as readFlow } from "./flow.ts";
import { createOverview } from "./overview.ts";
import { run as runView } from "./view.ts";

const seedDb = (home: string) => {
	const db = new DatabaseSync(join(home, "log.sqlite"));
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
		CREATE TABLE log_state (store TEXT, key TEXT, value TEXT, at INTEGER);
		CREATE TABLE documents (id INTEGER, kind TEXT, retired_at INTEGER, owner_id INTEGER, scope_kind TEXT);
		CREATE TABLE document_revisions (document_id INTEGER, kind TEXT, seq INTEGER, content TEXT);
	`);
	const tel = new DatabaseSync(join(home, "telemetry.sqlite"));
	tel.exec(`CREATE TABLE telemetry_spans (id TEXT, trace_id TEXT, parent_id TEXT, name TEXT, started_us INTEGER, attributes TEXT);`);
	tel.close();
	return db;
};

test("mid-turn mailHook steers do not steal trigger attribution while aged-mail wakes stay talk", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-mail-trig-"));
	try {
		mkdirSync(join(home, "jobs"));
		const db = seedDb(home);
		const day = "2027-02-10";
		const t0 = Date.parse("2027-02-10T15:00:00Z");
		const ins = db.prepare("INSERT INTO entries VALUES (?, ?, ?)");

		// Turn 1: daily-round wake interrupted mid-turn by mailHook (by="mail", byTaskId set)
		ins.run(3001, 16103, JSON.stringify({ kind: "log.event", data: { text: "[event · daily round] Usage", at: t0 } }));
		ins.run(3002, 16103, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t0 + 1000, stopReason: "toolUse", usage: { cost: { total: 0.4 } }, content: [] }] }));
		ins.run(3003, 16103, JSON.stringify({ kind: "log.third", byTaskId: 3001, data: { by: "mail", at: t0 + 2000, text: "(fyi) hello", letters: [{ by: "log (main chat)", at: t0 + 1500 }] } }));
		ins.run(3004, 16103, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t0 + 3000, stopReason: "stop", usage: { cost: { total: 0.6 } }, content: [{ type: "text", text: "done" }] }] }));

		// Turn 2: user message with mailHook firing before the first assistant call
		ins.run(3010, 1, JSON.stringify({ kind: "log.user", data: { text: "hi", at: t0 + 10_000 } }));
		ins.run(3011, 1, JSON.stringify({ kind: "log.third", byTaskId: 3010, data: { by: "mail", at: t0 + 10_500, text: "(fyi) background", letters: [{ by: 'artifact 16685 "Workers"', at: t0 + 9000 }] } }));
		ins.run(3012, 1, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t0 + 11_000, stopReason: "stop", usage: { cost: { total: 1.25 } }, content: [{ type: "text", text: "ok" }] }] }));

		// Turn 3: aged-mail wake on idle thread (by="mail", no byTaskId) -> genuine talk
		ins.run(3020, 25243, JSON.stringify({ kind: "log.third", data: { by: "mail", at: t0 + 20_000, text: "[mail · waited over 6 h]\n(ask) check this", letters: [{ by: "log (main chat)", at: t0 + 1000 }] } }));
		ins.run(3021, 25243, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t0 + 21_000, stopReason: "stop", usage: { cost: { total: 0.5 } }, content: [{ type: "text", text: "checked" }] }] }));
		db.close();

		const turns = runView("turns", { day, home, jobsHome: home }) as Array<{ e: number; cause: string }>;
		assert.deepEqual(
			turns.map((r) => [r.e, r.cause]),
			[
				[3002, "wake"],
				[3004, "wake"],
				[3012, "max"],
				[3021, "talk"],
			],
		);

		const shape = runView("turn-shape", { day, home, jobsHome: home }) as Array<{ e: number; cause: string }>;
		assert.deepEqual(
			shape.map((r) => [r.e, r.cause]),
			[
				[3002, "wake"],
				[3004, "wake"],
				[3012, "max"],
				[3021, "talk"],
			],
		);

		const msgs = runView("thread-messages", { day, home, jobsHome: home, params: { thread: "1" } }) as Array<{ e: number }>;
		assert.deepEqual(msgs.map((m) => m.e), [3010]);

		const flow = readFlow(home, t0 - 60_000, t0 + 60_000);
		assert.deepEqual(
			flow.turns.map((t: any) => [t.c, t.cls, t.src, Number(t.cost.toFixed(2))]),
			[
				[16103, "machine", "clocks", 1.0],
				[1, "max", "User", 1.25],
				[25243, "talk", "main", 0.5],
			],
		);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("pi Gemini worker jobs are counted in costhistory, overview and SQL views without double-counting Claude jobs", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-pi-jobs-"));
	try {
		const jobsDir = join(home, "jobs");
		const claudeRoot = join(home, "projects");
		mkdirSync(jobsDir);
		mkdirSync(claudeRoot);
		const db = seedDb(home);
		const day = "2027-02-10";
		const at = Date.parse("2027-02-10T17:30:00Z");

		// One thread turn ($1.00)
		db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(
			3001,
			1,
			JSON.stringify({
				kind: "pi.assistant",
				model: [{ timestamp: at - 60_000, provider: "google", model: "gemini-4-neon", stopReason: "stop", usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, cost: { input: 0.8, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 1.0 } }, content: [] }],
			}),
		);
		db.close();

		// One AP Helium worker job ($0.11) + one Personal Helium worker job ($0.04) + one Claude worker job (ignored here; counted via cc)
		writeFileSync(
			join(jobsDir, "run-20270210-123000-aaa111.json"),
			JSON.stringify({
				id: "run-20270210-123000-aaa111",
				name: "vet-code",
				model: "helium",
				account: "ap",
				set: at - 120_000,
				start: at - 110_000,
				end: at,
				usage: { calls: 10, cost: 0.11, input: 50_000, output: 10_000, cacheRead: 200_000, cacheWrite: 0 },
			}),
		);
		writeFileSync(
			join(jobsDir, "run-20270210-123500-bbb222.json"),
			JSON.stringify({
				id: "run-20270210-123500-bbb222",
				name: "vet-personal",
				model: "helium",
				account: "personal",
				set: at + 10_000,
				start: at + 12_000,
				end: at + 20_000,
				usage: { calls: 4, cost: 0.04, input: 20_000, output: 5_000, cacheRead: 100_000, cacheWrite: 0 },
			}),
		);
		writeFileSync(
			join(jobsDir, "run-20270210-124000-ccc333.json"),
			JSON.stringify({
				id: "run-20270210-124000-ccc333",
				name: "claude-job",
				model: "sonnet",
				account: "ap",
				set: at + 30_000,
				end: at + 40_000,
				usage: { calls: 2, cost: 9.99 },
			}),
		);

		const ch = (dailyCost as any)({ dbPath: join(home, "log.sqlite"), telemetryPath: join(home, "telemetry.sqlite"), jobsDir, claudeRoot, now: at + 60_000 });
		assert.equal(ch.total, 1);
		assert.equal(ch.claudeCode.total, 0.15);
		assert.equal(ch.claudeCode.models["gemini-4-helium"], 0.15);
		assert.equal(ch.claudeCode.sources["job:vet-code"].cost, 0.11);

		const ov = createOverview({ home, getQuota: () => ({}) })(day);
		const apHelium = ov.payers.find((p: any) => p.id === "google-helium");
		const personalHelium = ov.payers.find((p: any) => p.id === "google-helium-personal");
		assert.equal(apHelium?.usd, 0.11);
		assert.equal(apHelium?.who, "AP");
		assert.equal(personalHelium?.usd, 0.04);
		assert.equal(personalHelium?.who, "Personal");
		assert.equal(Number(ov.summary.totalUsd.toFixed(2)), 1.15);
		assert.equal(ov.summary.calls, 15);

		const piJobs = runView("pi-jobs", { day, home, jobsHome: home }) as Array<{ job: string; cost: number }>;
		assert.deepEqual(
			piJobs.map((r) => [r.job, r.cost]),
			[
				["run-20270210-123000-aaa111", 0.11],
				["run-20270210-123500-bbb222", 0.04],
			],
		);
		const today = runView("cost-today", { day, home, jobsHome: home }) as Array<{ usd: number; threads: number; claude_code: number }>;
		assert.equal(today[0].threads, 1);
		assert.equal(today[0].claude_code, 0.15);
		assert.equal(today[0].usd, 1.15);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("gemini-4-helium runtime pricing stays aligned across google-decisions, runner, contained, and audit", () => {
	const pub = PUBLISHED["gemini-4-helium"];
	const expected = { input: pub.input, output: pub.output, cacheRead: pub.read, cacheWrite: pub.write5m };
	assert.deepEqual(expected, { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 });
	assert.deepEqual(GEMINI_4_HELIUM.cost, expected);

	const runnerModel = JSON.parse(PI_MODELS_JSON).providers.google.models.find((m: any) => m.id === "gemini-4-helium");
	assert.deepEqual(runnerModel?.cost, expected);

	const containedPath = join(dirname(fileURLToPath(import.meta.url)), "../workers/contained");
	const containedMatch = readFileSync(containedPath, "utf8").match(/pi_models='([^']+)'/);
	assert.ok(containedMatch, "workers/contained should define pi_models JSON");
	const containedModel = JSON.parse(containedMatch[1]).providers.google.models.find((m: any) => m.id === "gemini-4-helium");
	assert.deepEqual(containedModel?.cost, expected);
});
