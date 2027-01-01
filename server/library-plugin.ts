// Library as a standard plugin: GET /api/mentions (a legacy route claim) and the library.provenance operation, GET
// /api/library/provenance with its alias /api/ref/provenance, declared once in library/operations.ts and dispatched by
// plugins.ts handleOperation (library/provenance.ts makeRefTrace, built on first use). Core file transport is not
// here: /media/* (chat attachments), /api/file and /api/dir stay in the kernel (log.ts handleFiles), so turning this
// plugin off never breaks them. Every route runs after origin.ts frontDoor: the plugin declares no ownAuth.
import { LIBRARY_OPERATIONS, LIBRARY_PROVENANCE } from "../library/operations.ts";
import type { RefHandler } from "../library/provenance.ts";
import { defineServerPlugin, type LogPlugin, type PluginRoute } from "./plugins.ts";

export type RefTrace = { mentions: RefHandler; provenance: RefHandler };

export type LibraryPluginDeps = {
	// Makes the mentions/provenance handlers; called once, on the first request for one of its routes.
	refTrace: () => RefTrace;
};

// Legacy claims only: the operation's paths are claimed by its declaration.
export const LIBRARY_ROUTES: readonly PluginRoute[] = Object.freeze([{ method: "GET", path: "/api/mentions" }]);
const PATHS = new Set(LIBRARY_ROUTES.map((r) => r.path));

export const libraryPlugin = (deps: LibraryPluginDeps): LogPlugin => defineServerPlugin({
	name: "library",
	kind: "standard",
	description: "Library: mentions and provenance of Library files",
	version: "1.0.0",
	routes: LIBRARY_ROUTES,
	operations: LIBRARY_OPERATIONS,
	setup() {
		let trace: RefTrace | undefined;
		const made = () => (trace ??= deps.refTrace());
		return {
			handle(req, res, url, { json }) {
				if (!PATHS.has(url.pathname)) return false;
				return made().mentions(req, res, url, { json });
			},
			operations: {
				[LIBRARY_PROVENANCE.id]: (req, res, url, { json }) => made().provenance(req, res, url, { json }),
			},
		};
	},
});
