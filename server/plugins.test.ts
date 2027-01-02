import { test } from "node:test";
import assert from "node:assert/strict";
import { defineExtension } from "@earendil-works/pi-durable";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allPluginsListed, change, pluginConf, pluginOfSetting, registerPluginSchema, SCHEMA, unregisterPluginSchema } from "./config.ts";
import type { SettingDef } from "./config.ts";
import { CUSTODIAN_ROUTES } from "./custodian-plugin.ts";
import { LIBRARY_ROUTES } from "./library-plugin.ts";
import { createPluginRegistry, declaredConfigSchemas, defineServerPlugin, KERNEL_RESERVED_ROUTES, parsePluginFilter, pluginId, routeMatches, routesCollide, type LogPlugin, type PluginFilter, type PluginHelpers, type PluginRoute } from "./plugins.ts";
import { USAGE_ROUTES } from "./usage-plugin.ts";
import { scopedMcp } from "./scoped-mcp.ts";

test("parsePluginFilter handles default, none, and named subsets", () => {
	assert.equal(parsePluginFilter("").all, true);
	assert.equal(parsePluginFilter("*").all, true);
	assert.equal(parsePluginFilter("none").all, false);
	assert.equal(parsePluginFilter("none").names.size, 0);
	const subset = parsePluginFilter("tweets, Voice");
	assert.equal(subset.all, false);
	assert.deepEqual([...subset.names], ["tweets", "voice"]);
});

test("fault-isolates optional plugin setup failures and reports them in status/failed", () => {
	const reg = createPluginRegistry<{ value: number }>()
		.register({
			name: "broken",
			setup: () => {
				throw new Error("boom on startup");
			},
		})
		.register({
			name: "healthy",
			setup: () => ({ spaPaths: ["/ok"], ownAuth: ["/api/ok"] }),
		})
		.start({ value: 1 });

	assert.deepEqual(reg.names(), ["healthy"]);
	assert.equal(reg.isSpaPath("/ok"), true);
	assert.equal(reg.ownsAuth("/api/ok"), true);
	assert.equal(reg.failed().length, 1);
	assert.equal(reg.failed()[0]?.name, "broken");
	assert.match(reg.failed()[0]?.error ?? "", /boom on startup/);
});

test("required plugin failure rethrows on start", () => {
	const reg = createPluginRegistry<{ value: number }>().register({
		name: "core-dep",
		required: true,
		setup: () => {
			throw new Error("missing dep");
		},
	});
	assert.throws(() => reg.start({ value: 1 }), /missing dep/);
});

test("collects Pi Durable extensions and isolates handler errors", async () => {
	const ext = defineExtension({ name: "demo-ext", tools: [] });
	const reg = createPluginRegistry<Record<string, never>>()
		.register({
			name: "ext-plugin",
			setup: () => ({
				extensions: [ext],
				handle: () => {
					throw new Error("route crash");
				},
			}),
		})
		.start({});

	assert.deepEqual(reg.extensions().map((e) => e.name), ["demo-ext"]);

	let status = 0;
	let payload = "";
	const res = {
		headersSent: false,
		writeHead(code: number) {
			status = code;
			return res;
		},
		end(data: string) {
			payload = data;
		},
	};
	const helpers: PluginHelpers = {
		json: () => {},
		body: async () => "",
	};
	const handled = await reg.handle({ method: "GET" } as any, res as any, new URL("http://localhost/x"), helpers);
	assert.equal(handled, true);
	assert.equal(status, 500);
	assert.deepEqual(JSON.parse(payload), { error: "plugin ext-plugin failed" });
});

// ---- manifest contract ----

const ALL = { all: true, names: new Set<string>() };

test("parsePluginFilter edge cases: case, whitespace, off words, '*' inside a list", () => {
	for (const v of ["all", "ALL", " * ", "  "]) assert.equal(parsePluginFilter(v).all, true, v);
	for (const v of ["none", "OFF", "0"]) {
		const f = parsePluginFilter(v);
		assert.equal(f.all, false, v);
		assert.equal(f.names.size, 0, v);
	}
	assert.equal(parsePluginFilter("tweets,*").all, true);
	assert.equal(parsePluginFilter("a,all").all, true);
	assert.deepEqual([...parsePluginFilter(" a ,, B ,").names], ["a", "b"]);
});

test("parsePluginFilter falls back to system.plugins when LOG_PLUGINS is unset", (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-plugins-"));
	const saved = process.env.LOG_PLUGINS;
	delete process.env.LOG_PLUGINS;
	t.after(() => {
		if (saved === undefined) delete process.env.LOG_PLUGINS;
		else process.env.LOG_PLUGINS = saved;
		rmSync(home, { recursive: true, force: true });
	});
	// Untouched default: every registered plugin, including ones not in the bundled options.
	assert.equal(parsePluginFilter(undefined, home).all, true);
	change({ set: { "system.plugins": ["tweets", "sharing"] } }, "test", home, undefined, { mirror: false });
	const narrowed = parsePluginFilter(undefined, home);
	assert.equal(narrowed.all, false);
	assert.deepEqual([...narrowed.names].sort(), ["sharing", "tweets"]);
	change({ set: { "system.plugins": [...SCHEMA["system.plugins"].default] } }, "test", home, undefined, { mirror: false });
	assert.equal(parsePluginFilter(undefined, home).all, true);
	// LOG_PLUGINS still wins over config.
	assert.equal(parsePluginFilter("none", home).all, false);
});

test("allPluginsListed: '*'/'all' entries or the full default list", () => {
	assert.equal(allPluginsListed(["*"]), true);
	assert.equal(allPluginsListed(["All"]), true);
	assert.equal(allPluginsListed([...SCHEMA["system.plugins"].default]), true);
	assert.equal(allPluginsListed(["tweets"]), false);
	assert.equal(allPluginsListed([]), false);
});

test("the registry filters by name, case-insensitively", () => {
	const seen: string[] = [];
	const mk = (name: string): LogPlugin<Record<string, never>> => ({ name, setup: () => void seen.push(name) });
	const reg = createPluginRegistry<Record<string, never>>({ enabled: parsePluginFilter("Alpha") })
		.registerAll([mk("alpha"), mk("beta")])
		.start({});
	assert.deepEqual(seen, ["alpha"]);
	assert.deepEqual(reg.manifests().map((m) => m.name), ["alpha"]);
	const none = createPluginRegistry<Record<string, never>>({ enabled: parsePluginFilter("none") }).register(mk("gamma")).start({});
	assert.deepEqual(none.names(), []);
	assert.deepEqual(seen, ["alpha"]);
});

test("defineServerPlugin returns the spec unchanged", () => {
	const spec = { name: "x", kind: "standard" as const, setup: () => {} };
	assert.equal(defineServerPlugin(spec), spec);
});

test("manifests expose frozen public metadata without handlers, and statuses carry kind/description", () => {
	const secretCtx = { token: "do-not-leak" };
	const plugin = defineServerPlugin<typeof secretCtx>({
		name: "notes",
		kind: "local",
		description: "Quick notes",
		version: "1.2.3",
		docThread: 42,
		ui: { sidebarId: "notes", label: "Notes", hash: "#notes" },
		configSchema: {
			"notes.max": { group: "system", type: "number", default: 50, min: 1, max: 500, label: "Kept", help: "How many." },
		},
		setup: () => ({ handle: () => false }),
	});
	const reg = createPluginRegistry<typeof secretCtx>({ enabled: ALL })
		.register(plugin)
		.register({ name: "legacy", setup: () => {} })
		.start(secretCtx);

	const [notes, legacy] = reg.manifests();
	assert.deepEqual(notes, {
		name: "notes",
		required: false,
		kind: "local",
		description: "Quick notes",
		version: "1.2.3",
		ui: { sidebarId: "notes", label: "Notes", hash: "#notes" },
		docThread: 42,
		settings: ["notes.max"],
	});
	assert.deepEqual(legacy, { name: "legacy", required: false, settings: [] });
	assert.ok(Object.isFrozen(reg.manifests()));
	assert.ok(Object.isFrozen(notes));
	assert.ok(Object.isFrozen(notes!.ui));
	assert.throws(() => ((notes as any).name = "y"), TypeError);
	assert.doesNotMatch(JSON.stringify(reg.manifests()), /do-not-leak|setup|handle/);
	// Mutating the plugin's own ui afterwards doesn't reach a manifest already taken.
	plugin.ui!.label = "Changed";
	assert.equal(notes!.ui?.label, "Notes");

	assert.deepEqual(reg.status(), [
		{ name: "notes", ok: true, extensions: [], kind: "local", description: "Quick notes" },
		{ name: "legacy", ok: true, extensions: [] },
	]);
});

test("manifests are available before start and include plugins whose setup failed", () => {
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL }).register({
		name: "flaky",
		kind: "standard",
		description: "Fails",
		setup: () => {
			throw new Error("nope");
		},
	});
	assert.deepEqual(reg.manifests().map((m) => m.name), ["flaky"]);
	reg.start({});
	assert.deepEqual(reg.manifests().map((m) => m.name), ["flaky"]);
	assert.deepEqual(reg.failed(), [{ name: "flaky", ok: false, error: "nope", extensions: [], kind: "standard", description: "Fails" }]);
	assert.deepEqual(reg.names(), []);
});

test("configSchemas returns JSON copies keyed by plugin, dropping validators and plugins without settings", () => {
	const problem = (t: string) => (t ? undefined : "empty");
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({
			name: "share",
			configSchema: {
				"share.owner": { group: "wiring", type: "text", default: "", match: /^\S+$/, problem, label: "Owner", help: "Who owns it." },
				"share.on": { group: "wiring", type: "switch", default: true, label: "On", help: "Enabled." },
				"share.mode": { group: "wiring", type: "choice", default: "a", options: { a: "A", b: "B" }, label: "Mode", help: "Which." },
			},
			setup: () => {},
		})
		.register({ name: "plain", setup: () => {} })
		.register({ name: "empty", configSchema: {}, setup: () => {} });

	const schemas = reg.configSchemas();
	assert.deepEqual(Object.keys(schemas), ["share"]);
	const owner = schemas.share!["share.owner"] as unknown as Record<string, unknown>;
	assert.equal(owner.match, "^\\S+$");
	assert.equal("problem" in owner, false);
	assert.deepEqual(schemas.share!["share.mode"], { group: "wiring", type: "choice", default: "a", options: { a: "A", b: "B" }, label: "Mode", help: "Which." });
	assert.ok(Object.isFrozen(schemas));
	assert.ok(Object.isFrozen((schemas.share!["share.mode"] as any).options));
	// JSON-safe for /api/config.
	assert.deepEqual(JSON.parse(JSON.stringify(schemas)), schemas);
	// Each call is a fresh copy.
	assert.notEqual(reg.configSchemas(), schemas);
});

test("a required plugin's failure stops start after earlier plugins started, and records status", () => {
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({ name: "first", setup: () => ({ spaPaths: ["/first"] }) })
		.register({
			name: "must",
			required: true,
			kind: "standard",
			setup: () => {
				throw new Error("hard fail");
			},
		})
		.register({ name: "never", setup: () => assert.fail("must not run after a required failure") });
	assert.throws(() => reg.start({}), /hard fail/);
	assert.deepEqual(reg.names(), ["first"]);
	assert.equal(reg.failed()[0]?.name, "must");
	assert.equal(reg.manifests().find((m) => m.name === "must")?.required, true);
});

test("extensions from several plugins are collected in order and named in status", () => {
	const a = defineExtension({ name: "ext-a", tools: [] });
	const b = defineExtension({ name: "ext-b", tools: [] });
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({ name: "one", setup: () => ({ extensions: [a] }) })
		.register({ name: "bad", setup: () => { throw new Error("x"); } })
		.register({ name: "two", setup: () => ({ extensions: [b] }) })
		.start({});
	assert.deepEqual(reg.extensions().map((e) => e.name), ["ext-a", "ext-b"]);
	assert.deepEqual(reg.status().map((s) => [s.name, s.extensions]), [["one", ["ext-a"]], ["bad", []], ["two", ["ext-b"]]]);
});

test("legacy plugins: routes, auth, spa paths and stop work, and a failing stop doesn't block the others", async () => {
	const stopped: string[] = [];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({
			name: "routes",
			setup: () => ({
				handle: (_req, _res, url) => url.pathname === "/mine",
				ownAuth: ["/hook"],
				spaPaths: ["/page"],
				stop: () => {
					throw new Error("stop crash");
				},
			}),
		})
		.register({ name: "tail", setup: () => ({ stop: async () => void stopped.push("tail") }) })
		.start({});
	const helpers: PluginHelpers = { json: () => {}, body: async () => "" };
	assert.equal(await reg.handle({} as any, {} as any, new URL("http://x/mine"), helpers), true);
	assert.equal(await reg.handle({} as any, {} as any, new URL("http://x/other"), helpers), false);
	assert.equal(reg.ownsAuth("/hook"), true);
	assert.equal(reg.isSpaPath("/page"), true);
	assert.equal(reg.isSpaPath("/mine"), false);
	await reg.stop();
	assert.deepEqual(stopped, ["tail"]);
});

test("scopedMcp is a standard defineServerPlugin with public metadata and no settings", () => {
	const plugin = scopedMcp(() => ({ root: 1, rooms: [], artifacts: [] }) as never);
	assert.equal(plugin.name, "scoped-mcp");
	assert.equal(plugin.kind, "standard");
	assert.equal(plugin.version, "1.0.0");
	assert.equal(plugin.description, "Scoped local MCP server for external AI clients");
	assert.equal(typeof plugin.setup, "function");
	const reg = createPluginRegistry({ enabled: { all: true, names: new Set() } }).register(plugin);
	assert.deepEqual(reg.manifests(), [
		{ name: "scoped-mcp", required: false, kind: "standard", description: "Scoped local MCP server for external AI clients", version: "1.0.0", settings: [] },
	]);
	assert.deepEqual(reg.configSchemas(), {});
});

test("declaredConfigSchemas keeps every listed plugin's declarations as written, on or off", () => {
	const match = /^[a-z]+$/;
	const problem = (t: string) => (t === "no" ? "not that" : undefined);
	const list: LogPlugin[] = [
		{ name: "notes", configSchema: { "notes.tag": { group: "system", type: "text", default: "a", match, problem, label: "Tag", help: "" } }, setup: () => ({}) },
		{ name: "bare", setup: () => ({}) },
		{ name: "empty", configSchema: {}, setup: () => ({}) },
		{ name: "notes", configSchema: { "notes.other": { group: "system", type: "switch", default: true, label: "Other", help: "" } }, setup: () => ({}) },
	];
	const out = declaredConfigSchemas(list);
	assert.deepEqual(Object.keys(out), ["notes"], "plugins without settings are left out; the first of a name wins");
	assert.equal((out.notes["notes.tag"] as { match?: RegExp }).match, match, "validators are kept, unlike configSchemas()");
	assert.equal((out.notes["notes.tag"] as { problem?: unknown }).problem, problem);
	// Independent of the registry's on/off filter.
	const off = createPluginRegistry({ enabled: { all: false, names: new Set() } }).registerAll(list);
	assert.deepEqual(off.configSchemas(), {});
	assert.deepEqual(Object.keys(declaredConfigSchemas(list)), ["notes"]);
});

test("a plugin's declared settings registered with config become live: validated with its own validators", (t) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	const home = mkdtempSync(join(tmpdir(), "log-plugin-settings-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	const notes = defineServerPlugin({
		name: "notes",
		kind: "local",
		configSchema: {
			"notes.max": { group: "system", type: "number", default: 50, min: 1, max: 500, label: "Notes kept", help: "" },
			"notes.tag": { group: "system", type: "text", default: "", problem: (t) => (t === "no" ? "not that" : undefined), label: "Tag", help: "" },
		},
		setup: () => ({}),
	});
	assert.deepEqual(registerPluginSchema(declaredConfigSchemas([notes])).registered, ["notes.max", "notes.tag"]);
	assert.throws(() => change({ set: { "notes.tag": "no" } }, "test", home, undefined, { mirror: false }), /Tag: not that/);
	change({ set: { "notes.max": 7, "notes.tag": "yes" } }, "test", home, undefined, { mirror: false });
	assert.equal(pluginConf("notes.max", home), 7);
	assert.equal(pluginConf("notes.tag", home), "yes");
});

// ---- ownAuth dispatch and claim collisions ----

const noHelpers: PluginHelpers = { json: () => {}, body: async () => "" };
const at = (path: string) => new URL(`http://x${path}`);

test("handleOwnAuth runs only the plugin that declared the path, never another, and isolates its errors", async () => {
	const seen: string[] = [];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({ name: "greedy", setup: () => ({ handle: (_q, _r, url) => (seen.push(`greedy ${url.pathname}`), true) }) })
		.register({ name: "hook", setup: () => ({ ownAuth: ["/hook"], handle: (_q, _r, url) => (seen.push(`hook ${url.pathname}`), url.pathname === "/hook") }) })
		.register({ name: "crash", setup: () => ({ ownAuth: ["/crash"], handle: () => { throw new Error("boom"); } }) })
		.register({ name: "quiet", setup: () => ({ ownAuth: ["/quiet"] }) })
		.start({});
	assert.equal(await reg.handleOwnAuth({} as any, {} as any, at("/hook"), noHelpers), true);
	assert.deepEqual(seen, ["hook /hook"]);
	// Not an ownAuth path (or not exactly one): nothing runs.
	for (const p of ["/other", "/hook/", "/hook/x", "/Hook"]) assert.equal(await reg.handleOwnAuth({} as any, {} as any, at(p), noHelpers), false, p);
	// An owner without a handler declines.
	assert.equal(await reg.handleOwnAuth({} as any, {} as any, at("/quiet"), noHelpers), false);
	assert.deepEqual(seen, ["hook /hook"]);
	let status = 0, payload = "";
	const res: any = { headersSent: false, writeHead: (c: number) => ((status = c), res), end: (d: string) => void (payload = d) };
	assert.equal(await reg.handleOwnAuth({ method: "POST" } as any, res, at("/crash"), noHelpers), true);
	assert.deepEqual([status, JSON.parse(payload)], [500, { error: "plugin crash failed" }]);
	assert.deepEqual(seen, ["hook /hook"]);
	// After frontDoor, handle() still runs every plugin in order.
	assert.equal(await reg.handle({} as any, {} as any, at("/hook"), noHelpers), true);
	assert.deepEqual(seen, ["hook /hook", "greedy /hook"]);
});

test("a plugin claiming an ownAuth path another plugin owns is refused, stopped and recorded; the owner keeps it", async () => {
	const stopped: string[] = [];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({ name: "first", setup: () => ({ ownAuth: ["/hook"], handle: () => true }) })
		.register({ name: "second", kind: "local", setup: () => ({ ownAuth: ["/mine", "/hook"], handle: () => true, extensions: [defineExtension({ name: "second-ext", tools: [] })], stop: () => void stopped.push("second") }) })
		.register({ name: "third", setup: () => ({ ownAuth: ["/third"] }) })
		.start({});
	assert.deepEqual(reg.names(), ["first", "third"]);
	assert.deepEqual(reg.failed(), [{ name: "second", ok: false, error: "ownAuth /hook already claimed by plugin first", extensions: [], kind: "local" }]);
	assert.deepEqual(reg.extensions(), []);
	assert.equal(reg.ownsAuth("/mine"), false);
	assert.equal(reg.ownsAuth("/third"), true);
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(stopped, ["second"]);

	const must = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({ name: "first", setup: () => ({ ownAuth: ["/hook"] }) })
		.register({ name: "must", required: true, setup: () => ({ ownAuth: ["/hook"] }) });
	assert.throws(() => must.start({}), /ownAuth \/hook already claimed by plugin first/);
});

test("route claims: overlaps are refused before setup, distinct or method-split claims coexist, plugins without routes are unaffected", () => {
	const ran: string[] = [];
	const mk = (name: string, routes?: LogPlugin<Record<string, never>>["routes"]): LogPlugin<Record<string, never>> => ({ name, ...(routes && { routes }), setup: () => void ran.push(name) });
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.registerAll([
			mk("a", [{ method: "GET", path: "/api/a" }, { prefix: "/api/p/" }]),
			mk("legacy"),
			mk("legacy-too"),
			mk("post-a", [{ method: "post", path: "/api/a" }]),
			mk("any-a", [{ path: "/api/a" }]),
			mk("get-a", [{ method: "get", path: "/api/a" }]),
			mk("prefix-dup", [{ method: "DELETE", prefix: "/api/p/" }]),
			mk("path-under-prefix", [{ path: "/api/p/x" }]),
			mk("bad", [{ method: "GET" }]),
			mk("empty", []),
		])
		.start({});
	assert.deepEqual(reg.names(), ["a", "legacy", "legacy-too", "post-a", "empty"]);
	assert.deepEqual(ran, reg.names(), "a refused plugin's setup never runs");
	assert.deepEqual(reg.failed().map((s) => [s.name, s.error]), [
		["any-a", "route /api/a already claimed by plugin a (GET /api/a)"],
		["get-a", "route GET /api/a already claimed by plugin a"],
		["prefix-dup", "route DELETE /api/p/* already claimed by plugin a (/api/p/*)"],
		["path-under-prefix", "route /api/p/x already claimed by plugin a (/api/p/*)"],
		["bad", 'route claim {"method":"GET"} names neither path nor prefix'],
	]);
	assert.throws(
		() => createPluginRegistry<Record<string, never>>({ enabled: ALL }).registerAll([mk("a", [{ path: "/x" }]), { ...mk("b", [{ path: "/x" }]), required: true }]).start({}),
		/route \/x already claimed by plugin a/,
	);
	// A plugin turned off claims nothing.
	const off = createPluginRegistry<Record<string, never>>({ enabled: parsePluginFilter("b") }).registerAll([mk("a", [{ path: "/x" }]), mk("b", [{ path: "/x" }])]).start({});
	assert.deepEqual([off.names(), off.failed()], [["b"], []]);
});

const NONE = {} as Record<string, never>;
const mkRoutes = (name: string, routes?: LogPlugin<Record<string, never>>["routes"], extra: Partial<LogPlugin<Record<string, never>>> = {}): LogPlugin<Record<string, never>> =>
	({ name, ...(routes && { routes }), setup: () => ({}), ...extra });
const failures = (list: LogPlugin<Record<string, never>>[]) => {
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL }).registerAll(list).start(NONE);
	return { names: reg.names(), failed: reg.failed().map((s) => [s.name, s.error]) };
};

test("routesCollide: method x exact/prefix intersection", () => {
	const yes: [PluginRoute, PluginRoute][] = [
		[{ path: "/api/a/b" }, { prefix: "/api/a/" }], // exact under a prefix
		[{ prefix: "/api/a/" }, { path: "/api/a/b" }],
		[{ prefix: "/api/a/" }, { prefix: "/api/a/b/" }], // nested prefixes, either order
		[{ prefix: "/api/a/b/" }, { prefix: "/api/a/" }],
		[{ path: "/x" }, { path: "/x" }],
		[{ method: "GET", path: "/x" }, { method: "get", path: "/x" }],
		[{ method: "*", path: "/x" }, { method: "POST", path: "/x" }], // wildcard vs specific
		[{ method: "ANY", path: "/x" }, { method: "DELETE", path: "/x" }],
		[{ path: "/x" }, { method: "PUT", path: "/x" }],
	];
	const no: [PluginRoute, PluginRoute][] = [
		[{ method: "GET", path: "/x" }, { method: "POST", path: "/x" }], // same path, different methods
		[{ method: "GET", prefix: "/p/" }, { method: "POST", path: "/p/x" }],
		[{ path: "/api/a" }, { prefix: "/api/a/" }], // "/api/a" is not under "/api/a/"
		[{ prefix: "/api/a/" }, { prefix: "/api/b/" }],
		[{ path: "/x" }, { path: "/y" }],
		[{ method: "GET" }, { method: "GET" }], // malformed claims match nothing
	];
	for (const [a, b] of yes) assert.equal(routesCollide(a, b), true, JSON.stringify([a, b]));
	for (const [a, b] of no) assert.equal(routesCollide(a, b), false, JSON.stringify([a, b]));
	assert.equal(routeMatches({ method: "GET", prefix: "/p/" }, "GET", "/p/q"), true);
	assert.equal(routeMatches({ method: "GET", prefix: "/p/" }, "POST", "/p/q"), false);
	assert.equal(routeMatches({ path: "/p" }, "PATCH", "/p"), true);
	assert.equal(routeMatches({ path: "/p" }, "GET", "/p/"), false);
});

test("route claims across plugins: exact vs prefix, nested prefixes and wildcard methods are refused; method-split claims coexist", () => {
	assert.deepEqual(failures([mkRoutes("a", [{ path: "/api/a/b" }]), mkRoutes("b", [{ prefix: "/api/a/" }])]).failed, [["b", "route /api/a/* already claimed by plugin a (/api/a/b)"]]);
	assert.deepEqual(failures([mkRoutes("a", [{ prefix: "/api/a/" }]), mkRoutes("b", [{ prefix: "/api/a/b/" }])]).failed, [["b", "route /api/a/b/* already claimed by plugin a (/api/a/*)"]]);
	assert.deepEqual(failures([mkRoutes("a", [{ method: "GET", path: "/api/x" }]), mkRoutes("b", [{ method: "*", path: "/api/x" }])]).failed, [["b", "route /api/x already claimed by plugin a (GET /api/x)"]]);
	assert.deepEqual(failures([mkRoutes("a", [{ method: "GET", path: "/api/x" }]), mkRoutes("b", [{ method: "POST", path: "/api/x" }])]), { names: ["a", "b"], failed: [] });
	// Within one plugin too.
	assert.deepEqual(failures([mkRoutes("self", [{ prefix: "/api/s/" }, { method: "GET", path: "/api/s/x" }])]).failed, [["self", "route GET /api/s/x overlaps its own route /api/s/*"]]);
});

test("kernel-reserved routes: no plugin may claim one as a route, ownAuth path or operation path; plugin-owned routes stay claimable", () => {
	const { failed } = failures([
		mkRoutes("health", [{ method: "GET", path: "/api/health" }]),
		mkRoutes("media", [{ prefix: "/media/x/" }]),
		mkRoutes("wide", [{ prefix: "/api/" }]), // covers /api/health and the rest
		mkRoutes("todos", [{ path: "/api/todos/mine" }]),
		mkRoutes("config", [{ method: "POST", path: "/api/config/file" }]),
		mkRoutes("hook", undefined, { setup: () => ({ ownAuth: ["/api/file"] }) }),
	]);
	assert.deepEqual(failed, [
		["health", "route GET /api/health is reserved by the Kernel (/api/health*)"],
		["media", "route /media/x/* is reserved by the Kernel (/media/*)"],
		["wide", "route /api/* is reserved by the Kernel (/api/health*)"],
		["todos", "route /api/todos/mine is reserved by the Kernel (/api/todos*)"],
		["config", "route POST /api/config/file is reserved by the Kernel (/api/config*)"],
		["hook", "ownAuth /api/file is reserved by the Kernel (/api/file*)"],
	]);
	for (const r of KERNEL_RESERVED_ROUTES) assert.ok(Object.isFrozen(r));
	// The standard plugins' routes are not the Kernel's.
	for (const r of [...USAGE_ROUTES, ...LIBRARY_ROUTES, ...CUSTODIAN_ROUTES, { path: "/api/library/provenance" }, { path: "/api/ref/provenance" }])
		assert.equal(KERNEL_RESERVED_ROUTES.some((k) => routesCollide(k, r)), false, JSON.stringify(r));
});

test("duplicate plugin ids, declared setting keys and extension tool names are refused with the first owner kept", () => {
	const setting = { group: "system", type: "switch", default: false, label: "x" } as SettingDef;
	const tool = (name: string) => ({ name, description: name, parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });
	const ext = (name: string, tools: string[]) => defineExtension({ name, tools: tools.map(tool) as any });
	const { names, failed } = failures([
		mkRoutes("one"),
		mkRoutes("ONE"),
		mkRoutes("cfg-a", undefined, { configSchema: { "plugins.shared.flag": setting } }),
		mkRoutes("cfg-b", undefined, { configSchema: { "plugins.shared.flag": setting } }),
		mkRoutes("tools-a", undefined, { setup: () => ({ extensions: [ext("ext-a", ["shared_tool"])] }) }),
		mkRoutes("tools-b", undefined, { setup: () => ({ extensions: [ext("ext-b", ["other", "shared_tool"])] }) }),
	]);
	assert.deepEqual(names, ["one", "cfg-a", "tools-a"]);
	assert.deepEqual(failed, [
		["ONE", 'plugin id one ("ONE") is already registered by plugin one'],
		["cfg-b", "setting plugins.shared.flag already declared by plugin cfg-a"],
		["tools-b", "tool shared_tool already provided by plugin tools-a"],
	]);
});

test("claim-enforced dispatch: a plugin that declared routes is never handed an undeclared request; legacy plugins still run", async () => {
	const seen: string[] = [];
	const answerAll = (name: string) => () => ({ handle: (req: any, _res: any, url: URL) => (seen.push(`${name} ${req.method} ${url.pathname}`), true) });
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.registerAll([
			mkRoutes("claimed", [{ method: "GET", path: "/api/c" }, { method: "POST", prefix: "/api/cp/" }], { setup: answerAll("claimed") }),
			mkRoutes("nothing", [], { setup: answerAll("nothing") }),
			mkRoutes("legacy", undefined, { setup: () => ({ handle: (req: any, _res: any, url: URL) => url.pathname.startsWith("/legacy") && (seen.push(`legacy ${req.method} ${url.pathname}`), true) }) }),
		])
		.start(NONE);
	const helpers: PluginHelpers = { json: () => {}, body: async () => "" };
	const call = (method: string, path: string) => reg.handle({ method } as any, {} as any, new URL(path, "http://x"), helpers);
	assert.equal(await call("GET", "/api/c"), true);
	assert.equal(await call("POST", "/api/cp/deep/x"), true);
	// The claimed plugin answers everything it is given, yet never sees these: wrong method, near-miss paths.
	for (const [m, p] of [["POST", "/api/c"], ["GET", "/api/c/"], ["GET", "/api/cp/x"], ["POST", "/api/cp"], ["GET", "/other"]]) assert.equal(await call(m!, p!), false, `${m} ${p}`);
	assert.equal(await call("GET", "/legacy/x"), true);
	assert.deepEqual(seen, ["claimed GET /api/c", "claimed POST /api/cp/deep/x", "legacy GET /legacy/x"]);
});

// ---- plugin ids: one canonical id, one winner, before any setup; config/discovery parity across states ----

const flag = (label: string) => ({ group: "system", type: "switch", default: false, label, help: "" }) as SettingDef;
const only = (...names: string[]): PluginFilter => ({ all: false, names: new Set(names) });

test("pluginId trims and lower-cases, matching parsePluginFilter's selection rule", () => {
	for (const n of ["Foo", "foo", " foo ", "\tFOO\n"]) assert.equal(pluginId(n), "foo", JSON.stringify(n));
	assert.equal(pluginId("  "), "");
	assert.deepEqual([...parsePluginFilter(" Foo ,BAR").names], [pluginId(" Foo "), pluginId("BAR")]);
	// A padded or cased plugin name is selected by its canonical id.
	const ran: string[] = [];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: parsePluginFilter("foo") })
		.register({ name: " Foo ", setup: () => void ran.push("Foo") })
		.start(NONE);
	assert.deepEqual([ran, reg.names()], [["Foo"], [" Foo "]]);
});

test("duplicate exact-name and normalized-id plugins: rejected at registration, before any setup, first wins everywhere", () => {
	for (const dupName of ["foo", "Foo", " foo ", "FOO "]) {
		const ran: string[] = [];
		const first: LogPlugin<Record<string, never>> = {
			name: "foo",
			description: "the real one",
			configSchema: { "foo.a": flag("A") },
			routes: [{ path: "/api/foo" }],
			setup: () => (ran.push("first"), { handle: () => true }),
		};
		const dup: LogPlugin<Record<string, never>> = {
			name: dupName,
			description: "imposter",
			configSchema: { "foo.b": flag("B") },
			routes: [{ path: "/api/foo-imposter" }],
			setup: () => (ran.push("dup"), {}),
		};
		const list = [first, dup];
		const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL }).registerAll(list);
		// Before start: only the first is visible as a plugin; its schema is the one config registers.
		assert.deepEqual(reg.manifests().map((m) => [m.name, m.description]), [["foo", "the real one"]], dupName);
		assert.deepEqual(Object.keys(reg.configSchemas()), ["foo"]);
		assert.deepEqual(Object.keys(reg.configSchemas().foo!), ["foo.a"]);
		assert.deepEqual(Object.keys(declaredConfigSchemas(list)), ["foo"]);
		assert.deepEqual(Object.keys(declaredConfigSchemas(list).foo!), ["foo.a"]);
		reg.start(NONE);
		assert.deepEqual(ran, ["first"], "the duplicate's setup never runs");
		assert.deepEqual(reg.names(), ["foo"]);
		assert.deepEqual(reg.status().map((s) => [s.name, s.ok, s.description]), [["foo", true, "the real one"]], "one status per id: no split-brain");
		assert.deepEqual(reg.failed().map((s) => [s.name, s.error]), [[dupName, `plugin id foo (${JSON.stringify(dupName)}) is already registered by plugin foo`]]);
		const d = reg.discovery();
		assert.deepEqual(d.map((e) => [e.id, e.name, e.state, e.running, e.settings]), [["foo", "foo", "active", true, ["foo.a"]], ["foo", dupName, "rejected", false, []]]);
		assert.equal(d[1]!.duplicateOf, "foo");
		// The winner in every view is the same instance: its settings, its description, its routes.
		assert.deepEqual(d.find((e) => e.state === "active")!.settings, Object.keys(declaredConfigSchemas(list).foo!));
	}
});

test("a duplicate is rejected even when the first of its id is disabled or fails setup, and config agrees", () => {
	const ran: string[] = [];
	const mk = (name: string, schema: Record<string, SettingDef> | undefined, setup: () => void): LogPlugin<Record<string, never>> => ({ name, ...(schema && { configSchema: schema }), setup: () => (ran.push(name), setup()) });
	// First "bar" fails; "BAR" must not take the id over (no failed+ok pair for one id, no second schema).
	const list = [
		mk("bar", undefined, () => { throw new Error("bar broke"); }),
		mk("BAR", { "bar.x": flag("X") }, () => {}),
		// First "baz" is switched off; " Baz" (enabled by id) still never runs in its place.
		mk("baz", { "baz.x": flag("X") }, () => {}),
		mk(" Baz", { "baz.y": flag("Y") }, () => {}),
	];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: only("bar") }).registerAll(list).start(NONE);
	assert.deepEqual(ran, ["bar"]);
	assert.deepEqual(reg.names(), []);
	assert.deepEqual(reg.status().map((s) => [s.name, s.ok]), [["bar", false]]);
	assert.deepEqual(reg.configSchemas(), {}, "the first bar declares nothing; BAR's schema is not substituted");
	assert.deepEqual(declaredConfigSchemas(list), { baz: { "baz.x": list[2]!.configSchema!["baz.x"] } }, "config: first of each id only");
	assert.deepEqual(reg.discovery().map((e) => [e.name, e.state]), [["bar", "failed"], ["baz", "disabled"], ["BAR", "rejected"], [" Baz", "rejected"]]);
	assert.deepEqual(reg.failed().map((s) => s.name), ["BAR", " Baz", "bar"]);
});

test("a required duplicate fails start before any plugin's setup runs; an empty id is rejected", () => {
	const ran: string[] = [];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({ name: "core", setup: () => void ran.push("core") })
		.register({ name: "Core", required: true, setup: () => void ran.push("Core") });
	assert.throws(() => reg.start(NONE), /plugin Core: plugin id core \("Core"\) is already registered by plugin core/);
	assert.deepEqual(ran, [], "fail-fast: not even the first plugin was set up");

	const empty = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.register({ name: "  ", setup: () => assert.fail("never set up") })
		.start(NONE);
	assert.deepEqual(empty.manifests(), []);
	assert.deepEqual(empty.failed().map((s) => s.error), ['plugin id "  " is empty']);
	assert.deepEqual(empty.discovery().map((e) => e.state), ["rejected"]);
});

test("a setting declared by an earlier disabled or failed plugin stays its: the registry refuses a later claimant as config does", () => {
	const list: LogPlugin<Record<string, never>>[] = [
		{ name: "owner", configSchema: { "shared.k": flag("K") }, setup: () => ({}) },
		{ name: "taker", configSchema: { "shared.k": flag("K") }, setup: () => assert.fail("refused before setup") },
	];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: only("taker") }).registerAll(list).start(NONE);
	assert.deepEqual(reg.failed().map((s) => [s.name, s.error]), [["taker", "setting shared.k already declared by plugin owner"]]);
	unregisterPluginSchema();
	try {
		const report = registerPluginSchema(declaredConfigSchemas(list));
		assert.deepEqual(report.registered, ["shared.k"]);
		assert.deepEqual(report.rejected.map((r) => [r.plugin, r.path]), [["taker", "shared.k"]]);
	} finally {
		unregisterPluginSchema();
	}
});

test("config and discovery parity across active, failed, disabled, restart-required and removed", () => {
	const ran: string[] = [];
	const mk = (name: string, fail?: string): LogPlugin<Record<string, never>> => ({
		name,
		kind: "local",
		configSchema: { [`${name}.on`]: flag(name) },
		routes: [{ path: `/api/${name}` }],
		setup: () => {
			ran.push(name);
			if (fail) throw new Error(fail);
			return { handle: () => true };
		},
	});
	const list = [mk("live"), mk("broken", "setup threw"), mk("off"), mk("leaving"), mk("joining"), mk("claim")];
	list[5]!.routes = [{ path: "/api/health" }]; // invalid claim: refused before setup
	// Started with live, broken, leaving, claim (and the long gone "ghost"); now selected: live, broken, joining, claim, "newghost".
	let now = only("live", "broken", "leaving", "claim", "ghost");
	const reg = createPluginRegistry<Record<string, never>>({ enabled: only("live", "broken", "leaving", "claim", "ghost"), selected: () => now }).registerAll(list);
	assert.deepEqual(reg.discovery().filter((e) => e.state !== "removed").map((e) => [e.name, e.state]), [["live", "pending"], ["broken", "pending"], ["off", "disabled"], ["leaving", "pending"], ["joining", "disabled"], ["claim", "pending"]]);
	reg.start(NONE);
	assert.deepEqual(ran, ["live", "broken", "leaving"]);
	now = only("live", "broken", "joining", "claim", "newghost");

	const d = reg.discovery();
	const byName = Object.fromEntries(d.map((e) => [e.name, e]));
	assert.deepEqual(d.map((e) => [e.name, e.state, e.running, e.selected]), [
		["live", "active", true, true],
		["broken", "failed", false, true],
		["off", "disabled", false, false],
		["leaving", "restart-required", true, false],
		["joining", "restart-required", false, true],
		["claim", "failed", false, true],
		["ghost", "removed", false, false],
		["newghost", "removed", false, true],
	]);
	assert.equal(byName.broken!.error, "setup threw");
	assert.equal(byName.claim!.error, "route /api/health is reserved by the Kernel (/api/health*)");

	// Config: every admitted plugin's settings are registered, on or off, and discovery names the same owner for each.
	const declared = declaredConfigSchemas(list);
	for (const e of d) assert.deepEqual(e.settings, Object.keys(declared[e.name] ?? {}), e.name);
	// The running selection (enabled at start) is exactly what manifests, configSchemas and status describe.
	const atStart = d.filter((e) => e.state === "active" || e.state === "failed" || (e.state === "restart-required" && !e.selected)).map((e) => e.name);
	assert.deepEqual(reg.manifests().map((m) => m.name), atStart);
	assert.deepEqual(Object.keys(reg.configSchemas()), atStart);
	assert.deepEqual(reg.status().map((s) => s.name), atStart);
	// failed() is discovery's failures among those; names() and dispatch are exactly the running ones.
	assert.deepEqual(reg.failed().map((s) => [s.name, s.error]), d.filter((e) => !e.running && e.error).map((e) => [e.name, e.error]));
	const running = d.filter((e) => e.running).map((e) => e.name);
	assert.deepEqual(reg.names(), running);
	assert.deepEqual(running, ["live", "leaving"]);
});

test("restart-required dispatch: the running set is kept until restart, whatever the selection says now", async () => {
	let now = only("a");
	const mk = (name: string): LogPlugin<Record<string, never>> => ({ name, routes: [{ path: `/${name}` }], setup: () => ({ handle: () => true }) });
	const reg = createPluginRegistry<Record<string, never>>({ enabled: only("a"), selected: () => now }).registerAll([mk("a"), mk("b")]).start(NONE);
	now = only("b");
	assert.deepEqual(reg.discovery().map((e) => [e.name, e.state, e.running]), [["a", "restart-required", true], ["b", "restart-required", false]]);
	const call = (p: string) => reg.handle({ method: "GET" } as any, {} as any, at(p), noHelpers);
	assert.equal(await call("/a"), true, "a still answers until restart");
	assert.equal(await call("/b"), false, "b does not answer before restart");
	// Selection back to what started: no restart needed.
	now = only("a");
	assert.deepEqual(reg.discovery().map((e) => e.state), ["active", "disabled"]);
	// With no `selected`, an explicit `enabled` is also the live selection: nothing is ever restart-required.
	const fixed = createPluginRegistry<Record<string, never>>({ enabled: only("a") }).registerAll([mk("a"), mk("b")]).start(NONE);
	assert.deepEqual(fixed.discovery().map((e) => e.state), ["active", "disabled"]);
});

test("a same-name imposter never takes the Kernel's admitted instance's id, in the registry or in config, whatever the order", () => {
	const ran: string[] = [];
	const real: LogPlugin<Record<string, never>> = {
		name: "lib",
		configSchema: { "lib.real": flag("Real") },
		operations: [{ id: "lib.read", method: "GET", path: "/api/lib/read", aliases: [], query: [] }],
		setup: () => (ran.push("real"), { operations: { "lib.read": () => true } }),
	};
	const legacy: LogPlugin<Record<string, never>> = { name: "LIB", configSchema: { "lib.fake": flag("Fake") }, setup: () => void ran.push("legacy") };
	const withOps: LogPlugin<Record<string, never>> = { ...real, configSchema: { "lib.fake2": flag("Fake") }, setup: () => (ran.push("withOps"), {}) };
	const list = [legacy, withOps, real];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL, operationPlugins: [real] }).registerAll(list).start(NONE);
	assert.deepEqual(ran, ["real"]);
	assert.deepEqual(reg.names(), ["lib"]);
	assert.deepEqual(reg.failed().map((s) => [s.name, s.error]), [
		["LIB", "plugin id lib is reserved by the Kernel's admitted plugin lib"],
		["lib", "declared operations are not admitted by the Kernel"],
	]);
	assert.deepEqual(Object.keys(reg.configSchemas().lib!), ["lib.real"]);
	assert.deepEqual(Object.keys(declaredConfigSchemas(list, [real]).lib!), ["lib.real"], "config picks the same winner");
	assert.deepEqual(reg.discovery().map((e) => [e.name, e.state, e.settings]), [["lib", "active", ["lib.real"]], ["LIB", "rejected", []], ["lib", "rejected", []]]);
});

// ---- Astra W1 gates for #307: exact regression fixtures ----

test("W1 fixture: same name, config-first / discovery-second: one manifest, one schema, one status, all the first", () => {
	const ran: string[] = [];
	// The first carries the settings (what config registers); the second carries discovery metadata (ui, docThread).
	const configFirst: LogPlugin<Record<string, never>> = { name: "foo", configSchema: { "foo.level": flag("Level") }, setup: () => void ran.push("config-first") };
	const discoverySecond: LogPlugin<Record<string, never>> = { name: "foo", description: "discovery twin", ui: { label: "Foo!" }, docThread: 7, setup: () => void ran.push("discovery-second") };
	const list = [configFirst, discoverySecond];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL }).registerAll(list).start(NONE);
	assert.deepEqual(reg.manifests(), [{ name: "foo", required: false, settings: ["foo.level"] }], "exactly one manifest, the config-first plugin's");
	assert.deepEqual(Object.keys(reg.configSchemas()), ["foo"]);
	assert.deepEqual(Object.keys(declaredConfigSchemas(list)), ["foo"]);
	assert.equal(declaredConfigSchemas(list).foo!["foo.level"], configFirst.configSchema!["foo.level"]);
	assert.deepEqual(reg.status(), [{ name: "foo", ok: true, extensions: [] }], "no discovery twin in status: no description, no second entry");
	assert.deepEqual(ran, ["config-first"]);
	assert.deepEqual(reg.discovery().map((e) => [e.name, e.state, e.description]), [["foo", "active", undefined], ["foo", "rejected", "discovery twin"]]);
});

test("W1 fixture: case variant Foo vs foo: only one registers settings with config", (t) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	const upper: LogPlugin<Record<string, never>> = { name: "Foo", configSchema: { "foo.upper": flag("Upper") }, setup: () => ({}) };
	const lower: LogPlugin<Record<string, never>> = { name: "foo", configSchema: { "foo.lower": flag("Lower") }, setup: () => assert.fail("the case variant never runs") };
	const list = [upper, lower];
	const report = registerPluginSchema(declaredConfigSchemas(list));
	assert.deepEqual(report, { registered: ["foo.upper"], rejected: [] });
	assert.equal(pluginOfSetting("foo.upper"), "Foo");
	assert.equal(pluginOfSetting("foo.lower"), undefined, "the variant's setting is never registered");
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL }).registerAll(list).start(NONE);
	assert.deepEqual(reg.configSchemas(), { Foo: { "foo.upper": { group: "system", type: "switch", default: false, label: "Upper", help: "" } } });
	assert.deepEqual(reg.manifests().map((m) => m.name), ["Foo"]);
	assert.deepEqual(reg.failed().map((s) => s.name), ["foo"]);
});

test("W1 fixture: whitespace variant \" foo \" vs \"foo\": only one runs setup, in either order", () => {
	for (const [a, b] of [[" foo ", "foo"], ["foo", " foo "], ["foo", "\tfoo"]] as const) {
		const ran: string[] = [];
		const reg = createPluginRegistry<Record<string, never>>({ enabled: parsePluginFilter("foo") })
			.register({ name: a, setup: () => void ran.push(a) })
			.register({ name: b, setup: () => void ran.push(b) })
			.start(NONE);
		assert.deepEqual(ran, [a], JSON.stringify([a, b]));
		assert.deepEqual(reg.names(), [a]);
		assert.deepEqual(reg.manifests().map((m) => m.name), [a]);
	}
});

test("W1 fixture: a disabled plugin's stored overrides are kept readable, and no duplicate takes them over", (t) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	const home = mkdtempSync(join(tmpdir(), "log-plugin-disabled-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	writeFileSync(join(home, "log.sqlite"), "");
	const notes: LogPlugin<Record<string, never>> = {
		name: "notes",
		configSchema: { "notes.max": { group: "system", type: "number", default: 50, min: 1, max: 500, label: "Kept", help: "" } },
		setup: () => assert.fail("disabled: never set up"),
	};
	// First run: notes on, the user stores an override.
	registerPluginSchema(declaredConfigSchemas([notes]));
	change({ set: { "notes.max": 7 } }, "test", home, undefined, { mirror: false });
	unregisterPluginSchema();
	// Next run: notes switched off, and a case/space duplicate declaring the same setting (other bounds, other
	// default) is installed after it and selected.
	const twin: LogPlugin<Record<string, never>> = {
		name: " Notes ",
		configSchema: { "notes.max": { group: "system", type: "number", default: 1, min: 1, max: 3, label: "Twin", help: "" } },
		setup: () => assert.fail("rejected duplicate: never set up"),
	};
	const list = [notes, twin];
	const report = registerPluginSchema(declaredConfigSchemas(list));
	assert.deepEqual(report, { registered: ["notes.max"], rejected: [] }, "the disabled owner's declaration is still registered");
	assert.equal(pluginOfSetting("notes.max"), "notes");
	assert.equal(pluginConf("notes.max", home), 7, "the stored override survives being turned off");
	const off = createPluginRegistry<Record<string, never>>({ enabled: parsePluginFilter("none") }).registerAll(list).start(NONE);
	assert.deepEqual(off.discovery().map((e) => [e.name, e.state, e.settings]), [["notes", "disabled", ["notes.max"]], [" Notes ", "rejected", []]]);
	assert.deepEqual(off.configSchemas(), {});
	assert.deepEqual(off.failed().map((s) => s.name), [" Notes "]);
	// Switched off while running: restart-required, and the setting is still its own.
	const live = createPluginRegistry<Record<string, never>>({ enabled: parsePluginFilter("notes"), selected: () => parsePluginFilter("none") }).registerAll([{ ...notes, setup: () => ({}) }, twin]).start(NONE);
	assert.deepEqual(live.discovery().map((e) => [e.name, e.state, e.running, e.settings]), [["notes", "restart-required", true, ["notes.max"]], [" Notes ", "rejected", false, []]]);
	assert.deepEqual(declaredConfigSchemas(list), declaredConfigSchemas([notes]), "config is unchanged by the on/off state or the twin");
	assert.equal(pluginConf("notes.max", home), 7);
});

test("W1 fixture: /api/runs is Kernel-reserved for ownAuth, routes and every sub-route; the owner never runs for it", async () => {
	const ran: string[] = [];
	const hook = (name: string, ownAuth: string[]): LogPlugin<Record<string, never>> => ({ name, setup: () => (ran.push(name), { ownAuth, handle: () => true }) });
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.registerAll([
			hook("runs", ["/api/runs"]),
			hook("runs-start", ["/api/runs/start"]),
			hook("runs-log", ["/api/runs/abc/log"]),
			mkRoutes("runs-route", [{ method: "POST", prefix: "/api/runs/" }]),
			mkRoutes("runs-exact", [{ path: "/api/runs" }]),
			hook("fine", ["/api/runner-hook"]),
		])
		.start(NONE);
	assert.deepEqual(reg.failed().map((s) => [s.name, s.error]), [
		["runs", "ownAuth /api/runs is reserved by the Kernel (/api/runs*)"],
		["runs-start", "ownAuth /api/runs/start is reserved by the Kernel (/api/runs*)"],
		["runs-log", "ownAuth /api/runs/abc/log is reserved by the Kernel (/api/runs*)"],
		["runs-route", "route POST /api/runs/* is reserved by the Kernel (/api/runs*)"],
		["runs-exact", "route /api/runs is reserved by the Kernel (/api/runs*)"],
	]);
	assert.deepEqual(reg.names(), ["fine"]);
	for (const p of ["/api/runs", "/api/runs/start", "/api/runs/abc/log"]) {
		assert.equal(reg.ownsAuth(p), false, p);
		assert.equal(await reg.handleOwnAuth({ method: "POST" } as any, {} as any, at(p), noHelpers), false, p);
	}
	assert.equal(reg.ownsAuth("/api/runner-hook"), true);
});

test("kernel boundary audit: reservations are wildcard-only and cover every path the Kernel's route sources serve", () => {
	for (const r of KERNEL_RESERVED_ROUTES) {
		assert.equal(r.path, undefined, `wildcard-only: ${JSON.stringify(r)}`);
		assert.equal(typeof r.prefix, "string", JSON.stringify(r));
		assert.equal(r.method, undefined, `every method: ${JSON.stringify(r)}`);
	}
	const root = new URL("..", import.meta.url).pathname;
	const dirFiles = (dir: string) => readdirSync(join(root, dir)).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => `${dir}/${f}`);
	// The Kernel's route sources: log.ts and each module whose handler log.ts calls itself (not through plugins).
	const sources = [
		"log.ts", "server/config-api.ts", "server/secrets.ts", "server/push.ts", "server/mesh-http.ts", "server/origin.ts", "server/embed.ts", "server/health.ts",
		"harness/signals.ts", "harness/failover.ts", "workers/sheet.ts", "workers/jobs-store.ts", "workers/jobs-lifecycle.ts",
		"explorer/http.ts", "library/files.ts", ...dirFiles("files"),
	];
	const pluginOwned = [...USAGE_ROUTES, ...LIBRARY_ROUTES, ...CUSTODIAN_ROUTES, { path: "/api/library/provenance" }, { path: "/api/ref/provenance" }];
	const paths = new Set<string>();
	for (const f of sources) {
		const text = readFileSync(join(root, f), "utf8");
		for (const m of text.matchAll(/["'`](\/(?:api|media|assets)\/[A-Za-z0-9_\-./]*)/g)) paths.add(m[1]!);
		for (const m of text.matchAll(/\^\\\/api\\\/([A-Za-z0-9_-]+)/g)) paths.add(`/api/${m[1]}`);
	}
	assert.ok(paths.has("/api/runs") && paths.has("/api/health") && paths.size > 40, `the scan sees the Kernel's routes (${paths.size})`);
	const unreserved = [...paths].filter((p) => !pluginOwned.some((r) => routeMatches(r, "GET", p)) && !KERNEL_RESERVED_ROUTES.some((k) => routeMatches(k, "GET", p)));
	assert.deepEqual(unreserved, [], "every Kernel path is inside a reserved family");
});

test("routeMatches is asymmetric: a wildcard counts only on the declared side, never in the incoming method", async () => {
	const get: PluginRoute = { method: "GET", path: "/api/g" };
	for (const m of ["*", "ANY", "any", ""]) {
		assert.equal(routeMatches(get, m, "/api/g"), false, `incoming ${JSON.stringify(m)} vs GET-only`);
		assert.equal(routeMatches({ method: "GET", prefix: "/api/gp/" }, m, "/api/gp/x"), false, `incoming ${JSON.stringify(m)} vs GET-only prefix`);
	}
	assert.equal(routeMatches(get, "get", "/api/g"), true);
	assert.equal(routeMatches(get, "POST", "/api/g"), false);
	for (const decl of [undefined, "*", "ANY", "any"]) {
		const r: PluginRoute = { ...(decl !== undefined && { method: decl }), path: "/api/w" };
		for (const m of ["GET", "POST", "*", "ANY"]) assert.equal(routeMatches(r, m, "/api/w"), true, `declared ${decl} vs incoming ${m}`);
	}
	// Collisions stay symmetric: both sides are declarations.
	assert.equal(routesCollide({ method: "*", path: "/x" }, { method: "GET", path: "/x" }), true);
	assert.equal(routesCollide({ method: "GET", path: "/x" }, { method: "ANY", path: "/x" }), true);

	const seen: string[] = [];
	const reg = createPluginRegistry<Record<string, never>>({ enabled: ALL })
		.registerAll([
			mkRoutes("get-only", [{ method: "GET", path: "/api/g" }], { setup: () => ({ handle: (req: any) => (seen.push(`get-only ${req.method}`), true) }) }),
			mkRoutes("wild", [{ path: "/api/w" }], { setup: () => ({ handle: (req: any) => (seen.push(`wild ${req.method}`), true) }) }),
			mkRoutes("wild-star", [{ method: "*", path: "/api/s" }], { setup: () => ({ handle: (req: any) => (seen.push(`wild-star ${req.method}`), true) }) }),
		])
		.start(NONE);
	const call = (method: string, path: string) => reg.handle({ method } as any, {} as any, at(path), noHelpers);
	assert.equal(await call("*", "/api/g"), false);
	assert.equal(await call("ANY", "/api/g"), false);
	assert.equal(await call("GET", "/api/g"), true);
	assert.equal(await call("*", "/api/w"), true);
	assert.equal(await call("ANY", "/api/s"), true);
	assert.deepEqual(seen, ["get-only GET", "wild *", "wild-star ANY"]);
});
