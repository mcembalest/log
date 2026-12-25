import test from "node:test";
import assert from "node:assert/strict";
import { createRemoteJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createServer } from "node:http";
import { once } from "node:events";
import { gatewayConfig, grantSnapshot, verifier } from "./mcp-resource-auth.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

test("remote JWKS verifier binds an access token to one issuer, audience, subject and client", async t => {
	const config = gatewayConfig.parse({
		resource: "https://gateway.example/mcp", issuer: "https://issuer.example/", jwksUri: "https://issuer.example/keys",
		listenPort: 5550, backendPort: 5551, grantsFile: "/example/grants.json",
		clients: [{ app: "alpha", clientId: "a", subject: "owner", localToken: "x".repeat(40) }],
	});
	const { publicKey, privateKey } = await generateKeyPair("ES256");
	const jwk = await exportJWK(publicKey);
	const issuer = createServer((req, res) => {
		assert.equal(req.url, "/keys");
		assert.equal(req.headers.authorization, undefined);
		res.end(JSON.stringify({ keys: [jwk] }));
	});
	issuer.listen(0, "127.0.0.1");
	await once(issuer, "listening");
	t.after(() => { issuer.close(); });
	const jwks = new URL("http://127.0.0.1:" + (issuer.address() as {port:number}).port + "/keys");
	assert.equal(gatewayConfig.safeParse({ ...config, jwksUri: jwks.href }).success, false);
	const verify = verifier(config, createRemoteJWKSet(jwks));
	const now = Math.floor(Date.now()/1000);
	const sign = async (overrides = {}, typ = "at+jwt", key = privateKey) => "Bearer " + await new SignJWT({
		iss: config.issuer, aud: config.resource, sub: "owner", client_id: "a", scope: "log.read", iat: now, exp: now+300, ...overrides,
	}).setProtectedHeader({alg:"ES256", typ}).sign(key);
	assert.equal((await verify(await sign()))?.client.app, "alpha");
	assert.equal((await verify(await sign({ scope: "log.read.extra" })))?.permitted, false);
	for (const overrides of [{ exp: now-1 }, { exp: now+4000 }, { exp: undefined }, { nbf: now+100 }, { sub: "other" },
		{ client_id: "b" }, { iss: "https://other.example" }, { aud: [config.resource, "other"] }, { aud: "other" }, { cnf: {} }])
		assert.equal(await verify(await sign(overrides)), undefined);
	assert.equal(await verify(await sign({}, "JWT")), undefined);
	assert.equal(await verify(await sign({}, "at+jwt", (await generateKeyPair("ES256")).privateKey)), undefined);
	assert.equal(gatewayConfig.safeParse({ ...config, clients: [...config.clients, ...config.clients] }).success, false);
});

test("optional scopes require both binding opt-in and token grant, and cap backend grant permissions", async t => {
	const dir = mkdtempSync(tmpdir() + "/mcp-auth-");
	const grantsFile = dir + "/grants.json";
	t.after(() => rmSync(dir, { recursive: true }));
	const tokenA = "a".repeat(40);
	const tokenB = "b".repeat(40);
	const config = gatewayConfig.parse({
		resource: "https://gateway.example/mcp", issuer: "https://issuer.example/", jwksUri: "https://issuer.example/keys",
		listenPort: 5552, backendPort: 5553, grantsFile,
		clients: [
			{ app: "readonly", clientId: "ro", subject: "owner", localToken: tokenA },
			{ app: "bidir", clientId: "bi", subject: "owner", localToken: tokenB, scopes: ["log.read", "log.write", "log.events.webhook"] },
		],
	});
	// Binding scopes must always include log.read and contain no duplicates.
	assert.equal(gatewayConfig.safeParse({ ...config, clients: [{ ...config.clients[0], scopes: ["log.write"] }] }).success, false);
	assert.equal(gatewayConfig.safeParse({ ...config, clients: [{ ...config.clients[0], scopes: ["log.read", "log.read"] }] }).success, false);

	const shaA = createHash("sha256").update(tokenA).digest("hex");
	const shaB = createHash("sha256").update(tokenB).digest("hex");
	writeFileSync(grantsFile, JSON.stringify([
		{ app: "readonly", sha256: shaA, threads: [2], send: [2] },
		{ app: "bidir", sha256: shaB, threads: [2], send: [2], webhooks: { profile: "standard", urlPrefixes: ["https://hooks.example.com/cb/"], threads: [2] } },
	]));
	assert.equal(grantSnapshot(config, config.clients[0]), undefined);
	assert.ok(grantSnapshot(config, config.clients[1]));

	// Read-only binding rejects backend webhook grant even if send is empty.
	writeFileSync(grantsFile, JSON.stringify([
		{ app: "readonly", sha256: shaA, threads: [2], webhooks: { profile: "standard", urls: ["https://hooks.example.com/x"], threads: [2] } },
		{ app: "bidir", sha256: shaB, threads: [2], send: [3] },
	]));
	assert.equal(grantSnapshot(config, config.clients[0]), undefined);
	assert.equal(grantSnapshot(config, config.clients[1]), undefined);

	// Token scopes intersect with binding scopes.
	const { publicKey, privateKey } = await generateKeyPair("ES256");
	const jwk = await exportJWK(publicKey);
	const issuer = createServer((_, res) => res.end(JSON.stringify({ keys: [jwk] })));
	issuer.listen(0, "127.0.0.1");
	await once(issuer, "listening");
	t.after(() => { issuer.close(); });
	const verify = verifier(config, createRemoteJWKSet(new URL("http://127.0.0.1:" + (issuer.address() as { port: number }).port + "/keys")));
	const now = Math.floor(Date.now() / 1000);
	const mint = (clientId: string, scopeStr: string) => new SignJWT({
		iss: config.issuer, aud: config.resource, sub: "owner", client_id: clientId, scope: scopeStr, iat: now, exp: now + 300,
	}).setProtectedHeader({ alg: "ES256", typ: "at+jwt" }).sign(privateKey).then(t => "Bearer " + t);

	const roWithAll = await verify(await mint("ro", "log.read log.write log.events.webhook"));
	assert.equal(roWithAll?.permitted, true);
	assert.deepEqual([...(roWithAll?.scopes ?? [])], ["log.read"]);

	const biReadOnly = await verify(await mint("bi", "log.read"));
	assert.equal(biReadOnly?.permitted, true);
	assert.deepEqual([...(biReadOnly?.scopes ?? [])], ["log.read"]);

	const biFull = await verify(await mint("bi", "log.read log.write log.events.webhook"));
	assert.equal(biFull?.permitted, true);
	assert.deepEqual([...(biFull?.scopes ?? [])], ["log.read", "log.write", "log.events.webhook"]);
});
