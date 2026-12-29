import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { listener } from "./scoped-mcp.ts";
import { putJobRun } from "./runs.ts";

test("legacy job_events_poll shares modern cursors, rechecks grants and never starts a turn", async t => {
	const home = mkdtempSync(tmpdir() + "/log-legacy-poll-");
	const db = new DatabaseSync(home + "/log.sqlite");
	db.exec("CREATE TABLE entries(id)");
	const keys = ["owner", "scoped", "wildcard"].map(app => ({ app, key: randomBytes(32).toString("hex") }));
	const file = home + "/mcp-grants.json";
	const grants = (owner = true) => writeFileSync(file, JSON.stringify(keys.map(({app, key}) => ({
		app, sha256: createHash("sha256").update(key).digest("hex"), threads: app === "scoped" ? [2] : "*",
		...(app === "owner" && owner && { tier: "principal-admin" }),
	}))));
	grants();
	for (const key of ["LOG_MCP_EVENTS", "LOG_MCP_JOB_EVENTS"]) {
		const old = process.env[key];
		process.env[key] = "1";
		t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
	}
	let demote = false, turns = 0;
	const server = listener({ home, harness: { conversation: () => { turns++; throw Error(); } } } as any, () => {
		if (demote) grants(false);
		return { root: 1, rooms: [{ id: 2 }], artifacts: [] };
	}, db);
	t.after(() => { server.close(); db.close(); rmSync(home, { recursive: true, force: true }); });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const url = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/mcp";
	const name = "job_events_poll";
	const rpc = async (method: string, params: Record<string, unknown>, app = 0, version = "2025-11-25") => {
		const modern = version === "2026-07-28";
		const _meta = { "io.modelcontextprotocol/protocolVersion": version,
			"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } } };
		const res = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + keys[app].key,
			"content-type": "application/json", accept: "application/json, text/event-stream",
			...(method !== "initialize" && { "Mcp-Protocol-Version": version }),
			...(modern && { "Mcp-Method": method, ...(typeof params.name === "string" && { "Mcp-Name": String(params.name) }) }),
		}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, ...(modern && { _meta }) } }) });
		const raw = await res.text();
		assert.doesNotMatch(raw, /private-result|private-task/);
		return JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
	};
	const call = async (args: object, app = 0, version?: string) => {
		const r = await rpc("tools/call", { name, arguments: args }, app, version);
		if (r.error || r.result.isError) return null;
		const text = JSON.parse(r.result.content[0].text);
		assert.deepEqual(text, r.result.structuredContent);
		return text;
	};
	const modern = async (args: object, cursor: string) => {
		// Compare replay data without the modern SDK's protocol envelope and polling hints.
		const { events, cursor: next, truncated, hasMore } = (await rpc("events/poll",
			{ name: "job.status_changed", arguments: args, cursor, maxEvents: 1 }, 0, "2026-07-28")).result;
		return { cursor: next, truncated, hasMore, events: events.map(({ name, ...event }: any) => {
			assert.equal(name, "job.status_changed");
			return event;
		}) };
	};
	const global = (await call({})).cursor;
	const local = (await call({ thread: 2 }, 1)).cursor;
	const job = { runner: "structured", kind: "agent", via: "mcp:other", outcome: "running", result: "private-result", prompt: "private-task" };
	putJobRun({ ...job, id: "free" }, home);
	putJobRun({ ...job, id: "listed", from: "2" }, home);
	putJobRun({ ...job, id: "listed", from: "2", outcome: "DONE" }, home);
	for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
		const init = await rpc("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
		assert.equal(init.result.protocolVersion, protocolVersion);
		const tools = (await rpc("tools/list", {}, 0, protocolVersion)).result.tools;
		assert.ok(tools.find((tool: any) => tool.name === name)?.annotations.readOnlyHint);
		const page = await call({ cursor: global, maxEvents: 1 }, 0, protocolVersion);
		assert.equal(page.events[0].data.jobId, "free");
		assert.deepEqual(page, await modern({}, global));
		const next = await modern({}, page.cursor);
		assert.deepEqual(next, await call({ cursor: page.cursor, maxEvents: 1 }, 0, protocolVersion));
		const filtered = await call({ thread: 2, cursor: local, maxEvents: 1 }, 1, protocolVersion);
		assert.deepEqual(filtered, await modern({ thread: 2 }, local));
		assert.equal(filtered.events[0].data.jobId, "listed");
		const end = await call({ thread: 2, cursor: filtered.cursor }, 1, protocolVersion);
		assert.equal(end.events[0].data.status, "DONE");
		assert.deepEqual((await call({ thread: 2, cursor: end.cursor }, 1, protocolVersion)).events, []);
	}
	assert.ok(!(await rpc("tools/list", {}, 0, "2026-07-28")).result.tools.some((tool: any) => tool.name === name));
	for (const args of [{}, { thread: 1 }, { thread: 2, cursor: global }, { thread: 2, archived: true }, { thread: 2, maxEvents: 101 }])
		assert.equal(await call(args, 1), null);
	assert.equal(await call({}, 2), null);
	assert.equal(await call({ cursor: local }), null);
	demote = true;
	assert.equal(await call({ cursor: global }), null);
	assert.equal(await call({ cursor: global }), null);
	assert.equal(turns, 0);
	assert.equal(db.prepare("SELECT count(*) AS n FROM entries").get()!.n, 0);
});
