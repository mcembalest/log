// GET /api/config exposes the plugin registry's public parts (manifests, declared settings, live statuses), each fault
// isolated, and the activity snapshot lists the registered plugins rather than the bundled option names. Plugin-declared
// settings registered with config.ts are live settings: listed, validated, kept in generations and rolled back.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildActivitySnapshot } from "./activity.ts";
import { configRoutes } from "./config-api.ts";
import {
	change,
	checked,
	exportConfig,
	generations,
	inspectFile,
	isSetting,
	plan,
	PLUGIN_OPTIONS,
	pluginConf,
	pluginOfSetting,
	reconcileFile,
	registerPluginSchema,
	SCHEMA,
	type SettingDef,
	settingDef,
	settingPaths,
	unregisterPluginSchema,
} from "./config.ts";
import { compileConfigIR, effectiveConfig, renderLogConfigTs } from "./config-ir.ts";
import { createPluginRegistry } from "./plugins.ts";

const tempHome = (t: { after: (fn: () => void) => void }): string => {
	const home = mkdtempSync(join(tmpdir(), "log-config-plugins-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	return home;
};

type Options = Parameters<typeof configRoutes>[0];
const getConfig = async (home: string, extra: Partial<Options>) => {
	let out: any;
	const route = configRoutes({
		home,
		refuse: () => undefined,
		effects: async () => {},
		body: async () => "",
		sender: async () => "User",
		picks: async () => ({}),
		watchers: { all: () => [], setPaused: () => {} },
		threadTitle: () => undefined,
		tree: () => ({ root: 1, rooms: [], artifacts: [] }),
		json: (_req, _res, value) => void (out = value),
		...extra,
	} as Options);
	const res: { writeHead: () => unknown; end: () => void } = { writeHead: () => res, end: () => {} };
	const handled = await route({ method: "GET" } as never, res as never, new URL("/api/config", "http://localhost"));
	assert.equal(handled, true);
	return out;
};

const registry = () =>
	createPluginRegistry({ enabled: { all: true, names: new Set() } })
		.register({
			name: "tweets",
			kind: "standard",
			description: "Tweet cards in threads",
			ui: { label: "Tweet cards" },
			docThread: 42,
			configSchema: {
				"tweets.max": { group: "system", type: "number", default: 4, min: 1, max: 10, label: "Cards", help: "Most per message." },
			},
			setup: () => ({}),
		})
		.register({ name: "mine", kind: "local", required: true, setup: () => ({}) })
		.register({
			name: "broken",
			setup: () => {
				throw new Error("no key");
			},
		})
		.start({} as never);

test("GET /api/config exposes plugins, pluginSchemas and pluginStatuses as plain JSON", async (t) => {
	const home = tempHome(t);
	const reg = registry();
	const view = await getConfig(home, {
		plugins: () => reg.manifests(),
		pluginSchemas: () => reg.configSchemas(),
		pluginStatuses: () => reg.status(),
	});
	assert.deepEqual(view.plugins.map((p: { name: string }) => p.name), ["tweets", "mine", "broken"]);
	assert.deepEqual(view.plugins[0].settings, ["tweets.max"]);
	assert.equal(view.plugins[0].docThread, 42);
	assert.equal(view.plugins[1].required, true);
	assert.deepEqual(Object.keys(view.pluginSchemas), ["tweets"]);
	assert.equal(view.pluginSchemas.tweets["tweets.max"].type, "number");
	assert.equal(view.pluginSchemas.tweets["tweets.max"].default, 4);
	assert.equal(Object.isFrozen(view.pluginSchemas), false, "a copy, not the registry's frozen object");
	const broken = view.pluginStatuses.find((s: { name: string }) => s.name === "broken");
	assert.equal(broken.ok, false);
	assert.match(broken.error, /no key/);
	assert.equal(view.pluginStatuses.find((s: { name: string }) => s.name === "tweets").ok, true);
	// The activity snapshot inside the read follows the registered manifests too.
	assert.deepEqual(view.activity.plugins.map((p: { id: string }) => p.id), ["tweets", "mine", "broken"]);
	assert.equal(view.activity.plugins[0].label, "Tweet cards");
});

test("a throwing plugin callback never breaks GET /api/config; the others still show", async (t) => {
	const home = tempHome(t);
	const reg = registry();
	const boom = () => {
		throw new Error("registry not ready");
	};
	const view = await getConfig(home, { plugins: boom, pluginSchemas: () => reg.configSchemas(), pluginStatuses: boom });
	assert.ok(Array.isArray(view.settings) && view.settings.length > 0, "the config read itself is intact");
	assert.equal(view.plugins, undefined);
	assert.equal(view.pluginStatuses, undefined);
	assert.deepEqual(Object.keys(view.pluginSchemas), ["tweets"]);
	// Without manifests the activity view falls back to the bundled options.
	assert.deepEqual(view.activity.plugins.map((p: { id: string }) => p.id), Object.keys(PLUGIN_OPTIONS));

	const none = await getConfig(home, { pluginSchemas: boom });
	assert.equal(none.pluginSchemas, undefined);
	assert.equal(none.plugins, undefined);
	assert.ok(none.settings.length > 0);
});

test("buildActivitySnapshot derives plugins from supplied manifests, with on from system.plugins or required", (t) => {
	const home = tempHome(t);
	const tree = { root: 1, rooms: [], artifacts: [] };
	const manifests = [
		{ name: "tweets", required: false, kind: "standard" as const, ui: { label: "Tweet cards" }, settings: [] },
		{ name: "voice", required: false, settings: [] },
		{ name: "mine", required: true, kind: "local" as const, settings: [] },
	];
	// Untouched default lists every bundled option: every registered plugin reads as on.
	const all = buildActivitySnapshot({ home, tree, watchers: [], plugins: manifests });
	assert.deepEqual(all.plugins, [
		{ id: "tweets", label: "Tweet cards", on: true, kind: "standard", required: false },
		{ id: "voice", label: "voice", on: true, required: false },
		{ id: "mine", label: "mine", on: true, kind: "local", required: true },
	]);

	change({ set: { "system.plugins": ["voice"] } }, "test", home, undefined, { mirror: false });
	const narrowed = buildActivitySnapshot({ home, tree, watchers: [], plugins: manifests });
	assert.deepEqual(narrowed.plugins.map((p) => [p.id, p.on]), [["tweets", false], ["voice", true], ["mine", true]]);

	// No manifests (or an empty list): the bundled PLUGIN_OPTIONS stand in.
	for (const plugins of [undefined, []]) {
		const fallback = buildActivitySnapshot({ home, tree, watchers: [], plugins });
		assert.deepEqual(fallback.plugins.map((p) => p.id), Object.keys(PLUGIN_OPTIONS));
		assert.equal(fallback.plugins.find((p) => p.id === "voice")?.on, true);
		assert.equal(fallback.plugins.find((p) => p.id === "tweets")?.on, false);
	}
});

// ── Plugin-declared settings as live config (config.ts registerPluginSchema) ───────────────────────────────────────────

const NOTES = {
	"notes.max": { group: "system", type: "number", default: 50, min: 1, max: 500, label: "Notes kept", help: "How many notes the panel keeps." },
	"notes.mode": { group: "system", type: "choice", default: "quiet", options: { quiet: "Quietly", loud: "Loudly" }, applies: "restart", label: "Mode", help: "How it runs." },
	"notes.tag": { group: "system", type: "text", default: "", match: /^[a-z]*$/, label: "Tag", help: "Lowercase letters." },
} as const satisfies Record<string, SettingDef>;

const withNotes = (t: { after: (fn: () => void) => void }) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	return registerPluginSchema({ notes: NOTES });
};

// One configRoutes handler driven like the HTTP server: GET or POST /api/config, returning status and JSON.
const routes = (home: string) => {
	let out: any, status = 200, payload = "";
	const route = configRoutes({
		home,
		refuse: () => undefined,
		effects: async () => {},
		body: async () => payload,
		sender: async () => "User",
		picks: async () => ({}),
		watchers: { all: () => [], setPaused: () => {} },
		threadTitle: () => undefined,
		json: (_req, _res, value) => void ((status = 200), (out = value)),
	} as Options);
	const call = async (method: "GET" | "POST", body?: unknown) => {
		payload = body === undefined ? "" : JSON.stringify(body);
		status = 200;
		const res: any = {
			writeHead: (s: number) => ((status = s), res),
			end: (b?: string) => void (b && (out = JSON.parse(b))),
		};
		assert.equal(await route({ method } as never, res, new URL("/api/config", "http://localhost")), true);
		return { status, body: out };
	};
	return { get: () => call("GET"), post: (b: unknown) => call("POST", b) };
};
const setting = (view: any, path: string) => view.settings.find((s: { path: string }) => s.path === path);

test("registerPluginSchema keeps valid plugin settings and reports what it refuses", (t) => {
	const report = withNotes(t);
	assert.deepEqual(report, { registered: ["notes.max", "notes.mode", "notes.tag"], rejected: [] });
	assert.equal(isSetting("notes.max"), true);
	assert.equal(pluginOfSetting("notes.max"), "notes");
	assert.equal(settingDef("notes.max").default, 50);
	assert.deepEqual(settingPaths().slice(-3), ["notes.max", "notes.mode", "notes.tag"], "after every core path");
	assert.deepEqual(settingPaths().slice(0, Object.keys(SCHEMA).length), Object.keys(SCHEMA));

	const bad = registerPluginSchema({
		rogue: {
			"nightly.time": { group: "nightly", type: "time", default: "01:00", label: "Shadow", help: "" },
			"__proto__.polluted": { group: "system", type: "switch", default: true, label: "P", help: "" },
			"x.constructor": { group: "system", type: "switch", default: true, label: "C", help: "" },
			"x.prototype.y": { group: "system", type: "switch", default: true, label: "P", help: "" },
			"": { group: "system", type: "switch", default: true, label: "E", help: "" },
			nodots: { group: "system", type: "switch", default: true, label: "N", help: "" },
			"bad..path": { group: "system", type: "switch", default: true, label: "B", help: "" },
			"notes.max": { group: "system", type: "number", default: 1, min: 0, max: 9, label: "Steal", help: "" },
			"rogue.n": { group: "system", type: "number", default: 99, min: 0, max: 9, label: "Out of range", help: "" },
			"rogue.g": { group: "nowhere", type: "switch", default: true, label: "G", help: "" } as never,
			"rogue.t": { group: "system", type: "weird", default: 1, label: "T", help: "" } as never,
			"rogue.c": { group: "system", type: "choice", default: "a", label: "C", help: "" } as never,
			"rogue.ok": { group: "system", type: "switch", default: false, label: "Fine", help: "" },
		},
	});
	assert.deepEqual(bad.registered, ["rogue.ok"]);
	const why = Object.fromEntries(bad.rejected.map((r) => [r.path, r.why]));
	assert.match(why["nightly.time"], /core/);
	assert.match(why["__proto__.polluted"], /__proto__/);
	assert.match(why["x.constructor"], /constructor/);
	assert.match(why["x.prototype.y"], /prototype/);
	assert.match(why[""], /non-empty/);
	assert.match(why.nodots, /dotted/);
	assert.match(why["bad..path"], /dotted/);
	assert.match(why["notes.max"], /already declared by plugin notes/);
	assert.match(why["rogue.n"], /between/);
	assert.match(why["rogue.g"], /group/);
	assert.match(why["rogue.t"], /unknown type/);
	assert.match(why["rogue.c"], /options/);
	assert.equal(({} as Record<string, unknown>).polluted, undefined, "no prototype pollution");
	// The core declaration still wins, and the first plugin still owns its path.
	assert.equal(settingDef("nightly.time").default, SCHEMA["nightly.time"].default);
	assert.equal(pluginOfSetting("nightly.time"), undefined);
	assert.equal(settingDef("notes.max").default, 50);
	assert.equal(pluginOfSetting("notes.max"), "notes");

	// Registering the same plugin again replaces its own declarations; unregistering one plugin leaves the others.
	assert.deepEqual(registerPluginSchema({ notes: { "notes.max": { ...NOTES["notes.max"], default: 60 } } }).registered, ["notes.max"]);
	assert.equal(settingDef("notes.max").default, 60);
	unregisterPluginSchema("rogue");
	assert.equal(isSetting("rogue.ok"), false);
	assert.equal(isSetting("notes.max"), true);
	unregisterPluginSchema();
	assert.equal(isSetting("notes.max"), false);
	assert.throws(() => checked("notes.max", 5), /no setting notes\.max/);
});

test("a JSON copy from configSchemas() registers too: a string match becomes a RegExp again", (t) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	const reg = createPluginRegistry({ enabled: { all: true, names: new Set() } }).register({ name: "notes", configSchema: NOTES, setup: () => ({}) });
	assert.deepEqual(registerPluginSchema(reg.configSchemas()).registered, ["notes.max", "notes.mode", "notes.tag"]);
	assert.equal(checked("notes.tag", "abc"), "abc");
	assert.throws(() => checked("notes.tag", "ABC"), /Tag/);
});

test("GET /api/config lists registered plugin settings as live settings with their owner", async (t) => {
	withNotes(t);
	const home = tempHome(t);
	const { body: view } = await routes(home).get();
	const max = setting(view, "notes.max");
	assert.deepEqual(
		{ path: max.path, plugin: max.plugin, group: max.group, type: max.type, value: max.value, default: max.default, min: max.min, max: max.max },
		{ path: "notes.max", plugin: "notes", group: "system", type: "number", value: 50, default: 50, min: 1, max: 500 },
	);
	assert.equal("match" in setting(view, "notes.tag"), false, "validators stay on the server");
	assert.equal(setting(view, "nightly.time").plugin, undefined, "core settings name no plugin");
	assert.ok(view.groups.some((g: { id: string }) => g.id === max.group), "its group is a core group the card knows");
});

test("POST /api/config validates plugin settings, keeps them in generations and config.json, and rolls back", async (t) => {
	withNotes(t);
	const home = tempHome(t);
	const api = routes(home);

	const first = await api.post({ set: { "notes.max": 120, "notes.mode": "loud" } });
	assert.equal(first.status, 200);
	assert.equal(setting(first.body, "notes.max").value, 120);
	assert.equal(setting(first.body, "notes.max").last.by, "User");
	assert.equal(pluginConf("notes.max", home), 120);
	assert.equal(pluginConf("notes.mode", home), "loud");
	assert.equal(pluginConf("notes.tag", home), "", "unset: the declared default");
	assert.equal(pluginConf("nightly.time", home), undefined, "pluginConf reads plugin settings only");
	assert.equal(pluginConf("nobody.here", home), undefined);
	const g1 = generations(home, 1)[0];
	assert.deepEqual(g1.set, { "notes.max": 120, "notes.mode": "loud" });
	assert.deepEqual(JSON.parse(readFileSync(join(home, "config.json"), "utf8")), { "notes.max": 120, "notes.mode": "loud" });
	assert.deepEqual(exportConfig(home), { "notes.max": 120, "notes.mode": "loud" });
	assert.deepEqual(first.body.generations[0].changes.map((c: { path: string }) => c.path), ["notes.max", "notes.mode"]);

	// Out of range, not an option, or failing its match: refused at plan, nothing kept.
	for (const set of [{ "notes.max": 9999 }, { "notes.mode": "shouty" }, { "notes.tag": "UPPER" }, { "notes.unknown": 1 }]) {
		const bad = await api.post({ set });
		assert.equal(bad.status, 400, JSON.stringify(set));
		assert.equal(bad.body.stage, "plan");
	}
	assert.equal(generations(home, 10).length, 1);

	// null resets to the declared default; a second generation; then roll back to the first.
	const second = await api.post({ set: { "notes.max": null, "nightly.time": "22:00" } });
	assert.equal(second.status, 200);
	assert.equal(pluginConf("notes.max", home), 50);
	assert.deepEqual(generations(home, 1)[0].set, { "notes.mode": "loud", "nightly.time": "22:00" });
	assert.deepEqual(JSON.parse(readFileSync(join(home, "config.json"), "utf8")), { "nightly.time": "22:00", "notes.mode": "loud" }, "core keys first, then plugin keys");

	const back = await api.post({ to: g1.n });
	assert.equal(back.status, 200);
	assert.equal(pluginConf("notes.max", home), 120);
	assert.equal(setting(back.body, "notes.max").value, 120);
	assert.deepEqual(generations(home, 1)[0].set, g1.set);
	assert.deepEqual(JSON.parse(readFileSync(join(home, "config.json"), "utf8")), { "notes.max": 120, "notes.mode": "loud" });
	assert.equal(generations(home, 10).length, 3, "going back is a generation too");

	// A declarative replace keeps only what it names: omitted plugin settings go back to their defaults.
	assert.equal((await api.post({ replace: { "notes.tag": "abc" } })).status, 200);
	assert.deepEqual(generations(home, 1)[0].set, { "notes.tag": "abc" });
	assert.equal((await api.post({ replace: { "notes.max": 0 } })).status, 400);
});

test("a restart-applied plugin setting is reported as waiting for a restart", async (t) => {
	withNotes(t);
	const home = tempHome(t);
	const res = await routes(home).post({ set: { "notes.mode": "loud" } });
	assert.deepEqual(res.body.sync.pendingRestart, ["notes.mode"]);
	assert.equal(setting(res.body, "notes.mode").waiting, true);
});

test("config.json with plugin settings inspects and reconciles like core ones", async (t) => {
	withNotes(t);
	const home = tempHome(t);
	change({ set: { "notes.max": 70 } }, "User", home);
	assert.equal(inspectFile(home).status, "in-sync");
	// Hand-edited file: the plugin value is pending, then reconciled into a new generation.
	writeFileSync(join(home, "config.json"), JSON.stringify({ "notes.max": 80, "notes.mode": "loud" }));
	const pending = inspectFile(home);
	assert.equal(pending.status, "pending");
	assert.deepEqual(pending.status === "pending" && pending.changes.map((c) => c.path), ["notes.max", "notes.mode"]);
	const res = await reconcileFile({ home });
	assert.equal(res.ok, true);
	assert.equal(pluginConf("notes.max", home), 80);
	assert.equal(res.file.status, "in-sync");
	// An invalid plugin value makes the file invalid, not a crash.
	writeFileSync(join(home, "config.json"), JSON.stringify({ "notes.max": -1 }));
	assert.equal(inspectFile(home).status, "invalid");
});

test("overrides of a plugin not registered in this process are carried over, never dropped", (t) => {
	withNotes(t);
	const home = tempHome(t);
	change({ set: { "notes.max": 70 } }, "User", home);
	unregisterPluginSchema();
	// The file still matches the active generation, and an edit to a core setting keeps the plugin's override.
	assert.equal(inspectFile(home).status, "in-sync");
	assert.equal(pluginConf("notes.max", home), undefined);
	assert.equal("notes.max" in exportConfig(home), false);
	change({ set: { "nightly.time": "21:00" } }, "User", home);
	assert.deepEqual(generations(home, 1)[0].set, { "notes.max": 70, "nightly.time": "21:00" });
	assert.deepEqual(JSON.parse(readFileSync(join(home, "config.json"), "utf8")), { "nightly.time": "21:00", "notes.max": 70 });
	// A different value for an unknown path is still refused.
	assert.throws(() => plan({ replace: { "notes.max": 71 } }, home), /no setting notes\.max/);
	// Registered again, it reads back.
	registerPluginSchema({ notes: NOTES });
	assert.equal(pluginConf("notes.max", home), 70);
});

test("the Config IR accepts registered plugin settings and log.config.ts round-trips them as flat keys", (t) => {
	withNotes(t);
	const compiled = compileConfigIR({ "notes.max": 90, notes: { mode: "loud" }, nightly: { time: "22:00" } });
	assert.deepEqual(compiled.errors, []);
	assert.deepEqual(compiled.values, { "nightly.time": "22:00", "notes.max": 90, "notes.mode": "loud" });
	assert.deepEqual(compileConfigIR({ "notes.max": 0 }).ok, false);
	assert.equal(effectiveConfig({})["notes.max" as never], 50);
	const ts = renderLogConfigTs(compiled.values);
	assert.match(ts, /\t"notes\.max": 90,/);
	assert.doesNotMatch(ts, /system: \{/, "not nested under its group, which would read back as system.notes.max");
	// What the rendered object literal says, compiled again, is the same.
	const body = ts.slice(ts.indexOf("defineLog(") + "defineLog(".length, ts.lastIndexOf(")"));
	assert.deepEqual(compileConfigIR(new Function(`return (${body});`)()).values, compiled.values);
	unregisterPluginSchema();
	assert.match(compileConfigIR({ "notes.max": 90 }).errors.join(), /notes\.max: no such setting/);
});
