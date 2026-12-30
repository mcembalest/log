import { test } from "node:test";
import assert from "node:assert/strict";
import { defineExtension } from "@earendil-works/pi-durable";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allPluginsListed, change, SCHEMA } from "./config.ts";
import { createPluginRegistry, defineServerPlugin, parsePluginFilter, type LogPlugin, type PluginHelpers } from "./plugins.ts";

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
