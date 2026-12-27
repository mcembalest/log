import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";

const https = z.string().max(2048).refine(value => {
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password &&
			!/[?#\s]/.test(value) && (value === url.href || value === url.origin);
	} catch { return false; }
});
const port = z.int().min(1024).max(65535).refine(n => n !== 4747 && n !== 4748);
export const scope = "log.read";
export const writeScope = "log.write";
export const webhookScope = "log.events.webhook";
export const usageScope = "log.usage.read";
export const SCOPES = [scope, writeScope, webhookScope, usageScope] as const;
export type GatewayScope = (typeof SCOPES)[number];

const binding = z.strictObject({
	app: z.string().regex(/^[a-z0-9_-]{1,64}$/),
	clientId: z.string().min(1).max(1024),
	subject: z.string().min(1).max(512),
	localToken: z.string().regex(/^[a-zA-Z0-9_-]{32,128}$/),
	scopes: z.array(z.enum(SCOPES)).min(1).max(SCOPES.length).default([scope])
		.refine(s => s.includes(scope) && new Set(s).size === s.length),
});
const introspectionConfig = z.strictObject({
	endpoint: https,
	clientId: z.string().min(1).max(256),
	clientSecret: z.string().min(16).max(512),
	profile: z.enum(["strict", "tsidp"]).default("strict"),
});
export const gatewayConfig = z.strictObject({
	resource: https.refine(value => new URL(value).pathname === "/mcp"),
	issuer: https,
	jwksUri: https.optional(),
	introspection: introspectionConfig.optional(),
	listenPort: port,
	backendPort: port,
	grantsFile: z.string().refine(isAbsolute),
	clients: z.array(binding).min(1).max(3),
}).refine(c => Boolean(c.jwksUri || c.introspection) && c.listenPort !== c.backendPort &&
	(["clientId", "app", "localToken"] as const).every(k => new Set(c.clients.map(v => v[k])).size === c.clients.length));
export type GatewayConfig = z.infer<typeof gatewayConfig>;
export type GatewayConfigInput = z.input<typeof gatewayConfig>;
export type Binding = z.infer<typeof binding>;
export type IntrospectFetch = (input: string, init: RequestInit) => Promise<Response>;

export function loadGatewayConfig(path: string) {
	const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || info.size > 65536 || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077))
			throw Error("A private gateway configuration is required");
		return gatewayConfig.parse(JSON.parse(readFileSync(fd, "utf8")));
	} finally { closeSync(fd); }
}

// Bind only operator-provisioned grants whose backend permissions never exceed
// what this gateway binding explicitly opts into. A bearer is never selected by
// a tool argument, forwarding header, display name or unverified JWT claim.
export function grantSnapshot(config: GatewayConfig, client: Binding): string | undefined {
	try {
		const rows: unknown = JSON.parse(readFileSync(config.grantsFile, "utf8"));
		if (!Array.isArray(rows)) return;
		const digest = createHash("sha256").update(client.localToken).digest("hex");
		const found = rows.filter(row => row.app === client.app || row.sha256 === digest);
		if (found.length !== 1) return;
		const g = found[0];
		const allowWrite = client.scopes.includes(writeScope);
		const allowWebhook = client.scopes.includes(webhookScope);
		if (g.app !== client.app || g.sha256 !== digest || !Array.isArray(g.threads) || !g.threads.length || g.archived ||
			(g.usage !== undefined && (!Array.isArray(g.usage) || (!client.scopes.includes(usageScope) && g.usage.length) ||
				g.usage.some((id: unknown) => !g.threads.includes(id)))) ||
			(g.send !== undefined && (!Array.isArray(g.send) || (!allowWrite && g.send.length) ||
				g.send.some((id: unknown) => !g.threads.includes(id)))) ||
			(!allowWebhook && g.webhooks)) return;
		return JSON.stringify(g);
	} catch { return; }
}

const OIDC_STANDARD_SCOPES = new Set(["openid", "email", "profile", "offline_access"]);

function bindVerifiedClaims(config: GatewayConfig, claims: {
	sub?: unknown; client_id?: unknown; aud?: unknown; iss?: unknown;
	exp?: unknown; iat?: unknown; nbf?: unknown; scope?: unknown; cnf?: unknown;
}, profile: "strict" | "tsidp" = "strict") {
	const now = Math.floor(Date.now() / 1000);
	if (claims.iss !== config.issuer || claims.cnf !== undefined) return;
	if (typeof claims.exp !== "number" || !Number.isInteger(claims.exp) || claims.exp <= now || claims.exp - now > 3600) return;
	if (claims.iat !== undefined) {
		if (typeof claims.iat !== "number" || !Number.isInteger(claims.iat) || claims.iat > now + 60 || claims.exp - claims.iat > 3600) return;
	}
	if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || !Number.isInteger(claims.nbf) || claims.nbf > now)) return;
	if (typeof claims.sub !== "string" || typeof claims.client_id !== "string") return;
	const client = config.clients.find(c => c.clientId === claims.client_id && c.subject === claims.sub);
	if (!client) return;

	if (profile === "tsidp") {
		// tsidp v0.0.23 emits aud: [client_id, ...resources] and OIDC-only scopes.
		// Require config.resource in aud, reject any foreign audience outside {client_id, resource},
		// require openid + standard OIDC scopes only, and derive Log scopes strictly from local binding.
		if (!Array.isArray(claims.aud) || claims.aud.length === 0) return;
		const allowedAud = new Set([claims.client_id, config.resource]);
		if (!claims.aud.every((a): a is string => typeof a === "string" && allowedAud.has(a))) return;
		if (!claims.aud.includes(config.resource)) return;
		if (typeof claims.scope !== "string") return;
		const tokenScopes = claims.scope.split(" ").filter(Boolean);
		if (!tokenScopes.includes("openid") || !tokenScopes.every(s => OIDC_STANDARD_SCOPES.has(s))) return;
		const scopes = new Set<GatewayScope>(client.scopes);
		return { client, permitted: scopes.has(scope), scopes, expires: claims.exp * 1000 };
	}

	if (claims.aud !== config.resource) return;
	const tokenScopes = new Set(typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : []);
	const scopes = new Set<GatewayScope>(client.scopes.filter(s => tokenScopes.has(s)));
	const permitted = scopes.has(scope);
	return { client, permitted, scopes, expires: claims.exp * 1000 };
}

// Optional RFC 7662 opaque token introspection hook (e.g. if tsidp or another approved
// opaque-token IdP is chosen). Enforces the same issuer/audience/subject/client/TTL
// and scope intersection invariants as JWKS verification.
async function introspectOpaque(config: GatewayConfig, token: string, fetchFn: IntrospectFetch) {
	const cfg = config.introspection;
	if (!cfg) return;
	try {
		const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
		const res = await fetchFn(cfg.endpoint, {
			method: "POST",
			redirect: "error",
			signal: AbortSignal.timeout(4000),
			headers: {
				authorization: `Basic ${basic}`,
				accept: "application/json",
				"content-type": "application/x-www-form-urlencoded",
			},
			body: new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
		});
		if (!res.ok) return;
		const contentType = res.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
		if (contentType !== "application/json") return;
		const text = await res.text();
		if (text.length > 16384) return;
		const data = JSON.parse(text) as Record<string, unknown>;
		if (data?.active !== true) return;
		return bindVerifiedClaims(config, data, cfg.profile);
	} catch { return; }
}

export function verifier(
	config: GatewayConfig,
	keys = config.jwksUri ? createRemoteJWKSet(new URL(config.jwksUri), {
		timeoutDuration: 4000, cooldownDuration: 30000, cacheMaxAge: 300000,
	}) : undefined,
	introspectFetch: IntrospectFetch = fetch,
) {
	return async (authorization?: string) => {
		const jwtToken = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization ?? "")?.[1];
		if (jwtToken && keys) {
			if (jwtToken.length > 8192) return;
			try {
				const { payload } = await jwtVerify(jwtToken, keys, {
					algorithms: ["RS256", "ES256"], typ: "at+jwt", issuer: config.issuer, audience: config.resource,
					requiredClaims: ["exp", "iat", "sub", "client_id"], maxTokenAge: 3600,
				});
				if (!payload.iat) return;
				return bindVerifiedClaims(config, payload);
			} catch { return; }
		}
		const opaqueToken = /^Bearer ([A-Za-z0-9._~+/=-]{20,2048})$/i.exec(authorization ?? "")?.[1];
		if (opaqueToken && config.introspection) {
			return introspectOpaque(config, opaqueToken, introspectFetch);
		}
		return;
	};
}
