import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { callbackUrl, callbackUrlPrefix, challenge, matchesCallbackPrefix, signed, signingSecret, transport } from "./mcp-callback.ts";

test("webhook targets and callback prefixes are canonical HTTPS and keys are bounded", () => {
	for (const url of ["http://receiver.example/", "https://127.1/", "https://user@receiver.example/", "https://[::1]/",
		"https://x.local/", "https://localhost/", "https://receiver.example/#x", "https://receiver.example:443/"])
		assert.equal(callbackUrl.safeParse(url).success, false);
	for (const prefix of [
		"https://receiver.example/",
		"https://receiver.example/cb",
		"https://receiver.example/cb/?x=1",
		"https://receiver.example/cb/#frag",
		"http://receiver.example/cb/",
		"https://127.0.0.1/cb/",
		"https://localhost/cb/",
		"https://receiver.example/cb/../other/",
	]) assert.equal(callbackUrlPrefix.safeParse(prefix).success, false, prefix);
	const goodPrefix = "https://receiver.example/mcp/callbacks/";
	assert.equal(callbackUrlPrefix.safeParse(goodPrefix).success, true);
	assert.equal(matchesCallbackPrefix("https://receiver.example/mcp/callbacks/run-1", goodPrefix), true);
	assert.equal(matchesCallbackPrefix("https://receiver.example/mcp/callbacks/a/b?k=1", goodPrefix), true);
	assert.equal(matchesCallbackPrefix("https://receiver.example/mcp/callbacks-evil/run-1", goodPrefix), false);
	assert.equal(matchesCallbackPrefix("https://other.example/mcp/callbacks/run-1", goodPrefix), false);
	for (const tricky of [
		"https://receiver.example/mcp/callbacks/%2e%2e/admin",
		"https://receiver.example/mcp/callbacks/..%2fadmin",
		"https://receiver.example/mcp/callbacks/%5cadmin",
		"https://receiver.example/mcp/callbacks/a%00b",
		"https://receiver.example/mcp/callbacks/../admin",
		"http://receiver.example/mcp/callbacks/run-1",
	]) assert.equal(matchesCallbackPrefix(tricky, goodPrefix), false, tricky);
	assert.equal(callbackUrlPrefix.safeParse("https://receiver.example/mcp/%2e%2e/").success, false);
	for (const n of [23,24,32,64,65]) assert.equal(signingSecret.safeParse("whsec_" + randomBytes(n).toString("base64")).success, n >= 24 && n <= 64);
});

test("Standard Webhooks signs exact bytes and requires a successful challenge echo", async () => {
	const key = randomBytes(32);
	const to = { id: "sub_test", url: "https://receiver.example/cb", secret: "whsec_" + key.toString("base64") };
	const body = '{"x":"☃"}';
	const h = signed(to, "msg_1", body, 12000).headers;
	assert.equal(h["webhook-signature"], "v1," + createHmac("sha256", key).update("msg_1.12." + body).digest("base64"));
	const signal = AbortSignal.timeout(5000);
	await challenge(to, async req => ({ status: 200, body: req.body }), signal);
	for (const status of [302, 403, 200]) await assert.rejects(challenge(to, async req => ({
		status, body: status === 200 ? "{}" : req.body,
	}), signal), /Verification failed/);
	// The SDK rejects literal special-purpose addresses (including Tailscale/CGNAT 100.64.0.0/10, IPv4-mapped IPv6, and NAT64 64:ff9b::/96) before opening a socket.
	const send = transport();
	for (const ip of ["127.0.0.1", "169.254.169.254", "[::1]", "10.0.0.1", "100.64.0.1", "[::ffff:100.64.0.1]", "[64:ff9b::100.64.0.1]", "[64:ff9b:1::1]"]) {
		assert.deepEqual(await send({ ...signed({ ...to, url: "https://" + ip + "/" }, "msg_1", body, 12000), signal }),
			{ error: "connection_refused" });
	}
});
