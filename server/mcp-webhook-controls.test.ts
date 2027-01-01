import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { putJobRun } from "./runs.ts";
import { listener } from "./scoped-mcp.ts";

test("authenticated HTTP webhook controls and listener-owned delivery across both profiles", async t => {
	const home = mkdtempSync(tmpdir() + "/log-hooks-");
	const db = new DatabaseSync(home + "/log.sqlite");
	db.exec("CREATE TABLE entries(id,conversation_id,commit_seq,record)");
	const env = { ...process.env };
	process.env.LOG_MCP_EVENTS = process.env.LOG_MCP_WEBHOOKS = process.env.LOG_MCP_JOB_EVENTS = "1";
	const url = "https://receiver.example/cb";
	const keys = ["standard", "openai", "read"].map(app => ({ app, key: randomBytes(32).toString("hex") }));
	writeFileSync(home + "/mcp-grants.json", JSON.stringify(keys.map(({ app, key }) => ({
		app, sha256: createHash("sha256").update(key).digest("hex"), threads: [1,2],
		...(app !== "read" && { webhooks: { profile: app, urls: [url, url + "/failed"], threads: [1] } }),
	}))));
	const posts: string[] = [];
	let revoke = false;
	const http = listener({ home } as any, () => {
		if (revoke) writeFileSync(home + "/mcp-grants.json", "[]");
		return { root: 1, rooms: [{ id: 2 }, { id: 3 }], artifacts: [] };
	}, db, async req => {
		if (req.url.endsWith("/failed")) return { status: 200, body: '{"challenge":"incorrect"}' };
		if (JSON.parse(req.body).type !== "verification") posts.push(req.body);
		return { status: 200, body: req.body };
	});
	t.after(async () => {
		await new Promise<void>(resolve => http.close(() => resolve()));
		db.close();
		for (const key of ["LOG_MCP_EVENTS", "LOG_MCP_WEBHOOKS", "LOG_MCP_JOB_EVENTS"]) {
			if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
		}
		rmSync(home, { recursive: true });
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const endpoint = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	const name = "message.created";
	const secret = "whsec_" + randomBytes(32).toString("base64");
	const contracts = new Map<string, unknown>();
	const sub = { name, arguments: { thread: 1 }, delivery: { mode: "webhook", url, secret } };
	for (const [i, modern] of [[0,true], [1,true], [1,false], [2,true]] as const) {
		const rpc = async (method: string, params: object, denied = false) => {
			const version = "2026-07-28";
			const _meta = { "io.modelcontextprotocol/protocolVersion": version,
				"io.modelcontextprotocol/clientCapabilities": i === 0 ? { extensions: { "io.modelcontextprotocol/events": {} } } : {} };
			const r = await fetch(endpoint, { method: "POST", headers: {
				authorization: "Bearer " + keys[i].key, accept: "application/json, text/event-stream", "content-type": "application/json",
				...(modern && { "MCP-Protocol-Version": version, "Mcp-Method": method, ...("name" in params && { "Mcp-Name": String(params.name) }) }),
			}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, ...(modern && { _meta }) } }) });
			const raw = await r.text();
			assert.ok(!raw.includes(secret));
			assert.doesNotMatch(raw, /other-job|private-result/);
			const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
			if (denied) assert.ok(data.error, raw); else assert.ok(data.result, raw);
			return denied ? data.error : data.result;
		};
		const info = modern ? await rpc("server/discover", {}) : await rpc("initialize", {
			protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" },
		});
		assert.equal(!!info.capabilities.events, i === 1);
		assert.equal(!!info.capabilities.extensions?.["io.modelcontextprotocol/events"], i !== 1);
		const list = await rpc("events/list", {});
		assert.deepEqual(list.events[0].delivery, i === 1 ? ["webhook"] : i === 0 ? ["poll","webhook"] : ["poll"]);
		for (const type of ["message.created", "artifact.version_created"]) {
			const event = list.events.find((e: { name: string }) => e.name === type);
			const contract = [event.inputSchema, event.payloadSchema].map(({ properties, required, additionalProperties }) =>
				({ properties, required, additionalProperties }));
			if (i === 0) contracts.set(type, contract);
			else assert.deepEqual(contract, contracts.get(type));
		}
		const jobs = list.events.find((e: { name: string }) => e.name === "job.status_changed");
		if (i === 1) assert.equal(jobs, undefined);
		else assert.deepEqual(jobs.delivery, ["poll"]);
		if (i === 0) {
			const poll = { name: jobs.name, arguments: { thread: 1 } };
			const { cursor } = await rpc("events/poll", poll);
			putJobRun({ id: "sample", from: 1, outcome: "running", result: "private-result" }, home);
			putJobRun({ id: "other-job", from: 3, outcome: "FAILED" }, home);
			putJobRun({ id: "sample", from: 1, outcome: "DONE" }, home);
			const page = await rpc("events/poll", { ...poll, cursor, maxEvents: 1 });
			assert.deepEqual(page.events.map((e: any) => e.data), [{ thread: 1, changeSeq: 1, jobId: "sample", status: "running" }]);
			assert.ok(page.hasMore);
			assert.deepEqual(await rpc("events/poll", { ...poll, cursor, maxEvents: 1 }), page);
			const next = await rpc("events/poll", { ...poll, cursor: page.cursor });
			assert.equal(next.events[0].data.status, "DONE");
			assert.deepEqual((await rpc("events/poll", { ...poll, cursor: next.cursor })).events, []);
			await rpc("events/poll", { ...poll, arguments: { thread: 3 } }, true);
			await rpc("events/subscribe", { ...sub, name: jobs.name }, true);
			assert.equal((db.prepare("SELECT count(*) AS n FROM entries").get() as { n: number }).n, 0);
			const grants = readFileSync(home + "/mcp-grants.json");
			revoke = true;
			await rpc("events/poll", { ...poll, cursor }, true);
			revoke = false;
			writeFileSync(home + "/mcp-grants.json", grants);
		}
		await rpc("events/subscribe", { ...sub, arguments: { thread: 2 } }, true);
		if (i === 2) { await rpc("events/subscribe", sub, true); continue; }
		const failure = await rpc("events/subscribe", { ...sub, delivery: { ...sub.delivery, url: url + "/failed" } }, true);
		assert.equal(failure.code, i === 1 ? -32015 : -32027);
		assert.equal(failure.data.reason, "challenge_failed");
		const result = await rpc("events/subscribe", sub);
		assert.ok(result.id && result.cursor && result.refreshBefore);
		assert.equal((await rpc("events/subscribe", sub)).id, result.id);
		if (!modern) await rpc("events/unsubscribe", { name, arguments: sub.arguments, delivery: { mode: "webhook", url } });
	}
	db.exec(`INSERT INTO entries VALUES(1,1,1,'{"kind":"log.user","data":{"text":"hidden"}}')`);
	// A busy runner can complete an empty sweep before the fixture insert.
	// Allow the full 5s idle interval plus scheduler and CI contention.
	const deadline = performance.now() + 12000;
	while (!posts.length && performance.now() < deadline) await wait(100);
	assert.equal(posts.length, 1);
	assert.doesNotMatch(posts[0], /hidden/);
	assert.equal(JSON.parse(posts[0]).data.entityId, 1);
});
