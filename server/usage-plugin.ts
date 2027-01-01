// Usage as a standard plugin: the Usage and Cost views' HTTP routes, moved out of log.ts's inline chain unchanged.
// GET /api/usage, /api/usage/{overview,routing-shadow,congestion,quota}, /api/q/<name> (usage/view.ts through
// qcache.ts), /api/cost/* (costhistory.ts), POST /api/use (use-api.ts) and the OTLP receiver POST /v1/{logs,metrics,
// traces} (otel.ts). log.ts owns the data (harness, telemetry, the cost view its cost gate also reads) and hands this
// plugin typed callbacks, so the routes run here without booting the server. Every route runs after origin.ts
// frontDoor, as before: the plugin declares no ownAuth.
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { qCached } from "../usage/qcache.ts";
import { defineServerPlugin, type LogPlugin, type PluginHelpers, type PluginRoute } from "./plugins.ts";

type Json = PluginHelpers["json"];
type Route = (req: IncomingMessage, res: ServerResponse, url: URL) => boolean | Promise<boolean>;

export type UsagePluginDeps = {
	home: string;
	// The repo root: /api/q/<name> runs <dir>/usage/view.ts.
	dir: string;
	// GET /api/usage/overview?day=
	overview: (day: string | undefined) => unknown;
	// GET /api/usage/routing-shadow?thread=
	routingShadow: (threadId: number | undefined) => unknown;
	// GET /api/usage/congestion?owner=&fresh=1. A throw answers 503.
	congestion: (owner: string | null, fresh: boolean) => unknown;
	// GET /api/usage/quota?since=
	quota: (since: number | undefined) => unknown;
	// GET /api/usage: snapshots, lifetime per model and the telemetry rollup.
	report: () => unknown | Promise<unknown>;
	// /api/cost/*: costhistory.ts's handler (false falls through).
	cost: { handle: (req: IncomingMessage, res: ServerResponse, url: URL, ctx: { json: Json }) => boolean | Promise<boolean> };
	// POST /api/use and POST /v1/{logs,metrics,traces}: use-api.ts handleUse and otel.ts handleOtel.
	use: Route;
	otel: Route;
	// usage/qcache.ts qCached; swapped in tests.
	q?: typeof qCached;
};

const Q_PASS: [string, RegExp][] = [
	["thread", /^\d+$/],
	["from", /^(\d+|\d{4}-\d\d-\d\d)$/],
	["to", /^(\d+|\d{4}-\d\d-\d\d)$/],
	["todo", /^[\w.-]{1,80}$/],
	["job", /^(run-\d{8}-\d{6}-[0-9a-f]+|\d{8}-\d{6}-[.\d]+)$/],
];

export const USAGE_ROUTES: readonly PluginRoute[] = Object.freeze([
	{ path: "/api/usage" },
	{ path: "/api/usage/overview" },
	{ path: "/api/usage/routing-shadow" },
	{ path: "/api/usage/congestion" },
	{ path: "/api/usage/quota" },
	{ prefix: "/api/q/" },
	{ prefix: "/api/cost/" },
	{ path: "/api/use" },
	{ method: "POST", path: "/v1/logs" },
	{ method: "POST", path: "/v1/metrics" },
	{ method: "POST", path: "/v1/traces" },
]);

export const usagePlugin = (deps: UsagePluginDeps): LogPlugin => defineServerPlugin({
	name: "usage",
	kind: "standard",
	description: "Usage and cost: usage reports, quota, congestion, saved queries, cost explorer, view-use and OTLP intake",
	version: "1.0.0",
	routes: USAGE_ROUTES,
	setup() {
		const q = deps.q ?? qCached;
		return {
			async handle(req, res, url, { json }) {
				const p = url.pathname, s = url.searchParams;
				if (p === "/api/usage/overview") return json(req, res, deps.overview(s.get("day") ?? undefined)), true;
				if (p === "/api/usage/routing-shadow") {
					const raw = s.get("thread");
					return json(req, res, deps.routingShadow(raw && /^\d+$/.test(raw) ? Number(raw) : undefined)), true;
				}
				if (p === "/api/usage/congestion") {
					let value: unknown;
					try {
						value = deps.congestion(s.get("owner"), s.get("fresh") === "1");
					} catch {
						res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "congestion unavailable" }));
						return true;
					}
					return json(req, res, value), true;
				}
				if (p === "/api/usage/quota") return json(req, res, deps.quota(Number(s.get("since")) || undefined)), true;
				if (p.startsWith("/api/q/")) {
					const name = decodeURIComponent(p.slice("/api/q/".length)), day = s.get("day");
					if (!/^[\w-]+$/.test(name) || (day && !/^\d{4}-\d\d-\d\d$/.test(day))) return json(req, res, { error: "bad name or day" }), true;
					const pass = Q_PASS.flatMap(([k, re]) => (re.test(s.get(k) ?? "") ? [`--${k}`, s.get(k)] : []));
					const args = [join(deps.dir, "usage/view.ts"), name, "--api", ...(day ? ["--day", day] : []), ...pass, ...(s.get("rows") ? ["--rows"] : [])];
					return json(req, res, await q(args, { day, to: s.get("to"), home: deps.home })), true;
				}
				if (p === "/api/usage") return json(req, res, await deps.report()), true;
				if (p.startsWith("/api/cost/")) return deps.cost.handle(req, res, url, { json });
				return (await deps.use(req, res, url)) || (await deps.otel(req, res, url));
			},
		};
	},
});
