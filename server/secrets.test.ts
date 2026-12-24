import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadVapidKeys, startPush } from "./push.ts";
import { hasSecretSync, readSecret, readSecretSync, secretEnvName, secrets, writeSecretSync } from "./secrets.ts";

test("secretEnvName normalizes service and optional account names", () => {
	assert.equal(secretEnvName("log-deadman-token"), "LOG_SECRET_LOG_DEADMAN_TOKEN");
	assert.equal(secretEnvName("typesafe", "jev"), "LOG_SECRET_TYPESAFE_JEV");
});

test("readSecret/readSecretSync/hasSecretSync honor LOG_SECRET_* overrides and skip macOS Keychain on non-darwin", async () => {
	const env = {
		LOG_SECRET_LOG_DEADMAN_TOKEN: "  tok-123  ",
		LOG_SECRET_TYPESAFE_JEV: "jev-scoped",
		LOG_SECRET_TYPESAFE: "ts-fallback",
	};
	assert.equal(readSecretSync("log-deadman-token", { platform: "linux", env }), "tok-123");
	assert.equal(await readSecret("log-deadman-token", { platform: "linux", env }), "tok-123");
	assert.equal(hasSecretSync("log-deadman-token", { platform: "linux", env }), true);

	assert.equal(readSecretSync("typesafe", { account: "jev", platform: "linux", env }), "jev-scoped");
	assert.equal(readSecretSync("typesafe", { account: "other", platform: "linux", env }), "ts-fallback");

	assert.equal(readSecretSync("missing-secret", { platform: "linux", env }), undefined);
	assert.equal(await readSecret("missing-secret", { platform: "linux", env }), undefined);
	assert.equal(hasSecretSync("missing-secret", { platform: "linux", env }), false);
	assert.throws(() => writeSecretSync("missing-secret", "val", { platform: "linux" }), /unavailable on this platform/);
});

test("loadVapidKeys and startPush persist a mode-0600 key file when Keychain is unavailable (non-darwin path)", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-push-file-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));

	const first = loadVapidKeys({ home, keyStore: "file" });
	const second = loadVapidKeys({ home, keyStore: "file" });
	assert.equal(second.d, first.d);
	assert.equal(Buffer.compare(second.publicKey, first.publicKey), 0);
	assert.equal(statSync(join(home, "vapid.key")).mode & 0o777, 0o600);

	const push = startPush({ home, keyStore: "file" });
	let payload: unknown;
	const handled = await push.handle(
		{ method: "GET", headers: {} } as IncomingMessage,
		{} as ServerResponse,
		new URL("http://localhost/api/push/key"),
		{
			json: (_req, _res, data) => {
				payload = data;
			},
			body: async () => "",
		},
	);
	assert.equal(handled, true);
	assert.deepEqual(payload, { key: first.publicKey.toString("base64url") });
});

test("secrets HTTP handler lists entries and enforces same-origin header on mutations", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-secrets-http-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const handle = secrets(home);

	let listed: unknown;
	const okGet = await handle(
		{ method: "GET", headers: {} } as IncomingMessage,
		{} as ServerResponse,
		new URL("http://localhost/api/secrets"),
		{
			json: (_req, _res, value) => {
				listed = value;
			},
		},
	);
	assert.equal(okGet, true);
	assert.deepEqual(listed, { secrets: [] });

	let status = 0;
	let ended = "";
	const res = {
		writeHead(code: number) {
			status = code;
			return this;
		},
		end(chunk = "") {
			ended = String(chunk);
		},
	} as unknown as ServerResponse;
	const denied = await handle(
		{ method: "POST", headers: { host: "localhost:4747" } } as IncomingMessage,
		res,
		new URL("http://localhost/api/secrets"),
		{ json: () => {} },
	);
	assert.equal(denied, true);
	assert.equal(status, 403);
	assert.match(ended, /not from the page/);
});
