// Plugin seam for log.ts: personal organs (plugins/personal.ts) register here; core stays plugin-free.
// Each plugin is fault-isolated on startup and request handling unless `required: true`; failed plugins are surfaced
// via `status()` / `failed()` (and `/api/health`) rather than taking down the server. Plugins may also contribute
// Pi Durable `Extension`s (tools, hooks, namespaces, prompt sections) via `extensions`.
// LOG_PLUGINS: unset, "", "all" or "*" enable every registered plugin; "none", "0" or "off" none; "a,b" only those named.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Extension } from "@earendil-works/pi-durable";
import { conf, PLUGIN_OPTIONS } from "./config.ts";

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

export type LogPlugin<Ctx extends Record<string, unknown> = PluginSetupContext> = {
	name: string;
	required?: boolean;
	setup: (ctx: Ctx) => PluginSetupResult | void;
};

export type PluginStatus = {
	name: string;
	ok: boolean;
	error?: string;
	extensions: string[];
};

type StartedPlugin = {
	name: string;
	handle?: PluginRouteHandler;
	spaPaths: string[];
	ownAuth: string[];
	extensions: Extension[];
	stop?: () => void | Promise<void>;
};

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const parsePluginFilter = (env?: string, home?: string): PluginFilter => {
	const raw = env !== undefined ? env : process.env.LOG_PLUGINS;
	if (raw !== undefined) {
		const v = String(raw).trim().toLowerCase();
		if (v === "" || v === "all" || v === "*") return { all: true, names: new Set() };
		if (v === "none" || v === "0" || v === "off") return { all: false, names: new Set() };
		return { all: false, names: new Set(v.split(",").map((s) => s.trim()).filter(Boolean)) };
	}
	const list = conf("system.plugins", home);
	if (list.length === Object.keys(PLUGIN_OPTIONS).length) return { all: true, names: new Set() };
	return { all: false, names: new Set(list.map((s) => s.toLowerCase())) };
};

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

	const api = {
		register,
		registerAll: (list: readonly LogPlugin<Ctx>[]) => {
			list.forEach(register);
			return api;
		},
		start(ctx: Ctx) {
			for (const plugin of plugins) {
				try {
					const r = plugin.setup(ctx) ?? {};
					const extensions = [...(r.extensions ?? [])];
					started.push({
						name: plugin.name,
						handle: r.handle,
						spaPaths: [...(r.spaPaths ?? [])],
						ownAuth: [...(r.ownAuth ?? [])],
						extensions,
						stop: r.stop,
					});
					statuses.push({ name: plugin.name, ok: true, extensions: extensions.map((e) => e.name) });
				} catch (e) {
					const message = errorMessage(e);
					statuses.push({ name: plugin.name, ok: false, error: message, extensions: [] });
					console.error(`plugin ${plugin.name}: setup failed: ${message}`);
					if (plugin.required) throw e;
				}
			}
			return api;
		},
		async handle(req: IncomingMessage, res: ServerResponse, url: URL, helpers: PluginHelpers): Promise<boolean> {
			for (const p of started) {
				if (!p.handle) continue;
				try {
					if (await p.handle(req, res, url, helpers)) return true;
				} catch (e) {
					console.error(`plugin ${p.name}: request ${req.method ?? "GET"} ${url.pathname} failed: ${errorMessage(e)}`);
					if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: `plugin ${p.name} failed` }));
					return true;
				}
			}
			return false;
		},
		ownsAuth: (pathname: string): boolean => started.some((p) => p.ownAuth.includes(pathname)),
		isSpaPath: (pathname: string): boolean => started.some((p) => p.spaPaths.includes(pathname)),
		names: (): string[] => started.map((p) => p.name),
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
