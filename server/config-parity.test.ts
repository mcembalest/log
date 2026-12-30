// Parity & reconciliation tests for server/config.ts + server/config-api.ts.
// Verifies one validation + effects path across UI POST, file import, startup reconciliation and rollback,
// observational GET reads, and desired vs applied generation tracking. No live requests.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configRoutes } from "./config-api.ts";
import { change, conf, configFile, generations } from "./config.ts";

const makeHarness = (
	home: string,
	{
		refuse = () => undefined as string | undefined,
		effects = async () => {},
		currentModel,
	}: {
		refuse?: (set: Partial<Record<string, unknown>>) => string | undefined;
		effects?: (paths: string[]) => Promise<void>;
		currentModel?: () => string | undefined;
	} = {},
) => {
	let lastStatus = 200;
	let lastJson: any;
	let reqBody = "";
	type Options = Parameters<typeof configRoutes>[0];
	const route = configRoutes({
		home,
		refuse: refuse as Options["refuse"],
		effects,
		currentModel,
		body: async () => reqBody,
		sender: async () => "User",
		picks: async () => ({}),
		watchers: { all: () => [], setPaused: () => {} },
		threadTitle: () => undefined,
		json: (_req, _res, value) => {
			lastStatus = 200;
			lastJson = value;
		},
	});
	const res = {
		writeHead(n: number) {
			lastStatus = n;
			return this;
		},
		end(chunk?: string) {
			lastJson = chunk ? JSON.parse(chunk) : undefined;
		},
	};
	const call = async (method: string, path: string, payload?: unknown) => {
		lastStatus = 200;
		lastJson = undefined;
		reqBody = payload === undefined ? "" : JSON.stringify(payload);
		await route(
			{ method } as Parameters<typeof route>[0],
			res as unknown as Parameters<typeof route>[1],
			new URL(path, "http://localhost"),
		);
		return { status: lastStatus, json: lastJson };
	};
	return { route, call };
};

test("configuration reads distinguish the live settings, source errors and export query flags", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-http-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	change({ set: { "limits.gates": 17 } }, "fixture", home);
	const { call } = makeHarness(home, { effects: async () => assert.fail("unexpected effect") });
	const before = generations(home);
	const path = configFile(home);
	writeFileSync(path, "{");
	const view = await call("GET", "/api/config");
	assert.equal(view.status, 200);
	assert.equal(view.json.sync.file.status, "invalid");
	assert.ok(view.json.ir.errors.length > 0);
	assert.deepEqual(view.json.picks, {});
	assert.equal(view.json.declarative["limits.gates"], 17);
	const file = (await call("GET", "/api/config/file?all=true&ir=false")).json;
	assert.deepEqual(file.$ir, view.json.ir);
	assert.deepEqual(file, { ...view.json.declarative, $ir: view.json.ir });
	const full = (await call("GET", "/api/config/file?all=1&ir=0")).json;
	assert.deepEqual(full, Object.fromEntries(view.json.settings.map((s: { path: string; value: unknown }) => [s.path, s.value])));
	assert.equal(readFileSync(path, "utf8"), "{");
	assert.deepEqual(generations(home), before);
});

test("reading settings cannot activate a model rejected by readiness checks", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-settings-parity-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	const initial = conf("threads.model", home);
	const patch = { "threads.model": initial === "Opus" ? "Fable" : "Opus" };
	let status = 0;
	type Options = Parameters<typeof configRoutes>[0];
	const options = {
		home, refuse: () => "simulated unavailable model",
		body: async () => JSON.stringify({ set: patch }),
		json: () => {}, effects: async () => {},
	} as unknown as Options;
	const route = configRoutes(options);
	const res = { writeHead(n: number) { status = n; return this; }, end() {} };
	const request = (method: string, path: string) => route(
		{ method } as Parameters<typeof route>[0],
		res as unknown as Parameters<typeof route>[1],
		new URL(path, "http://localhost"),
	);
	await request("POST", "/api/config");
	assert.equal(status, 400);
	assert.equal(conf("threads.model", home), initial);
	writeFileSync(join(home, "config.json"), JSON.stringify(patch));
	await request("GET", "/api/config/file");
	assert.equal(conf("threads.model", home), initial, "file read committed a rejected model");
});

test("GET /api/config and GET /api/config/file are observational and surface pending vs refused file state", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-settings-obs-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	change({ set: { "limits.gates": 10 } }, "User", home);

	let unavailable = true;
	const effectCalls: string[][] = [];
	const { call } = makeHarness(home, {
		refuse: (set) => (unavailable && set["threads.model"] === "Fable" ? "Fable not ready" : undefined),
		effects: async (paths) => { effectCalls.push(paths); },
	});

	// Write a refused patch to config.json; GETs must not commit or run effects.
	writeFileSync(configFile(home), JSON.stringify({ "limits.gates": 10, "threads.model": "Fable" }));
	const fileGet = await call("GET", "/api/config/file");
	assert.equal(fileGet.status, 200);
	assert.equal(fileGet.json["threads.model"], undefined);
	assert.equal(conf("threads.model", home), "Opus");

	const cfgGet = await call("GET", "/api/config");
	assert.equal(cfgGet.status, 200);
	assert.equal(cfgGet.json.sync.desired, 1);
	assert.equal(cfgGet.json.sync.applied, 1);
	assert.equal(cfgGet.json.sync.inSync, false);
	assert.equal(cfgGet.json.sync.file.status, "refused");
	assert.equal(cfgGet.json.sync.file.error, "Fable not ready");
	assert.equal(effectCalls.length, 0);
	assert.equal(generations(home).length, 1);

	// Explicit POST /api/config/file also enforces readiness and refuses without overwriting config.json.
	const refusedPost = await call("POST", "/api/config/file");
	assert.equal(refusedPost.status, 400);
	assert.equal(refusedPost.json.stage, "refuse");
	assert.equal(refusedPost.json.error, "Fable not ready");
	assert.equal(conf("threads.model", home), "Opus");
	assert.equal(generations(home).length, 1);
	assert.equal(effectCalls.length, 0);
	assert.deepEqual(JSON.parse(readFileSync(configFile(home), "utf8")), { "limits.gates": 10, "threads.model": "Fable" });

	// Once Fable becomes available, GET observes "pending" (still without mutating), and POST /api/config/file applies it + effects.
	unavailable = false;
	const pendingGet = await call("GET", "/api/config");
	assert.equal(pendingGet.json.sync.file.status, "pending");
	assert.equal(conf("threads.model", home), "Opus");

	const appliedPost = await call("POST", "/api/config/file");
	assert.equal(appliedPost.status, 200);
	assert.equal(conf("threads.model", home), "Fable");
	assert.equal(generations(home).length, 2);
	assert.deepEqual(effectCalls, [["threads.model"]]);
	assert.equal(appliedPost.json.sync.desired, 2);
	assert.equal(appliedPost.json.sync.applied, 2);
	assert.equal(appliedPost.json.sync.inSync, true);
	assert.equal(appliedPost.json.sync.file.status, "in-sync");
});

test("rollback enforces readiness checks and executes runtime effects", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-settings-rollback-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");

	let fableReady = true;
	const effectCalls: string[][] = [];
	const { call } = makeHarness(home, {
		refuse: (set) => (!fableReady && set["threads.model"] === "Fable" ? "Fable unavailable" : undefined),
		effects: async (paths) => { effectCalls.push(paths); },
	});

	// Gen 1: Fable, Gen 2: Opus
	assert.equal((await call("POST", "/api/config", { set: { "threads.model": "Fable" } })).status, 200);
	assert.equal((await call("POST", "/api/config", { set: { "threads.model": "Opus" } })).status, 200);
	assert.equal(generations(home).length, 2);
	effectCalls.length = 0;

	// Now Fable goes down -> rolling back to gen 1 must be refused before mutating or running effects.
	fableReady = false;
	const blocked = await call("POST", "/api/config", { to: 1 });
	assert.equal(blocked.status, 400);
	assert.equal(blocked.json.error, "Fable unavailable");
	assert.equal(conf("threads.model", home), "Opus");
	assert.equal(generations(home).length, 2);
	assert.equal(effectCalls.length, 0);

	// Fable comes back -> rollback succeeds and triggers runtime effects.
	fableReady = true;
	const ok = await call("POST", "/api/config", { to: 1 });
	assert.equal(ok.status, 200);
	assert.equal(conf("threads.model", home), "Fable");
	assert.equal(generations(home).length, 3);
	assert.deepEqual(effectCalls, [["threads.model"]]);
	assert.equal(ok.json.sync.desired, 3);
	assert.equal(ok.json.sync.applied, 3);
});

test("startup reconciliation validates config.json, runs effects, materializes missing file, and aligns runtime drift", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-settings-startup-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	change({ set: { "limits.gates": 9 } }, "User", home, "seed", { mirror: false });
	assert.equal(existsSync(configFile(home)), false);

	// 1) Missing config.json is materialized on startup without creating a new generation.
	const h1 = makeHarness(home);
	const r1 = await h1.route.reconcileStartup();
	assert.equal(r1.ok, true);
	assert.equal(existsSync(configFile(home)), true);
	assert.equal(generations(home).length, 1);

	// 2) Rejected config.json edit on startup is refused without committing or running effects.
	writeFileSync(configFile(home), JSON.stringify({ "limits.gates": 9, "threads.model": "Fable" }));
	let liveModel = "Opus";
	const h2Effects: string[][] = [];
	const h2 = makeHarness(home, {
		currentModel: () => liveModel,
		refuse: (set) => (set["threads.model"] === "Fable" ? "Fable halted" : undefined),
		effects: async (paths) => { h2Effects.push(paths); liveModel = conf("threads.model", home); },
	});
	const r2 = await h2.route.reconcileStartup();
	assert.equal(r2.ok, false);
	assert.equal(r2.stage, "refuse");
	assert.equal(conf("threads.model", home), "Opus");
	assert.equal(liveModel, "Opus");
	assert.equal(h2Effects.length, 0);
	assert.equal(h2.route.syncStatus().file.status, "refused");

	// 3) Valid config.json edit on startup commits generation and runs effects so liveModel updates.
	const h3Effects: string[][] = [];
	const h3 = makeHarness(home, {
		currentModel: () => liveModel,
		effects: async (paths) => { h3Effects.push(paths); liveModel = conf("threads.model", home); },
	});
	const r3 = await h3.route.reconcileStartup();
	assert.equal(r3.ok, true);
	assert.equal(conf("threads.model", home), "Fable");
	assert.equal(liveModel, "Fable");
	assert.deepEqual(h3Effects, [["threads.model"]]);
	assert.equal(h3.route.syncStatus().desired, 2);
	assert.equal(h3.route.syncStatus().applied, 2);
	assert.equal(h3.route.syncStatus().inSync, true);

	// 4) Runtime drift (DB has Fable, server booted with Opus) is reconciled on startup via effects.
	liveModel = "Opus";
	const h4Effects: string[][] = [];
	const h4 = makeHarness(home, {
		currentModel: () => liveModel,
		effects: async (paths) => {
			h4Effects.push(paths);
			if (paths.includes("threads.model")) liveModel = conf("threads.model", home);
		},
	});
	const r4 = await h4.route.reconcileStartup();
	assert.equal(r4.ok, true);
	assert.equal(liveModel, "Fable");
	assert.deepEqual(h4Effects, [["threads.model"]]);

	// 5) Runtime drift when desired model is unavailable leaves applied=0 < desired=2 and surfaces the error.
	liveModel = "Opus";
	const h5Effects: string[][] = [];
	const h5 = makeHarness(home, {
		currentModel: () => liveModel,
		refuse: (set) => (set["threads.model"] === "Fable" ? "Fable halted at boot" : undefined),
		effects: async (paths) => { h5Effects.push(paths); },
	});
	const r5 = await h5.route.reconcileStartup();
	assert.equal(r5.ok, false);
	assert.equal(r5.stage, "refuse");
	assert.equal(liveModel, "Opus");
	assert.equal(h5Effects.length, 0);
	assert.equal(h5.route.syncStatus().desired, 2);
	assert.equal(h5.route.syncStatus().applied, 0);
	assert.equal(h5.route.syncStatus().error, "Fable halted at boot");
});

test("failed runtime effects surface desired > applied until reconciled, and pendingRestart clears on rollback", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-settings-applied-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	change({ set: { "limits.gates": 10 } }, "User", home);

	let failEffects = true;
	const { call } = makeHarness(home, {
		effects: async (paths) => {
			if (failEffects && paths.includes("threads.model")) throw new Error("provider switch timed out");
		},
	});

	// Commit gen 2, but runtime effect throws -> desired=2, applied=1, error surfaced.
	const failed = await call("POST", "/api/config", { set: { "threads.model": "Fable" } });
	assert.equal(failed.status, 500);
	assert.equal(failed.json.stage, "effects");
	assert.equal(failed.json.sync.desired, 2);
	assert.equal(failed.json.sync.applied, 1);
	assert.equal(failed.json.sync.inSync, false);
	assert.equal(failed.json.sync.error, "provider switch timed out");

	// Reconcile once effects recover -> applied catches up to desired=2 without creating a spurious generation.
	failEffects = false;
	const recovered = await call("POST", "/api/config/file");
	assert.equal(recovered.status, 200);
	assert.equal(recovered.json.sync.desired, 2);
	assert.equal(recovered.json.sync.applied, 2);
	assert.equal(recovered.json.sync.error, undefined);
	assert.equal(recovered.json.sync.inSync, true);

	// Restart-required setting flags pendingRestart, then clears cleanly on rollback.
	const portChange = await call("POST", "/api/config", { set: { "system.port": 5050 } });
	assert.equal(portChange.status, 200);
	assert.deepEqual(portChange.json.sync.pendingRestart, ["system.port"]);
	assert.equal(portChange.json.sync.inSync, false);

	const rolledBack = await call("POST", "/api/config", { to: 2 });
	assert.equal(rolledBack.status, 200);
	assert.deepEqual(rolledBack.json.sync.pendingRestart, []);
	assert.equal(rolledBack.json.sync.inSync, true);
});
