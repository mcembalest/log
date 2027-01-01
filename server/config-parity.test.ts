// Parity & reconciliation tests for server/config.ts + server/config-api.ts.
// Verifies one validation + effects path across UI POST, file import, startup reconciliation and rollback,
// observational GET reads, and desired vs applied generation tracking. No live requests.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { configRoutes } from "./config-api.ts";
import { change, conf, configFile, generations, latestGeneration } from "./config.ts";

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

test("HTTP and native config reject mixed commands and stale generations before effects", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-cas-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const effects: string[][] = [];
	const { call, route } = makeHarness(home, { effects: async paths => { effects.push(paths); } });
	const set = { "limits.gates": 17 };
	const post = (payload: object) => call("POST", "/api/config", payload);
	assert.equal((await post({ set, expectedGeneration: 0 })).status, 200);
	for (const ask of [{ set, to: 1 }, { replace: set, set }, { replace: set, to: 1 }]) {
		assert.equal((await post(ask)).status, 400);
		assert.equal((await route.apply(ask, { by: "native" })).ok, false);
	}
	assert.equal((await post({ set, reconcile: true })).status, 400);
	assert.equal((await post({ to: 1, expectedGeneration: 0 })).status, 409);
	assert.equal((await post({ set, expectedGeneration: "1" })).status, 400);
	assert.equal((await route.apply({ set }, { by: "native", expectedGeneration: 0 })).ok, false);
	assert.equal(generations(home).length, 1);
	assert.deepEqual(effects, [["limits.gates"]]);
});

test("reapplying an unchanged model still requires readiness before effects", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-reapply-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const set = { "threads.model": "Fable" };
	change({ set }, "offline", home);
	const { route } = makeHarness(home, {
		refuse: patch => patch["threads.model"] === "Fable" ? "not ready" : undefined,
		effects: async () => assert.fail("refused reapply ran effects"),
	});
	const result = await route.apply({ set }, { by: "native" });
	assert.equal(result.ok, false);
	if (!result.ok) assert.equal(result.stage, "refuse");
	assert.equal(result.generation, 1);
});

test("a separate CLI writer between readiness and append invalidates the checked plan", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-writer-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	change({ set: { "limits.gates": 10 } }, "fixture", home);
	const file = join(home, "other.json");
	writeFileSync(file, JSON.stringify({ "limits.gates": 21 }));
	const { route } = makeHarness(home, {
		refuse: () => {
			execFileSync(process.execPath, ["server/config.ts", "apply", file], {
				env: { HOME: home, LOG_HOME: home, LOG_INSTANCE: join(home, "instance") },
			});
			return undefined;
		},
		effects: async () => assert.fail("stale effects"),
	});
	const result = await route.apply({ set: { "limits.gates": 19 } }, { by: "native", expectedGeneration: 1 });
	assert.equal(result.ok, false);
	if (!result.ok) assert.equal(result.stage, "conflict");
	assert.equal(result.generation, 2);
	assert.deepEqual(generations(home).map(g => g.by), ["cli", "fixture"]);
	assert.equal(conf("limits.gates", home), 21);
	assert.equal(JSON.parse(readFileSync(configFile(home), "utf8"))["limits.gates"], 21);
});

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

	// An empty rollback cannot acknowledge the failed effect.
	const unchanged = await call("POST", "/api/config", { to: 2 });
	assert.equal(unchanged.json.sync.applied, 1);
	assert.equal(unchanged.json.sync.error, "provider switch timed out");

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

test("overlapping host applies do not regress actual effects when an older one finishes late", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-order-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	let release!: () => void;
	const blocked = new Promise<void>(ok => { release = ok; });
	let entered!: () => void;
	const firstEffect = new Promise<void>(ok => { entered = ok; });
	let active: unknown;
	const { route } = makeHarness(home, { effects: async () => {
		const target = conf("limits.gates", home);
		if (target === 17) { entered(); await blocked; }
		active = target;
	} });
	const a = route.apply({ set: { "limits.gates": 17 } }, { by: "native" });
	await firstEffect;
	const b = route.apply({ set: { "limits.gates": 21 } }, { by: "mcp:fixture" });
	// Give the second writer the opportunity to run while the first effect waits.
	await Promise.race([b, new Promise<void>(resolve => setTimeout(resolve, 100))]);
	release();
	assert.equal((await a).ok, true);
	assert.equal((await b).ok, true);
	assert.equal(conf("limits.gates", home), 21);
	assert.equal(active, 21);
	assert.equal(route.syncStatus().inSync, true);
});

test("a failed prior effect is not acknowledged by an unrelated successful change", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-unrelated-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const { route } = makeHarness(home, { effects: async paths => {
		if (paths.includes("limits.gates")) throw Error("gate effect failed");
	} });
	assert.equal((await route.apply({ set: { "limits.gates": 17 } }, { by: "native" })).ok, false);
	assert.equal((await route.apply({ set: { "limits.todoStallHours": 101 } }, { by: "mcp:fixture" })).ok, true);
	assert.equal(route.syncStatus().desired, 2);
	assert.equal(route.syncStatus().inSync, false);
	assert.equal(route.syncStatus().error, "gate effect failed");
});

test("separate CLI writers cannot overwrite the config mirror out of append order", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-mirror-order-"));
	const ready = join(home, "ready"), release = join(home, "release"), started = join(home, "second-started");
	const source = new URL("./config.ts", import.meta.url).href;
	const aFile = join(home, "a.json"), bFile = join(home, "b.json");
	writeFileSync(aFile, JSON.stringify({ "limits.gates": 17 }));
	writeFileSync(bFile, JSON.stringify({ "limits.gates": 21 }));
	const env = { ...process.env, HOME: home, LOG_HOME: home, LOG_INSTANCE: join(home, "instance") };
	const first = spawn(process.execPath, ["--input-type=module", "--eval", `
		import fs from "node:fs"; import {syncBuiltinESMExports} from "node:module";
		const rename = fs.renameSync;
		fs.renameSync = (from,to) => {
			if (String(to) === ${JSON.stringify(join(home,"config.json"))}) {
				fs.writeFileSync(${JSON.stringify(ready)}, "");
				const until=Date.now()+6000; const wait=new Int32Array(new SharedArrayBuffer(4));
				while(!fs.existsSync(${JSON.stringify(release)}) && Date.now()<until) Atomics.wait(wait,0,0,10);
			}
			return rename(from,to);
		};
		syncBuiltinESMExports();
		const {change}=await import(${JSON.stringify(source)});
		change({set:{"limits.gates":17}},"fixture",${JSON.stringify(home)});
	`], { env, stdio: "pipe" });
	const exited = (cp: ReturnType<typeof spawn>) => new Promise<number|null>((ok,fail) => { cp.once("exit",ok); cp.once("error",fail); });
	const firstExit = exited(first);
	let second: ReturnType<typeof spawn> | undefined;
	t.after(() => { if (!existsSync(release)) writeFileSync(release,""); first.kill(); second?.kill(); rmSync(home,{recursive:true,force:true}); });
	const waitFor = async (path:string) => { for(let i=0;i<300&&!existsSync(path);i++) await new Promise(r=>setTimeout(r,10)); assert.ok(existsSync(path)); };
	await waitFor(ready);
	second = spawn(process.execPath, ["--input-type=module","--eval", `import fs from "node:fs";
		const {change}=await import(${JSON.stringify(source)});
		fs.writeFileSync(${JSON.stringify(started)},"");
		change({set:{"limits.gates":21}},"fixture",${JSON.stringify(home)});`], { env, stdio: "pipe" });
	const secondExit = exited(second);
	await waitFor(started);
	// With an unlocked mirror the second process completes while the older rename is paused.
	// With the fix it must wait briefly for the mirror lock.
	await Promise.race([secondExit,new Promise(r=>setTimeout(r,800))]);
	writeFileSync(release,"");
	assert.equal(await firstExit,0);
	assert.equal(await secondExit,0);
	assert.equal(conf("limits.gates",home),21);
	assert.equal(JSON.parse(readFileSync(configFile(home),"utf8"))["limits.gates"],21);
});

test("a same-generation failed reapply remains pending and explicit file reconciliation retries it", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-reapply-failed-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	change({ set: { "limits.gates": 17 } }, "fixture", home);
	let fail = true, effects = 0;
	const { route } = makeHarness(home, { effects: async paths => {
		assert.deepEqual(paths, ["limits.gates"]); effects++;
		if (fail) throw Error("same-generation effect refused");
	} });
	assert.equal((await route.apply({ set: { "limits.gates": 17 } }, { by: "native" })).ok, false);
	assert.equal(latestGeneration(home), 1);
	assert.equal(route.syncStatus().inSync, false);
	fail = false;
	assert.equal((await route.reconcileFile()).ok, true);
	assert.equal(effects, 2);
	assert.equal(latestGeneration(home), 1);
	assert.equal(route.syncStatus().inSync, true);
});

test("a compatibility-mirror failure reports saved generation without running effects", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-mirror-failed-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	mkdirSync(configFile(home)); // rename to a directory is a deterministic mirror error
	let effects = 0;
	const { route } = makeHarness(home, { effects: async () => { effects++; } });
	const result = await route.apply({ set: { "limits.gates": 17 } }, { by: "native" });
	assert.equal(result.ok, false);
	if (!result.ok) assert.equal(result.stage, "effects");
	assert.equal(result.generation, 1);
	assert.equal(latestGeneration(home), 1);
	assert.equal(conf("limits.gates", home), 17);
	assert.equal(effects, 0);
	assert.equal(route.syncStatus().inSync, false);
	rmSync(configFile(home),{recursive:true});
	assert.equal((await route.reconcileFile({materializeIfMissing:true})).ok, true);
	assert.equal(effects, 1);
	assert.equal(route.syncStatus().inSync, true);
});

test("an external CLI generation during a host effect remains unapplied until explicit reconciliation", async t => {
	const home = mkdtempSync(join(tmpdir(), "config-effect-cli-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	let active: unknown, advanced = false;
	const { route } = makeHarness(home, { effects: async () => {
		const value = conf("limits.gates", home);
		if (!advanced) {
			advanced = true;
			const file = join(home, "later.json");
			writeFileSync(file, JSON.stringify({ "limits.gates": 21 }));
			execFileSync(process.execPath, ["server/config.ts", "apply", file], { env: { ...process.env, HOME: home, LOG_HOME: home, LOG_INSTANCE: join(home,"instance") } });
		}
		active = value;
	} });
	assert.equal((await route.apply({ set: { "limits.gates": 17 } }, { by: "native" })).ok, true);
	assert.equal(conf("limits.gates", home), 21);
	assert.equal(active, 17);
	assert.equal(route.syncStatus().inSync, false);
	assert.equal((await route.reconcileFile()).ok, true);
	assert.equal(active, 21);
	assert.equal(route.syncStatus().inSync, true);
});
