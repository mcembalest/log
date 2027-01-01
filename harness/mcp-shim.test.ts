// Exercise the exact child entry points from a thread folder outside the release.
// The loopback receiver is a fixture. No ACP agent or Log instance is started.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";

const initialize = (protocolVersion: string) => ({ protocolVersion, capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
const rpc = (id: number | string, method: string, params?: object) => ({ jsonrpc: "2.0", id, method, params });
const result = { content: [{ type: "text", text: "ok" }], structuredContent: { value: 1 } };
const tools = [{ name: "sample", description: "Fixture", inputSchema: { type: "object" } }];

async function fixture(t: TestContext) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "log-stdio-")));
	const release = join(home, "release");
	const dir = join(release, "harness");
	const cwd = join(home, "threads", "17");
	mkdirSync(cwd, { recursive: true });
	mkdirSync(dir, { recursive: true });
	const root = join(import.meta.dirname, "..");
	copyFileSync(join(root, "package.json"), join(release, "package.json"));
	for (const file of ["mcp-shim.ts", "agy-mcp.ts"]) copyFileSync(join(import.meta.dirname, file), join(dir, file));
	symlinkSync(join(root, "node_modules"), join(release, "node_modules"), "junction");
	const token = randomBytes(24).toString("hex");
	const tokenFile = join(home, "token");
	writeFileSync(tokenFile, token + "\n", { mode: 0o600 });
	const calls: unknown[] = [];
	let fail = false;
	const http = createServer(async (req, res) => {
		let text = "";
		for await (const data of req) text += data;
		assert.equal(req.url, "/api/mcp");
		assert.equal(req.method, "POST");
		assert.ok(req.headers["x-log-token"] === token);
		assert.ok(!text.includes(token));
		const body = JSON.parse(text);
		calls.push(body);
		if (fail) return res.writeHead(503).end();
		const response = body.method === "tools/list" ? { tools }
			: body.params.name === "bad" ? { error: "fixture failure" }
			: body.params.name === "stale" ? { ...result, isError: true }
			: result;
		res.end(JSON.stringify(response));
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	t.after(() => { http.close(); rmSync(home, { recursive: true, force: true }); });
	const url = `http://127.0.0.1:${(http.address() as { port: number }).port}/api/mcp`;
	function child(mode: "explicit" | "legacy-env" | "unbound" = "explicit") {
		const legacy = mode === "legacy-env";
		const proc = spawn(process.execPath, [join(dir, legacy ? "agy-mcp.ts" : "mcp-shim.ts")], {
			cwd, timeout: 6000, env: { HOME: home, ...(legacy ? {
				LOG_AGY_URL: url, LOG_AGY_TOKEN_FILE: tokenFile, LOG_AGY_HOME: join(home, "threads"), LOG_AGY_TURN: "old",
			} : {
				LOG_MCP_URL: url, LOG_MCP_TOKEN_FILE: tokenFile, LOG_MCP_HARNESS: "fixture",
				...(mode === "explicit" && { LOG_MCP_THREAD: "23", LOG_MCP_TURN: "turn" }),
			}) },
		});
		const exit = once(proc, "exit");
		t.after(() => { if (proc.exitCode === null) proc.kill(); });
		let stderr = "";
		proc.stderr.on("data", b => { stderr += b; });
		const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
		const write = (m: object | string) => proc.stdin.write((typeof m === "string" ? m : JSON.stringify(m)) + "\n");
		const read = async () => {
			const line = await lines.next();
			assert.ok(!line.done && !line.value.includes(token));
			return JSON.parse(line.value);
		};
		const send = async (m: object) => { write(m); return read(); };
		const close = async () => {
			proc.stdin.end();
			assert.deepEqual(await exit, [0, null]);
			assert.ok(!stderr.includes(token));
		};
		return { write, read, send, close };
	}
	return { child, calls, fail: () => { fail = true; } };
}

test("packaged ACP shim negotiates legacy clients and binds calls to the harness, thread and turn", { timeout: 15000 }, async t => {
	const { child, calls } = await fixture(t);
	for (const version of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
		const c = child();
		const hello = await c.send(rpc(0, "initialize", initialize(version)));
		assert.equal(hello.result.protocolVersion, version);
		assert.deepEqual(hello.result.serverInfo, { name: "log", version: "1.0.0" });
		assert.deepEqual(hello.result.capabilities, { tools: {} });
		c.write({ jsonrpc: "2.0", method: "notifications/initialized" });
		assert.deepEqual((await c.send(rpc(1, "tools/list"))).result, { tools });
		const params = { name: "sample", arguments: { thread: "other", turn: "other", harness: "other", note: "a\nb" } };
		const reply = await c.send(rpc("call", "tools/call", params));
		assert.equal(reply.id, "call");
		assert.deepEqual(reply.result, result);
		const binding = { harness: "fixture", thread: "23", turn: "turn" };
		assert.deepEqual(calls.splice(0), [{ ...binding, method: "tools/list" }, { ...binding, method: "tools/call", params }]);
		await c.close();
	}
});

test("legacy plugin infers its thread from cwd and distinguishes RPC errors from tool errors", { timeout: 8000 }, async t => {
	const { child, calls, fail } = await fixture(t);
	const c = child("legacy-env");
	await c.send(rpc(1, "initialize", initialize("2025-06-18")));
	const call = (id: number, name: string) => c.send(rpc(id, "tools/call", { name }));
	assert.deepEqual((await call(2, "sample")).result, result);
	assert.deepEqual(calls[0], { thread: "17", turn: "old", method: "tools/call", params: { name: "sample" } });
	assert.equal((await call(3, "stale")).result.isError, true);
	assert.equal((await call(4, "bad")).error.code, -32603);
	assert.equal((await c.send(rpc(5, "unknown"))).error.code, -32601);
	fail();
	assert.equal((await c.send(rpc(6, "tools/list"))).error.code, -32603);
	assert.equal((await call(7, "sample")).result.isError, true);
	await c.close();
});

test("July 2026 tagged list and call requests reach the same bound turn", { timeout: 8000 }, async t => {
	const { child, calls } = await fixture(t);
	const c = child();
	const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
	// Check tagged calls independently of support for the server/discover opening.
	assert.deepEqual((await c.send(rpc(1, "tools/list", { _meta }))).result.tools, tools);
	const reply = await c.send(rpc(2, "tools/call", { _meta, name: "sample", arguments: { value: 1 } }));
	assert.deepEqual(reply.result.structuredContent, result.structuredContent);
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[1], {
		method: "tools/call", harness: "fixture", thread: "23", turn: "turn",
		params: { _meta, name: "sample", arguments: { value: 1 } },
	});
	await c.close();
});

test("an unbound child refuses calls without contacting the host", { timeout: 8000 }, async t => {
	const { child, calls } = await fixture(t);
	const c = child("unbound");
	await c.send(rpc(1, "initialize", initialize("2025-11-25")));
	assert.equal((await c.send(rpc(2, "tools/call", { name: "sample" }))).result.isError, true);
	assert.deepEqual(calls, []);
	await c.close();
});

test("malformed stdio input produces a parse error and the next ping still works", { timeout: 8000 }, async t => {
	const { child, calls } = await fixture(t);
	const c = child();
	await c.send(rpc(1, "initialize", initialize("2025-11-25")));
	c.write("{");
	c.write(rpc(2, "ping"));
	assert.deepEqual(await c.read(), { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
	assert.deepEqual(await c.read(), { jsonrpc: "2.0", id: 2, result: {} });
	assert.deepEqual(calls, []);
	await c.close();
});
