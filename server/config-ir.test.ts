// The typed Config IR (config-ir.ts), log.config.ts authoring and loading (define-log.ts), and the Two-Layer contract:
// live edits are generations on top of an authored source and never rewrite it; bake folds them back on demand.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkConstraints, compileConfigIR, composeConfigs, renderLogConfigTs } from "./config-ir.ts";
import { bakeLogConfig, configSourceMeta, DEFINE_LOG_MODULE, defineLog, definePlugin, loadConfigSource, resolveConfigFile } from "./define-log.ts";
import { activeConfigInstance, adoptConfigInstance, forgetActiveConfigInstance, getConfigInstance, normalizeInstance, sanitizeMesh } from "./instance-config.ts";
import { configRoutes } from "./config-api.ts";
import { conf, configFile, exportConfig, generations, inspectFile, inspectFileAsync, reconcileFile } from "./config.ts";
import { get as getState, set as setState } from "./state.ts";

const tempHome = (t: { after: (fn: () => void) => void }, db = true): string => {
	const home = mkdtempSync(join(tmpdir(), "log-config-ir-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	if (db) writeFileSync(join(home, "log.sqlite"), "");
	return home;
};
const tsSource = (body: string): string => `import { defineLog } from ${JSON.stringify(DEFINE_LOG_MODULE)};\nexport default defineLog(${body});\n`;

const NESTED = { visual: { preset: "studio", scale: 0.9 }, threads: { model: "NeonApi", compactAt: 300_000 } } as const;
const FLAT = { "visual.preset": "studio", "visual.scale": 0.9, "threads.model": "NeonApi", "threads.compactAt": 300_000 } as const;

test("defineLog: nested groups and flat dot paths compile to the same validated minimal overrides", () => {
	const nested = compileConfigIR(defineLog(NESTED));
	const flat = compileConfigIR(defineLog(FLAT));
	const mixed = compileConfigIR({ visual: { preset: "studio" }, "visual.scale": 0.9, threads: { model: "NeonApi", compactAt: 300_000 } });
	assert.equal(nested.ok, true, nested.errors.join("; "));
	assert.equal(nested.sourceKind, "ts");
	assert.equal(nested.version, 1);
	assert.deepEqual(nested.values, FLAT);
	assert.deepEqual(flat.values, nested.values);
	assert.deepEqual(mixed.values, nested.values);
	// Defaults drop out, null resets, values normalize through checked() (trim, option order, id sort).
	const norm = compileConfigIR({ threads: { model: "Opus" }, local: { name: "  Mine  " }, nightly: { jobs: ["vet-memos", "vet-code"] }, activity: { mutedRooms: [5, 2, 5] }, limits: { gates: null } });
	assert.deepEqual(norm.values, { "activity.mutedRooms": [2, 5], "local.name": "Mine" });
	// Unknown keys, bad values and conflicting duplicates are errors, never thrown.
	const bad = compileConfigIR({ threads: { model: "Nope", bogus: 1 }, "visual.scale": 0.9, visual: { scale: 1.1 } });
	assert.equal(bad.ok, false);
	assert.ok(bad.errors.some((e) => e.startsWith("threads.model:")));
	assert.ok(bad.errors.some((e) => e === "threads.bogus: no such setting"));
	assert.ok(bad.errors.some((e) => e.includes("visual.scale: set twice")));
	assert.equal(compileConfigIR("nope").ok, false);
});

test("composeConfigs: deterministic base + plugin defaults + local overlay with plugin and constraint lists combined", () => {
	const base = defineLog({ threads: { model: "Fable" }, limits: { gates: 12 }, constraints: [{ name: "gates-cap", assert: [{ path: "limits.gates", op: "lte", value: 20 }] }] });
	const plugin = { plugins: [definePlugin({ name: "studio", defaults: { visual: { preset: "studio", scale: 1.1 } } })] };
	const local = { limits: { gates: null }, "visual.scale": 0.95, constraints: [{ name: "gates-cap", assert: [{ path: "limits.gates", op: "lte" as const, value: 30 }] }] };
	const composed = composeConfigs(base, plugin, local);
	assert.deepEqual(composeConfigs(base, plugin, local), composed, "pure and deterministic");
	assert.equal(composed.version, 1);
	assert.deepEqual(composed.plugins?.map((p) => p.name), ["studio"]);
	assert.equal(composed.constraints?.length, 1, "same-named constraint replaced by the later layer");
	assert.equal(composed.constraints?.[0].assert?.[0].value, 30);
	const c = compileConfigIR(composed);
	assert.equal(c.ok, true, c.errors.join("; "));
	// Plugin defaults sit under the config's own values; the overlay's null resets limits.gates to its default.
	assert.deepEqual(c.values, { "visual.preset": "studio", "visual.scale": 0.95, "threads.model": "Fable" });
	assert.deepEqual(c.results.filter((r) => !r.builtin).map((r) => r.name), ["gates-cap"]);
	// A disabled plugin contributes nothing.
	const off = compileConfigIR(composeConfigs(base, { plugins: [{ ...plugin.plugins[0], enabled: false }] }));
	assert.equal(off.values["visual.preset"], undefined);
	assert.throws(() => composeConfigs(base, 42), /each layer must be an object/);
});

test("constraints: built-in and custom invariants pass and fail cleanly", () => {
	const ports = compileConfigIR({ system: { port: 5000, embedPort: 5000 } });
	assert.equal(ports.ok, false);
	assert.deepEqual(ports.results.find((r) => r.name === "system.ports-distinct"), { name: "system.ports-distinct", ok: false, builtin: true, message: "system.port, system.embedPort and system.scanPort must all differ" });
	assert.equal(compileConfigIR({ system: { port: 5000, embedPort: 5000 } }, { builtins: false }).ok, true);
	assert.equal(compileConfigIR({ local: { context: 8192, maxTokens: 16_384 } }).ok, false);
	assert.equal(compileConfigIR({ routing: { workRooms: [3], personalRooms: [3] } }).ok, false);

	const custom = (gates: number) =>
		compileConfigIR(defineLog({
			limits: { gates },
			threads: { model: "Local" },
			local: { url: "http://127.0.0.1:1234" },
			constraints: [
				{ name: "few-gates", message: "keep gates small", assert: [{ path: "limits.gates", op: "lte", value: 10 }] },
				{ name: "local-needs-url", when: [{ path: "threads.model", op: "eq", value: "Local" }], assert: [{ path: "local.url", op: "nonEmpty" }] },
				{ name: "trim-under-verbatim", assert: [{ path: "threads.verbatimMaxTokens", op: "lt", value: { ref: "threads.trimKeep" } }] },
				{ name: "fn", check: (c) => (c["limits.gates"] % 2 === 0 ? true : `gates must be even, got ${c["limits.gates"]}`) },
			],
		}));
	const pass = custom(8);
	assert.equal(pass.ok, true, pass.errors.join("; "));
	assert.ok(pass.results.every((r) => r.ok));
	const fail = custom(11);
	assert.equal(fail.ok, false);
	assert.deepEqual(fail.results.filter((r) => !r.ok).map((r) => [r.name, r.message]), [["few-gates", "keep gates small"], ["fn", "gates must be even, got 11"]]);
	assert.ok(fail.errors.includes("constraint few-gates: keep gates small"));
	// A malformed constraint is a compile error; a throwing check fails its own constraint.
	assert.equal(compileConfigIR({ constraints: [{ name: "x", assert: [{ path: "no.such", op: "eq" }] }] }).ok, false);
	const threw = checkConstraints({}, [{ name: "boom", check: () => { throw new Error("nope"); } }], { builtins: false });
	assert.deepEqual(threw, [{ name: "boom", ok: false, builtin: false, message: "threw: nope" }]);
});

test("external JSON IR envelope (cue export / nix eval --json) compiles identically to defineLog", () => {
	// What `cue export --out json` or `nix eval --json` would print: plain JSON, nested or flat, no functions.
	const fromCue = JSON.parse(JSON.stringify({ version: 1, sourceKind: "cue", values: NESTED, constraints: [{ name: "few-gates", assert: [{ path: "limits.gates", op: "lte", value: 10 }] }] }));
	const fromNix = JSON.parse(JSON.stringify({ version: 1, sourceKind: "nix", values: FLAT }));
	const ts = compileConfigIR(defineLog(NESTED));
	const cue = compileConfigIR(fromCue), nix = compileConfigIR(fromNix);
	assert.equal(cue.ok && nix.ok, true);
	assert.equal(cue.sourceKind, "cue");
	assert.equal(nix.sourceKind, "nix");
	assert.deepEqual(cue.values, ts.values);
	assert.deepEqual(nix.values, ts.values);
	assert.equal(cue.results.find((r) => r.name === "few-gates")?.ok, true);
	assert.match(compileConfigIR({ version: 2, values: {} }).errors.join(), /unsupported ConfigIR version 2/);
	assert.match(compileConfigIR({ version: 1, values: {}, extra: 1 }).errors.join(), /extra: not part of a ConfigIR envelope/);
});

test("renderLogConfigTs: clean, grouped, deterministic source that round-trips through the loader", async (t) => {
	const home = tempHome(t, false);
	const overrides = { ...FLAT, "visual.geometry.minLaneW": 240, "nightly.jobs": ["vet-memos"], "limits.gates": 8, "activity.mutedRooms": [4, 9] };
	const src = renderLogConfigTs(overrides, { importFrom: DEFINE_LOG_MODULE });
	assert.equal(renderLogConfigTs({ ...overrides }, { importFrom: DEFINE_LOG_MODULE }), src, "deterministic");
	assert.match(src, /export default defineLog\(\{\n\t\/\/ Global activity\n\tactivity: \{\n\t\tmutedRooms: \[4, 9\],\n\t\},/);
	assert.match(src, /\t\tcompactAt: 300_000,\n/);
	assert.match(src, /\t\t"geometry\.minLaneW": 240,\n/);
	assert.ok(src.indexOf("visual: {") < src.indexOf("threads: {"), "groups in GROUPS order");
	assert.ok(!src.includes("limits"), "defaults omitted");
	assert.match(renderLogConfigTs({}), /export default defineLog\(\{\n\}\);\n$/);
	assert.throws(() => renderLogConfigTs({ "threads.model": "Nope" }), /renderLogConfigTs/);
	writeFileSync(join(home, "log.config.ts"), src);
	const loaded = await loadConfigSource(home);
	assert.equal(loaded?.kind, "ts");
	assert.deepEqual(loaded?.compiled.values, compileConfigIR(overrides).values);
	// Declarative constraints and plugin declarations render too; TS check functions can't and are left out.
	const withRules = renderLogConfigTs(FLAT, {
		importFrom: DEFINE_LOG_MODULE,
		plugins: [{ name: "studio" }],
		constraints: [{ name: "few-gates", assert: [{ path: "limits.gates", op: "lte", value: 10 }] }, { name: "fn", check: () => true }],
	});
	writeFileSync(join(home, "log.config.ts"), withRules);
	const again = await loadConfigSource(home);
	assert.deepEqual(again?.compiled.constraints.map((c) => c.name), ["few-gates"]);
	assert.deepEqual(again?.compiled.plugins.map((p) => p.name), ["studio"]);
});

test("log.config.ts loading: resolution order, export shapes, cache-bust on edit, fallback to config.json", async (t) => {
	const home = tempHome(t);
	const ts = join(home, "log.config.ts"), json = join(home, "config.json");
	writeFileSync(json, JSON.stringify({ "limits.gates": 11 }));
	assert.equal(resolveConfigFile(home).via, "config.json");
	assert.equal(configFile(home), json);

	writeFileSync(ts, tsSource(`{ limits: { gates: 12 } }`));
	assert.deepEqual(resolveConfigFile(home), { path: ts, kind: "ts", via: "log.config.ts", exists: true });
	assert.equal(configFile(home), ts);
	assert.equal((await loadConfigSource(home))?.compiled.values["limits.gates"], 12);
	// Edited in place (even within the same mtime tick): imported fresh, not from the module cache.
	writeFileSync(ts, tsSource(`{ limits: { gates: 13 } }`));
	assert.equal((await loadConfigSource(home))?.compiled.values["limits.gates"], 13);
	// Named `config` export, and a zero-arg (async) factory.
	writeFileSync(ts, `export const config = { "limits.gates": 14 };\n`);
	assert.equal((await loadConfigSource(home))?.compiled.values["limits.gates"], 14);
	writeFileSync(ts, `export default async () => ({ limits: { gates: 15 } });\n`);
	assert.equal((await loadConfigSource(home))?.compiled.values["limits.gates"], 15);
	writeFileSync(ts, `export const nothing = 1;\n`);
	await assert.rejects(loadConfigSource(home), /export the config as default/);
	// Invalid source: inspection says invalid, reconcile fails closed without a generation.
	writeFileSync(ts, tsSource(`{ limits: { gates: 9999 } }`));
	assert.equal((await inspectFileAsync(home)).status, "invalid");
	assert.equal((await reconcileFile({ home })).ok, false);
	assert.equal(generations(home).length, 0);

	// $LOG_CONFIG wins for the running home.
	const prev = { home: process.env.LOG_HOME, cfg: process.env.LOG_CONFIG };
	const elsewhere = join(home, "elsewhere.json");
	writeFileSync(elsewhere, JSON.stringify({ version: 1, sourceKind: "nix", values: { limits: { gates: 16 } } }));
	try {
		process.env.LOG_HOME = home;
		process.env.LOG_CONFIG = elsewhere;
		assert.equal(resolveConfigFile(home).via, "env");
		const env = await loadConfigSource(home);
		assert.equal(env?.compiled.sourceKind, "nix");
		assert.equal(env?.compiled.values["limits.gates"], 16);
	} finally {
		if (prev.home === undefined) delete process.env.LOG_HOME;
		else process.env.LOG_HOME = prev.home;
		if (prev.cfg === undefined) delete process.env.LOG_CONFIG;
		else process.env.LOG_CONFIG = prev.cfg;
	}

	// Without log.config.ts, config.json is the source again, with its legacy behavior.
	unlinkSync(ts);
	assert.equal(configFile(home), json);
	assert.equal((await loadConfigSource(home))?.compiled.sourceKind, "json");
	const res = await reconcileFile({ home });
	assert.equal(res.ok, true);
	assert.equal(conf("limits.gates", home), 11);
	assert.equal(inspectFile(home).status, "in-sync");
});

const harness = (home: string) => {
	let last: { status: number; json: any } = { status: 200, json: undefined };
	let body = "";
	type Options = Parameters<typeof configRoutes>[0];
	const route = configRoutes({
		home,
		refuse: () => undefined,
		effects: async () => {},
		body: async () => body,
		sender: async () => "User",
		picks: async () => ({}),
		watchers: { all: () => [], setPaused: () => {} },
		threadTitle: () => undefined,
		json: (_req, _res, value) => void (last = { status: 200, json: value }),
	} as Options);
	const res = {
		writeHead(n: number) {
			last.status = n;
			return this;
		},
		end(chunk?: string) {
			last.json = chunk ? JSON.parse(chunk) : undefined;
		},
	};
	const call = async (method: string, path: string, payload?: unknown) => {
		last = { status: 200, json: undefined };
		body = payload === undefined ? "" : JSON.stringify(payload);
		await route({ method } as Parameters<typeof route>[0], res as unknown as Parameters<typeof route>[1], new URL(path, "http://localhost"));
		return last;
	};
	return { route, call };
};

test("Two-Layer: live edits never rewrite log.config.ts, authored edits apply as a delta, bake folds live back", async (t) => {
	const home = tempHome(t);
	const ts = join(home, "log.config.ts");
	const authored = tsSource(`{ threads: { model: "Fable" }, limits: { gates: 12 }, constraints: [{ name: "few-gates", assert: [{ path: "limits.gates", op: "lte", value: 20 }] }] }`);
	writeFileSync(ts, authored);
	const { route, call } = harness(home);

	// Startup adopts the authored source as the first generation, by log.config.ts.
	const boot = await route.reconcileStartup();
	assert.equal(boot.ok, true);
	assert.equal(conf("threads.model", home), "Fable");
	assert.equal(generations(home)[0].by, "log.config.ts");
	assert.equal(boot.file.status, "in-sync");

	// A live edit records a generation; the authored file is untouched and no config.json appears.
	const edit = await call("POST", "/api/config", { set: { "limits.gates": 25, "visual.scale": 0.9 } });
	assert.equal(edit.status, 200);
	assert.equal(readFileSync(ts, "utf8"), authored);
	assert.equal(existsSync(join(home, "config.json")), false);
	assert.equal(conf("limits.gates", home), 25);

	// GET /api/config and /api/config/file surface the source, its constraints against the live config, and drift.
	const view = await call("GET", "/api/config");
	assert.equal(view.json.file, ts);
	assert.equal(view.json.sync.file.status, "in-sync", "the author hasn't changed anything since adoption");
	const ir = view.json.ir;
	assert.equal(ir.version, 1);
	assert.equal(ir.sourceKind, "ts");
	assert.equal(ir.path, ts);
	assert.equal(ir.twoLayer, true);
	assert.deepEqual(ir.authoredOverrides, { "threads.model": "Fable", "limits.gates": 12 });
	assert.equal(ir.driftedFromAuthored, true);
	assert.deepEqual(ir.drift.map((c: { path: string }) => c.path), ["visual.scale", "limits.gates"]);
	assert.equal(ir.constraints.find((c: { name: string }) => c.name === "few-gates").ok, false, "live gates 25 break the authored invariant");
	const file = await call("GET", "/api/config/file");
	assert.equal(file.json["limits.gates"], 25);
	assert.equal(file.json.$ir.sourceKind, "ts");
	assert.equal((await call("GET", "/api/config/file?ir=0")).json.$ir, undefined);

	// Restarting keeps the live layer: nothing authored changed, so nothing is reapplied.
	const restart = await route.reconcileStartup();
	assert.equal(restart.ok, true);
	assert.equal(restart.changes.length, 0);
	assert.equal(conf("limits.gates", home), 25);

	// The author edits one key: only that key applies, live edits to other keys survive.
	writeFileSync(ts, authored.replace(`model: "Fable"`, `model: "Opus", neonEffort: "low"`));
	assert.equal((await inspectFileAsync(home)).status, "pending");
	const rec = await call("POST", "/api/config/reconcile");
	assert.equal(rec.status, 200);
	assert.equal(conf("threads.neonEffort", home), "low");
	assert.equal(conf("threads.model", home), "Opus");
	assert.equal(conf("limits.gates", home), 25);
	assert.equal(conf("visual.scale", home), 0.9);
	assert.equal(rec.json.sync.file.status, "in-sync");

	// Bake refuses to write source whose own constraints the live config breaks (gates 25 > 20).
	const before = readFileSync(ts, "utf8");
	const refused = await call("POST", "/api/config/bake");
	assert.equal(refused.status, 409);
	assert.equal(refused.json.bake.ok, false);
	assert.match(refused.json.error, /few-gates/);
	assert.equal(readFileSync(ts, "utf8"), before);
	await call("POST", "/api/config", { set: { "limits.gates": 18 } });

	// Bake, dry run: previews the source without touching the file.
	const dry = await call("POST", "/api/config/bake", { dryRun: true });
	assert.equal(dry.status, 200);
	assert.equal(dry.json.bake.written, false);
	assert.equal(dry.json.bake.ok, true);
	assert.equal(readFileSync(ts, "utf8"), before);
	assert.match(dry.json.bake.source, /gates: 18,/);
	assert.deepEqual(dry.json.bake.changes.map((c: { path: string }) => c.path), ["visual.scale", "limits.gates"]);

	// Bake: writes clean source atomically; file and live config now agree, and the declarative constraint is kept.
	const gensBefore = generations(home).length;
	const baked = await call("POST", "/api/config/bake");
	assert.equal(baked.status, 200);
	assert.equal(baked.json.bake.written, true);
	assert.equal(baked.json.bake.active, true);
	assert.equal(readFileSync(ts, "utf8"), dry.json.bake.source);
	assert.equal(baked.json.ir.driftedFromAuthored, false);
	assert.equal(baked.json.sync.file.status, "in-sync");
	assert.equal(generations(home).length, gensBefore, "baking adds no generation");
	const reloaded = await loadConfigSource(home);
	assert.deepEqual(reloaded?.compiled.values, exportConfig(home));
	assert.deepEqual(reloaded?.compiled.constraints.map((c) => c.name), ["few-gates"]);
	assert.equal((await call("POST", "/api/config/reconcile")).json.sync.file.status, "in-sync");

	// reset: true replaces with the authored source whole, dropping live edits.
	await call("POST", "/api/config", { set: { "limits.gates": 7 } });
	assert.equal(readFileSync(ts, "utf8"), dry.json.bake.source);
	await call("POST", "/api/config/reconcile", { reset: true });
	assert.equal(conf("limits.gates", home), 18);
});

test("bake imports defineLog through <home>/live when it exists, else from this checkout", async (t) => {
	const home = tempHome(t);
	const importOf = (source: string) => source.match(/^import \{ defineLog \} from (".*");$/m)?.[1];

	// No live link: the absolute path of the running module.
	assert.equal(importOf((await bakeLogConfig(home, { dryRun: true })).source), JSON.stringify(DEFINE_LOG_MODULE));

	// Deployed layout: live -> releases/<id>. The baked file goes through the link, never the release path, and loads.
	const release = join(home, "releases", "r1", "server");
	mkdirSync(release, { recursive: true });
	writeFileSync(join(release, "define-log.ts"), `export * from ${JSON.stringify(DEFINE_LOG_MODULE)};\n`);
	symlinkSync(join("releases", "r1"), join(home, "live"));
	const baked = await bakeLogConfig(home);
	assert.equal(baked.written, true);
	assert.equal(importOf(baked.source), `"./live/server/define-log.ts"`);
	assert.equal((await loadConfigSource(home))?.compiled.ok, true);

	// An explicit importFrom always wins.
	assert.equal(importOf((await bakeLogConfig(home, { dryRun: true, importFrom: "./mine.ts" })).source), `"./mine.ts"`);

	// A config outside home can't use the home-relative path.
	const env = { home: process.env.LOG_HOME, config: process.env.LOG_CONFIG };
	const restore = (k: "LOG_HOME" | "LOG_CONFIG", v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
	t.after(() => (restore("LOG_HOME", env.home), restore("LOG_CONFIG", env.config)));
	const elsewhere = join(tempHome(t, false), "log.config.ts");
	writeFileSync(elsewhere, tsSource("{}"));
	process.env.LOG_HOME = home;
	process.env.LOG_CONFIG = elsewhere;
	const outside = await bakeLogConfig(home, { dryRun: true });
	assert.equal(outside.path, elsewhere);
	assert.equal(importOf(outside.source), JSON.stringify(DEFINE_LOG_MODULE));
});

test("config.json stays the legacy mirrored source, and a JSON IR envelope there is never mirrored over", async (t) => {
	const home = tempHome(t);
	const json = join(home, "config.json");
	writeFileSync(json, JSON.stringify({ "limits.gates": 11 }));
	const { route, call } = harness(home);
	assert.equal((await route.reconcileStartup()).ok, true);
	assert.equal(generations(home)[0].by, "config.json");
	await call("POST", "/api/config", { set: { "limits.gates": 12 } });
	assert.deepEqual(JSON.parse(readFileSync(json, "utf8")), { "limits.gates": 12 }, "mirrored as before");
	const view = await call("GET", "/api/config");
	assert.equal(view.json.ir.sourceKind, "json");
	assert.equal(view.json.ir.twoLayer, false);
	assert.equal(view.json.ir.driftedFromAuthored, false);

	// A CUE/Nix envelope as config.json is an authored source: compiled through the IR, not overwritten by live edits.
	const envelope = JSON.stringify({ version: 1, sourceKind: "cue", values: { limits: { gates: 14 } } });
	writeFileSync(json, envelope);
	const rec = await call("POST", "/api/config/file");
	assert.equal(rec.status, 200);
	assert.equal(conf("limits.gates", home), 14);
	assert.equal(rec.json.ir.sourceKind, "cue");
	await call("POST", "/api/config", { set: { "limits.gates": 15 } });
	assert.equal(readFileSync(json, "utf8"), envelope);
	assert.equal(conf("limits.gates", home), 15);
});

test("bake reports unsafe input or lost checks without touching source or generations", async (t) => {
	const home = tempHome(t);
	const path = join(home, "log.config.ts");
	const { call, route } = harness(home);
	writeFileSync(path, tsSource("{visual:{scale:0.85}}"));
	assert.equal((await route.reconcileStartup()).ok, true);
	assert.equal((await call("POST", "/api/config", { set: { "visual.scale": 0.9 } })).status, 200);
	const before = generations(home);
	for (const [src, dropped] of [
		['throw new Error("fixture unavailable"); export default {};', []],
		[tsSource("{visual:{scale:777}}"), []],
		[tsSource('{constraints:[{name:"rule",check:()=>true}]}'), ["rule"]],
		[tsSource('{plugins:[{name:"fixture",constraints:[{name:"inside",check:()=>true}]}]}'), ["inside"]],
	] as const) {
		writeFileSync(path, src);
		for (const dryRun of [true, false]) {
			const { status, json } = await call("POST", "/api/config/bake", { dryRun });
			assert.equal(status, dryRun ? 200 : 409);
			assert.equal(json.bake.ok, false);
			assert.equal(json.bake.written, false);
			assert.deepEqual(json.bake.dropped, dropped);
			assert.equal(readFileSync(path, "utf8"), src);
			assert.deepEqual(generations(home), before);
			assert.equal(conf("visual.scale", home), 0.9);
		}
	}
});

test("bake leaves a linked source and an independently selected output untouched", async t => {
	const home = tempHome(t);
	const ts = join(home, "log.config.ts");
	const other = join(home, "authored.ts");
	writeFileSync(other, tsSource("{}"));
	symlinkSync(other, ts);
	assert.equal((await bakeLogConfig(home)).ok, false);
	assert.equal(readFileSync(ts, "utf8"), tsSource("{}"));
	unlinkSync(ts);
	const prior = { home: process.env.LOG_HOME, config: process.env.LOG_CONFIG };
	try {
		process.env.LOG_HOME = home;
		process.env.LOG_CONFIG = join(home, "config.json");
		writeFileSync(process.env.LOG_CONFIG, "{}");
		writeFileSync(ts, "preserve this unrelated file");
		assert.equal((await bakeLogConfig(home)).ok, false);
		assert.equal(readFileSync(ts, "utf8"), "preserve this unrelated file");
	} finally {
		if (prior.home === undefined) delete process.env.LOG_HOME; else process.env.LOG_HOME = prior.home;
		if (prior.config === undefined) delete process.env.LOG_CONFIG; else process.env.LOG_CONFIG = prior.config;
	}
});

// ── instance: the non-secret side-files (profile, ui, schemes, mesh) as a declarative section ──────────────────────────
const INSTANCE = {
	profile: { workDomain: "example.org", legacyName: "Demo", preamble: "You are a test Log." },
	ui: { focusRooms: ["12", "7"] },
	schemes: { schemes: [{ id: "night-desk", base: "studio", label: "Night desk", scale: 0.95 }], defaultPreset: "night-desk" },
	mesh: {
		accounts: [{ id: "laptop-app", label: "  Laptop   app ", kind: "mcp" }],
		devices: [{ id: "phone", label: "Phone", links: [{ to: "laptop-app", kind: "pwa" }] }],
	},
} as const;

test("instance: validated and sanitized with the side-file rules; absent leaves ConfigIR v1 untouched", () => {
	const c = compileConfigIR(defineLog({ ...NESTED, instance: INSTANCE as never }));
	assert.equal(c.ok, true, c.errors.join("; "));
	assert.deepEqual(c.values, FLAT, "instance never enters values");
	assert.deepEqual(c.instance?.profile, INSTANCE.profile);
	assert.deepEqual(c.instance?.ui, { focusRooms: ["12", "7"] });
	assert.equal(c.instance?.schemes?.defaultPreset, "night-desk");
	assert.deepEqual(c.instance?.schemes?.schemes?.map((s) => [s.id, s.label, s.scale, s.source]), [["night-desk", "Night desk", 0.95, "instance"]]);
	// Mesh: strings collapsed and clipped.
	assert.deepEqual(c.instance?.mesh, {
		accounts: [{ id: "laptop-app", label: "Laptop app", kind: "mcp" }],
		devices: [{ id: "phone", label: "Phone", links: [{ to: "laptop-app", kind: "pwa" }] }],
	});

	// Without an instance section, nothing changes: no key, same values as before.
	const plain = compileConfigIR(defineLog(NESTED));
	assert.equal(Object.hasOwn(plain, "instance"), false);
	assert.equal(Object.hasOwn(defineLog(NESTED), "instance"), false);
	// Empty sections drop out.
	assert.equal(compileConfigIR({ instance: { profile: {}, ui: {}, mesh: {} } }).instance, undefined);

	// Rejections: unknown profile fields (e.g. a raw secret), blanks where a default exists, bad service prefix,
	// non-strings, unknown sections and fields, wrong shapes, unsafe scheme ids.
	const bad = (instance: unknown, re: RegExp) => {
		const r = compileConfigIR({ instance });
		assert.equal(r.ok, false, JSON.stringify(instance));
		assert.match(r.errors.join("; "), re);
		return r;
	};
	bad({ profile: { token: "secret" } }, /instance\.profile: Invalid installation field: token/);
	bad({ profile: { claudeWork: " " } }, /instance\.profile: Empty installation field: claudeWork/);
	bad({ profile: { launchPrefix: "../" } }, /instance\.profile: Invalid service prefix/);
	bad({ profile: { legacyName: 2 } }, /Invalid installation field: legacyName/);
	bad({ profile: { preamble: "a\0b" } }, /Invalid installation field: preamble/);
	bad({ grants: [] }, /instance\.grants: no such section/);
	bad({ ui: { focusRooms: [1] } }, /instance\.ui: Invalid focusRooms/);
	bad({ ui: { theme: "x" } }, /instance\.ui: Invalid UI preferences field: theme/);
	bad({ schemes: { defaultPreset: "../x" } }, /instance\.schemes: Invalid defaultPreset/);
	bad({ schemes: { schemes: "x" } }, /instance\.schemes: Expected a schemes array/);
	bad({ schemes: "x" }, /instance\.schemes: Expected a schemes array/);
	bad({ mesh: { accounts: "x" } }, /instance\.mesh: Invalid mesh accounts: must be a list/);
	bad({ mesh: { grants: [] } }, /instance\.mesh: Invalid mesh field: grants/);
	// Authored mesh is strict: every malformed entry fails the compile instead of being dropped.
	bad({ mesh: { accounts: [{ id: "a", label: "A", token: "never-kept" }] } }, /instance\.mesh: accounts\[0\]\.token: no such field/);
	bad({ mesh: { accounts: [{ id: "no-label" }] } }, /instance\.mesh: accounts\[0\]\.label: required/);
	bad({ mesh: { accounts: [{ label: "No id" }] } }, /instance\.mesh: accounts\[0\]\.id: required/);
	bad({ mesh: { accounts: ["laptop"] } }, /instance\.mesh: accounts\[0\]: must be an object/);
	bad({ mesh: { accounts: [{ id: "a", label: "A", kind: "bridge" }] } }, /instance\.mesh: accounts\[0\]\.kind: must be one of mcp, host, unconnected/);
	bad({ mesh: { accounts: [{ id: "a", label: "A", sub: 3 }] } }, /instance\.mesh: accounts\[0\]\.sub: must be a non-empty string/);
	bad({ mesh: { accounts: [{ id: "a", label: "A" }, { id: "a", label: "B" }] } }, /instance\.mesh: accounts\[1\]\.id: duplicate id "a"/);
	bad({ mesh: { devices: [{ id: "d", label: "D", links: "x" }] } }, /instance\.mesh: devices\[0\]\.links: must be a list/);
	bad({ mesh: { devices: [{ id: "d", label: "D", links: [{ to: "x", kind: "wormhole" }] }] } }, /instance\.mesh: devices\[0\]\.links\[0\]\.kind: must be one of device, pwa, direct/);
	bad({ mesh: { devices: [{ id: "d", label: "D", links: [{ kind: "pwa" }] }] } }, /instance\.mesh: devices\[0\]\.links\[0\]\.to: required/);
	bad({ mesh: { devices: [{ id: "d", label: "D", links: [{ to: 7, kind: "pwa" }] }] } }, /links\[0\]\.to: required/);
	bad({ mesh: { devices: [{ id: "d", label: "D", links: ["x"] }] } }, /instance\.mesh: devices\[0\]\.links\[0\]: must be an object/);
	bad({ mesh: { devices: [{ id: "d", label: "D", links: [{ to: "x", kind: "pwa", via: "y" }] }] } }, /links\[0\]\.via: no such field/);
	// The same entries in a legacy mesh.json are tolerated for migration: dropped, never fatal.
	assert.deepEqual(
		sanitizeMesh({
			accounts: [{ id: "a", label: "A", token: "never-kept", kind: "bridge" }, { id: "no-label" }, "laptop"],
			devices: [{ id: "d", label: "D", links: [{ to: "x", kind: "wormhole" }, "y", { to: "ok", kind: "pwa" }] }],
		}),
		{ accounts: [{ id: "a", label: "A" }], devices: [{ id: "d", label: "D", links: [{ to: "ok", kind: "pwa" }] }] },
	);
	bad("x", /instance: must be an object/);
	// One bad section doesn't hide the good ones from the IR, but the config is not ok.
	const mixed = bad({ profile: { token: "x" }, ui: { focusRooms: ["3"] } }, /token/);
	assert.deepEqual(mixed.instance, { ui: { focusRooms: ["3"] } });
	// null resets: a null section or field is not declared, so it falls back to its side-file, then the default.
	const reset = compileConfigIR({ instance: { profile: { legacyName: null, workDomain: "x.example" }, ui: null, schemes: { defaultPreset: null, schemes: null }, mesh: { accounts: null, devices: [] } } });
	assert.equal(reset.ok, true, reset.errors.join("; "));
	assert.deepEqual(reset.instance, { profile: { workDomain: "x.example" }, mesh: { devices: [] } });
	assert.equal(compileConfigIR({ instance: null }).instance, undefined);
	assert.equal(compileConfigIR({ instance: { profile: null, ui: { focusRooms: null } } }).instance, undefined);
	// Scheme entries are sanitized like schemes.json: unsafe ids skipped, a bare list accepted.
	assert.deepEqual(compileConfigIR({ instance: { schemes: [{ id: "Bad Id" }, { id: "ok-one" }] } }).instance?.schemes?.schemes?.map((s) => s.id), ["ok-one"]);
});

test("instance: composeConfigs layers field by field, null clears back to the side-file", () => {
	const base = defineLog({ threads: { model: "Fable" }, instance: { profile: { workDomain: "a.example", preamble: "base" }, ui: { focusRooms: ["1"] }, mesh: { devices: [{ id: "d", label: "D", links: [] }] } } });
	const overlay = { instance: { profile: { workDomain: "b.example", preamble: null }, ui: null, mesh: { accounts: [] } } };
	const more = { instance: { schemes: [{ id: "extra" }] } };
	const composed = composeConfigs(base, overlay, more);
	assert.deepEqual(composeConfigs(base, overlay, more), composed, "pure and deterministic");
	assert.deepEqual(composed.instance, {
		profile: { workDomain: "b.example" },
		mesh: { devices: [{ id: "d", label: "D", links: [] }], accounts: [] },
		schemes: { schemes: [{ id: "extra" }] },
	});
	const c = compileConfigIR(composed);
	assert.equal(c.ok, true, c.errors.join("; "));
	assert.deepEqual(c.values, { "threads.model": "Fable" });
	assert.deepEqual(c.instance?.mesh?.accounts, [], "a declared empty list is kept: it shows none");
	assert.equal(c.instance?.ui, undefined);
	// Layers without instance compose exactly as before.
	assert.equal(Object.hasOwn(composeConfigs(defineLog(NESTED), { limits: { gates: 3 } }), "instance"), false);
	assert.throws(() => composeConfigs({ instance: { ui: 3 } }), /composeConfigs: instance\.ui: must be an object/);
});

test("instance: CUE/Nix JSON envelopes carry the same section as defineLog", async (t) => {
	const ts = compileConfigIR(defineLog({ ...NESTED, instance: INSTANCE as never }));
	const cue = compileConfigIR(JSON.parse(JSON.stringify({ version: 1, sourceKind: "cue", values: NESTED, instance: INSTANCE })));
	const nix = compileConfigIR(JSON.parse(JSON.stringify({ version: 1, sourceKind: "nix", values: FLAT, instance: INSTANCE })));
	assert.equal(cue.ok && nix.ok, true, [...cue.errors, ...nix.errors].join("; "));
	assert.deepEqual(cue.instance, ts.instance);
	assert.deepEqual(nix.instance, ts.instance);
	assert.deepEqual(nix.values, ts.values);
	assert.equal(compileConfigIR({ version: 1, values: {}, instance: { nope: 1 } }).ok, false);
	// Loaded from config.json the envelope compiles to the same section; loading alone adopts nothing.
	const home = tempHome(t, false);
	writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, sourceKind: "nix", values: FLAT, instance: INSTANCE }));
	const loaded = await loadConfigSource(home);
	assert.equal(loaded?.compiled.sourceKind, "nix");
	assert.deepEqual(loaded?.compiled.instance, ts.instance);
	assert.equal(getConfigInstance(home), undefined, "compiling is pure");
});

test("instance: renderLogConfigTs renders it deterministically and bake round-trips it", async (t) => {
	const normalized = normalizeInstance(INSTANCE, []);
	const src = renderLogConfigTs(FLAT, { importFrom: DEFINE_LOG_MODULE, instance: INSTANCE as never });
	assert.equal(renderLogConfigTs({ ...FLAT }, { importFrom: DEFINE_LOG_MODULE, instance: normalized }), src, "deterministic, raw or sanitized");
	assert.match(src, /\n\tinstance: \{\n\t\tprofile: \{\n\t\t\tworkDomain: "example\.org",/);
	assert.ok(src.indexOf("threads: {") < src.indexOf("instance: {"), "after the settings");
	assert.match(renderLogConfigTs(FLAT, { instance: { mesh: { accounts: [{ id: "a", label: "  A  b " }] } } }), /label: "A b"/, "rendered sanitized");
	assert.ok(!renderLogConfigTs(FLAT, { instance: { ui: {}, profile: {} } }).includes("instance"), "empty sections omitted");
	assert.ok(!renderLogConfigTs(FLAT).includes("instance"), "absent: unchanged output");
	assert.throws(() => renderLogConfigTs({}, { instance: { profile: { token: "x" } } as never }), /renderLogConfigTs: instance\.profile/);

	const home = tempHome(t);
	writeFileSync(join(home, "log.config.ts"), src);
	const loaded = await loadConfigSource(home);
	assert.ok(loaded, "log.config.ts loaded");
	assert.equal(loaded.compiled.ok, true, loaded.compiled.errors.join("; "));
	assert.deepEqual(loaded.compiled.instance, normalized);
	assert.equal(getConfigInstance(home), undefined, "a clean compile alone publishes nothing");

	// Bake keeps the section as written (it is not part of the live generations) and the result loads back the same.
	const dry = await bakeLogConfig(home, { dryRun: true });
	assert.equal(dry.ok, true, dry.errors.join("; "));
	assert.match(dry.source, /instance: \{/);
	assert.equal(getConfigInstance(home), undefined, "a dry run publishes nothing");
	const baked = await bakeLogConfig(home);
	assert.equal(baked.written, true);
	assert.deepEqual((await loadConfigSource(home))?.compiled.instance, normalized);
	assert.deepEqual(getConfigInstance(home)?.ui, normalized?.ui, "a written bake adopts what it wrote");
});

test("instance: only a clean reconcile adopts the section; reads, failures and status never change it", async (t) => {
	const home = tempHome(t);
	const ts = join(home, "log.config.ts");
	const live = () => ({ ...activeConfigInstance(home) });
	writeFileSync(ts, tsSource(`{ instance: { profile: { legacyName: "Secretive" }, ui: { focusRooms: ["4"] } } }`));
	await loadConfigSource(home);
	assert.equal(getConfigInstance(home), undefined, "loading adopts nothing");
	assert.equal((await reconcileFile({ home, startup: true })).ok, true);
	const adopted = getConfigInstance(home);
	assert.deepEqual(adopted, { profile: { legacyName: "Secretive" }, ui: { focusRooms: ["4"] } });
	assert.ok(Object.isFrozen(adopted) && Object.isFrozen(adopted?.ui?.focusRooms), "immutable snapshot");
	mkdirSync(join(home, "instance"));
	writeFileSync(join(home, "instance", "ui.json"), JSON.stringify({ focusRooms: ["9"] }));
	writeFileSync(join(home, "instance", "mesh.json"), JSON.stringify({ devices: [] }));
	const meta = await configSourceMeta(home);
	const sec = (source: string, declared: string[], applies = "live") => ({ source, declared, applies, pendingRestart: false, pendingFile: false });
	assert.deepEqual(meta.instance, {
		profile: sec("log.config", ["legacyName"], "restart"),
		ui: sec("log.config+side-file", ["focusRooms"]),
		schemes: sec("default", []),
		mesh: sec("side-file", []),
	});
	assert.ok(!JSON.stringify(meta.instance).includes("Secretive"), "never values");
	// An invalid edit: loading, status, dry-run bake and reconcile all report it and leave the snapshot untouched.
	const before = live();
	writeFileSync(ts, tsSource(`{ instance: { profile: { token: "x" }, ui: { focusRooms: ["8"] } } }`));
	assert.equal((await loadConfigSource(home))?.compiled.ok, false);
	assert.match((await configSourceMeta(home)).errors.join("; "), /instance\.profile: Invalid installation field: token/);
	assert.equal((await bakeLogConfig(home, { dryRun: true })).ok, false);
	assert.equal((await reconcileFile({ home })).ok, false);
	assert.deepEqual(live(), before);
	assert.equal(activeConfigInstance(home).instance, before.instance, "the very same snapshot object");
	// A clean but not yet reconciled edit is reported as pending, never shown as running.
	writeFileSync(ts, tsSource(`{ instance: { profile: { legacyName: "Secretive" }, ui: { focusRooms: ["5"] } } }`));
	const pending = await configSourceMeta(home);
	assert.equal(pending.instance.ui.pendingFile, true);
	assert.equal(pending.instance.profile.pendingFile, false);
	assert.deepEqual(getConfigInstance(home)?.ui, { focusRooms: ["4"] });
	assert.equal((await reconcileFile({ home })).ok, true);
	assert.deepEqual(getConfigInstance(home)?.ui, { focusRooms: ["5"] });
	// A clean source without the section adopts "none": side-files and defaults apply again.
	writeFileSync(ts, tsSource(`{ threads: { model: "Fable" } }`));
	assert.equal((await reconcileFile({ home, startup: true })).ok, true);
	assert.equal(getConfigInstance(home), undefined);
	// The adoption is persisted: a process that hasn't reconciled boots on the last adopted snapshot.
	writeFileSync(ts, tsSource(`{ instance: { ui: { focusRooms: ["6"] } } }`));
	assert.equal((await reconcileFile({ home })).ok, true);
	forgetActiveConfigInstance(home);
	assert.deepEqual(getConfigInstance(home), { ui: { focusRooms: ["6"] } });
	unlinkSync(ts);
	assert.equal(await loadConfigSource(home), undefined);
	assert.deepEqual(getConfigInstance(home), { ui: { focusRooms: ["6"] } }, "a missing source is a read, not an adoption");
});

test("instance: a live adoption holds a changed profile until restart and flags it; ui and mesh apply live", async (t) => {
	const home = tempHome(t);
	adoptConfigInstance(home, { profile: { claudeWork: "boot-claude" }, ui: { focusRooms: ["1"] } }, { startup: true });
	const next = adoptConfigInstance(home, { profile: { claudeWork: "new-claude" }, ui: { focusRooms: ["2"] }, mesh: { devices: [] } });
	assert.deepEqual(next.instance, { profile: { claudeWork: "boot-claude" }, ui: { focusRooms: ["2"] }, mesh: { devices: [] } });
	assert.deepEqual(next.pendingRestart, ["profile"]);
	assert.deepEqual(next.declared?.profile, { claudeWork: "new-claude" });
	writeFileSync(join(home, "log.config.ts"), tsSource(`{ instance: { profile: { claudeWork: "new-claude" }, ui: { focusRooms: ["2"] }, mesh: { devices: [] } } }`));
	const meta = await configSourceMeta(home);
	assert.equal(meta.instance.profile.pendingRestart, true);
	assert.equal(meta.instance.profile.pendingFile, false, "the file matches what was adopted");
	assert.equal(meta.instance.ui.pendingRestart, false);
	// Removing a profile live also waits. A fresh process (worker, CLI) boots on the persisted *active* snapshot, so it
	// keeps the held profile and reports the same pending restart; only a startup reconcile promotes the desired one.
	assert.deepEqual(adoptConfigInstance(home, { ui: { focusRooms: ["3"] } }).instance, { profile: { claudeWork: "boot-claude" }, ui: { focusRooms: ["3"] } });
	forgetActiveConfigInstance(home);
	assert.deepEqual(activeConfigInstance(home).instance, { profile: { claudeWork: "boot-claude" }, ui: { focusRooms: ["3"] } });
	assert.deepEqual(activeConfigInstance(home).declared, { ui: { focusRooms: ["3"] } });
	assert.deepEqual(activeConfigInstance(home).pendingRestart, ["profile"]);
	const restarted = adoptConfigInstance(home, activeConfigInstance(home).declared, { startup: true });
	assert.deepEqual(restarted.instance, { ui: { focusRooms: ["3"] } });
	assert.deepEqual(restarted.pendingRestart, []);
	forgetActiveConfigInstance(home);
	assert.deepEqual(activeConfigInstance(home).instance, { ui: { focusRooms: ["3"] } }, "after the restart every fresh process runs it");
	assert.deepEqual(activeConfigInstance(home).pendingRestart, []);
});

test("instance: active and desired persist separately; only a startup reconcile crosses the restart boundary", async (t) => {
	const home = tempHome(t);
	const ts = join(home, "log.config.ts");
	const A = { claudeWork: "a-claude-work", claudePersonal: "a-claude-personal", geminiWork: "a-gemini-work", geminiPersonal: "a-gemini-personal", preamble: "Profile A.", cloudflareAccount: "acct-a" };
	const B = { claudeWork: "b-claude-work", claudePersonal: "b-claude-personal", geminiWork: "b-gemini-work", geminiPersonal: "b-gemini-personal", preamble: "Profile B.", cloudflareAccount: "acct-b" };
	const row = () => getState("config-instance", "", undefined, home) as { active: any; desired: any; at: number };
	writeFileSync(ts, tsSource(`{ instance: { profile: ${JSON.stringify(A)}, ui: { focusRooms: ["1"] } } }`));
	assert.equal((await reconcileFile({ home, startup: true })).ok, true);
	assert.deepEqual(row().active, row().desired, "startup: active and desired agree");
	assert.deepEqual(row().active.profile, A);
	// Live edit to B (with a ui change): ui goes active, profile A stays active, B is desired only.
	writeFileSync(ts, tsSource(`{ instance: { profile: ${JSON.stringify(B)}, ui: { focusRooms: ["2"] } } }`));
	assert.equal((await reconcileFile({ home })).ok, true);
	assert.deepEqual(row().active, { profile: A, ui: { focusRooms: ["2"] } });
	assert.deepEqual(row().desired, { profile: B, ui: { focusRooms: ["2"] } });
	assert.deepEqual(activeConfigInstance(home).pendingRestart, ["profile"]);
	assert.equal((await configSourceMeta(home)).instance.profile.pendingRestart, true);
	// Another live reconcile (same process or a fresh one) never promotes B.
	forgetActiveConfigInstance(home);
	assert.equal((await reconcileFile({ home })).ok, true);
	assert.deepEqual(getConfigInstance(home)?.profile, A);
	assert.deepEqual(activeConfigInstance(home).pendingRestart, ["profile"]);
	// Restart: a fresh process's startup reconcile promotes B atomically.
	forgetActiveConfigInstance(home);
	assert.deepEqual(getConfigInstance(home)?.profile, A, "before its startup reconcile a fresh process is still on A");
	assert.equal((await reconcileFile({ home, startup: true })).ok, true);
	assert.deepEqual(getConfigInstance(home)?.profile, B);
	assert.deepEqual(row().active, row().desired);
	assert.deepEqual(activeConfigInstance(home).pendingRestart, []);
	// A restart onto an invalid file still promotes a profile that was adopted (cleanly) before it.
	writeFileSync(ts, tsSource(`{ instance: { profile: ${JSON.stringify(A)}, ui: { focusRooms: ["2"] } } }`));
	assert.equal((await reconcileFile({ home })).ok, true);
	assert.deepEqual(getConfigInstance(home)?.profile, B);
	writeFileSync(ts, tsSource(`{ instance: { profile: { token: "x" } } }`));
	forgetActiveConfigInstance(home);
	assert.equal((await reconcileFile({ home, startup: true })).ok, false);
	assert.deepEqual(getConfigInstance(home)?.profile, A);
	assert.deepEqual(activeConfigInstance(home).pendingRestart, []);
	// A row persisted before the split ({ instance }) reads as active = desired.
	setState("config-instance", "", { instance: { profile: B }, at: 1 }, home, 1);
	forgetActiveConfigInstance(home);
	assert.deepEqual(getConfigInstance(home)?.profile, B);
	assert.deepEqual(activeConfigInstance(home).pendingRestart, []);
});
