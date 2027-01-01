// Library as a standard plugin: the file viewer and provenance routes, moved out of log.ts's inline chain unchanged.
// GET /api/file, /api/dir and /media/* (library/files.ts handleFiles, which refuses secrets and ../ itself and turns a
// page-rendering request on the main origin into the embed origin), then GET /api/mentions and
// /api/{library,ref}/provenance (library/provenance.ts makeRefTrace, built on first use). Every route runs after
// origin.ts frontDoor, as before: the plugin declares no ownAuth.
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleFiles } from "../library/files.ts";
import { defineServerPlugin, type LogPlugin, type PluginHelpers } from "./plugins.ts";

type Json = PluginHelpers["json"];
export type RefTrace = (req: IncomingMessage, res: ServerResponse, url: URL, ctx: { json: Json }) => boolean | Promise<boolean>;
type Files = (req: IncomingMessage, res: ServerResponse, url: URL, opts: { media: string; send: unknown; pageOnEmbed?: (req: any, res: any) => boolean }) => boolean | Promise<boolean>;

export type LibraryPluginDeps = {
	// The chat's media folder, served at /media/*.
	media: string;
	// http.ts send (ETag, compression); falls back to the registry's helper.
	send?: PluginHelpers["send"];
	// A request that renders as a page goes to the embed origin instead (origin.ts rendersAsPage + toEmbed).
	pageOnEmbed?: (req: IncomingMessage, res: ServerResponse) => boolean;
	// Makes the mentions/provenance handler; called once, on the first request that reaches it.
	refTrace: () => RefTrace;
	// library/files.ts handleFiles; swapped in tests.
	files?: Files;
};

export const libraryPlugin = (deps: LibraryPluginDeps): LogPlugin => defineServerPlugin({
	name: "library",
	kind: "standard",
	description: "Library: file and folder viewer, chat media, mentions and provenance",
	version: "1.0.0",
	setup() {
		const files: Files = deps.files ?? handleFiles;
		let trace: RefTrace | undefined;
		return {
			async handle(req, res, url, { json, send }) {
				if (await files(req, res, url, { media: deps.media, send: deps.send ?? send, ...(deps.pageOnEmbed && { pageOnEmbed: deps.pageOnEmbed }) })) return true;
				return (trace ??= deps.refTrace())(req, res, url, { json });
			},
		};
	},
});
