import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createRemoteJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { listener } from "./scoped-mcp.ts";
import { gateway } from "./mcp-gateway.ts";
import { loadGatewayConfig } from "./mcp-resource-auth.ts";

async function bind(server: Server) {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return (server.address() as { port: number }).port;
}

test("OAuth discovery and read-only transport through the real scoped Log listener", async t => {
	const home = mkdtempSync(tmpdir() + "/mcp-resource-");
	const grantsFile = home + "/mcp-grants.json";
	const db = new DatabaseSync(":memory:");
	const servers: Server[] = [];
	t.after(() => {
		for (const s of servers) s.close();
		db.close();
		rmSync(home, { recursive: true });
	});
	const clients = ["alpha","beta"].map(app => ({ app, clientId: "client-" + app, subject: "owner-" + app,
		localToken: randomBytes(32).toString("hex") }));
	const grants = clients.map(({ app, localToken }, i) => ({ app, threads: [2+i],
		sha256: createHash("sha256").update(localToken).digest("hex") }));
	const save = (rows: unknown) => writeFileSync(grantsFile, JSON.stringify(rows));
	save(grants);
	const old = process.env.LOG_MCP_EVENTS;
	process.env.LOG_MCP_EVENTS = "1";
	t.after(() => { if (old === undefined) delete process.env.LOG_MCP_EVENTS; else process.env.LOG_MCP_EVENTS = old; });
	db.exec("CREATE TABLE entries(id,conversation_id,commit_seq,record)");
	const harness = { conversation: () => ({ entries() {
		save([grants[1]]);
		return { items: [{ kind: "log.user", id: 4, data: { text: "withdrawn" } }] };
	} }) };
	const backend = listener({ home, harness } as any, () => ({ root: 1, rooms: [{ id: 2, title: "alpha" }, { id: 3, title: "beta" }], artifacts: [] }), db);
	servers.push(backend);
	const backendPort = await bind(backend);
	const { publicKey, privateKey } = await generateKeyPair("ES256");
	const jwk = await exportJWK(publicKey);
	const issuer = createServer((req, res) => {
		assert.equal(req.url, "/keys");
		assert.equal(req.headers.authorization, undefined);
		res.end(JSON.stringify({ keys: [jwk] }));
	});
	servers.push(issuer);
	const keyPort = await bind(issuer);
	const host = "gateway.example";
	const resource = "https://" + host + "/mcp";
	const configPath = home + "/gateway.json";
	writeFileSync(configPath, JSON.stringify({ resource, issuer: "https://issuer.example/",
		jwksUri: "https://issuer.example/keys", listenPort: 5511, backendPort, grantsFile, clients }), { mode: 0o600 });
	const config = loadGatewayConfig(configPath);
	chmodSync(configPath, 0o644);
	assert.throws(() => loadGatewayConfig(configPath));
	const proxy = gateway(config, createRemoteJWKSet(new URL("http://127.0.0.1:" + keyPort + "/keys")));
	servers.push(proxy);
	const port = await bind(proxy);
	const issue = (i: number, scope = "log.read", subject = clients[i].subject) => new SignJWT({
		client_id: clients[i].clientId, scope, sub: subject,
	}).setIssuer(config.issuer).setAudience(resource).setIssuedAt().setExpirationTime("5m").setProtectedHeader({ alg: "ES256", typ: "at+jwt" }).sign(privateKey);
	const [alpha, beta] = await Promise.all([issue(0), issue(1)]);
	const call = (token = "", path = "/mcp", body?: unknown, headers: Record<string,string> = {}) =>
		new Promise<{ status: number; raw: string; challenge?: string }>((resolve, reject) => {
			const req = request({ hostname: "127.0.0.1", port, path, method: body === undefined ? "GET" : "POST",
				headers: { host, "content-type": "application/json", ...(token && { authorization: "Bearer " + token }), ...headers } }, res => {
				let raw = "";
				res.setEncoding("utf8").on("data", part => { raw += part; }).on("end", () =>
					resolve({ status: res.statusCode!, raw, challenge: res.headers["www-authenticate"] }));
			});
			req.on("error", reject);
			req.end(typeof body === "string" ? body : JSON.stringify(body));
		});
	const rpc = (method: string, params = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
	const tree = rpc("tools/call", { name: "thread_tree", arguments: {} });
	const blocked = await call("", "/mcp", tree);
	assert.equal(blocked.status, 401);
	assert.match(blocked.challenge!, /resource_metadata="https:\/\/gateway.example\/.well-known\/oauth-protected-resource\/mcp"/);
	for (const suffix of ["", "/mcp"]) {
		const metadata = await call("", "/.well-known/oauth-protected-resource" + suffix);
		assert.deepEqual(JSON.parse(metadata.raw), { resource, authorization_servers: [config.issuer], bearer_methods_supported: ["header"], scopes_supported: ["log.read"] });
	}
	const wrong = await call(await issue(0,"other"), "/mcp", tree);
	assert.equal(wrong.status, 403);
	assert.match(wrong.challenge!, /insufficient_scope/);
	assert.equal((await call(await issue(0, "log.read", clients[1].subject), "/mcp", tree)).status, 401);
	for (const path of ["/", "/api/mcp", "/api/health", "/mcp?token=x", "/mcp/"]) assert.equal((await call(alpha, path, tree)).status, 404);
	for (const headers of [{ origin: "https://attacker.example" }, { host: "elsewhere.example" }] as Record<string,string>[])
		assert.equal((await call(alpha, "/mcp", tree, headers)).status, 403);
	assert.equal((await call(alpha, "/mcp", "x".repeat(33000))).status, 413);
	assert.equal((await call(alpha, "/mcp", [tree])).status, 403);
	for (const request of [rpc("tools/call", { name: "message_submit" }), rpc("events/subscribe"), rpc("resources/read")])
		assert.equal((await call(alpha, "/mcp", request)).status, 403);
	const result = async (token: string, body: object, headers = {}) => {
		const r = await call(token, "/mcp", body, headers);
		assert.equal(r.status, 200);
		assert.ok(!r.raw.includes(token) && clients.every(c => !r.raw.includes(c.localToken)));
		return JSON.parse(r.raw.match(/^data: (.*)$/m)?.[1] ?? r.raw).result;
	};
	const init = await result(alpha, rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }));
	assert.equal(init.serverInfo.name, "log");
	const version = "2026-07-28";
	const _meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} };
	assert.ok((await result(alpha, rpc("server/discover", { _meta }), { "MCP-Protocol-Version": version, "Mcp-Method": "server/discover" })).capabilities.tools);
	assert.equal((await result(alpha, rpc("tools/list"))).tools.length, 6);
	const eventMeta = { ..._meta, "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } } };
	const poll = (thread: number) => result(alpha, rpc("events/poll", { _meta: eventMeta, name: "message.created", arguments: { thread } }),
		{ "MCP-Protocol-Version": version, "Mcp-Method": "events/poll", "Mcp-Name": "message.created" });
	assert.deepEqual((await poll(2)).events, []);
	assert.equal((await poll(3)), undefined);
	assert.equal((await result(alpha, rpc("tools/call", { ...tree.params, _meta }),
		{ "MCP-Protocol-Version": version, "Mcp-Method": "tools/call", "Mcp-Name": "thread_tree" })).structuredContent.threads[0].id, 2);
	const one = await result(alpha, tree, { "x-forwarded-for": "beta", "x-log-app": "beta" });
	assert.deepEqual(one.structuredContent.threads, [{ id: 2, title: "alpha", kind: "room" }]);
	assert.equal((await result(beta, tree)).structuredContent.threads[0].id, 3);
	assert.ok((await result(alpha, rpc("tools/call", { name: "atlas", arguments: { thread: 3 } }))).isError);
	const withdrawn = await call(alpha, "/mcp", rpc("tools/call", { name: "entry_read", arguments: { thread: 2, id: 4 } }));
	assert.equal(withdrawn.status, 401);
	assert.doesNotMatch(withdrawn.raw, /withdrawn/);
	save([{ ...grants[0], send: [2] }, grants[1]]);
	assert.equal((await call(alpha, "/mcp", tree)).status, 401);
	save([grants[1]]);
	assert.equal((await call(alpha, "/mcp", tree)).status, 401);
	assert.equal((await call(beta, "/mcp", tree)).status, 200);
	for (let i = 0; i < 62; i++) await call(alpha, "/mcp", tree);
	assert.equal((await call(alpha, "/mcp", tree)).status, 429);
	assert.equal((await call(beta, "/mcp", tree)).status, 200);
});
