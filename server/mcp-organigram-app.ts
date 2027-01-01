// Organigram as a standards MCP App (MCP Apps, io.modelcontextprotocol/ui): one ui:// HTML resource and one read-only
// tool that points at it. The tool's result carries the projected scene (server/mcp-organigram.ts) as structured
// content. Text and size-bounded static fallbacks keep legacy clients usable; explicit static export is opt-in.
//
// Owner-only for now: registered only for a principal-admin grant, and every resource read and tool call re-reads the
// grants file, so rotating or removing the grant cuts off the next refresh. The app in the iframe refreshes only when
// the person asks, through the host's tools/call; it never messages the model, polls, or reaches the network.
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { renderVisualCss, resolveVisualIdentity } from "../web/src/lib/visual-tokens.ts";
import {
	DEFAULT_STAGE, STAGE_BOUNDS, organigramRevision, organigramScene, organigramTopos,
	type OrganigramScene, type OrganigramTree, type Permitted,
} from "./mcp-organigram.ts";
// @ts-ignore: plain ESM shared with the iframe, no declarations
import { describeOrganigram, renderOrganigramSvg } from "./organigram-app/render.js";

export const ORGANIGRAM_URI = "ui://log/organigram";
export const APP_MIME = "text/html;profile=mcp-app";
export const ORGANIGRAM_TOOL = "organigram_view";
// Leave headroom below the ~150k-character Claude Apps limit; UTF-8 bytes conservatively bound characters.
// This bounds duplicate fallbacks, not arbitrary scene complexity.
export const AUTO_FALLBACK_BUDGET = 120_000;
/** Empty CSP lists: the host must not let the iframe connect, load, or frame anything. No device permissions. */
export const APP_UI_META = { csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] }, permissions: {}, prefersBorder: true } as const;

type Grant = { app: string; tier: string };
export type OrganigramAppOptions = {
	/** The app whose session this server belongs to. */
	owner: string;
	/** Re-reads the grants file; throws if the credential is gone. */
	auth: () => Grant;
	permitted: (g: Grant) => Permitted;
	tree: () => OrganigramTree;
	db: DatabaseSync;
	organs: () => Record<string, number> | Promise<Record<string, number>>;
	/** SVG -> PNG. Absent or failing means no PNG fallback; text and SVG still go out. */
	rasterize?: (svg: string) => Promise<Uint8Array | undefined>;
	now?: () => number;
};

const here = new URL("./organigram-app/", import.meta.url);
const inline = (file: string) => readFileSync(new URL(file, here), "utf8")
	.replace(/^import .*$/gm, "").replace(/^export /gm, "").replace(/<\/script/gi, "<\\/script");
/** Log's design tokens (root identity + the Organigram's own mesh tokens), as the web app has them. */
function tokensCss() {
	const mesh = readFileSync(new URL("../web/src/components/explorer/mesh-styles.css", import.meta.url), "utf8");
	const end = mesh.indexOf("\n.log-mesh {");
	return renderVisualCss(resolveVisualIdentity({}), { scope: "root" }) + "\n" + (end > 0 ? mesh.slice(0, end) : "");
}
const APP_CSS = `html,body{margin:0;height:100%}body{display:flex;flex-direction:column;background:var(--mesh-surface);color:var(--mesh-ink);font-family:var(--mesh-font-body);font-size:14px}
header{display:flex;gap:6px;align-items:center;padding:6px 8px;border-bottom:var(--mesh-hairline) solid var(--mesh-border);flex-wrap:wrap}
header h1{font-size:14px;margin:0 auto 0 0;font-family:var(--mesh-font-body)}#status{font-size:11px;color:var(--mesh-muted);flex-basis:100%;order:3}
button{min-width:44px;min-height:44px;border:var(--mesh-hairline) solid var(--mesh-border);border-radius:var(--mesh-radius);background:var(--mesh-surface-2);color:var(--mesh-ink);font:inherit}
button:disabled{opacity:.45}button:focus-visible,.og-node:focus-visible{outline:2px solid var(--mesh-accent);outline-offset:2px}
#stage{flex:1 1 auto;min-height:220px;touch-action:none;overflow:hidden;position:relative}#stage svg{display:block}
.og-node{cursor:pointer}.og-node:focus{outline:none}
#inspect{min-height:2.4em;padding:6px 8px;border-top:var(--mesh-hairline) solid var(--mesh-border);font-size:12px;color:var(--mesh-muted)}`;

let html: string | undefined;
export function organigramAppHtml() {
	return html ??= `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">
<title>Organigram</title><style>${tokensCss()}\n${APP_CSS}</style></head><body>
<header><h1>Organigram</h1><button id="zout" type="button" aria-label="Zoom out">−</button><button id="zin" type="button" aria-label="Zoom in">+</button><button id="fit" type="button" aria-label="Fit">Fit</button><button id="refresh" type="button" disabled>Refresh</button><div id="status" role="status">Waiting for data…</div></header>
<main id="stage" aria-label="Organigram. Arrow keys move the selection, plus and minus zoom, 0 fits, r refreshes."></main>
<footer id="inspect" aria-live="polite">Tap a node to inspect it.</footer>
<script>${inline("render.js")}\n${inline("app.js")}\nboot(window);</script></body></html>`;
}

/** Resolved light palette for the static fallback, where CSS variables may not resolve (librsvg, image viewers). */
function staticPaint() {
	const p = resolveVisualIdentity({}).light;
	return { ink: p.fg, muted: p.muted, surface: p.surface, surface2: p.surface2, accent: p.accentInk, alert: p.alert, rule: p.muted, font: "system-ui, sans-serif" };
}

const input = z.strictObject({
	since: z.string().max(96).optional(),
	width: z.int().min(STAGE_BOUNDS.w[0]).max(STAGE_BOUNDS.w[1]).optional(),
	height: z.int().min(STAGE_BOUNDS.h[0]).max(STAGE_BOUNDS.h[1]).optional(),
	format: z.enum(["auto", "scene", "svg", "png"]).optional().describe("Auto includes size-bounded fallback images; scene skips rasterization for Apps; svg or png requests a single static export."),
});
const output = z.looseObject({ revision: z.string(), asOf: z.int(), unchanged: z.boolean().optional() });

const isOwner = (g: Grant) => g.tier === "principal-admin";

export function registerOrganigramApp(server: McpServer, o: OrganigramAppOptions) {
	const authorize = () => {
		const g = o.auth();
		if (g.app !== o.owner || !isOwner(g)) throw Error("Unauthorized");
		return g;
	};
	server.registerResource("organigram_app", ORGANIGRAM_URI, {
		title: "Organigram",
		description: "Interactive read-only Organigram for organigram_view results.",
		mimeType: APP_MIME,
		_meta: { ui: APP_UI_META },
	}, async uri => {
		authorize();
		return { contents: [{ uri: uri.href, mimeType: APP_MIME, text: organigramAppHtml(), _meta: { ui: APP_UI_META } }] };
	});
	server.registerTool(ORGANIGRAM_TOOL, {
		title: "Organigram",
		description: "Read-only Organigram of the threads this grant may see: Main, organs and folders laid out as in Log, with entry counts and an as-of revision. Pass since=<revision> to get unchanged:true when nothing moved. No message text, devices, accounts or grants. Use format=scene for a compact interactive refresh, or format=svg/png for a single static export. Auto uses scene-only for advertised MCP Apps; other clients get static fallbacks when they fit the result budget.",
		inputSchema: input,
		outputSchema: output,
		annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
		_meta: { ui: { resourceUri: ORGANIGRAM_URI, visibility: ["model", "app"] }, "ui/resourceUri": ORGANIGRAM_URI },
	}, async (a: z.output<typeof input>, ctx) => {
		try {
			const g = authorize();
			const permitted = o.permitted(g);
			const organs = await o.organs();
			const now = o.now?.() ?? Date.now();
			const { topos, lastEntry } = organigramTopos({ tree: o.tree(), permitted, db: o.db, organs, now });
			const stage = { w: a.width ?? DEFAULT_STAGE.w, h: a.height ?? DEFAULT_STAGE.h };
			const revision = `${organigramRevision(topos, lastEntry)}@${stage.w}x${stage.h}`;
			const unchanged = a.since === revision;
			const scene: OrganigramScene | undefined = unchanged ? undefined : organigramScene(topos, organs, stage);
			// Modern MCP capabilities arrive on every request. Stateful legacy hosts may have
			// initialized with Apps support; stateless legacy callers are treated as unknown.
			const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
			const caps = (envelope?.["io.modelcontextprotocol/clientCapabilities"] ?? envelope?.clientCapabilities ?? server.server.getClientCapabilities()) as { extensions?: Record<string, unknown> } | undefined;
			const ui = caps?.extensions?.["io.modelcontextprotocol/ui"] as { mimeTypes?: unknown } | undefined;
			const appCapable = Array.isArray(ui?.mimeTypes) && ui.mimeTypes.includes(APP_MIME);
			const requested = a.format ?? "auto";
			const format = requested === "auto" && appCapable ? "scene" : requested;
			const svg = scene && format !== "scene" ? renderOrganigramSvg(scene, { live: false, paint: staticPaint(), title: `Organigram, revision ${revision}` }) : undefined;
			const png = svg && format !== "svg" && o.rasterize ? await o.rasterize(svg).catch(() => undefined) : undefined;
			// Recheck after the awaits: revoked, downgraded or re-scoped grants get nothing.
			const after = authorize();
			if (JSON.stringify(after) !== JSON.stringify(g) || JSON.stringify([...o.permitted(after).keys()]) !== JSON.stringify([...permitted.keys()])) throw Error();
			console.info("mcp", g.app, ORGANIGRAM_TOOL, unchanged ? "unchanged" : "ok");
			if (!scene) return {
				content: [{ type: "text" as const, text: `Organigram unchanged since revision ${revision}.` }],
				structuredContent: { revision, asOf: now, unchanged: true },
			};
			const title = `Organigram, revision ${revision}, as of ${new Date(now).toISOString()}.`;
			const text = { type: "text" as const, text: format === "scene"
				? `${title} ${scene.nodes.length} nodes, ${scene.links.length} links.`
				: `${title}\n${describeOrganigram(scene)}` };
			const image = png ? { type: "image" as const, data: Buffer.from(png).toString("base64"), mimeType: "image/png" } : undefined;
			const resource = svg ? { type: "resource" as const, resource: { uri: `log://organigram/${encodeURIComponent(revision)}.svg`, mimeType: "image/svg+xml", text: svg } } : undefined;
			const structuredContent = { revision, asOf: now, scene };
			const response = (...extras: NonNullable<typeof image | typeof resource>[]) => ({ content: [text, ...extras], structuredContent });
			if (format === "scene") return response();
			if (format === "svg") return response(...(resource ? [resource] : []));
			// PNG requests still receive an SVG when no rasterizer is available.
			if (format === "png") return response(...(image ? [image] : resource ? [resource] : []));
			// Legacy clients keep the prior payload when small. When large, avoid shipping the same picture
			// three ways: prefer the compact SVG, then the scene and text. Explicit export is still available.
			const all = response(...(image ? [image] : []), ...(resource ? [resource] : []));
			const fits = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) <= AUTO_FALLBACK_BUDGET;
			if (fits(all)) return all;
			if (resource && fits(response(resource))) return response(resource);
			if (image && fits(response(image))) return response(image);
			return response();
		} catch {
			console.warn("mcp", ORGANIGRAM_TOOL, "unavailable");
			return { isError: true, content: [{ type: "text" as const, text: "Unavailable" }] };
		}
	});
}

/** PNG through sharp when the host has it (it arrives with wrangler's miniflare); otherwise none. */
export async function sharpRasterizer(svg: string): Promise<Uint8Array | undefined> {
	try {
		const mod = "sharp";
		const sharp = (await import(mod)).default;
		return await sharp(Buffer.from(svg), { density: 96 }).png().toBuffer();
	} catch {
		return undefined;
	}
}
