import { test } from "node:test";
import assert from "node:assert/strict";
import { defineExtension } from "@earendil-works/pi-durable";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allPluginsListed, change, pluginConf, registerPluginSchema, SCHEMA, unregisterPluginSchema } from "./config.ts";
import type { SettingDef } from "./config.ts";
import { CUSTODIAN_ROUTES } from "./custodian-plugin.ts";
import { LIBRARY_ROUTES } from "./library-plugin.ts";
import { createPluginRegistry, declaredConfigSchemas, defineServerPlugin, KERNEL_RESERVED_ROUTES, parsePluginFilter, routeMatches, routesCollide, type LogPlugin, type PluginHelpers, type PluginRoute } from "./plugins.ts";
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
		["health", "route GET /api/health is reserved by the Kernel (/api/health)"],
		["media", "route /media/x/* is reserved by the Kernel (/media/*)"],
		["wide", "route /api/* is reserved by the Kernel (/api/health)"],
		["todos", "route /api/todos/mine is reserved by the Kernel (/api/todos/*)"],
		["config", "route POST /api/config/file is reserved by the Kernel (/api/config/*)"],
		["hook", "ownAuth /api/file is reserved by the Kernel (/api/file)"],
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
		["ONE", "plugin id ONE is already registered"],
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
