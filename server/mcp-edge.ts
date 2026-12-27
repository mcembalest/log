// Fail-closed loopback HTTP edge reverse-proxy for scoped MCP behind an isolated HTTPS :443 node.
// Enforces a deny-all path/method allowlist, strips Origin/forwarding/Cookie/Mcp-* headers, pins
// upstream Host, bounds request/response size and timeouts, and supports an explicit off-by-default
// synthetic-only disposable-bearer canary mode with per-principal TTL and instant revocation.
import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage } from "node:http";
import { isAbsolute } from "node:path";
import { z } from "zod";

export const SYNTHETIC_CANARY_ENV = "LOG_MCP_EDGE_SYNTHETIC_BEARER";
export const SYNTHETIC_CANARY_ACK = "SYNTHETIC_ONLY_CANARY_NO_REAL_DATA";

const PATH_WELL_KNOWN_ROOT = "/.well-known/oauth-protected-resource";
const PATH_WELL_KNOWN_MCP = "/.well-known/oauth-protected-resource/mcp";
const PATH_MCP = "/mcp";

const MAX_REQUEST_BYTES = 32 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_PRIVATE_FILE_BYTES = 65536;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;

const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const APP_RE = /^[a-z0-9_-]{1,64}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const LOCAL_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const BEARER_RE = /^Bearer ([A-Za-z0-9._~+/=-]{20,2048})$/i;
const MCP_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;
const MCP_METHOD_RE = /^[a-z]+\/[a-zA-Z0-9_]{1,64}$/;
const MCP_NAME_RE = /^[a-z0-9._-]{1,64}$/;

const safePort = z.int().min(1024).max(65535).refine(n => n !== 4747 && n !== 4748, "ports 4747 and 4748 are reserved for Log UI/embed");

export const canaryPrincipalSchema = z.strictObject({
	enabled: z.boolean(),
	app: z.string().regex(APP_RE),
	tokenSha256: z.string().regex(SHA256_RE),
	localToken: z.string().regex(LOCAL_TOKEN_RE),
	expiresAt: z.string().refine(v => Number.isFinite(Date.parse(v)), "valid ISO-8601 expiresAt required"),
	allowSend: z.boolean().default(false),
});
export type CanaryPrincipal = z.infer<typeof canaryPrincipalSchema>;

export const canaryStateSchema = z.strictObject({
	enabled: z.boolean(),
	principals: z.array(canaryPrincipalSchema).min(1).max(4),
}).refine(s =>
	(["app", "tokenSha256", "localToken"] as const).every(k => new Set(s.principals.map(p => p[k])).size === s.principals.length),
"canary principals must have unique app, tokenSha256, and localToken");
export type CanaryState = z.infer<typeof canaryStateSchema>;

export const edgeConfig = z.strictObject({
	hostname: z.string().min(1).max(253).transform(v => v.toLowerCase().trim())
		.refine(v => HOSTNAME_RE.test(v) && v !== "localhost" && !v.endsWith(".localhost"), "canonical non-localhost DNS hostname required"),
	mode: z.enum(["oauth-rs", "synthetic-bearer-canary"]).default("oauth-rs"),
	listenPort: safePort.default(4751),
	upstreamPort: safePort.optional(),
	upstreamHost: z.string().min(1).max(255).refine(v => !/[\s/@?#]/.test(v)).optional(),
	forwardMcpProtocolHeaders: z.boolean().default(false),
	allowLoopbackHost: z.boolean().default(false),
	syntheticOnlyAck: z.string().optional(),
	canaryStateFile: z.string().refine(isAbsolute).optional(),
	grantsFile: z.string().refine(isAbsolute).optional(),
}).refine(c => {
	const up = c.upstreamPort ?? (c.mode === "synthetic-bearer-canary" ? 4761 : 4750);
	if (c.listenPort === up) return false;
	if (c.mode === "oauth-rs") return !c.syntheticOnlyAck && !c.canaryStateFile;
	return c.syntheticOnlyAck === SYNTHETIC_CANARY_ACK && Boolean(c.canaryStateFile && c.grantsFile);
}, "invalid edge config or missing synthetic canary safeguards");
export type EdgeConfig = z.infer<typeof edgeConfig>;

export function readPrivateJson(path: string): unknown {
	if (!isAbsolute(path)) throw Error("Private file path must be absolute");
	const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || info.size > MAX_PRIVATE_FILE_BYTES || info.nlink !== 1 ||
			info.uid !== process.getuid?.() || (info.mode & 0o077)) {
			throw Error("A private mode-0600 single-link file owned by the process user is required");
		}
		return JSON.parse(readFileSync(fd, "utf8"));
	} finally { closeSync(fd); }
}

export function writePrivateJsonAtomic(path: string, data: unknown) {
	const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
	writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, path);
}

export function loadEdgeConfig(path: string): EdgeConfig {
	return edgeConfig.parse(readPrivateJson(path));
}

export function loadCanaryState(path: string): CanaryState {
	return canaryStateSchema.parse(readPrivateJson(path));
}

export function hasActiveCanaryPrincipal(stateFile: string, nowMs = Date.now()): boolean {
	try {
		const state = loadCanaryState(stateFile);
		if (!state.enabled) return false;
		return state.principals.some(p => p.enabled && Date.parse(p.expiresAt) > nowMs);
	} catch { return false; }
}

// Disables one or all synthetic canary principals in canaryStateFile and removes their
// corresponding local grants from grantsFile (and optional tokensFile) so no bearer
// grant can outlive revocation or TTL expiry.
export function revokeCanaryPrincipals(stateFile: string, grantsFile: string, opts?: { app?: string; tokensFile?: string }): { revokedApps: string[] } {
	const revokedApps: string[] = [];
	const revokedDigests = new Set<string>();
	if (existsSync(stateFile)) {
		const state = loadCanaryState(stateFile);
		const target = opts?.app;
		for (const p of state.principals) {
			if (!target || p.app === target) {
				p.enabled = false;
				revokedApps.push(p.app);
				revokedDigests.add(createHash("sha256").update(p.localToken).digest("hex"));
			}
		}
		if (!target || !state.principals.some(p => p.enabled)) state.enabled = false;
		writePrivateJsonAtomic(stateFile, state);
	}
	if (existsSync(grantsFile)) {
		try {
			const raw = JSON.parse(readFileSync(grantsFile, "utf8"));
			if (Array.isArray(raw)) {
				const appSet = new Set(revokedApps);
				const kept = raw.filter((g: any) => !appSet.has(g?.app) && !revokedDigests.has(g?.sha256));
				writePrivateJsonAtomic(grantsFile, kept);
			}
		} catch {}
	}
	if (opts?.tokensFile && existsSync(opts.tokensFile)) {
		if (!opts.app) {
			rmSync(opts.tokensFile, { force: true });
		} else {
			try {
				const raw = readPrivateJson(opts.tokensFile) as Record<string, unknown>;
				if (raw && typeof raw === "object" && !Array.isArray(raw)) {
					delete raw[opts.app];
					writePrivateJsonAtomic(opts.tokensFile, raw);
				}
			} catch {
				rmSync(opts.tokensFile, { force: true });
			}
		}
	}
	return { revokedApps };
}

function sha256Hex(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

function constantTimeMatchHex(token: string, expectedHex: string): boolean {
	const actual = createHash("sha256").update(token).digest();
	const expected = Buffer.from(expectedHex, "hex");
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function resolveCanaryPrincipal(cfg: EdgeConfig, inboundToken: string, nowMs: number): { principal: CanaryPrincipal; snapshot: string } | undefined {
	if (!cfg.canaryStateFile || !cfg.grantsFile) return;
	let state: CanaryState;
	try { state = loadCanaryState(cfg.canaryStateFile); } catch { return; }
	if (!state.enabled) return;

	// Compare against every principal in constant time to avoid timing leaks across slots.
	let matched: CanaryPrincipal | undefined;
	for (const p of state.principals) {
		if (constantTimeMatchHex(inboundToken, p.tokenSha256)) matched = p;
	}
	if (!matched || !matched.enabled || Date.parse(matched.expiresAt) <= nowMs) return;

	let grants: unknown;
	try { grants = JSON.parse(readFileSync(cfg.grantsFile, "utf8")); } catch { return; }
	if (!Array.isArray(grants)) return;
	const localDigest = sha256Hex(matched.localToken);
	const found = grants.filter((g: any) => g?.app === matched!.app || g?.sha256 === localDigest);
	if (found.length !== 1) return;
	const g = found[0] as Record<string, unknown>;
	const threads = Array.isArray(g.threads) ? g.threads : [];
	const send = g.send === undefined ? [] : Array.isArray(g.send) ? g.send : null;
	if (g.app !== matched.app || g.sha256 !== localDigest || g.archived ||
		threads.length < 1 || threads.length > 2 || send === null ||
		(!matched.allowSend && send.length > 0) ||
		send.some(id => !threads.includes(id)) ||
		g.usage !== undefined || g.webhooks !== undefined) return;
	return { principal: matched, snapshot: JSON.stringify({ enabled: state.enabled, principal: matched, grant: g }) };
}

function canonicalAllowedPath(url?: string): string | undefined {
	if (!url) return;
	const lower = url.toLowerCase();
	if (/[?#\\]/.test(url) || url.includes("..") ||
		lower.includes("%2e") || lower.includes("%2f") || lower.includes("%5c") || lower.includes("%00")) return;
	if (url === PATH_WELL_KNOWN_ROOT || url === PATH_WELL_KNOWN_MCP || url === PATH_MCP) return url;
	return;
}

async function readBounded(stream: IncomingMessage, max: number): Promise<Buffer | undefined> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		if (size > max) { stream.resume(); return; }
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

const ALLOWED_UPSTREAM_STATUS = new Set([200, 202, 204, 400, 401, 403, 404, 405, 406, 413, 415, 429]);

export type EdgeOptions = {
	getenv?: (key: string) => string | undefined;
	now?: () => number;
	upstreamTimeoutMs?: number;
};

export function mcpEdge(raw: EdgeConfig, opts: EdgeOptions = {}) {
	const cfg = edgeConfig.parse(raw);
	const getenv = opts.getenv ?? (k => process.env[k]);
	const now = opts.now ?? Date.now;
	const upstreamTimeoutMs = opts.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
	const upstreamPort = cfg.upstreamPort ?? (cfg.mode === "synthetic-bearer-canary" ? 4761 : 4750);

	if (cfg.mode === "synthetic-bearer-canary" && getenv(SYNTHETIC_CANARY_ENV) !== "1") {
		throw Error(`synthetic-bearer-canary mode refused: set ${SYNTHETIC_CANARY_ENV}=1 explicitly`);
	}

	const pinnedUpstreamHost = cfg.mode === "synthetic-bearer-canary"
		? `127.0.0.1:${upstreamPort}`
		: (cfg.upstreamHost ?? cfg.hostname);

	const matchesInboundHost = (rawHost?: string): boolean => {
		const h = (rawHost ?? "").trim().toLowerCase();
		if (!h || /[\s/@]/.test(h)) return false;
		const bare = h.endsWith(":443") ? h.slice(0, -4) : h;
		if (bare === cfg.hostname) return true;
		if (cfg.allowLoopbackHost && /^127\.0\.0\.1:\d{1,5}$/.test(h)) return true;
		return false;
	};

	const server = createServer({ maxHeaderSize: 16384, headersTimeout: 5000, requestTimeout: 10000, connectionsCheckingInterval: 1000 }, async (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("X-Content-Type-Options", "nosniff");
		const fail = (code: number, headers?: Record<string, string>) => {
			if (headers) for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
			res.writeHead(code, { Connection: "close" }).end();
		};
		try {
			if (req.headers.origin !== undefined || !matchesInboundHost(req.headers.host) ||
				["host", "authorization", "content-type", "content-length", "mcp-protocol-version", "mcp-method", "mcp-name"]
					.some(h => (req.headersDistinct[h]?.length ?? 0) > 1)) {
				return fail(403);
			}
			const path = canonicalAllowedPath(req.url);
			if (!path) return fail(404);
			const isWellKnown = path === PATH_WELL_KNOWN_ROOT || path === PATH_WELL_KNOWN_MCP;
			if (isWellKnown) {
				if (cfg.mode !== "oauth-rs") return fail(404);
				if (req.method !== "GET") return fail(405, { Allow: "GET" });
			} else if (req.method !== "POST") {
				return fail(405, { Allow: "POST" });
			}

			let body: Buffer | undefined;
			let outboundAuth: string | undefined;
			let canaryInToken: string | undefined;
			let canarySnap: string | undefined;

			if (path === PATH_MCP) {
				if (req.headers["content-encoding"] || req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
					return fail(415);
				}
				if (Number(req.headers["content-length"]) > MAX_REQUEST_BYTES) return fail(413);
				body = await readBounded(req, MAX_REQUEST_BYTES);
				if (!body) return fail(413);

				if (cfg.mode === "synthetic-bearer-canary") {
					if (getenv(SYNTHETIC_CANARY_ENV) !== "1") return fail(503);
					const inToken = BEARER_RE.exec(req.headers.authorization ?? "")?.[1];
					if (!inToken) return fail(401, { "WWW-Authenticate": 'Bearer realm="log-mcp-canary"' });
					const resolved = resolveCanaryPrincipal(cfg, inToken, now());
					if (!resolved) return fail(401, { "WWW-Authenticate": 'Bearer realm="log-mcp-canary", error="invalid_token"' });
					canaryInToken = inToken;
					canarySnap = resolved.snapshot;
					outboundAuth = `Bearer ${resolved.principal.localToken}`;
				} else if (typeof req.headers.authorization === "string" && req.headers.authorization) {
					outboundAuth = req.headers.authorization;
				}
			}

			// Build a fresh loopback request: Origin, Cookie, X-Forwarded-*, Forwarded, X-Real-IP, X-Log-* and unapproved Mcp-* are dropped.
			const headers: Record<string, string> = { host: pinnedUpstreamHost };
			if (typeof req.headers.accept === "string" && req.headers.accept.length <= 256) headers.accept = req.headers.accept;
			if (path === PATH_MCP) {
				headers["content-type"] = "application/json";
				if (outboundAuth) headers.authorization = outboundAuth;
				if (cfg.forwardMcpProtocolHeaders) {
					const v = req.headers["mcp-protocol-version"];
					const m = req.headers["mcp-method"];
					const n = req.headers["mcp-name"];
					if (typeof v === "string" && MCP_VERSION_RE.test(v)) headers["mcp-protocol-version"] = v;
					if (typeof m === "string" && MCP_METHOD_RE.test(m)) headers["mcp-method"] = m;
					if (typeof n === "string" && MCP_NAME_RE.test(n)) headers["mcp-name"] = n;
				}
			}

			const abort = new AbortController();
			res.once("close", () => abort.abort());
			const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(upstreamTimeoutMs)]);
			const upstream = await new Promise<IncomingMessage>((resolve, reject) => {
				const out = request({ hostname: "127.0.0.1", port: upstreamPort, agent: false, method: req.method, path, headers, signal }, resolve);
				out.once("error", reject);
				if (body) out.end(body); else out.end();
			});
			const code = upstream.statusCode ?? 502;
			if (!ALLOWED_UPSTREAM_STATUS.has(code)) { upstream.destroy(); return fail(502); }
			const respBody = await readBounded(upstream, MAX_RESPONSE_BYTES);
			if (!respBody) { upstream.destroy(); return fail(502); }

			// Re-verify synthetic canary revocation/TTL after upstream finishes so mid-flight revocation drops output.
			if (cfg.mode === "synthetic-bearer-canary") {
				if (getenv(SYNTHETIC_CANARY_ENV) !== "1") return fail(503);
				const after = canaryInToken ? resolveCanaryPrincipal(cfg, canaryInToken, now()) : undefined;
				if (!after || after.snapshot !== canarySnap) {
					return fail(401, { "WWW-Authenticate": 'Bearer realm="log-mcp-canary", error="invalid_token"' });
				}
			}

			for (const h of ["content-type", "www-authenticate", "allow", "retry-after"]) {
				const val = upstream.headers[h];
				if (typeof val === "string" && val) res.setHeader(h, val);
			}
			res.writeHead(code).end(code === 204 ? undefined : respBody);
		} catch {
			if (!res.headersSent) fail(502); else res.destroy();
		}
	});
	server.maxConnections = 32;
	server.maxRequestsPerSocket = 100;
	server.setTimeout(15000, socket => socket.destroy());
	return server;
}
