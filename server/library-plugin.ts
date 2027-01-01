// Library as a standard plugin: the Library's catalog and provenance routes, GET /api/mentions and
// /api/{library,ref}/provenance (library/provenance.ts makeRefTrace, built on first use). Core file transport is not
// here: /media/* (chat attachments), /api/file and /api/dir stay in the kernel (log.ts handleFiles), so turning this
// plugin off never breaks them. Every route runs after origin.ts frontDoor: the plugin declares no ownAuth.
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineServerPlugin, type LogPlugin, type PluginHelpers, type PluginRoute } from "./plugins.ts";

type Json = PluginHelpers["json"];
export type RefTrace = (req: IncomingMessage, res: ServerResponse, url: URL, ctx: { json: Json }) => boolean | Promise<boolean>;

export type LibraryPluginDeps = {
	// Makes the mentions/provenance handler; called once, on the first request for one of its routes.
	refTrace: () => RefTrace;
};

export const LIBRARY_ROUTES: readonly PluginRoute[] = Object.freeze([
	{ method: "GET", path: "/api/mentions" },
	{ method: "GET", path: "/api/ref/provenance" },
	{ method: "GET", path: "/api/library/provenance" },
]);
const PATHS = new Set(LIBRARY_ROUTES.map((r) => r.path));

export const libraryPlugin = (deps: LibraryPluginDeps): LogPlugin => defineServerPlugin({
	name: "library",
	kind: "standard",
	description: "Library: mentions and provenance of Library files",
	version: "1.0.0",
	routes: LIBRARY_ROUTES,
	setup() {
		let trace: RefTrace | undefined;
		return {
			handle(req, res, url, { json }) {
				if (!PATHS.has(url.pathname)) return false;
				return (trace ??= deps.refTrace())(req, res, url, { json });
			},
		};
	},
});
