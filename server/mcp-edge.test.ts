import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createRemoteJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { edgeConfig, loadEdgeConfig, mcpEdge, readPrivateJson, SYNTHETIC_CANARY_ACK, SYNTHETIC_CANARY_ENV } from "./mcp-edge.ts";
import { gateway } from "./mcp-gateway.ts";
import { listener } from "./scoped-mcp.ts";
import { revokeSyntheticCanary, startSyntheticCanary } from "../scripts/mcp-synthetic-canary.ts";

async function bind(server: Server) {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return (server.address() as { port: number }).port;
}

function httpCall(port: number, opts: {
	method: string;
	path: string;
	host: string;
	headers?: Record<string, string>;
	body?: string;
}) {
	return new Promise<{ status: number; raw: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
		const req = request({
			hostname: "127.0.0.1",
			port,
			method: opts.method,
			path: opts.path,
			headers: { host: opts.host, ...opts.headers },
		}, res => {
			let raw = "";
			res.setEncoding("utf8").on("data", p => { raw += p; }).on("end", () =>
				resolve({ status: res.statusCode!, raw, headers: res.headers }));
		});
		req.on("error", reject);
		if (opts.body !== undefined) req.end(opts.body); else req.end();
	});
}

test("mcp-edge enforces deny-all allowlist, header stripping, host pinning, body/timeout limits, and OAuth RS parity", async t => {
	const dir = mkdtempSync(tmpdir() + "/mcp-edge-oauth-");
	const servers: Server[] = [];
	const db = new DatabaseSync(":memory:");
	t.after(() => {
		for (const s of servers) s.close();
		db.close();
		rmSync(dir, { recursive: true, force: true });
	});

	// Config validation: rejects ports 4747/4748, localhost, non-0600 file, missing canary ack.
	const cfgPath = dir + "/edge.json";
	writeFileSync(cfgPath, JSON.stringify({ hostname: "mcp-edge.example.ts.net" }), { mode: 0o600 });
	assert.equal(loadEdgeConfig(cfgPath).mode, "oauth-rs");
	chmodSync(cfgPath, 0o644);
	assert.throws(() => loadEdgeConfig(cfgPath));
	for (const bad of [
		{ hostname: "mcp-edge.example.ts.net", upstreamPort: 4747 },
		{ hostname: "mcp-edge.example.ts.net", upstreamPort: 4748 },
		{ hostname: "localhost" },
		{ hostname: "mcp-edge.example.ts.net", mode: "synthetic-bearer-canary" },
	]) assert.equal(edgeConfig.safeParse(bad).success, false);

	// 1. Mock upstream to verify deny-all isolation, header stripping, body/timeout/redirect caps.
	let upstreamHits = 0;
	let lastHeaders: Record<string, string | string[] | undefined> = {};
	let fault: "none" | "redirect" | "slow" | "oversize" = "none";
	const mockUpstream = createServer((req, res) => {
		upstreamHits++;
		lastHeaders = { ...req.headers };
		if (fault === "redirect") { res.writeHead(302, { Location: "http://127.0.0.1:4747/api/health" }).end(); return; }
		if (fault === "slow") { setTimeout(() => { if (!res.destroyed) res.writeHead(200).end("{}"); }, 250); return; }
		if (fault === "oversize") { res.writeHead(200, { "Content-Type": "application/json" }).end("x".repeat(1024 * 1024 + 16)); return; }
		res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
	});
	servers.push(mockUpstream);
	const mockPort = await bind(mockUpstream);

	const host = "mcp-edge.example.ts.net";
	const edge = mcpEdge({
		hostname: host,
		mode: "oauth-rs",
		listenPort: 5560,
		upstreamPort: mockPort,
		forwardMcpProtocolHeaders: false,
		allowLoopbackHost: false,
	}, { upstreamTimeoutMs: 80 });
	servers.push(edge);
	const edgePort = await bind(edge);

	// Disallowed paths and encoded traversals -> 404 without touching upstream.
	for (const p of [
		"/", "/api/health", "/api/threads", "/health", "/mcp/", "/mcp/sub", "/mcp?token=x",
		"/mcp/%2e%2e/api/health", "/..%2fmcp", "/.well-known/openid-configuration",
		"/.well-known/oauth-protected-resource?x=1",
	]) {
		assert.equal((await httpCall(edgePort, { method: "GET", path: p, host })).status, 404, p);
	}
	// Wrong methods on allowed paths -> 405 with Allow without touching upstream.
	for (const [m, p, allow] of [
		["POST", "/.well-known/oauth-protected-resource", "GET"],
		["POST", "/.well-known/oauth-protected-resource/mcp", "GET"],
		["GET", "/mcp", "POST"],
		["PUT", "/mcp", "POST"],
		["DELETE", "/mcp", "POST"],
	] as const) {
		const r = await httpCall(edgePort, { method: m, path: p, host, headers: { "content-type": "application/json" }, body: "{}" });
		assert.equal(r.status, 405);
		assert.equal(r.headers.allow, allow);
	}
	// Origin and wrong Host -> 403 without touching upstream.
	assert.equal((await httpCall(edgePort, {
		method: "POST", path: "/mcp", host,
		headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}",
	})).status, 403);
	assert.equal((await httpCall(edgePort, { method: "GET", path: "/.well-known/oauth-protected-resource/mcp", host: "other.example" })).status, 403);
	assert.equal(upstreamHits, 0);

	// Allowed GET well-known strips Authorization, forwarding, Cookie, and all Mcp-* headers.
	const wk = await httpCall(edgePort, {
		method: "GET", path: "/.well-known/oauth-protected-resource/mcp", host,
		headers: {
			authorization: "Bearer should-strip",
			"x-forwarded-for": "1.2.3.4",
			"x-forwarded-host": "spoof.example",
			forwarded: "for=1.2.3.4",
			"x-real-ip": "1.2.3.4",
			"x-log-app": "spoof",
			cookie: "sid=1",
			"mcp-protocol-version": "2026-07-28",
			"mcp-method": "tools/call",
			"mcp-name": "thread_tree",
			"mcp-session-id": "spoof",
		},
	});
	assert.equal(wk.status, 200);
	assert.equal(lastHeaders.host, host);
	for (const h of ["authorization", "origin", "x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip", "x-log-app", "cookie", "mcp-protocol-version", "mcp-method", "mcp-name", "mcp-session-id"]) {
		assert.equal(lastHeaders[h], undefined, `leaked ${h}`);
	}

	// Allowed POST /mcp strips forwarding/Cookie/Mcp-* by default, enforces 32 KiB body & media type, and fails closed on redirect/timeout/oversize.
	const postOk = await httpCall(edgePort, {
		method: "POST", path: "/mcp", host,
		headers: {
			authorization: "Bearer token-12345678901234567890",
			"content-type": "application/json",
			"x-forwarded-for": "10.0.0.1",
			"mcp-method": "tools/call",
			"mcp-session-id": "spoof",
		},
		body: "{}",
	});
	assert.equal(postOk.status, 200);
	assert.equal(lastHeaders["x-forwarded-for"], undefined);
	assert.equal(lastHeaders["mcp-method"], undefined);
	assert.equal(lastHeaders["mcp-session-id"], undefined);
	assert.equal((await httpCall(edgePort, { method: "POST", path: "/mcp", host, headers: { "content-type": "application/json" }, body: "a".repeat(33000) })).status, 413);
	assert.equal((await httpCall(edgePort, { method: "POST", path: "/mcp", host, headers: { "content-type": "application/json", "content-encoding": "gzip" }, body: "{}" })).status, 415);
	assert.equal((await httpCall(edgePort, { method: "POST", path: "/mcp", host, headers: { "content-type": "text/plain" }, body: "{}" })).status, 415);
	for (const f of ["redirect", "slow", "oversize"] as const) {
		fault = f;
		assert.equal((await httpCall(edgePort, { method: "POST", path: "/mcp", host, headers: { "content-type": "application/json" }, body: "{}" })).status, 502, f);
	}

	// 2. Full OAuth 2.1 RS stack through mcpEdge -> PR #12 gateway -> real scoped-mcp listener.
	const localToken = randomBytes(32).toString("hex");
	const grantsFile = dir + "/mcp-grants.json";
	writeFileSync(grantsFile, JSON.stringify([{
		app: "edge-ro",
		threads: [2],
		sha256: createHash("sha256").update(localToken).digest("hex"),
	}]), { mode: 0o600 });
	const backend = listener({ home: dir } as any, () => ({ root: 1, rooms: [{ id: 2, title: "edge-synth" }], artifacts: [] }), db);
	servers.push(backend);
	const backendPort = await bind(backend);

	const { publicKey, privateKey } = await generateKeyPair("ES256");
	const jwk = await exportJWK(publicKey);
	const issuerSrv = createServer((_, res) => res.end(JSON.stringify({ keys: [jwk] })));
	servers.push(issuerSrv);
	const jwksPort = await bind(issuerSrv);

	const resource = `https://${host}/mcp`;
	const gw = gateway({
		resource,
		issuer: "https://issuer.example/",
		jwksUri: "https://issuer.example/keys",
		listenPort: 5561,
		backendPort,
		grantsFile,
		clients: [{ app: "edge-ro", clientId: "client-edge", subject: "owner-edge", localToken, scopes: ["log.read"] }],
	}, createRemoteJWKSet(new URL(`http://127.0.0.1:${jwksPort}/keys`)));
	servers.push(gw);
	const gwPort = await bind(gw);

	const oauthEdge = mcpEdge({
		hostname: host,
		mode: "oauth-rs",
		listenPort: 5562,
		upstreamPort: gwPort,
		forwardMcpProtocolHeaders: false,
		allowLoopbackHost: false,
	});
	servers.push(oauthEdge);
	const oauthEdgePort = await bind(oauthEdge);

	const jwt = await new SignJWT({ client_id: "client-edge", scope: "log.read", sub: "owner-edge" })
		.setIssuer("https://issuer.example/").setAudience(resource).setIssuedAt().setExpirationTime("5m")
		.setProtectedHeader({ alg: "ES256", typ: "at+jwt" }).sign(privateKey);

	// 401 discovery preserved through edge.
	const unauth = await httpCall(oauthEdgePort, {
		method: "POST", path: "/mcp", host, headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "thread_tree", arguments: {} } }),
	});
	assert.equal(unauth.status, 401);
	assert.match(String(unauth.headers["www-authenticate"]), /resource_metadata="https:\/\/mcp-edge\.example\.ts\.net\/\.well-known\/oauth-protected-resource\/mcp"/);

	// Valid OAuth read succeeds; write still fails with PR #12's 403 insufficient_scope.
	const readRes = await httpCall(oauthEdgePort, {
		method: "POST", path: "/mcp", host,
		headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "thread_tree", arguments: {} } }),
	});
	assert.equal(readRes.status, 200);
	assert.match(readRes.raw, /edge-synth/);

	const writeRes = await httpCall(oauthEdgePort, {
		method: "POST", path: "/mcp", host,
		headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
		body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "message_submit", arguments: {} } }),
	});
	assert.equal(writeRes.status, 403);
	assert.match(String(writeRes.headers["www-authenticate"]), /scope="log\.write", error="insufficient_scope"/);
});

test("isolated synthetic canary harness enforces fail-closed denial, scoped synthetic read/write/events, per-agent revoke, and TTL auto-shutdown", async t => {
	const stateDir = mkdtempSync(tmpdir() + "/mcp-synth-canary-");
	const host = "mcp-canary.example.ts.net";
	let killSwitch = "1";
	const getenv = (k: string) => (k === SYNTHETIC_CANARY_ENV ? killSwitch : undefined);

	// Refuses to start when env kill-switch is unset.
	await assert.rejects(startSyntheticCanary({
		stateDir,
		hostname: host,
		edgePort: 0,
		backendPort: 0,
		getenv: () => undefined,
	}), /LOG_MCP_EDGE_SYNTHETIC_BEARER=1/);

	const canary = await startSyntheticCanary({
		stateDir,
		hostname: host,
		edgePort: 0,
		backendPort: 0,
		ttlMs: 60_000,
		allowSend: true,
		forwardMcpProtocolHeaders: true,
		getenv,
	});
	t.after(async () => {
		await canary.stop();
		rmSync(stateDir, { recursive: true, force: true });
	});

	// Private token/grant/state files are strictly mode 0600 inside isolated stateDir.
	for (const f of [canary.canaryStateFile, canary.grantsFile, canary.tokensFile]) {
		assert.equal(statSync(f).mode & 0o777, 0o600);
	}
	const tokens = readPrivateJson(canary.tokensFile) as Record<string, { bearer: string }>;
	const dotTok = tokens["dot-canary"].bearer;
	const duetTok = tokens["duet-canary"].bearer;
	const museTok = tokens["muse-canary"].bearer;
	assert.equal(new Set([dotTok, duetTok, museTok]).size, 3);

	const rpc = async (token: string, method: string, params: object = {}, extraHeaders: Record<string, string> = {}) => {
		const r = await httpCall(canary.edgePort, {
			method: "POST",
			path: "/mcp",
			host,
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...(token ? { authorization: `Bearer ${token}` } : {}),
				...extraHeaders,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		return r;
	};
	const parseResult = (raw: string) => JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw).result;

	// 1. Fail-closed checks: unauth 401, invalid token 401, other paths 404/405, well-known disabled 404.
	assert.equal((await rpc("", "tools/call", { name: "thread_tree", arguments: {} })).status, 401);
	assert.equal((await rpc("invalid_token_0123456789abcdef", "tools/call", { name: "thread_tree", arguments: {} })).status, 401);
	assert.equal((await httpCall(canary.edgePort, { method: "GET", path: "/.well-known/oauth-protected-resource/mcp", host })).status, 404);
	assert.equal((await httpCall(canary.edgePort, { method: "GET", path: "/api/health", host })).status, 404);
	assert.equal((await httpCall(canary.edgePort, { method: "GET", path: "/mcp", host })).status, 405);

	const original = readFileSync(canary.grantsFile, "utf8");
	const rows = JSON.parse(original) as { app: string }[];
	writeFileSync(canary.grantsFile, JSON.stringify(rows.map(row => row.app === "dot-canary" ? { ...row, tier: "principal-admin" } : row)));
	assert.equal((await rpc(dotTok, "tools/list")).status, 401);
	writeFileSync(canary.grantsFile, original);

	// 2. Valid synthetic reads: thread_tree, history_search, entry_read return ONLY synthetic thread; ungranted/real thread IDs denied.
	const tree = parseResult((await rpc(dotTok, "tools/call", { name: "thread_tree", arguments: {} })).raw).structuredContent;
	assert.deepEqual(tree.threads, [{ id: canary.syntheticThreadId, title: "Synthetic MCP Canary", kind: "room", address: "synthetic-mcp-canary" }]);

	const search = parseResult((await rpc(museTok, "tools/call", {
		name: "history_search", arguments: { thread: canary.syntheticThreadId, query: "Synthetic MCP canary" },
	})).raw).structuredContent;
	assert.equal(search.matches.length, 1);
	assert.equal(search.matches[0].id, canary.seededEntryId);

	const readSeed = parseResult((await rpc(duetTok, "tools/call", {
		name: "entry_read", arguments: { thread: canary.syntheticThreadId, id: canary.seededEntryId },
	})).raw).structuredContent;
	assert.equal(readSeed.role, "user");
	assert.match(readSeed.text, /no real user history/);

	// Ungranted/real thread IDs (root + arbitrary high IDs) are denied with Unavailable.
	for (const deniedThread of [canary.rootThreadId, 999999]) {
		const denied = parseResult((await rpc(dotTok, "tools/call", {
			name: "history_search", arguments: { thread: deniedThread, query: "a" },
		})).raw);
		assert.equal(denied.isError, true);
	}

	// 3. Scoped attributed synthetic write + events/poll inside isolated synthetic DB only.
	const version = "2026-07-28";
	const eventsMeta = {
		"io.modelcontextprotocol/protocolVersion": version,
		"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
	};
	const evHeaders = { "mcp-protocol-version": version, "mcp-method": "events/poll", "mcp-name": "message.created" };
	const initPoll = parseResult((await rpc(duetTok, "events/poll", {
		_meta: eventsMeta, name: "message.created", arguments: { thread: canary.syntheticThreadId },
	}, evHeaders)).raw);
	const dotInitPoll = parseResult((await rpc(dotTok, "events/poll", {
		_meta: eventsMeta, name: "message.created", arguments: { thread: canary.syntheticThreadId },
	}, evHeaders)).raw);

	const submit = parseResult((await rpc(dotTok, "tools/call", {
		name: "message_submit",
		arguments: { thread: canary.syntheticThreadId, nonce: "c1", kind: "send", text: "Hello Duet on synthetic DB" },
	})).raw).structuredContent;
	assert.equal(submit.acceptance, "submitted");
	assert.ok(submit.entry);

	// Anti-self-trigger: dot-canary poll skips its own entry; duet-canary poll receives it and replies.
	const dotSelfPoll = parseResult((await rpc(dotTok, "events/poll", {
		_meta: eventsMeta, name: "message.created", arguments: { thread: canary.syntheticThreadId }, cursor: dotInitPoll.cursor,
	}, evHeaders)).raw);
	assert.deepEqual(dotSelfPoll.events, []);

	const duetPoll = parseResult((await rpc(duetTok, "events/poll", {
		_meta: eventsMeta, name: "message.created", arguments: { thread: canary.syntheticThreadId }, cursor: initPoll.cursor,
	}, evHeaders)).raw);
	assert.equal(duetPoll.events.length, 1);
	assert.equal(duetPoll.events[0].data.entityId, submit.entry);

	const duetRead = parseResult((await rpc(duetTok, "tools/call", {
		name: "entry_read", arguments: { thread: canary.syntheticThreadId, id: submit.entry },
	})).raw).structuredContent;
	assert.equal(duetRead.role, "third_person");
	assert.equal(duetRead.by, "MCP app dot-canary / send");

	const reply = parseResult((await rpc(duetTok, "tools/call", {
		name: "message_submit",
		arguments: { thread: canary.syntheticThreadId, nonce: "d1", kind: "reply", replyTo: submit.entry, text: "Duet synthetic ack" },
	})).raw).structuredContent;
	assert.equal(reply.acceptance, "submitted");

	// 4. Per-principal instant revocation: revoking dot-canary blocks dot immediately while duet stays active.
	const rev = revokeSyntheticCanary(stateDir, "dot-canary");
	assert.deepEqual(rev.revokedApps, ["dot-canary"]);
	assert.equal((await rpc(dotTok, "tools/call", { name: "thread_tree", arguments: {} })).status, 401);
	assert.equal((await rpc(duetTok, "tools/call", { name: "thread_tree", arguments: {} })).status, 200);
	const grantsAfterDotRevoke = JSON.parse(readFileSync(canary.grantsFile, "utf8")) as Array<{ app: string }>;
	assert.ok(!grantsAfterDotRevoke.some(g => g.app === "dot-canary"));

	// 5. Env kill-switch immediately returns 503 for all remaining principals.
	killSwitch = "0";
	assert.equal((await rpc(duetTok, "tools/call", { name: "thread_tree", arguments: {} })).status, 503);
	killSwitch = "1";

	// 6. TTL auto-shutdown + full bearer-grant & private-token cleanup on expiry.
	const shortDir = mkdtempSync(tmpdir() + "/mcp-synth-ttl-");
	t.after(() => rmSync(shortDir, { recursive: true, force: true }));
	const shortCanary = await startSyntheticCanary({
		stateDir: shortDir,
		hostname: host,
		edgePort: 0,
		backendPort: 0,
		ttlMs: 120,
		ttlCheckIntervalMs: 30,
		getenv,
	});
	await shortCanary.stopped;
	const stateAfter = JSON.parse(readFileSync(shortCanary.canaryStateFile, "utf8")) as { enabled: boolean; principals: Array<{ enabled: boolean }> };
	const grantsAfter = JSON.parse(readFileSync(shortCanary.grantsFile, "utf8")) as unknown[];
	assert.equal(stateAfter.enabled, false);
	assert.ok(stateAfter.principals.every(p => !p.enabled));
	assert.deepEqual(grantsAfter, []);
	assert.equal(existsSync(shortCanary.tokensFile), false);
});
