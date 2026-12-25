import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceTree } from "../server/activity.ts";
import { change, checked } from "../server/config.ts";
import { createOverview } from "./overview.ts";
import {
	buildShadowRoutingSnapshot,
	classifyPayerFunding,
	readShadowDomainConfig,
	resolveThreadDomain,
	summarizeFunding,
	type ObservedPayerRow,
} from "./shadow-routing.ts";

const emptyTok = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

test("four-way funding classification separates plan-included, credit-funded valuation, actual net cash, and unknown balances", () => {
	// (a) Plan-included allowance: $0 cash overage when overage is inactive
	const planRow = classifyPayerFunding({ id: "anthropic-threads", usd: 42.5, overageActive: false, entitlementVerified: true });
	assert.equal(planRow.fundingCategory, "plan_included");
	assert.equal(planRow.billingClass, "native_subscription");
	assert.equal(planRow.entitlementStatus, "verified");
	assert.equal(planRow.planAllowanceEquivUsd, 42.5);
	assert.equal(planRow.creditFundedValuationUsd, 0);
	assert.equal(planRow.netCashUsd, 0);
	assert.deepEqual(planRow.creditBalance, { status: "not_applicable" });

	// (a') Plan with active overage: never guesses exact cash split from rate-limit headers
	const planOverage = classifyPayerFunding({ id: "anthropic-threads", usd: 19.25, overageActive: true, entitlementVerified: true });
	assert.equal(planOverage.fundingCategory, "net_cash");
	assert.equal(planOverage.overageActive, true);
	assert.equal(planOverage.netCashUsd, "unknown");
	assert.deepEqual(planOverage.creditBalance, { status: "unknown" });

	// (b) Credit-funded API valuation with unverified balance: valuation != net cash, balance stays unknown
	const creditUnknown = classifyPayerFunding({
		id: "google-api",
		usd: 18.75,
		creditBalance: { remainingUsd: 999, verified: false, observedAt: 1000 },
	});
	assert.equal(creditUnknown.fundingCategory, "credit_funded");
	assert.equal(creditUnknown.creditFundedValuationUsd, 18.75);
	assert.equal(creditUnknown.netCashUsd, "unknown");
	assert.deepEqual(creditUnknown.creditBalance, { status: "unknown" });

	// (b') Credit-funded API with verified positive credit balance: $0 net cash, balance verified
	const creditVerified = classifyPayerFunding({
		id: "google-helium",
		usd: 3.1,
		creditBalance: { remainingUsd: 250, verified: true, observedAt: 2000 },
	});
	assert.equal(creditVerified.fundingCategory, "credit_funded");
	assert.equal(creditVerified.creditFundedValuationUsd, 3.1);
	assert.equal(creditVerified.netCashUsd, 0);
	assert.deepEqual(creditVerified.creditBalance, { status: "verified", remainingUsd: 250, observedAt: 2000 });

	// (c) Actual net cash / billed overage
	const billedCash = classifyPayerFunding({ id: "direct-overage", billingClass: "paid_overage", usd: 6.4, entitlementVerified: true });
	assert.equal(billedCash.fundingCategory, "net_cash");
	assert.equal(billedCash.netCashUsd, 6.4);
	assert.equal(billedCash.creditFundedValuationUsd, 0);
	assert.equal(billedCash.planAllowanceEquivUsd, 0);

	// (d) Unknown / unverified bundle or unassigned provider
	for (const id of ["agy-pro", "openai", "other-mystery"]) {
		const unk = classifyPayerFunding({ id, usd: 4.2 });
		assert.equal(unk.fundingCategory, "unknown", id);
		assert.equal(unk.entitlementStatus, "unknown", id);
		assert.equal(unk.netCashUsd, "unknown", id);
		assert.deepEqual(unk.creditBalance, { status: "unknown" }, id);
	}
});

test("summarizeFunding preserves exact $0 cash for plan-only days and separates known cash from unknown totals", () => {
	const planOnly: ObservedPayerRow[] = [
		{
			id: "anthropic-threads",
			usd: 30,
			turns: 12,
			tokens: emptyTok,
			...classifyPayerFunding({ id: "anthropic-threads", usd: 30 }),
			cacheReadUsd: 10,
			cacheWriteUsd: 4.5,
		},
	];
	const s1 = summarizeFunding(planOnly);
	assert.equal(s1.planIncludedUsd, 30);
	assert.equal(s1.creditFundedValuationUsd, 0);
	assert.equal(s1.netCashUsd, 0);
	assert.equal(s1.knownNetCashUsd, 0);
	assert.equal(s1.unknownBalanceCount, 0);
	assert.equal(s1.cacheCost.cacheReadUsd, 10);
	assert.equal(s1.cacheCost.cacheWriteUsd, 4.5);

	const mixed: ObservedPayerRow[] = [
		...planOnly,
		{
			id: "google-api",
			usd: 14.2,
			turns: 9,
			tokens: emptyTok,
			...classifyPayerFunding({ id: "google-api", usd: 14.2 }),
			cacheReadUsd: 2.1,
			cacheWriteUsd: "unknown",
		},
		{
			id: "direct-overage",
			usd: 5.5,
			turns: 2,
			tokens: emptyTok,
			...classifyPayerFunding({ id: "direct-overage", billingClass: "paid_overage", usd: 5.5 }),
			cacheReadUsd: 0,
			cacheWriteUsd: 0,
		},
		{
			id: "openai",
			usd: 1.75,
			turns: 1,
			tokens: emptyTok,
			...classifyPayerFunding({ id: "openai", usd: 1.75 }),
			cacheReadUsd: 0,
			cacheWriteUsd: "unknown",
		},
	];
	const s2 = summarizeFunding(mixed);
	assert.equal(s2.planIncludedUsd, 30);
	assert.equal(s2.creditFundedValuationUsd, 14.2);
	assert.equal(s2.unknownValuationUsd, 1.75);
	assert.equal(s2.netCashUsd, "unknown");
	assert.equal(s2.knownNetCashUsd, 5.5);
	assert.equal(s2.unknownBalanceCount, 2);
	assert.equal(s2.cacheCost.cacheReadUsd, 12.1);
	assert.equal(s2.cacheCost.cacheWriteUsd, "unknown");
	assert.equal(s2.cacheCost.knownCacheWriteUsd, 4.5);
	assert.equal(s2.cacheCost.unknownCacheWriteRows, 2);
});

test("Log = f(config) routing schema stays strictly shadow-only and resolves room+thread overrides deterministically", () => {
	// Strictly shadow-only: active mode is refused by config validation
	assert.equal(checked("routing.mode", "shadow"), "shadow");
	assert.equal(checked("routing.mode", "off"), "off");
	assert.throws(() => checked("routing.mode", "active"));

	const tree: WorkspaceTree = {
		root: 1,
		rooms: [
			{ id: 100, title: "Work Root", home: 1 },
			{ id: 110, title: "Personal Subroom", home: 100 },
			{ id: 200, title: "Conflicting Room", home: 1 },
		],
		artifacts: [
			{ id: 101, title: "Work Doc", home: 100 },
			{ id: 111, title: "Nested Personal Doc", home: 110 },
			{ id: 112, title: "Explicit Work Thread", home: 110 },
			{ id: 201, title: "Child of Conflict", home: 200 },
			{ id: 300, title: "Root Doc", home: 1 },
		],
	};

	const home = mkdtempSync(join(tmpdir(), "shadow-routing-cfg-"));
	try {
		change(
			{
				set: {
					"routing.mode": "shadow",
					"routing.defaultDomain": "personal",
					"routing.workRooms": [100, 200],
					"routing.personalRooms": [110, 200],
					"routing.workThreads": [112],
					"routing.personalThreads": [101],
				},
			},
			"test",
			home,
			"synthetic room/thread overrides",
		);
		const cfg = readShadowDomainConfig(home);
		assert.equal(cfg.mode, "shadow");
		assert.equal(cfg.defaultDomain, "personal");

		// Root doc falls back to default
		assert.deepEqual(resolveThreadDomain(300, cfg, tree), {
			threadId: 300,
			domainId: "personal",
			source: "default",
			matchedRoomId: null,
			conflict: false,
		});
		// Room cascade: 100 -> work
		assert.deepEqual(resolveThreadDomain(100, cfg, tree), {
			threadId: 100,
			domainId: "work",
			source: "room_override",
			matchedRoomId: 100,
			conflict: false,
		});
		// Nearest ancestor room wins: 111 is inside personal subroom 110 inside work room 100
		assert.deepEqual(resolveThreadDomain(111, cfg, tree), {
			threadId: 111,
			domainId: "personal",
			source: "room_override",
			matchedRoomId: 110,
			conflict: false,
		});
		// Thread override beats room override (both directions)
		assert.deepEqual(resolveThreadDomain(112, cfg, tree), {
			threadId: 112,
			domainId: "work",
			source: "thread_override",
			matchedRoomId: null,
			conflict: false,
		});
		assert.deepEqual(resolveThreadDomain(101, cfg, tree), {
			threadId: 101,
			domainId: "personal",
			source: "thread_override",
			matchedRoomId: null,
			conflict: false,
		});
		// Conflict falls back conservatively to personal (never silently widens into work)
		assert.deepEqual(resolveThreadDomain(201, cfg, tree), {
			threadId: 201,
			domainId: "personal",
			source: "room_override",
			matchedRoomId: 200,
			conflict: true,
		});

		// Snapshot enforces shadow-only invariants and resolves threadId against tree
		const snap = buildShadowRoutingSnapshot({
			home,
			tree,
			threadId: 112,
			now: 1_800_000_000_000,
			configOverride: { threadsModel: "NeonApi", threadsAccount: "personal", workersModel: "helium", workersAccount: "ap" },
		});
		assert.equal(snap.schema, "log.usage.routing-shadow/1");
		assert.equal(snap.liveSwitchingEnabled, false);
		assert.equal(snap.liveProbesEnabled, false);
		assert.equal(snap.autoFallbackMutated, false);
		assert.equal(snap.resolvedThread?.domainId, "work");
		assert.equal(snap.resolvedThread?.source, "thread_override");

		// threads.account=personal is Anthropic-only; NeonApi in work stays on work-api (credit_funded, unknown balance)
		const workThread = snap.plans.find((p) => p.domainId === "work" && p.surface === "threads");
		assert.equal(workThread?.ok, true);
		assert.equal(workThread?.effectivePayer, "work-api");
		assert.equal(workThread?.fundingCategory, "credit_funded");
		assert.deepEqual(workThread?.creditBalance, { status: "unknown" });

		// NeonApi has no personal route -> blocked cleanly in personal domain
		const personalThread = snap.plans.find((p) => p.domainId === "personal" && p.surface === "threads");
		assert.equal(personalThread?.ok, false);

		// Evidence gate stays shadow with no verified observations
		for (const g of snap.evidenceGate) {
			assert.equal(g.promote, false);
			assert.equal(g.recommendedMode, "shadow");
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("createOverview exposes four-way funding clarity and shadow routing snapshot on synthetic SQLite data", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-shadow-overview-"));
	try {
		mkdirSync(join(home, "jobs"));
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

		const day = "2027-03-15";
		const at = Date.parse("2027-03-15T16:00:00Z");
		const ins = db.prepare("INSERT INTO entries VALUES (?, ?, ?)");
		// Synthetic Anthropic plan call (measured cacheWrite cost)
		ins.run(
			1001,
			1,
			JSON.stringify({
				kind: "pi.assistant",
				model: [
					{
						timestamp: at,
						provider: "anthropic",
						model: "claude-opus-5-6",
						stopReason: "stop",
						usage: {
							input: 1000,
							output: 200,
							cacheRead: 50_000,
							cacheWrite: 10_000,
							cost: { input: 0.01, output: 0.01, cacheRead: 0.03, cacheWrite: 0.15, total: 0.2 },
						},
						content: [],
					},
				],
			}),
		);
		// Synthetic Google API credit-funded call (implicit caching -> cacheWriteUsd unknown)
		ins.run(
			1002,
			1,
			JSON.stringify({
				kind: "pi.assistant",
				model: [
					{
						timestamp: at + 10_000,
						provider: "google",
						model: "gemini-4-neon",
						stopReason: "stop",
						usage: {
							input: 20_000,
							output: 500,
							cacheRead: 80_000,
							cacheWrite: 0,
							cost: { input: 0.06, output: 0.01, cacheRead: 0.012, cacheWrite: 0, total: 0.082 },
						},
						content: [],
					},
				],
			}),
		);
		db.close();

		const ov = createOverview({
			home,
			getQuota: () => ({ anthropic: { windows: { "5h": { utilization: 0.2, resetsAt: at + 3_600_000 } }, overageInUse: false }, plans: {} }),
		})(day);

		const anth = ov.payers.find((p: any) => p.id === "anthropic-threads");
		const goog = ov.payers.find((p: any) => p.id === "google-api");
		assert.equal(anth?.fundingCategory, "plan_included");
		assert.equal(anth?.netCashUsd, 0);
		assert.equal(anth?.entitlementStatus, "verified");
		assert.equal(anth?.cacheWriteUsd, 0.15);

		assert.equal(goog?.fundingCategory, "credit_funded");
		assert.equal(goog?.creditFundedValuationUsd, 0.082);
		assert.equal(goog?.netCashUsd, "unknown");
		assert.deepEqual(goog?.creditBalance, { status: "unknown" });
		assert.equal(goog?.cacheWriteUsd, "unknown");

		assert.equal(ov.summary.funding.planIncludedUsd, 0.2);
		assert.equal(ov.summary.funding.creditFundedValuationUsd, 0.08);
		assert.equal(ov.summary.funding.netCashUsd, "unknown");
		assert.equal(ov.summary.funding.knownNetCashUsd, 0);
		assert.equal(ov.summary.funding.unknownBalanceCount, 1);
		assert.equal(ov.summary.funding.cacheCost.cacheWriteUsd, "unknown");
		assert.equal(ov.summary.funding.cacheCost.knownCacheWriteUsd, 0.15);

		assert.equal(ov.shadow.schema, "log.usage.routing-shadow/1");
		assert.equal(ov.shadow.liveSwitchingEnabled, false);
		assert.equal(ov.shadow.liveProbesEnabled, false);
		assert.equal(ov.shadow.autoFallbackMutated, false);
		assert.equal(ov.shadow.recordsCount, 2);
		assert.equal(ov.shadow.evidenceGate.every((g: any) => g.recommendedMode === "shadow"), true);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
