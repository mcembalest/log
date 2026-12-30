// Origins: content others wrote never runs with the web view's authority.
//
// log answers on two ports. The main one (REXCEL_PORT, 4747) is the web view's origin: its pages, its API, and every
// state-changing request. The embed one (EMBED_PORT, 4748 beside the live log; PORT+1000 beside
// another port, so two never collide) is another origin for what log shows but did not write: /api/artifacts/embed, an artifact's
// /api/artifacts/<id>/frame, and every /media file a browser could render as active content (EMBED_MEDIA). It serves
// those by GET or HEAD only, each response with the CSP below as an HTTP header (a sandbox without allow-same-origin,
// so even a page opened on its own there runs in an opaque origin) and nosniff. The main port answers those paths
// with a 302 to the embed origin and serves them no more.
//
// Every state-changing request to the main port (any method but GET and HEAD) passes sameOrigin, or carries the local
// token (tokenOk), or is refused (log.ts serve; analysis/origin-sweep.md lists the routes). sameOrigin passes only
// when Origin is exactly one of the web view's own origins (webOrigins) and Sec-Fetch-Site, when sent, is same-origin:
// a missing Origin, "null" (a sandboxed frame), the embed origin and anything else are refused.
//
// Config, Mac-side (the container sees ~/.log read-only, never ~/.config):
//   EMBED_PORT        the embed port (default above)
//   EMBED_ORIGIN      the embed origin the web view uses when it is not on localhost: the tailnet's, e.g.
//                     https://mini.<tailnet>.ts.net:8443 (tailscale serve --bg --https=8443 http://127.0.0.1:4748).
//                     Else origins.json's "embed", else the tailnet name (from `tailscale status`) at :8443.
//   LOG_WEB_ORIGIN    more web-view origins (comma-separated), beside origins.json's "web" and the tailnet name
//   LOG_TOKEN_FILE    the token file (default ~/.config/log/api-token, 0600)
// origins.json sits in log's home: { "web": ["https://…"], "embed": "https://…:8443" }.
import { MAX_LOGINS } from "./optional.ts";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { conf } from "./config.ts";

type OriginsFile = { web?: unknown; embed?: unknown };
type ReqLike = { headers?: IncomingHttpHeaders; method?: string; url?: string } | IncomingHttpHeaders | null | undefined;
type EmbedHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean> | boolean;

export const mainPort = () => Number(process.env.REXCEL_PORT) || conf("system.port");
export const embedPort = () => Number(process.env.EMBED_PORT) || (mainPort() === conf("system.port") ? conf("system.embedPort") : mainPort() + 1000);

// An origin as the browser serializes it (scheme://host[:port], no path), or undefined.
const asOrigin = (s: unknown): string | undefined => {
	try {
		const u = new URL(String(s).trim());
		if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) return undefined;
		return u.origin;
	} catch {
		return undefined;
	}
};
const many = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map(asOrigin).filter((x): x is string => Boolean(x));

// Set once at startup by log.ts: origins.json and the tailnet's https origin (https://<DNSName>).
const config: { file: OriginsFile; tailnet: string | undefined } = { file: {}, tailnet: undefined };
export const configureOrigins = ({ file, tailnet }: { file?: unknown; tailnet?: unknown } = {}) => {
	if (file) config.file = file && typeof file === "object" ? (file as OriginsFile) : {};
	if (tailnet !== undefined) config.tailnet = asOrigin(tailnet);
};
export const readOriginsFile = (home: string): OriginsFile => {
	try {
		return JSON.parse(readFileSync(join(home, "origins.json"), "utf8"));
	} catch {
		return {};
	}
};
// The tailnet's https origin from `tailscale status --json` (Self.DNSName), or undefined.
export const tailnetOrigin = (statusJson: string): string | undefined => {
	try {
		const name = String(JSON.parse(statusJson)?.Self?.DNSName ?? "").replace(/\.$/, "");
		return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(name) ? `https://${name.toLowerCase()}` : undefined;
	} catch {
		return undefined;
	}
};

// The embed origin for the tailnet (or wherever the view is not on localhost), or undefined when none is known.
export const embedOrigin = (): string | undefined => asOrigin(process.env.EMBED_ORIGIN ?? "") ?? many(config.file.embed)[0] ?? (config.tailnet ? `${config.tailnet}:8443` : undefined);
// Every origin the embed content may be served from: never a web-view origin.
export const embedOrigins = (): Set<string> => new Set([`http://localhost:${embedPort()}`, `http://127.0.0.1:${embedPort()}`, embedOrigin()].filter((x): x is string => Boolean(x)));
// log's own web-view origins. The embed origins are taken out, whatever the config says.
export const webOrigins = (): Set<string> => {
	const p = mainPort();
	const s = new Set([`http://localhost:${p}`, `http://127.0.0.1:${p}`, ...many(process.env.LOG_WEB_ORIGIN), ...many(config.file.web), ...(config.tailnet ? [config.tailnet] : [])]);
	for (const e of embedOrigins()) s.delete(e);
	return s;
};

// The request (or its headers) comes from the web view itself.
export const sameOrigin = (req: ReqLike): boolean => {
	const h: IncomingHttpHeaders = (req && "headers" in req && req.headers && typeof req.headers === "object" ? (req.headers as IncomingHttpHeaders) : (req as IncomingHttpHeaders)) ?? {};
	const origin = h.origin;
	if (typeof origin !== "string" || !webOrigins().has(origin)) return false;
	const site = h["sec-fetch-site"];
	return site === undefined || site === "same-origin";
};

// ---- The local token: non-browser clients (a script of the user's) send it as x-log-token ----
export const TOKEN_HEADER = "x-log-token";
// The account's real home (not $HOME), as places.ts takes it.
const accountHome = () => {
	try {
		return userInfo().homedir;
	} catch {
		return homedir();
	}
};
export const tokenFile = () => process.env.LOG_TOKEN_FILE || join(accountHome(), ".config", "log", "api-token");
// Reads the token, making it (32 random bytes, hex; the file 0600, its folder 0700) when there is none.
export const ensureToken = (file: string): string => {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	try {
		writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
	}
	chmodSync(file, 0o600);
	const t = readFileSync(file, "utf8").trim();
	if (t.length < 32) throw new Error(`${file}: too short to be log's token`);
	return t;
};
export const tokenOk = (req: { headers?: IncomingHttpHeaders } | null | undefined, token: string | undefined): boolean => {
	const got = req?.headers?.[TOKEN_HEADER];
	if (!token || typeof got !== "string") return false;
	const a = Buffer.from(got),
		b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
};
// A request to the main port that may change state: anything but GET and HEAD.
export const readOnlyMethod = (m: string | undefined): boolean => m === "GET" || m === "HEAD";
export const writeAllowed = (req: { method?: string; headers?: IncomingHttpHeaders }, token: string | undefined): boolean =>
	readOnlyMethod(req.method) || sameOrigin(req) || tokenOk(req, token);

// ---- What only the embed origin serves ----
// /media files a browser could render as active content, by extension (files.ts types by extension; anything else
// it serves as text/plain or binary with nosniff, or as video/audio).
export const EMBED_MEDIA = /\.(html?|xhtml|xht|svg|svgz|xml|xsl|xslt|pdf)$/i;
export const embedOnly = (pathname: string): boolean => {
	if (pathname === "/api/artifacts/embed" || /^\/api\/artifacts\/[^/]+\/frame$/.test(pathname)) return true;
	if (!pathname.startsWith("/media/")) return false;
	let name: string;
	try {
		name = decodeURIComponent(pathname);
	} catch {
		return true; // unreadable: never served by the main port
	}
	return EMBED_MEDIA.test(name.replace(/[\s.]+$/, ""));
};
// GET /api/file?path=… of an active type (served from the main port, a PDF would
// have no CSP): a browser that would render it (a page, a frame, an <embed>/<object>, or a
// client that says nothing, like curl) is sent to the embed origin, which serves it with the sandbox CSP, as /media
// does. The view's own fetches (Sec-Fetch-Dest: empty: the PDF reader's ranges, the text views of .svg/.html/.xml)
// and an <img> (image: an SVG there can't script) stay on the main port: a cross-origin redirect would strip their
// Origin and the embed origin's CORS with it, and neither renders the bytes as a document. ?meta is JSON: main port.
// files.ts checks the type it actually serves too (pageOnEmbed), so a name like x.txt linked to a PDF goes as well.
export const embedFile = (url: URL): boolean => url.pathname === "/api/file" && !url.searchParams.has("meta") && EMBED_MEDIA.test(String(url.searchParams.get("path") ?? "").replace(/[\s.]+$/, ""));
export const rendersAsPage = (req: { headers?: IncomingHttpHeaders }): boolean => !["empty", "image"].includes(String(req.headers?.["sec-fetch-dest"] ?? ""));
// Where the web view behind this request finds the embed origin: on localhost, the same host at the embed port;
// through Tailscale serve (or any other host), the configured embed origin; undefined when none is configured.
export const embedBaseFor = (req: { headers?: IncomingHttpHeaders }): string | undefined => {
	const h = req.headers ?? {};
	const m = /^(localhost|127\.0\.0\.1):(\d+)$/.exec(h.host ?? "");
	if (m && Number(m[2]) === mainPort() && !h["x-forwarded-for"] && !h["tailscale-user-login"]) return `http://${m[1]}:${embedPort()}`;
	return embedOrigin();
};

// The policy every embed response carries as a header. The current frame policy (files/files.ts CSP), with the
// bundle's origin being the web view's (the frame loads /artifact-runtime from there), and nothing that can post.
export const embedCsp = () => {
	const web = [...webOrigins()].join(" ");
	return (
		"sandbox allow-scripts allow-popups; default-src 'none'; " +
		`script-src 'unsafe-inline' 'unsafe-eval' blob: ${web}; style-src 'unsafe-inline' ${web}; img-src data: blob: ${web}; ` +
		`font-src data: ${web}; media-src data: blob:; worker-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'`
	);
};
// The embed port's handler: GET/HEAD of embedOnly paths only, each answered through handle(req, res, url) (log.ts
// routes them to files/files.ts and library/files.ts) with the CSP and nosniff on every response, whatever it set itself
// (a stricter CSP it set stays: both apply). The web view reads frames across origins: CORS for its origins only.
export const embedServe = (handle: EmbedHandler) => async (req: IncomingMessage, res: ServerResponse) => {
	const csp = embedCsp();
	const writeHead = res.writeHead.bind(res);
	res.writeHead = ((code: number, ...rest: unknown[]) => {
		let headers: Record<string, unknown> = (rest.find((x) => x && typeof x === "object") as Record<string, unknown> | undefined) ?? {};
		const reason = rest.find((x): x is string => typeof x === "string");
		headers = { ...headers };
		const own = Object.keys(headers).find((k) => k.toLowerCase() === "content-security-policy");
		const theirs = own ? [headers[own]].flat() : [];
		if (own) delete headers[own];
		headers["content-security-policy"] = [...theirs, csp];
		headers["x-content-type-options"] = "nosniff";
		return reason ? writeHead(code, reason, headers as never) : writeHead(code, headers as never);
	}) as ServerResponse["writeHead"];
	res.setHeader("content-security-policy", csp);
	res.setHeader("x-content-type-options", "nosniff");
	res.setHeader("cache-control", "no-cache");
	const origin = req.headers.origin;
	if (typeof origin === "string" && webOrigins().has(origin)) {
		res.setHeader("access-control-allow-origin", origin);
		res.setHeader("access-control-expose-headers", "content-length, content-type, accept-ranges, content-range, etag, last-modified");
	}
	res.setHeader("vary", "origin");
	if (!readOnlyMethod(req.method)) return res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain" }).end("the embed origin takes GET and HEAD only");
	let url: URL;
	try {
		url = new URL(req.url ?? "", "http://embed");
	} catch {
		return res.writeHead(400).end();
	}
	// /api/file: any file (files.ts decides what it is; everything here goes out under the sandbox CSP).
	if (!embedOnly(url.pathname) && url.pathname !== "/api/file") return res.writeHead(404, { "content-type": "text/plain" }).end("not served on the embed origin");
	if (!(await handle(req, res, url))) res.writeHead(404).end();
};
// The main port's answer for an embedOnly path: a 302 to the same path on the embed origin, or 403 when the view's
// host has no embed origin configured.
export const toEmbed = (req: IncomingMessage, res: ServerResponse) => {
	const base = embedBaseFor(req);
	if (!base) return res.writeHead(403, { "content-type": "text/plain" }).end("served on the embed origin only, and none is configured for this host (EMBED_ORIGIN)");
	return res.writeHead(302, { location: `${base}${req.url}`, "cache-control": "no-store" }).end();
};
// The main port's first word on every request (log.ts serve, before any route): an embedOnly path goes to the embed
// origin; a state-changing request that is neither the view's (sameOrigin) nor the token's is refused, its body unread;
// /api/origins says where this view's embed origin is. True when it answered.
export const frontDoor = (req: IncomingMessage, res: ServerResponse, url: URL, token: string | undefined): boolean => {
	if (embedOnly(url.pathname) || (embedFile(url) && rendersAsPage(req))) return toEmbed(req, res), true;
	// OTLP from Claude Code on the user's laptops (usage/otel.ts): no page and no token, so the user's tailnet login instead.
	const otlp = url.pathname.startsWith("/v1/") && MAX_LOGINS.has(String(req.headers["tailscale-user-login"] ?? "").toLowerCase());
	if (!otlp && !writeAllowed(req, token)) {
		req.resume();
		res.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ error: "not from log's own page (Origin), and no token" }));
		return true;
	}
	if (url.pathname === "/api/origins") {
		res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ embed: embedBaseFor(req) ?? null }));
		return true;
	}
	return false;
};
