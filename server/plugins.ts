// Plugin seam for log.ts: the Kernel. Standard and local plugins (e.g. plugins/personal.ts) register here through one
// contract (defineServerPlugin); core stays plugin-free and names none of them. A plugin may declare public manifest
// metadata (kind, description, version, configSchema, ui, docThread), exposed via `manifests()` / `configSchemas()`
// without handlers or secrets. See docs/plugins.md.
// Each plugin is fault-isolated on startup and request handling unless `required: true`; failed plugins are surfaced
// via `status()` / `failed()` (and `/api/health`) rather than taking down the server. Plugins may also contribute
// Pi Durable `Extension`s (tools, hooks, namespaces, prompt sections) via `extensions`.
// LOG_PLUGINS: "", "all" or "*" enable every registered plugin; "none", "0" or "off" none; "a,b" only those named.
// Unset, `system.plugins` decides: "*"/"all" or the untouched default enable every plugin; otherwise only those listed.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Extension } from "@earendil-works/pi-durable";
import { allPluginsListed, conf, type SettingDef } from "./config.ts";

export type PluginFilter = {
	all: boolean;
	names: Set<string>;
};

export type PluginHelpers = {
	json: (req: IncomingMessage, res: ServerResponse, value: unknown) => void;
	body: (req: IncomingMessage) => Promise<string>;
	send?: (req: IncomingMessage, res: ServerResponse, headers: Record<string, string>, data: Buffer, cache?: Record<string, Buffer>) => void;
};

export type PluginRouteHandler = (
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	helpers: PluginHelpers,
) => boolean | void | Promise<boolean | void>;

export type PluginSetupContext = {
	home: string;
	dir: string;
	port: number;
	harness: any;
	thirdInput: (text: string, from: string) => Record<string, unknown>;
	ctx: any;
	token: string;
	submitUser: (text: string, from?: string) => Promise<unknown>;
	note: (text: string) => Promise<unknown>;
	[key: string]: unknown;
};

export type PluginSetupResult = {
	handle?: PluginRouteHandler;
	spaPaths?: string[];
	ownAuth?: string[];
	extensions?: readonly Extension[];
	stop?: () => void | Promise<void>;
};

export type PluginKind = "standard" | "local";

// A route a plugin declares it answers: an exact `path` or a `prefix`, for one `method` or (unset) any. Metadata the
// registry checks at start: two enabled plugins claiming the same route is a collision, and the later one is refused.
export type PluginRoute = { method?: string; path?: string; prefix?: string };

export type PluginUi = { sidebarId?: string; label?: string; hash?: string };

export type LogPlugin<Ctx extends Record<string, unknown> = PluginSetupContext> = {
	name: string;
	required?: boolean;
	// "standard": ships with public Log; "local": an instance's own plugin, outside the public tree.
	kind?: PluginKind;
	description?: string;
	version?: string;
	// The plugin's own settings, keyed by path, in the same shape as config.ts SCHEMA. Declared, never secrets.
	configSchema?: Record<string, SettingDef>;
	ui?: PluginUi;
	// The thread (id or name) that documents and owns this plugin.
	docThread?: number | string;
	// The routes its handler answers. Optional: a plugin without it claims nothing and is never in a route collision.
	routes?: readonly PluginRoute[];
	setup: (ctx: Ctx) => PluginSetupResult | void;
};

// A plugin's public metadata: what `manifests()` returns and `/api/config` may show. No setup, handlers or secrets.
export type PluginManifest = {
	name: string;
	required: boolean;
	kind?: PluginKind;
	description?: string;
	version?: string;
	ui?: PluginUi;
	docThread?: number | string;
	settings: string[];
};

export type PluginStatus = {
	name: string;
	ok: boolean;
	error?: string;
	extensions: string[];
	kind?: PluginKind;
	description?: string;
};

type StartedPlugin = {
	name: string;
	handle?: PluginRouteHandler;
	spaPaths: string[];
	ownAuth: string[];
	routes: PluginRoute[];
	extensions: Extension[];
	stop?: () => void | Promise<void>;
};

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// One typed contract for standard and local plugins: returns the spec as given, so `kind`, `configSchema` and the
// setup context type-check where the plugin is written.
export const defineServerPlugin = <Ctx extends Record<string, unknown> = PluginSetupContext>(spec: LogPlugin<Ctx>): LogPlugin<Ctx> => spec;

// Each listed plugin's settings as declared (validators kept), by plugin name: what log.ts registers with config.ts
// (registerPluginSchema) so they are live, validated settings. Every installed plugin, on or off, so turning one off
// never makes its kept overrides unreadable.
export const declaredConfigSchemas = (list: readonly LogPlugin<any>[]): Record<string, Record<string, SettingDef>> => {
	const out: Record<string, Record<string, SettingDef>> = {};
	for (const p of list) if (p.configSchema && Object.keys(p.configSchema).length && !Object.hasOwn(out, p.name)) out[p.name] = { ...p.configSchema };
	return out;
};

const isAll = (v: string) => v === "" || v === "all" || v === "*";

export const parsePluginFilter = (env?: string, home?: string): PluginFilter => {
	const raw = env !== undefined ? env : process.env.LOG_PLUGINS;
	if (raw !== undefined) {
		const v = String(raw).trim().toLowerCase();
		if (isAll(v)) return { all: true, names: new Set() };
		if (v === "none" || v === "0" || v === "off") return { all: false, names: new Set() };
		const names = v.split(",").map((s) => s.trim()).filter(Boolean);
		if (names.includes("*") || names.includes("all")) return { all: true, names: new Set() };
		return { all: false, names: new Set(names) };
	}
	const value: unknown = conf("system.plugins", home);
	if (typeof value === "string") return parsePluginFilter(value, home);
	const list = Array.isArray(value) ? value.map((s) => String(s)) : [];
	if (allPluginsListed(list)) return { all: true, names: new Set() };
	return { all: false, names: new Set(list.map((s) => s.trim().toLowerCase()).filter(Boolean)) };
};

const freezeDeep = <T>(value: T): T => {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const v of Object.values(value)) freezeDeep(v);
	}
	return value;
};

// Plain JSON copy of a setting declaration: drops functions (validators); a RegExp `match` becomes its source.
const publicSetting = (def: SettingDef): SettingDef => {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(def)) {
		if (typeof v === "function") continue;
		out[k] = v instanceof RegExp ? v.source : v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v;
	}
	return out as unknown as SettingDef;
};

const manifestOf = (p: LogPlugin<any>): PluginManifest => {
	const m: PluginManifest = { name: p.name, required: !!p.required, settings: Object.keys(p.configSchema ?? {}) };
	if (p.kind !== undefined) m.kind = p.kind;
	if (p.description !== undefined) m.description = p.description;
	if (p.version !== undefined) m.version = p.version;
	if (p.ui) m.ui = { ...p.ui };
	if (p.docThread !== undefined) m.docThread = p.docThread;
	return freezeDeep(m);
};

const routeKey = (r: PluginRoute) => (r.path !== undefined ? `path ${r.path}` : r.prefix !== undefined ? `prefix ${r.prefix}` : undefined);
const routeLabel = (r: PluginRoute) => `${r.method ? r.method.toUpperCase() + " " : ""}${r.path ?? `${r.prefix}*`}`;
// Two claims collide on the same exact path (or the same prefix) when either takes any method or both name the same one.
const routesCollide = (a: PluginRoute, b: PluginRoute) =>
	routeKey(a) !== undefined && routeKey(a) === routeKey(b) && (!a.method || !b.method || a.method.toUpperCase() === b.method.toUpperCase());

const statusMeta = (p: LogPlugin<any>): Pick<PluginStatus, "kind" | "description"> => ({
	...(p.kind !== undefined && { kind: p.kind }),
	...(p.description !== undefined && { description: p.description }),
});

export const createPluginRegistry = <Ctx extends Record<string, unknown> = PluginSetupContext>({
	enabled = parsePluginFilter(),
}: { enabled?: PluginFilter } = {}) => {
	const plugins: LogPlugin<Ctx>[] = [];
	const started: StartedPlugin[] = [];
	const statuses: PluginStatus[] = [];
	const on = (name: string) => enabled.all || enabled.names.has(String(name).toLowerCase());

	const register = (plugin: LogPlugin<Ctx>) => {
		if (on(plugin.name)) plugins.push(plugin);
		return api;
	};
	const schemas = (): Record<string, Record<string, SettingDef>> => {
		const out: Record<string, Record<string, SettingDef>> = {};
		for (const p of plugins) {
			if (!p.configSchema || !Object.keys(p.configSchema).length) continue;
			out[p.name] = Object.fromEntries(Object.entries(p.configSchema).map(([path, def]) => [path, publicSetting(def)]));
		}
		return freezeDeep(out);
	};

	// One plugin's handler, fault-isolated: a throw answers 500 naming the plugin.
	const run = async (p: StartedPlugin, req: IncomingMessage, res: ServerResponse, url: URL, helpers: PluginHelpers): Promise<boolean> => {
		if (!p.handle) return false;
		try {
			return !!(await p.handle(req, res, url, helpers));
		} catch (e) {
			console.error(`plugin ${p.name}: request ${req.method ?? "GET"} ${url.pathname} failed: ${errorMessage(e)}`);
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: `plugin ${p.name} failed` }));
			return true;
		}
	};

	const api = {
		register,
		registerAll: (list: readonly LogPlugin<Ctx>[]) => {
			list.forEach(register);
			return api;
		},
		start(ctx: Ctx) {
			for (const plugin of plugins) {
				try {
					// Route claims are declared up front, so a collision is refused before setup runs.
					const routes = [...(plugin.routes ?? [])];
					for (const r of routes) {
						if (routeKey(r) === undefined) throw new Error(`route claim ${JSON.stringify(r)} names neither path nor prefix`);
						const other = started.find((p) => p.routes.some((o) => routesCollide(o, r)));
						if (other) throw new Error(`route ${routeLabel(r)} already claimed by plugin ${other.name}`);
					}
					const r = plugin.setup(ctx) ?? {};
					const ownAuth = [...(r.ownAuth ?? [])];
					// Each ownAuth path has one owner: the one plugin that runs for it before frontDoor.
					for (const path of ownAuth) {
						const other = started.find((p) => p.ownAuth.includes(path));
						if (other) {
							Promise.resolve()
								.then(() => r.stop?.())
								.catch((e) => console.log(`plugin ${plugin.name}: stop failed`, errorMessage(e)));
							throw new Error(`ownAuth ${path} already claimed by plugin ${other.name}`);
						}
					}
					const extensions = [...(r.extensions ?? [])];
					started.push({
						name: plugin.name,
						handle: r.handle,
						spaPaths: [...(r.spaPaths ?? [])],
						ownAuth,
						routes,
						extensions,
						stop: r.stop,
					});
					statuses.push({ name: plugin.name, ok: true, extensions: extensions.map((e) => e.name), ...statusMeta(plugin) });
				} catch (e) {
					const message = errorMessage(e);
					statuses.push({ name: plugin.name, ok: false, error: message, extensions: [], ...statusMeta(plugin) });
					console.error(`plugin ${plugin.name}: setup failed: ${message}`);
					if (plugin.required) throw e;
				}
			}
			return api;
		},
		// After frontDoor: every started plugin in order, until one answers.
		async handle(req: IncomingMessage, res: ServerResponse, url: URL, helpers: PluginHelpers): Promise<boolean> {
			for (const p of started) if (await run(p, req, res, url, helpers)) return true;
			return false;
		},
		// Before frontDoor: only the one plugin that declared `url.pathname` in its ownAuth, never any other.
		async handleOwnAuth(req: IncomingMessage, res: ServerResponse, url: URL, helpers: PluginHelpers): Promise<boolean> {
			const owner = started.find((p) => p.ownAuth.includes(url.pathname));
			return owner ? run(owner, req, res, url, helpers) : false;
		},
		ownsAuth: (pathname: string): boolean => started.some((p) => p.ownAuth.includes(pathname)),
		isSpaPath: (pathname: string): boolean => started.some((p) => p.spaPaths.includes(pathname)),
		names: (): string[] => started.map((p) => p.name),
		// Public metadata of every enabled plugin (started or not), in registration order. Frozen copies.
		manifests: (): readonly PluginManifest[] => Object.freeze(plugins.map(manifestOf)),
		// Each enabled plugin's declared settings, by plugin name then setting path. Frozen JSON copies.
		configSchemas: schemas,
		extensions: (): Extension[] => started.flatMap((p) => p.extensions),
		status: (): PluginStatus[] => statuses.map((s) => ({ ...s, extensions: [...s.extensions] })),
		failed: (): PluginStatus[] => statuses.filter((s) => !s.ok).map((s) => ({ ...s, extensions: [] })),
		async stop(): Promise<void> {
			for (const p of started) {
				try {
					await p.stop?.();
				} catch (e) {
					console.log(`plugin ${p.name}: stop failed`, errorMessage(e));
				}
			}
		},
	};
	return api;
};
