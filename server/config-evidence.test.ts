// Tests for unified non-secret policy read model (GET /api/config -> policies) and cybernetic evidence hook
// (GET /api/config/evidence + POST /api/config/evidence/viewport).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configRoutes } from "./config-api.ts";
import { buildConfigEvidence, buildPolicySummary, custodianDiagnostics, recordViewportSample } from "./config-evidence.ts";
import { RECEIPTS_FILE, type CustodianEvidence } from "./custodian.ts";
import { change, conf } from "./config.ts";

const makeHome = (t: test.TestContext): string => {
	const home = mkdtempSync(join(tmpdir(), "log-config-evidence-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	return home;
};

const makeClient = (home: string, extra?: Partial<Parameters<typeof configRoutes>[0]>) => {
	let status = 200;
	let payload: any;
	let reqBody = "";
	const route = configRoutes({
		home,
		refuse: () => undefined,
		effects: async () => {},
		body: async () => reqBody,
		sender: async () => "User",
		picks: async () => ({}),
		watchers: { all: () => [], setPaused: () => {} },
		threadTitle: (id) => (id === 1 ? "main" : `thread-${id}`),
		json: (_req, _res, value) => {
			status = 200;
			payload = value;
		},
		...extra,
	});
	const res = {
		setHeader() {},
		writeHead(n: number) {
			status = n;
			return this;
		},
		end(chunk?: string) {
			payload = chunk ? JSON.parse(chunk) : undefined;
		},
	};
	return async (method: string, path: string, body?: unknown) => {
		status = 200;
		payload = undefined;
		reqBody = body === undefined ? "" : JSON.stringify(body);
		const handled = await route(
			{ method } as Parameters<typeof route>[0],
			res as unknown as Parameters<typeof route>[1],
			new URL(path, "http://localhost"),
		);
		return { handled, status, json: payload };
	};
};

test("GET /api/config surfaces non-secret policies summary for mcp-grants.json and listeners", async (t) => {
	const home = makeHome(t);
	writeFileSync(
		join(home, "mcp-grants.json"),
		JSON.stringify([
			{
				app: "loggpt",
				tier: "principal-admin",
				sha256: "deadbeef_secret_hash_1",
				token: "tok_should_never_leak",
				webhookSecret: "whsec_should_never_leak",
				threads: "*",
				send: "*",
			},
			{
				app: "reader-bot",
				sha256: "deadbeef_secret_hash_2",
				threads: [10, 20],
				send: [],
			},
		]),
	);

	const call = makeClient(home, {
		watchers: {
			all: () => [
				{ id: 1, thread: 17437, name: "daily", source: "daily", every: 3600, cap: 5, paused: 0, last_run: 1000 },
				{ id: 2, thread: 25243, name: "docs", source: "software", every: 86400, cap: 10, paused: 1, last_run: null },
				{ id: 3, thread: 16694, name: "alerts", source: "daily", every: 600, cap: 20, paused: 2, last_run: 2000 },
			],
			setPaused: () => {},
		},
	});

	const r = await call("GET", "/api/config");
	assert.equal(r.handled, true);
	assert.equal(r.status, 200);
	const policies = r.json.policies;
	assert.equal(policies.mcp.exists, true);
	assert.deepEqual(policies.mcp.counts, { total: 2, principalAdmin: 1, scoped: 1, readOnly: 1 });
	assert.equal(policies.mcp.clients[0].id, "loggpt");
	assert.equal(policies.mcp.clients[0].tier, "principal-admin");
	assert.equal(policies.mcp.clients[0].allThreads, true);
	assert.equal(policies.mcp.clients[1].id, "reader-bot");
	assert.equal(policies.mcp.clients[1].readOnly, true);
	assert.deepEqual(policies.mcp.clients[1].threads, [10, 20]);

	// Strictly non-secret: zero hashes, tokens, or secrets anywhere in serialized output.
	const serialized = JSON.stringify(policies);
	assert.equal(serialized.includes("deadbeef_secret_hash"), false);
	assert.equal(serialized.includes("tok_should_never_leak"), false);
	assert.equal(serialized.includes("whsec_should_never_leak"), false);

	assert.deepEqual(policies.listeners.counts, { total: 3, active: 1, paused: 1, capped: 1 });
	assert.deepEqual(policies.listeners.bySource, { daily: 2, software: 1 });
	assert.equal(policies.listeners.caps.perThread, conf("limits.listenersPerThread", home));
	assert.equal(policies.listeners.schedules[0].status, "active");
	assert.equal(policies.listeners.schedules[1].status, "paused");
	assert.equal(policies.listeners.schedules[2].status, "capped");
});

test("buildPolicySummary handles missing mcp-grants.json cleanly", (t) => {
	const home = makeHome(t);
	const p = buildPolicySummary({ home, watchers: [] });
	assert.equal(p.mcp.exists, false);
	assert.deepEqual(p.mcp.counts, { total: 0, principalAdmin: 0, scoped: 0, readOnly: 0 });
	assert.deepEqual(p.listeners.counts, { total: 0, active: 0, paused: 0, capped: 0 });
});

test("POST /api/config/evidence/viewport validates, coalesces, and feeds GET /api/config/evidence quantiles + proposals", async (t) => {
	const home = makeHome(t);
	const call = makeClient(home, {
		evidence: {
			usage: () => ({ totalUsd: 840, avgDailyUsd: 120, todayUsd: 140, medianDailyUsd: 95, spikeRatio: 1.47 }),
			stalls: () => ({ openTodos: 12, openGates: 8, stalledGoals: 2, overduePrs: 1 }),
		},
	});

	// Rejects malformed or out-of-range viewport samples.
	const bad = await call("POST", "/api/config/evidence/viewport", { w: 10, h: 900 });
	assert.equal(bad.status, 400);

	// Record wide desktop samples directly across timestamps + verify coalescing via HTTP.
	const t0 = Date.now() - 10 * 60_000;
	for (let i = 0; i < 6; i++) {
		const res = recordViewportSample(home, { w: 1800 + i * 20, h: 1080, dpr: 2, surface: "todos", at: t0 + i * 120_000 }, t0 + i * 120_000);
		assert.equal(res.ok, true);
	}
	const http1 = await call("POST", "/api/config/evidence/viewport", { w: 390, h: 844, dpr: 3, surface: "chat", mobile: true });
	assert.equal(http1.status, 200);
	assert.equal(http1.json.recorded, true);
	// Duplicate identical sample within 60s coalesces cleanly.
	const http2 = await call("POST", "/api/config/evidence/viewport", { w: 390, h: 844, dpr: 3, surface: "chat", mobile: true });
	assert.equal(http2.status, 200);
	assert.equal(http2.json.recorded, false);

	const ev = await call("GET", "/api/config/evidence?days=7");
	assert.equal(ev.status, 200);
	assert.equal(ev.json.viewport.samples, 7);
	assert.equal(ev.json.viewport.classes.wide, 6);
	assert.equal(ev.json.viewport.classes.phone, 1);
	assert.equal(ev.json.viewport.widths.min, 390);
	assert.equal(ev.json.viewport.widths.max, 1900);
	assert.equal(ev.json.viewport.surfaces.todos.samples, 6);
	assert.equal(ev.json.viewport.surfaces.chat.samples, 1);

	const ids = ev.json.proposals.map((p: { id: string }) => p.id);
	assert.ok(ids.includes("visual-widen-board"), `expected visual-widen-board in ${ids}`);
	assert.ok(ids.includes("limits-gates-saturated"), `expected limits-gates-saturated in ${ids}`);
	assert.ok(ids.includes("threads-compact-tighter"), `expected threads-compact-tighter in ${ids}`);

	// Strictly observational: GET /api/config/evidence never mutates config.json.
	assert.equal(conf("visual.geometry.maxBoardW", home), 0);
	assert.equal(conf("threads.compactAt", home), 400_000);
});

test("high phone share with spacious density proposes comfortable density", (t) => {
	const home = makeHome(t);
	change({ set: { "visual.density": "spacious" } }, "test", home);
	const t0 = Date.now() - 20 * 60_000;
	for (let i = 0; i < 6; i++) {
		recordViewportSample(home, { w: 390, h: 844, surface: "chat", at: t0 + i * 120_000 }, t0 + i * 120_000);
	}
	const snap = buildConfigEvidence({ home, days: 7 });
	const prop = snap.proposals.find((p) => p.id === "visual-compact-mobile");
	assert.ok(prop);
	assert.deepEqual(prop.set, { "visual.density": "comfortable" });
});

test("GET /api/config exposes registered plugin manifests, and a failing registry never breaks the read", async (t) => {
	const home = makeHome(t);
	const manifests = [{ name: "notes", required: false, kind: "local" as const, description: "Notes", ui: { label: "Notes" }, settings: ["notes.max"] }];
	const withPlugins = await makeClient(home, { plugins: () => manifests })("GET", "/api/config");
	assert.equal(withPlugins.status, 200);
	assert.deepEqual(withPlugins.json.plugins, manifests);
	const none = await makeClient(home)("GET", "/api/config");
	assert.equal(none.status, 200);
	assert.equal("plugins" in none.json, false);
	const broken = await makeClient(home, { plugins: () => { throw new Error("not ready"); } })("GET", "/api/config");
	assert.equal(broken.status, 200);
	assert.equal("plugins" in broken.json, false);
});

const custodianSnap = (over: Partial<CustodianEvidence> = {}): CustodianEvidence => ({
	at: "2026-12-30T12:00:00.000Z",
	pressure: "nominal",
	loadPerCore: 0.2,
	diskFreePct: 42.5,
	orphanCount: 0,
	scratchSpillCount: 0,
	staleWorktreeCount: 0,
	staleContainedCount: 0,
	reapedLast24h: { pids: 0, spills: 0, runs: 0 },
	shouldShed: false,
	lastReceiptAt: null,
	...over,
});

test("evidence carries injected custodian vitals and no diagnostics when the host is calm", (t) => {
	const home = makeHome(t);
	const c = custodianSnap({ pressure: "elevated", loadPerCore: 0.9 });
	const snap = buildConfigEvidence({ home, custodian: c });
	assert.deepEqual(snap.custodian, c);
	assert.deepEqual(snap.diagnostics, []);
	assert.equal(snap.proposals.some((p) => p.id.startsWith("custodian")), false, "custodian never proposes a config diff");
});

test("shedding/critical pressure and orphans each emit a structured, non-mutating diagnostic", (t) => {
	const home = makeHome(t);
	const shedding = buildConfigEvidence({ home, custodian: custodianSnap({ pressure: "shedding", loadPerCore: 2, shouldShed: true, shedReason: "host shedding: load/core 2.00 (shedding at 1.5)" }) });
	assert.deepEqual(shedding.diagnostics.map((d) => [d.id, d.severity]), [["custodian-pressure", "warn"]]);
	assert.match(shedding.diagnostics[0].reason, /load\/core 2\.00/);
	assert.deepEqual(shedding.diagnostics[0].evidence, { pressure: "shedding", loadPerCore: 2, diskFreePct: 42.5 });

	const critical = buildConfigEvidence({ home, custodian: custodianSnap({ pressure: "critical", diskFreePct: null, orphanCount: 3, scratchSpillCount: 1, reapedLast24h: { pids: 4, spills: 0, runs: 1 }, shouldShed: true }) });
	assert.deepEqual(critical.diagnostics.map((d) => [d.id, d.severity]), [["custodian-pressure", "critical"], ["custodian-orphans", "warn"]]);
	assert.deepEqual(critical.diagnostics[0].evidence, { pressure: "critical", loadPerCore: 0.2 });
	assert.deepEqual(critical.diagnostics[1].evidence, { orphanCount: 3, scratchSpillCount: 1, reapedPids24h: 4 });
	assert.match(critical.diagnostics[1].title, /^3 orphaned Log test runners/);

	const one = custodianDiagnostics(custodianSnap({ orphanCount: 1 }));
	assert.deepEqual(one.map((d) => d.id), ["custodian-orphans"]);
	assert.match(one[0].title, /runner on the host$/);
	assert.deepEqual(custodianDiagnostics(null), []);
});

test("GET /api/config/evidence samples the custodian by default, read-only", async (t) => {
	const home = makeHome(t);
	const ev = await makeClient(home)("GET", "/api/config/evidence");
	assert.equal(ev.status, 200);
	assert.ok(ev.json.custodian, "custodian telemetry present with no config-api change");
	assert.ok(["nominal", "elevated", "shedding", "critical"].includes(ev.json.custodian.pressure));
	assert.equal(typeof ev.json.custodian.orphanCount, "number");
	assert.ok(Array.isArray(ev.json.diagnostics));
	assert.equal(existsSync(join(home, RECEIPTS_FILE)), false, "evidence never reaps or writes receipts");
	// An explicit null (sampling unavailable) is carried through without diagnostics.
	const none = buildConfigEvidence({ home, custodian: null });
	assert.equal(none.custodian, null);
	assert.deepEqual(none.diagnostics, []);
});
