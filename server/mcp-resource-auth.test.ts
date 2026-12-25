import test from "node:test";
import assert from "node:assert/strict";
import { createRemoteJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createServer } from "node:http";
import { once } from "node:events";
import { gatewayConfig, verifier } from "./mcp-resource-auth.ts";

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
