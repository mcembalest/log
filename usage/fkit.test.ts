import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run as runView } from "./view.ts";
import {
	enrichClustersFromLog,
	parseFkitScripts,
	rankPromotionCandidates,
	selectPromotionAlerts,
} from "./fkit-promote.ts";

const seedDb = (home: string) => {
	const db = new DatabaseSync(join(home, "log.sqlite"));
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
		CREATE TABLE log_state (store TEXT, key TEXT, value TEXT, at INTEGER);
		CREATE TABLE documents (id INTEGER, kind TEXT, retired_at INTEGER, owner_id INTEGER, scope_kind TEXT);
		CREATE TABLE document_revisions (document_id INTEGER, kind TEXT, seq INTEGER, content TEXT);
	`);
	const tel = new DatabaseSync(join(home, "telemetry.sqlite"));
	tel.exec(`CREATE TABLE telemetry_spans (id TEXT, trace_id TEXT, parent_id TEXT, name TEXT, started_us INTEGER, duration_us INTEGER, attributes TEXT);`);
	return { db, tel };
};

test("fkit-reuse and fkit-calls compute cache hits, avoided seconds/hours, and avoided USD without conflating measured vs estimated", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-fkit-reuse-"));
	try {
		mkdirSync(join(home, "jobs"));
		const { db, tel } = seedDb(home);
		db.close();
		tel.close();

		const callsPath = join(home, "calls.jsonl");
		const day = "2027-02-15";
		const lines = [
			"not-valid-json",
			// Original render call (key k1): 18.0 s, $0.12
			JSON.stringify({
				time: "2027-02-15T10:00:00Z",
				fn: "render",
				status: 0,
				reused: false,
				seconds: 18.0,
				usd: 0.12,
				key: "k1",
				thread: 42,
				job: "run-20270215-100000-aa11bb",
				caller: "agent",
				claude_session: "sess-1",
				cwd: "/tmp/proj",
			}),
			// Cache hit on key k1: seconds=0, usd=0 -> matched by key (measured)
			JSON.stringify({
				time: "2027-02-15T10:05:00Z",
				fn: "render",
				status: 0,
				reused: true,
				seconds: 0.0,
				usd: 0.0,
				key: "k1",
				thread: 42,
				job: "run-20270215-100500-cc22dd",
				caller: "agent",
				claude_session: "sess-2",
				cwd: "/tmp/proj",
			}),
			// Cache hit with calls.py timestamp reused string + reused_seconds/reused_usd (measured)
			JSON.stringify({
				time: "2027-02-15T10:10:00Z",
				fn: "render",
				status: 0,
				reused: "2027-02-15T09:55:00",
				seconds: 0,
				usd: 0,
				reused_seconds: 12.0,
				reused_usd: 0.08,
				key: "k2",
				thread: 42,
				caller: "agent",
			}),
			// Cache hit with unmatched key and zero seconds/usd -> falls back to fn_avg (estimated)
			JSON.stringify({
				time: "2027-02-15T10:15:00Z",
				fn: "render",
				status: 0,
				reused: true,
				seconds: 0.0,
				usd: 0.0,
				key: "k-unknown",
				thread: 42,
				caller: "agent",
			}),
			// Different function & thread: row-copied avoided seconds/usd on reuse
			JSON.stringify({
				time: "2027-02-15T11:00:00Z",
				fn: "decide",
				status: 0,
				reused: true,
				seconds: 4.5,
				usd: 0.03,
				thread: 99,
				caller: "agent",
			}),
		];
		writeFileSync(callsPath, lines.join("\n") + "\n");

		const from = Date.parse("2027-02-15T00:00:00Z");
		const to = Date.parse("2027-02-16T00:00:00Z");
		const summary = runView("fkit-reuse", {
			day,
			home,
			jobsHome: home,
			fkitCallsPath: callsPath,
			params: { from, to },
		}) as Array<Record<string, unknown>>;

		assert.equal(summary.length, 2);
		const render = summary.find((r) => r.fn === "render");
		assert.ok(render);
		assert.equal(render.thread, 42);
		assert.equal(render.calls, 4);
		assert.equal(render.hits, 3);
		assert.equal(render.misses, 1);
		assert.equal(render.hit_rate_pct, 75);
		assert.equal(render.wall_secs, 18);
		// 18 (key) + 12 (explicit) + 18 (fn_avg) = 48 s
		assert.equal(render.avoided_secs, 48);
		assert.equal(render.avoided_hours, Number((48 / 3600).toFixed(4)));
		// 0.12 (key) + 0.08 (explicit) + 0.12 (fn_avg) = 0.32
		assert.equal(render.avoided_usd, 0.32);
		assert.equal(render.measured_avoided_hits, 2);
		assert.equal(render.estimated_avoided_hits, 1);

		const decide = summary.find((r) => r.fn === "decide");
		assert.ok(decide);
		assert.equal(decide.thread, 99);
		assert.equal(decide.avoided_secs, 4.5);
		assert.equal(decide.avoided_usd, 0.03);
		assert.equal(decide.measured_avoided_hits, 1);
		assert.equal(decide.estimated_avoided_hits, 0);

		const threadOnly = runView("fkit-calls", {
			day,
			home,
			jobsHome: home,
			fkitCallsPath: callsPath,
			params: { from, to, thread: 99 },
		}) as Array<Record<string, unknown>>;
		assert.equal(threadOnly.length, 1);
		assert.equal(threadOnly[0].fn, "decide");
		assert.equal(threadOnly[0].avoided_source, "row");

		// Missing calls.jsonl degrades cleanly to empty result
		const empty = runView("fkit-reuse", {
			day,
			home,
			jobsHome: home,
			fkitCallsPath: join(home, "missing.jsonl"),
			params: { from, to },
		}) as Array<Record<string, unknown>>;
		assert.deepEqual(empty, []);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("cc view exposes session, account, in_tok and out_tok for ai-spend without breaking cost-items", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-cc-ai-spend-"));
	try {
		mkdirSync(join(home, "jobs"));
		const { db, tel } = seedDb(home);
		const t = Date.parse("2027-02-15T14:00:00Z");
		db.prepare("INSERT INTO log_state VALUES ('cc-call', ?, ?, ?)").run(
			"msg-1",
			JSON.stringify({
				at: t,
				model: "claude-opus-5-6",
				cwd: "/tmp/repo-a",
				session: "sess-abc",
				account: "ap",
				tokens: { input: 1000, cacheRead: 20000, cacheWrite: 500, output: 400 },
			}),
			t,
		);
		db.close();
		tel.close();

		const from = Date.parse("2027-02-15T00:00:00Z");
		const to = Date.parse("2027-02-16T00:00:00Z");
		const rows = runView("cc", { home, jobsHome: home, params: { from, to } }) as Array<Record<string, unknown>>;
		assert.equal(rows.length, 1);
		assert.equal(rows[0].session, "sess-abc");
		assert.equal(rows[0].account, "ap");
		assert.equal(rows[0].in_tok, 21500);
		assert.equal(rows[0].out_tok, 400);
		assert.ok(Number(rows[0].cost) > 0);

		const items = runView("cost-items", { home, jobsHome: home, params: { from, to } }) as Array<Record<string, unknown>>;
		assert.equal(items.length, 1);
		assert.equal(items[0].kind, "cc");
		assert.equal(items[0].cost, rows[0].cost);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("fkit-promote ranks unpromoted clusters by recurrence x wall-time x token-cost and preserves unknown metrics", () => {
	const clusters = parseFkitScripts({
		clusters: [
			{
				id: "c-already",
				kind: "bash",
				skeleton: "ffmpeg -i <PATH> -c:v libx264 <PATH>",
				count: 15,
				threads: [10, 20],
				wall_secs: 420,
				usd: 1.5,
				promoted: true,
				fn: "render",
			},
			{
				id: "c-high-cost",
				kind: "codemode",
				skeleton: "await tools.sql({ query: <SQL> })",
				count: 6,
				threads: [10, 20, 30],
				wall_secs: 95,
				usd: 2.4,
			},
			{
				id: "c-small",
				kind: "bash",
				skeleton: "git status -sb",
				count: 2,
				threads: [10],
				wall_secs: 0.4,
				usd: 0.01,
			},
			{
				id: "c-unknown-cost",
				kind: "bash",
				skeleton: "yt-dlp -f <FMT> <URL>",
				count: 8,
				threads: [10],
			},
		],
	});

	const ranked = rankPromotionCandidates(clusters, { minCount: 3, limit: 10 });
	assert.equal(ranked.length, 2);
	assert.equal(ranked[0].id, "c-high-cost");
	assert.equal(ranked[0].wallStatus, "measured");
	assert.equal(ranked[0].usdStatus, "measured");
	assert.equal(ranked[1].id, "c-unknown-cost");
	assert.equal(ranked[1].wallStatus, "unknown");
	assert.equal(ranked[1].usdStatus, "unknown");
	assert.equal(ranked[1].wallSecs, null);
	assert.equal(ranked[1].usd, null);
	assert.ok(ranked[0].score > ranked[1].score);
});

test("fkit-promote enriches entryIds read-only from log.sqlite and telemetry.sqlite, deduplicates shared parent turns, and marks associated spend non-additive", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-fkit-enrich-"));
	try {
		const { db, tel } = seedDb(home);
		// Single pi.assistant ($0.15, 150 tok) invoking two tool calls (call_1, call_2)
		db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(
			100,
			55,
			JSON.stringify({
				kind: "pi.assistant",
				model: [
					{
						role: "assistant",
						content: [
							{ type: "toolCall", id: "call_1", name: "bash" },
							{ type: "toolCall", id: "call_2", name: "bash" },
							{ type: "toolCall", id: "call_other", name: "codemode" },
						],
						usage: { input: 100, output: 50, cost: { total: 0.15 } },
					},
				],
			}),
		);
		db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(
			101,
			55,
			JSON.stringify({ kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "bash", toolCallId: "call_1" }] }),
		);
		db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(
			102,
			55,
			JSON.stringify({ kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "bash", toolCallId: "call_2" }] }),
		);
		// Second assistant turn ($0.25, 700 tok) on another thread, plus a tool-result referencing call_other from entry 100
		db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(
			103,
			77,
			JSON.stringify({ kind: "pi.assistant", usage: { input: 600, output: 100, cost: { total: 0.25 } } }),
		);
		db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(
			104,
			55,
			JSON.stringify({ kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "codemode", toolCallId: "call_other" }] }),
		);
		// Tool-result with an unmatched toolCallId must NOT steal another assistant's cost
		db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(
			105,
			55,
			JSON.stringify({ kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "bash", toolCallId: "call_missing" }] }),
		);
		tel.prepare("INSERT INTO telemetry_spans VALUES (?, ?, ?, ?, ?, ?, ?)").run(
			"sp-1",
			"tr-1",
			null,
			"pi.tool.execute",
			1_000_000,
			4_500_000,
			JSON.stringify({ "entry.id": 101 }),
		);
		tel.prepare("INSERT INTO telemetry_spans VALUES (?, ?, ?, ?, ?, ?, ?)").run(
			"sp-2",
			"tr-2",
			null,
			"pi.tool.execute",
			2_000_000,
			5_500_000,
			JSON.stringify({ "entry.id": 102 }),
		);
		db.close();
		tel.close();

		// Single pi.assistant ($0.15, 150 tok) + 2 pi.tool-result entries in the same cluster
		// must NOT double-count as $0.30 / 300 tok.
		const sameParentOnly = enrichClustersFromLog(
			parseFkitScripts([{ id: "c-repro", kind: "bash", skeleton: "rg foo", count: 3, entry_ids: [101, 102] }]),
			{ home },
		);
		assert.equal(sameParentOnly[0].usd, 0.15);
		assert.equal(sameParentOnly[0].tokens, 150);
		assert.equal(sameParentOnly[0].wallSecs, 10);
		assert.deepEqual(sameParentOnly[0].parentEntryIds, [100]);
		assert.equal(sameParentOnly[0].sharedParentCount, 0);
		assert.equal(sameParentOnly[0].costBasis, "associated_turn");
		const rankedRepro = rankPromotionCandidates(sameParentOnly, { minCount: 3 });
		assert.equal(rankedRepro[0].usdStatus, "associated");

		// Multi-cluster batch sharing parent 100: each cluster counts parent 100 once and flags sharedParentCount=1
		// so downstream consumers know cross-cluster associated model costs are NOT additive.
		const multi = enrichClustersFromLog(
			parseFkitScripts([
				{ id: "c-a", kind: "bash", skeleton: "rg foo", count: 4, entry_ids: [101, 102, 103] },
				{ id: "c-b", kind: "codemode", skeleton: "fetch metrics", count: 3, entry_ids: [104] },
				{ id: "c-missing", kind: "bash", skeleton: "orphan", count: 3, entry_ids: [105] },
			]),
			{ home },
		);
		const a = multi.find((c) => c.id === "c-a")!;
		const b = multi.find((c) => c.id === "c-b")!;
		const missing = multi.find((c) => c.id === "c-missing")!;
		assert.equal(a.usd, 0.4); // 0.15 (deduped for 101+102) + 0.25 (103)
		assert.equal(a.tokens, 850); // 150 + 700
		assert.deepEqual(a.parentEntryIds, [100, 103]);
		assert.equal(a.sharedParentCount, 1);
		assert.deepEqual(a.threads, [55, 77]);
		assert.equal(b.usd, 0.15);
		assert.deepEqual(b.parentEntryIds, [100]);
		assert.equal(b.sharedParentCount, 1);
		assert.equal(missing.usd, null);
		assert.equal(missing.tokens, null);
		assert.equal(missing.costBasis, "unknown");
		assert.deepEqual(missing.parentEntryIds, []);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("selectPromotionAlerts enforces dedup, cooldown, material-evidence stop even after cooldown, and cap", () => {
	const now = Date.parse("2027-02-20T12:00:00Z");
	const candidates = rankPromotionCandidates(
		parseFkitScripts([
			{ id: "c1", kind: "bash", skeleton: "cmd 1", count: 10, threads: [1], wall_secs: 60, usd: 1.2 },
			{ id: "c2", kind: "bash", skeleton: "cmd 2", count: 8, threads: [1], wall_secs: 30, usd: 0.5 },
			{ id: "c3", kind: "codemode", skeleton: "cmd 3", count: 5, threads: [1], wall_secs: 20, usd: 0.2 },
		]),
		{ minCount: 3 },
	);

	// First pass: capped at 2
	const pass1 = selectPromotionAlerts(candidates, {}, { now, maxPerRun: 2 });
	assert.equal(pass1.emit, true);
	assert.equal(pass1.selected.length, 2);
	assert.deepEqual(pass1.suppressed, [{ id: "c3", reason: "capped" }]);

	// Second pass 1 day later with unchanged c1/c2: suppressed by cooldown, only c3 emits
	const pass2 = selectPromotionAlerts(candidates, pass1.nextHistory, { now: now + 86_400_000, maxPerRun: 2 });
	assert.equal(pass2.emit, true);
	assert.deepEqual(pass2.selected.map((c) => c.id), ["c3"]);

	// Third pass 2 days later with zero new evidence: stop condition fires (emit: false)
	const pass3 = selectPromotionAlerts(candidates, pass2.nextHistory, { now: now + 2 * 86_400_000, maxPerRun: 2 });
	assert.equal(pass3.emit, false);
	assert.equal(pass3.reason, "no_new_evidence");
	assert.equal(pass3.selected.length, 0);

	// Day 8 (after 7-day cooldown) with unchanged fixture must still emit: false
	const passDay8 = selectPromotionAlerts(candidates, pass2.nextHistory, { now: now + 8 * 86_400_000, maxPerRun: 2 });
	assert.equal(passDay8.emit, false);
	assert.equal(passDay8.reason, "no_new_evidence");
	assert.equal(passDay8.selected.length, 0);
	assert.ok(passDay8.suppressed.every((s) => s.reason === "no_new_evidence"));

	// Day 8 with tiny sub-threshold drift (+1 count, +1s wall, +$0.01) still does not loop
	const minorDrift = rankPromotionCandidates(
		parseFkitScripts([{ id: "c1", kind: "bash", skeleton: "cmd 1", count: 11, threads: [1], wall_secs: 61, usd: 1.21 }]),
		{ minCount: 3 },
	);
	const passDay8Minor = selectPromotionAlerts(minorDrift, pass2.nextHistory, { now: now + 8 * 86_400_000, maxPerRun: 2 });
	assert.equal(passDay8Minor.emit, false);
	assert.equal(passDay8Minor.reason, "no_new_evidence");

	// Material new evidence (doubled recurrence) emits cleanly
	const grown = rankPromotionCandidates(
		parseFkitScripts([{ id: "c1", kind: "bash", skeleton: "cmd 1", count: 20, threads: [1], wall_secs: 120, usd: 2.4 }]),
		{ minCount: 3 },
	);
	const pass4 = selectPromotionAlerts(grown, pass3.nextHistory, { now: now + 3 * 86_400_000, maxPerRun: 2 });
	assert.equal(pass4.emit, true);
	assert.deepEqual(pass4.selected.map((c) => c.id), ["c1"]);
});

test("fkit-promote parses exact fk scripts --json {scripts, patterns} output with numeric thread counts", () => {
	const clusters = parseFkitScripts({
		scripts: [{ path: "/tmp/helper.py", distinct: 3, runs: 5 }],
		patterns: [
			{
				skeleton: "codemode[bash] - -> text/txt",
				source: "log-codemode",
				sig: "- -> text/txt",
				runs: 161,
				distinct: 161,
				threads: 24,
				total_seconds: 3633.7,
				avg_seconds: 22.6,
				score: 585025.7,
				sample_id: "e1001",
				sample_cmd: "await tools.bash({ command: 'ls' })",
				last: 1798354573.28,
			},
			{
				skeleton: "python3 - <<'PY'",
				source: "log-codemode-bash",
				sig: "- -> text",
				runs: 60,
				distinct: 1,
				threads: 13,
				total_seconds: 1412.9,
				avg_seconds: 23.5,
				score: 84774.0,
				sample_id: "e1002.1",
				sample_cmd: "python3 - <<'PY'",
				last: 1798354832.748,
			},
		],
	});

	const ranked = rankPromotionCandidates(clusters, { minCount: 3, limit: 10 });
	assert.equal(ranked.length, 2);
	assert.equal(ranked[0].kind, "codemode");
	assert.equal(ranked[0].source, "log-codemode");
	assert.equal(ranked[0].threadCount, 24);
	assert.equal(ranked[0].wallSecs, 3633.7);
	assert.equal(ranked[0].wallStatus, "measured");
	assert.equal(ranked[0].usdStatus, "unknown");
	assert.equal(ranked[0].sampleId, "e1001");
	assert.equal(ranked[1].kind, "bash");
	assert.equal(ranked[1].threadCount, 13);
	assert.ok(ranked[0].score > ranked[1].score);

	// When both clusters (with entry_ids) and patterns are present, prefer clusters so --enrich has entryIds.
	const both = parseFkitScripts({
		patterns: [{ skeleton: "foo", source: "log-codemode", runs: 5, threads: 2, total_seconds: 10 }],
		clusters: [{ id: "abc123", kind: "codemode", skeleton: "foo", runs: 5, threads: 2, entry_ids: [101, 102], wall_secs: 10 }],
	});
	assert.equal(both.length, 1);
	assert.equal(both[0].id, "abc123");
	assert.deepEqual(both[0].entryIds, [101, 102]);
});
