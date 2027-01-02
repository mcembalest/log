// Plugin seam for log.ts: the Kernel. Standard and local plugins (e.g. plugins/personal.ts) register here through one
// contract (defineServerPlugin); core stays plugin-free and names none of them. A plugin may declare public manifest
// metadata (kind, description, version, configSchema, ui, docThread), exposed via `manifests()` / `configSchemas()`
// without handlers or secrets. One plugin per id (pluginId: trimmed, lower-cased), decided at registration before any
// setup; discovery() reports every id's state (active, failed, disabled, restart-required, removed, rejected). See docs/plugins.md.
// Each plugin is fault-isolated on startup and request handling unless `required: true`; failed plugins are surfaced
// via `status()` / `failed()` (and `/api/health`) rather than taking down the server. Plugins may also contribute
// Pi Durable `Extension`s (tools, hooks, namespaces, prompt sections) via `extensions`.
// LOG_PLUGINS: "", "all" or "*" enable every registered plugin; "none", "0" or "off" none; "a,b" only those named.
// Unset, `system.plugins` decides: "*"/"all" or the untouched default enable every plugin; otherwise only those listed.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Extension } from "@earendil-works/pi-durable";
import { allPluginsListed, conf, type SettingDef } from "./config.ts";
import { claimConflict, defineOperation, operationConflict, operationPaths, type OperationDecl } from "./operations.ts";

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
	// One handler per declared operation (LogPlugin.operations), by operation id: no more, no fewer.
	operations?: Readonly<Record<string, PluginRouteHandler>>;
	extensions?: readonly Extension[];
	stop?: () => void | Promise<void>;
};

export type PluginKind = "standard" | "local";

// A route a plugin declares it answers: an exact `path` or a `prefix`, for one `method` or (unset, "*" or "ANY") any.
// Checked at start: two enabled plugins whose claims overlap (some method and path both match) collide, and the later
// one is refused, as is a claim on a KERNEL_RESERVED_ROUTES route. handle() dispatches only matching requests to it.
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
	// The routes its handler answers, and the only requests it is given. Optional: a legacy plugin without it claims
	// nothing, is never in a route collision, and its handler is tried for any request (after frontDoor), as before.
	routes?: readonly PluginRoute[];
	// Declared operations (operations.ts): exact method and paths, dispatched by handleOperation before any legacy
	// route. Their paths are claims too: no other operation, route claim, claimed prefix or ownAuth may touch them.
	operations?: readonly OperationDecl[];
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
	// undefined: a legacy plugin that declared no routes, whose handle runs for any request, as before.
	routes?: PluginRoute[];
	operations: OperationDecl[];
	extensions: Extension[];
	settings: string[];
	tools: string[];
	stop?: () => void | Promise<void>;
};

// A plugin's lifecycle state as discovery() reports it, one per plugin id:
//   active: enabled at start and running. failed: enabled at start, refused or its setup threw (see error).
//   pending: enabled, start() not yet run. disabled: not selected (LOG_PLUGINS / system.plugins), then or now.
//   restart-required: the current selection differs from the one this run started with; the running set stays
//     until restart (`running` says whether it runs now, `selected` whether it will after a restart).
//   removed: named by the selection but no plugin with that id is registered any more.
//   rejected: a registration that can't hold its id (see idRejection: empty, a later duplicate, unadmitted operations,
//     or an id reserved by the Kernel's admitted instance): never set up, never in manifests/configSchemas/
//     declaredConfigSchemas, surfaced only here and in failed().
export type PluginState = "active" | "failed" | "pending" | "disabled" | "restart-required" | "removed" | "rejected";

export type PluginDiscovery = {
	id: string;
	name: string;
	state: PluginState;
	running: boolean;
	selected: boolean;
	// The setting paths this id owns in config (what declaredConfigSchemas registers for it): none for rejected/removed.
	settings: string[];
	error?: string;
	duplicateOf?: string;
	required?: boolean;
	kind?: PluginKind;
	description?: string;
};

type BoundOperation = { op: OperationDecl; plugin: string; handle: PluginRouteHandler };

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// A plugin's canonical id, the one rule used everywhere a plugin is named: selection (LOG_PLUGINS, system.plugins),
// uniqueness, settings ownership and discovery. Trimmed and lower-cased, so "Foo", "foo" and " foo " are one plugin.
export const pluginId = (name: unknown): string => String(name ?? "").trim().toLowerCase();

// Why a registration can't hold its id, or undefined when it can (the one rule the registry and declaredConfigSchemas
// share, so they always pick the same winner): an empty id; operations the Kernel did not admit (`operationPlugins`
// is the Kernel's exact instances) - such a plugin holds no id, so a same-name imposter never displaces the real one;
// an id a Kernel-admitted instance holds, whatever the order; or an id an earlier registration (`holder`) holds.
const idRejection = (plugin: LogPlugin<any>, holder: LogPlugin<any> | undefined, operationPlugins: readonly LogPlugin<any>[]): { error: string; duplicateOf?: string } | undefined => {
	const id = pluginId(plugin?.name);
	if (!id) return { error: `plugin id ${JSON.stringify(String(plugin?.name ?? ""))} is empty` };
	if (plugin.operations?.length && !operationPlugins.includes(plugin)) return { error: "declared operations are not admitted by the Kernel" };
	const kernel = operationPlugins.find((k) => k !== plugin && pluginId(k.name) === id);
	if (kernel) return { error: `plugin id ${id} is reserved by the Kernel's admitted plugin ${kernel.name}`, duplicateOf: kernel.name };
	if (holder) return { error: `plugin id ${id} (${JSON.stringify(plugin.name)}) is already registered by plugin ${holder.name}`, duplicateOf: holder.name };
	return undefined;
};

// One typed contract for standard and local plugins: returns the spec as given, so `kind`, `configSchema` and the
// setup context type-check where the plugin is written.
export const defineServerPlugin = <Ctx extends Record<string, unknown> = PluginSetupContext>(spec: LogPlugin<Ctx>): LogPlugin<Ctx> => spec;

// Each listed plugin's settings as declared (validators kept), by plugin name: what log.ts registers with config.ts
// (registerPluginSchema) so they are live, validated settings. Every installed plugin, on or off, so turning one off
// never makes its kept overrides unreadable.
// Each id's winner is exactly the one createPluginRegistry admits (give it the same `operationPlugins`): a rejected
// registration contributes nothing here even when the winner declares no settings, so config and the registry
// never pick different winners.
export const declaredConfigSchemas = (list: readonly LogPlugin<any>[], operationPlugins: readonly LogPlugin<any>[] = []): Record<string, Record<string, SettingDef>> => {
	const out: Record<string, Record<string, SettingDef>> = {};
	const held = new Map<string, LogPlugin<any>>();
	for (const p of list) {
		if (idRejection(p, held.get(pluginId(p.name)), operationPlugins)) continue;
		held.set(pluginId(p.name), p);
		if (p.configSchema && Object.keys(p.configSchema).length) out[p.name] = { ...p.configSchema };
	}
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
const routeLabel = (r: PluginRoute) => `${r.method && !anyMethod(r.method) ? r.method.toUpperCase() + " " : ""}${r.path ?? `${r.prefix}*`}`;
// Unset, "*" or "ANY": every method.
const anyMethod = (m?: string) => m === undefined || m === "*" || m.toUpperCase() === "ANY";
const methodsOverlap = (a?: string, b?: string) => anyMethod(a) || anyMethod(b) || a!.toUpperCase() === b!.toUpperCase();
// Two paths overlap when some request path matches both: equal exact paths, nested prefixes (one starts with the
// other), or an exact path under a prefix.
const pathsOverlap = (a: PluginRoute, b: PluginRoute): boolean => {
	if (a.path !== undefined && b.path !== undefined) return a.path === b.path;
	if (a.prefix !== undefined && b.prefix !== undefined) return a.prefix.startsWith(b.prefix) || b.prefix.startsWith(a.prefix);
	if (a.path !== undefined && b.prefix !== undefined) return a.path.startsWith(b.prefix);
	if (a.prefix !== undefined && b.path !== undefined) return b.path.startsWith(a.prefix);
	return false;
};
// Two claims collide when some (method, path) request matches both.
export const routesCollide = (a: PluginRoute, b: PluginRoute): boolean => routeKey(a) !== undefined && routeKey(b) !== undefined && methodsOverlap(a.method, b.method) && pathsOverlap(a, b);
// Whether a claim answers this request. Asymmetric: a wildcard (unset, "*", "ANY") is honoured only on the declared
// side; an incoming method is a literal, so a request "method" of "*" or "ANY" never matches a GET-only claim.
export const routeMatches = (r: PluginRoute, method: string, pathname: string): boolean =>
	(anyMethod(r.method) || (typeof method === "string" && r.method!.toUpperCase() === method.toUpperCase())) && (r.path !== undefined ? r.path === pathname : r.prefix !== undefined && pathname.startsWith(r.prefix));

// The Kernel's own route families: every path log.ts serves itself, directly or through a Kernel module (transport,
// auth, health, config and the contact card, sessions and queue, tools, todos, jobs and the sheet, secrets, push,
// mesh, signals, providers, explorer, artifacts and rooms, files, media, static assets). No plugin may claim one as a
// route, an ownAuth path (which runs before frontDoor, so it would skip auth) or an operation path, for any method.
// Wildcard-only: each family is one prefix, so it reserves the bare path and everything under it ("/api/runs"
// covers /api/runs, /api/runs/start and /api/runs/<id>/log), and a new sub-route of a Kernel family is reserved
// without an edit here. Audited against the Kernel's route sources by plugins.test.ts ("kernel boundary audit"),
// which fails on any Kernel path left out. Plugin-owned routes are deliberately absent: usage's /api/usage*,
// /api/q/, /api/cost/, /api/use, /v1/*; library's /api/mentions and provenance; /api/custodian; scoped MCP's /mcp.
export const KERNEL_RESERVED_ROUTES: readonly PluginRoute[] = Object.freeze([
	"/api/health", "/api/config", "/api/auth", "/api/activity", "/api/sidebar", "/api/visual", "/api/watchers", "/api/origins",
	"/api/events", "/api/raw", "/api/context", "/api/messages", "/api/send", "/api/steer", "/api/retry", "/api/stop",
	"/api/restart", "/api/dispatch", "/api/compact", "/api/trace", "/api/needs", "/api/queue", "/api/mail",
	"/api/mcp", "/api/agy",
	"/api/tool", // and /api/tool-image/
	"/api/todos", "/api/jobs", "/api/why", "/api/runs", "/api/sheet", "/api/cel", "/api/blackboard",
	"/api/secrets", "/api/push", "/api/mesh", "/api/signal", "/api/providers",
	"/api/explorer", "/api/services", "/api/ui", "/api/artifacts", "/api/rooms", "/api/clothes",
	"/api/file", // and /api/files
	"/api/dir", "/api/upload", "/media/", "/assets/",
].map((prefix) => Object.freeze({ prefix })));
const reservedBy = (r: PluginRoute) => KERNEL_RESERVED_ROUTES.find((k) => routesCollide(k, r));
const reservedPath = (path: string) => reservedBy({ path });

const statusMeta = (p: LogPlugin<any>): Pick<PluginStatus, "kind" | "description"> => ({
	...(p.kind !== undefined && { kind: p.kind }),
	...(p.description !== undefined && { description: p.description }),
});

// `enabled`: the selection this run starts with (fixed for its life). `selected`: the selection now, read by
// discovery() to tell restart-required plugins apart; by default the live LOG_PLUGINS / system.plugins when
// `enabled` is defaulted too, otherwise `enabled` itself.
export const createPluginRegistry = <Ctx extends Record<string, unknown> = PluginSetupContext>({
	enabled: enabledArg,
	selected: selectedArg,
	operationPlugins = [],
}: { enabled?: PluginFilter; selected?: () => PluginFilter; operationPlugins?: readonly LogPlugin<Ctx>[] } = {}) => {
	const enabled = enabledArg ?? parsePluginFilter();
	const selected = selectedArg ?? (enabledArg === undefined ? () => parsePluginFilter() : () => enabled);
	// Early dispatch precedes the Kernel's existing routes. Admission is by the exact plugin instance
	// selected by the Kernel, not by a name/kind another plugin could reuse. Snapshot validated data
	// before any plugin setup, including its arrays; setup cannot change previously checked paths.
	const admitted = new Map<LogPlugin<Ctx>, { ops: OperationDecl[] } | { error: string }>();
	for (const plugin of operationPlugins) {
		try { admitted.set(plugin, { ops: (plugin.operations ?? []).map(defineOperation) }); }
		catch (e) { admitted.set(plugin, { error: errorMessage(e) }); }
	}
	// Every registration in order, each with its canonical id. Only the first of an id is admitted; a later one is
	// rejected here, at registration, so before any setup() runs and never as a second candidate for the same id.
	type Registration = { plugin: LogPlugin<Ctx>; id: string; on: boolean; rejected?: { error: string; duplicateOf?: string } };
	const registrations: Registration[] = [];
	const admittedIds = new Map<string, Registration>();
	// The enabled, admitted plugins: the running selection, in registration order.
	const plugins: LogPlugin<Ctx>[] = [];
	const started: StartedPlugin[] = [];
	const statuses: PluginStatus[] = [];
	const statusById = new Map<string, PluginStatus>();
	const startedIds = new Set<string>();
	// Every started operation's paths (canonical and aliases), each to its one bound handler.
	const operations = new Map<string, BoundOperation>();
	const selects = (f: PluginFilter, id: string) => f.all || f.names.has(id);

	const register = (plugin: LogPlugin<Ctx>) => {
		const id = pluginId(plugin?.name);
		const on = !!id && selects(enabled, id);
		const rejected = idRejection(plugin, admittedIds.get(id)?.plugin, operationPlugins);
		if (rejected) {
			registrations.push({ plugin, id, on, rejected });
			console.error(`plugin ${String(plugin?.name ?? "")}: rejected: ${rejected.error}`);
		} else {
			const reg: Registration = { plugin, id, on };
			registrations.push(reg);
			admittedIds.set(id, reg);
			if (on) plugins.push(plugin);
		}
		return api;
	};
	const rejections = (): PluginStatus[] =>
		registrations.filter((r) => r.rejected).map((r) => ({ name: String(r.plugin?.name ?? ""), ok: false, error: r.rejected!.error, extensions: [], ...statusMeta(r.plugin) }));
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
			// Fail fast, before any setup: a required plugin that lost its id to another can't be the one that runs.
			const lost = registrations.find((r) => r.rejected && r.plugin?.required);
			if (lost) throw new Error(`plugin ${lost.plugin.name}: ${lost.rejected!.error}`);
			for (const plugin of plugins) {
				const id = pluginId(plugin.name);
				try {
					// Operations are admitted by the Kernel's exact plugin instance (checked below, before setup).
					// (A plugin declaring operations without admission was already rejected at registration.)
					const admission = admitted.get(plugin);
					if (admission && "error" in admission) throw new Error(`operation refused: ${admission.error}`);
					// One plugin per id is guaranteed by register(). Each declared setting has one owner: the first
					// admitted plugin (on or off, started or not) declaring it, as config's registerPluginSchema decides
					// from declaredConfigSchemas, so the registry never runs a plugin whose setting config gave another.
					const settings = Object.keys(plugin.configSchema ?? {});
					const earlier = registrations.slice(0, registrations.indexOf(admittedIds.get(id)!)).filter((r) => !r.rejected);
					for (const key of settings) {
						const other = earlier.find((r) => Object.hasOwn(r.plugin.configSchema ?? {}, key));
						if (other) throw new Error(`setting ${key} already declared by plugin ${other.plugin.name}`);
					}
					// Route claims are declared up front, so a collision is refused before setup runs: any (method, path)
					// both would answer, whether exact paths, nested prefixes or an exact path under a prefix.
					const routes = plugin.routes === undefined ? undefined : plugin.routes.map((r) => Object.freeze({ ...r }));
					for (const [i, r] of (routes ?? []).entries()) {
						if (routeKey(r) === undefined) throw new Error(`route claim ${JSON.stringify(r)} names neither path nor prefix`);
						const kernel = reservedBy(r);
						if (kernel) throw new Error(`route ${routeLabel(r)} is reserved by the Kernel (${routeLabel(kernel)})`);
						const own = routes!.slice(0, i).find((o) => routesCollide(o, r));
						if (own) throw new Error(`route ${routeLabel(r)} overlaps its own route ${routeLabel(own)}`);
						for (const p of started) {
							const o = p.routes?.find((o) => routesCollide(o, r));
							if (o) throw new Error(`route ${routeLabel(r)} already claimed by plugin ${p.name}${routeLabel(o) === routeLabel(r) ? "" : ` (${routeLabel(o)})`}`);
						}
						for (const p of started) for (const op of p.operations) {
							const why = claimConflict(op, r);
							if (why) throw new Error(`${why} (plugin ${p.name})`);
						}
					}
					// Operations, also before setup: well formed, and no path shared with another operation (here or
					// started), a route claim (here or started), a claimed prefix, or a started plugin's ownAuth.
					const ops = admission?.ops ?? [];
					for (const [i, op] of ops.entries()) {
						for (const prior of ops.slice(0, i)) {
							const why = operationConflict(op, prior);
							if (why) throw new Error(why);
						}
						for (const p of started) for (const o of p.operations) {
							const why = operationConflict(op, o);
							if (why) throw new Error(`${why} (plugin ${p.name})`);
						}
						for (const p of [...started, { name: plugin.name, routes }]) for (const r of p.routes ?? []) {
							const why = claimConflict(op, r);
							if (why) throw new Error(`${why} (plugin ${p.name})`);
						}
						for (const path of operationPaths(op)) {
							const kernel = reservedPath(path);
							if (kernel) throw new Error(`operation ${op.id}'s path ${path} is reserved by the Kernel (${routeLabel(kernel)})`);
							const other = started.find((p) => p.ownAuth.includes(path));
							if (other) throw new Error(`operation ${op.id}'s path ${path} is ownAuth of plugin ${other.name}`);
						}
					}
					const r = plugin.setup(ctx) ?? {};
					const refuse = (message: string): never => {
						Promise.resolve()
							.then(() => r.stop?.())
							.catch((e) => console.log(`plugin ${plugin.name}: stop failed`, errorMessage(e)));
						throw new Error(message);
					};
					const ownAuth = [...(r.ownAuth ?? [])];
					// Each ownAuth path has one owner: the one plugin that runs for it before frontDoor.
					for (const path of ownAuth) {
						const kernel = reservedPath(path);
						if (kernel) refuse(`ownAuth ${path} is reserved by the Kernel (${routeLabel(kernel)})`);
						const other = started.find((p) => p.ownAuth.includes(path));
						if (other) refuse(`ownAuth ${path} already claimed by plugin ${other.name}`);
						// ...and is never an operation's path, which is only ever served after frontDoor.
						const op = [...started.flatMap((p) => p.operations), ...ops].find((o) => operationPaths(o).includes(path));
						if (op) refuse(`ownAuth ${path} is a path of operation ${op.id}`);
					}
					// Each declared operation is bound to exactly one handler, and nothing undeclared is bound.
					const bound = r.operations ?? {};
					for (const id of Object.keys(bound)) if (!ops.some((o) => o.id === id)) refuse(`handler for undeclared operation ${id}`);
					for (const op of ops) if (!Object.hasOwn(bound, op.id) || typeof bound[op.id] !== "function") refuse(`no handler for operation ${op.id}`);
					const extensions = [...(r.extensions ?? [])];
					// A tool name belongs to one plugin's extensions.
					const tools = extensions.flatMap((e) => (Array.isArray(e.tools) ? e.tools.map((t: { name?: unknown }) => t?.name).filter((n): n is string => typeof n === "string") : []));
					for (const tool of tools) {
						const other = started.find((p) => p.tools.includes(tool));
						if (other) refuse(`tool ${tool} already provided by plugin ${other.name}`);
					}
					started.push({
						name: plugin.name,
						handle: r.handle,
						spaPaths: [...(r.spaPaths ?? [])],
						ownAuth,
						routes,
						operations: ops,
						extensions,
						settings,
						tools,
						stop: r.stop,
					});
					for (const op of ops) for (const path of operationPaths(op)) operations.set(path, { op, plugin: plugin.name, handle: bound[op.id]! });
					startedIds.add(id);
					const s: PluginStatus = { name: plugin.name, ok: true, extensions: extensions.map((e) => e.name), ...statusMeta(plugin) };
					statuses.push(s);
					statusById.set(id, s);
				} catch (e) {
					const message = errorMessage(e);
					const s: PluginStatus = { name: plugin.name, ok: false, error: message, extensions: [], ...statusMeta(plugin) };
					statuses.push(s);
					statusById.set(id, s);
					console.error(`plugin ${plugin.name}: setup failed: ${message}`);
					if (plugin.required) throw e;
				}
			}
			return api;
		},
		// After frontDoor and before any legacy route: the declared operation owning `url.pathname`, if any. It answers
		// every request for its paths: the declared method runs the bound handler; any other method is 405. So nothing
		// after it (a legacy route, a plugin's catchall `handle`, the static files) ever sees an operation path.
		async handleOperation(req: IncomingMessage, res: ServerResponse, url: URL, helpers: PluginHelpers): Promise<boolean> {
			const bound = operations.get(url.pathname);
			if (!bound) return false;
			const method = (req.method ?? "GET").toUpperCase();
			if (method !== bound.op.method) {
				req.resume();
				res.writeHead(405, { allow: bound.op.method, "content-type": "application/json", "cache-control": "no-store" });
				res.end(JSON.stringify({ error: "method not allowed" }));
				return true;
			}
			try {
				if (await bound.handle(req, res, url, helpers)) return true;
				console.error(`plugin ${bound.plugin}: operation ${bound.op.id} did not answer ${url.pathname}`);
				if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: `operation ${bound.op.id} did not answer` }));
				else if (!res.writableEnded) res.destroy();
			} catch (e) {
				console.error(`plugin ${bound.plugin}: operation ${bound.op.id} ${url.pathname} failed: ${errorMessage(e)}`);
				if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: `plugin ${bound.plugin} failed` }));
				else if (!res.writableEnded) res.destroy();
			}
			return true;
		},
		// After frontDoor: started plugins in order, until one answers. A plugin that declared routes runs only for a
		// request one of them matches (method and path), never for anything else; a legacy plugin without routes runs
		// for any request, as before. Never for an operation's path (that is handleOperation's alone), so a plugin
		// answering everything can't take one even if handleOperation isn't run.
		async handle(req: IncomingMessage, res: ServerResponse, url: URL, helpers: PluginHelpers): Promise<boolean> {
			if (operations.has(url.pathname)) return false;
			const method = (req.method ?? "GET").toUpperCase();
			for (const p of started) {
				if (p.routes && !p.routes.some((r) => routeMatches(r, method, url.pathname))) continue;
				if (await run(p, req, res, url, helpers)) return true;
			}
			return false;
		},
		// Before frontDoor: only the one plugin that declared `url.pathname` in its ownAuth, never any other.
		async handleOwnAuth(req: IncomingMessage, res: ServerResponse, url: URL, helpers: PluginHelpers): Promise<boolean> {
			const owner = started.find((p) => p.ownAuth.includes(url.pathname));
			return owner ? run(owner, req, res, url, helpers) : false;
		},
		ownsAuth: (pathname: string): boolean => started.some((p) => p.ownAuth.includes(pathname)),
		// The started operations' declarations, in start order (frozen, as declared).
		operations: (): readonly OperationDecl[] => Object.freeze(started.flatMap((p) => p.operations)),
		isSpaPath: (pathname: string): boolean => started.some((p) => p.spaPaths.includes(pathname)),
		names: (): string[] => started.map((p) => p.name),
		// Public metadata of every enabled plugin (started or not), in registration order. Frozen copies.
		manifests: (): readonly PluginManifest[] => Object.freeze(plugins.map(manifestOf)),
		// Each enabled plugin's declared settings, by plugin name then setting path. Frozen JSON copies.
		configSchemas: schemas,
		extensions: (): Extension[] => started.flatMap((p) => p.extensions),
		status: (): PluginStatus[] => statuses.map((s) => ({ ...s, extensions: [...s.extensions] })),
		// Plugins that are not running though selected: rejected registrations (duplicate or empty id) first, then
		// those refused or failing at start. Exactly discovery()'s rejected entries plus its enabled-at-start failures.
		failed: (): PluginStatus[] => [...rejections(), ...statuses.filter((s) => !s.ok).map((s) => ({ ...s, extensions: [] }))],
		// Every plugin id this registry knows, once each, with its state (see PluginState): admitted registrations in
		// order, then rejected ones, then ids the selection names that no plugin registers. manifests(), configSchemas()
		// and status() cover exactly the entries that were enabled at start (active, failed, pending, and
		// restart-required with running or an error); names() exactly the running ones.
		discovery: (): PluginDiscovery[] => {
			const now = selected();
			const out: PluginDiscovery[] = [];
			const meta = (p: LogPlugin<any>) => ({ ...(p.required && { required: true }), ...statusMeta(p) });
			for (const r of registrations) {
				if (r.rejected) continue;
				const sel = selects(now, r.id);
				const status = statusById.get(r.id);
				const state: PluginState = r.on !== sel ? "restart-required" : !r.on ? "disabled" : !status ? "pending" : status.ok ? "active" : "failed";
				out.push({
					id: r.id, name: r.plugin.name, state, running: startedIds.has(r.id), selected: sel,
					settings: Object.keys(r.plugin.configSchema ?? {}),
					...(status?.error !== undefined && { error: status.error }),
					...meta(r.plugin),
				});
			}
			for (const r of registrations) {
				if (!r.rejected) continue;
				out.push({
					id: r.id, name: String(r.plugin.name ?? ""), state: "rejected", running: false, selected: !!r.id && selects(now, r.id), settings: [],
					error: r.rejected.error, ...(r.rejected.duplicateOf !== undefined && { duplicateOf: r.rejected.duplicateOf }), ...meta(r.plugin),
				});
			}
			const gone = new Set<string>();
			for (const f of [enabled, now]) for (const id of f.names) if (!admittedIds.has(id)) gone.add(id);
			for (const id of gone) out.push({ id, name: id, state: "removed", running: false, selected: selects(now, id), settings: [] });
			return out;
		},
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
