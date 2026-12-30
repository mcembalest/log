// The typed Config IR (config-ir.ts), log.config.ts authoring and loading (define-log.ts), and the Two-Layer contract:
// live edits are generations on top of an authored source and never rewrite it; bake folds them back on demand.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkConstraints, compileConfigIR, composeConfigs, renderLogConfigTs } from "./config-ir.ts";
import { bakeLogConfig, DEFINE_LOG_MODULE, defineLog, definePlugin, loadConfigSource, resolveConfigFile } from "./define-log.ts";
import { configRoutes } from "./config-api.ts";
import { conf, configFile, exportConfig, generations, inspectFile, inspectFileAsync, reconcileFile } from "./config.ts";

const tempHome = (t: { after: (fn: () => void) => void }, db = true): string => {
	const home = mkdtempSync(join(tmpdir(), "log-config-ir-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	if (db) writeFileSync(join(home, "log.sqlite"), "");
	return home;
};
const tsSource = (body: string): string => `import { defineLog } from ${JSON.stringify(DEFINE_LOG_MODULE)};\nexport default defineLog(${body});\n`;

const NESTED = { visual: { preset: "ap-green", scale: 0.9 }, threads: { model: "NeonApi", compactAt: 300_000 } } as const;
const FLAT = { "visual.preset": "ap-green", "visual.scale": 0.9, "threads.model": "NeonApi", "threads.compactAt": 300_000 } as const;

test("defineLog: nested groups and flat dot paths compile to the same validated minimal overrides", () => {
	const nested = compileConfigIR(defineLog(NESTED));
	const flat = compileConfigIR(defineLog(FLAT));
	const mixed = compileConfigIR({ visual: { preset: "ap-green" }, "visual.scale": 0.9, threads: { model: "NeonApi", compactAt: 300_000 } });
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
