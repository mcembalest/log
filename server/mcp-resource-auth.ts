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
export const SCOPES = [scope, writeScope, webhookScope] as const;
export type GatewayScope = (typeof SCOPES)[number];

const binding = z.strictObject({
	app: z.string().regex(/^[a-z0-9_-]{1,64}$/),
	clientId: z.string().min(1).max(1024),
	subject: z.string().min(1).max(512),
	localToken: z.string().regex(/^[a-zA-Z0-9_-]{32,128}$/),
	scopes: z.array(z.enum(SCOPES)).min(1).max(SCOPES.length).default([scope])
		.refine(s => s.includes(scope) && new Set(s).size === s.length),
});
export const gatewayConfig = z.strictObject({
	resource: https.refine(value => new URL(value).pathname === "/mcp"),
	issuer: https,
	jwksUri: https,
	listenPort: port,
	backendPort: port,
	grantsFile: z.string().refine(isAbsolute),
	clients: z.array(binding).min(1).max(3),
}).refine(c => c.listenPort !== c.backendPort &&
	(["clientId", "app", "localToken"] as const).every(k => new Set(c.clients.map(v => v[k])).size === c.clients.length));
export type GatewayConfig = z.infer<typeof gatewayConfig>;
export type Binding = z.infer<typeof binding>;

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
			(g.send !== undefined && (!Array.isArray(g.send) || (!allowWrite && g.send.length) ||
				g.send.some((id: unknown) => !g.threads.includes(id)))) ||
			(!allowWebhook && g.webhooks)) return;
		return JSON.stringify(g);
	} catch { return; }
}

export function verifier(config: GatewayConfig, keys = createRemoteJWKSet(new URL(config.jwksUri), {
	timeoutDuration: 4000, cooldownDuration: 30000, cacheMaxAge: 300000,
})) {
	return async (authorization?: string) => {
		const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization ?? "")?.[1];
		if (!token || token.length > 8192) return;
		try {
			const { payload } = await jwtVerify(token, keys, {
				algorithms: ["RS256", "ES256"], typ: "at+jwt", issuer: config.issuer, audience: config.resource,
				requiredClaims: ["exp", "iat", "sub", "client_id"], maxTokenAge: 3600,
			});
			if (payload.aud !== config.resource || !payload.exp || !payload.iat || payload.exp - payload.iat > 3600 ||
				payload.cnf !== undefined) return;
			const client = config.clients.find(c => c.clientId === payload.client_id && c.subject === payload.sub);
			if (!client) return;
			const tokenScopes = new Set(typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : []);
			const scopes = new Set<GatewayScope>(client.scopes.filter(s => tokenScopes.has(s)));
			const permitted = scopes.has(scope);
			return { client, permitted, scopes, expires: payload.exp * 1000 };
		} catch { return; }
	};
}
