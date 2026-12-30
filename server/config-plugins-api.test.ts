// GET /api/config exposes the plugin registry's public parts (manifests, declared settings, live statuses), each fault
// isolated, and the activity snapshot lists the registered plugins rather than the bundled option names.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildActivitySnapshot } from "./activity.ts";
import { configRoutes } from "./config-api.ts";
import { change, PLUGIN_OPTIONS } from "./config.ts";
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
