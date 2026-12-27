import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureMemory, writeTopic } from "../memory/memtable.ts";
import { listener } from "./scoped-mcp.ts";

const sha = (tok: string) => createHash("sha256").update(tok).digest("hex");

test("tier boundary: global private observability requires principal-admin; narrow/scoped observe stays strictly thread-scoped", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-mcp-obs-"));
	const outside = mkdtempSync(join(tmpdir(), "log-mcp-outside-"));
	t.after(() => {
		rmSync(home, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});

	const lib = join(home, "library");
	mkdirSync(join(lib, "notes"), { recursive: true });
	writeFileSync(join(lib, "notes", "design.md"), "# Design\nHello library");
	writeFileSync(join(lib, ".secret"), "SHOULD_NEVER_LEAK");
	writeFileSync(join(outside, "escape.txt"), "OUTSIDE_SECRET");
	symlinkSync(join(outside, "escape.txt"), join(lib, "notes", "escape-link.txt"));

	const dbPath = join(home, "log.sqlite");
	const db = new DatabaseSync(dbPath);
	db.exec(`
		CREATE TABLE conversations(id INTEGER PRIMARY KEY);
		INSERT INTO conversations VALUES (1),(2),(3),(8),(9);
		CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT);
		INSERT INTO entries VALUES
			(10, 1, 1, '{"kind":"log.user","data":{"text":"main alpha note","at":1700000001000}}'),
			(11, 2, 2, '{"kind":"log.user","data":{"text":"room two needle","at":1700000002000}}'),
			(12, 3, 3, '{"kind":"log.user","data":{"text":"secret thread three needle","at":1700000003000}}'),
			(13, 9, 4, '{"kind":"log.user","data":{"text":"archived nine note","at":1700000004000}}');
		CREATE TABLE standing(id INTEGER PRIMARY KEY AUTOINCREMENT, cid INTEGER, key TEXT, at TEXT, how TEXT, topic TEXT, quote TEXT, replaces TEXT DEFAULT '[]', state TEXT, by TEXT, ts INTEGER, history INTEGER DEFAULT 0);
		INSERT INTO standing(cid,key,at,how,topic,quote,state,by,ts,history) VALUES
			(1,'k1','2026-12-27','said','style','keep it short','live','max',1700000001000,0),
			(2,'k2','2026-12-27','said','scope','room two rule','live','max',1700000002000,0);
		CREATE TABLE tasks(id INTEGER PRIMARY KEY, status TEXT, conversation_id INTEGER);
		CREATE TABLE submissions(id INTEGER PRIMARY KEY, conversation_id INTEGER, status TEXT);
		CREATE TABLE runs(id TEXT PRIMARY KEY, kind TEXT, thread TEXT, todo TEXT, place TEXT, status TEXT, started INTEGER, ended INTEGER, cost REAL, result TEXT, checks TEXT, record TEXT, at INTEGER, parent TEXT, depends_on TEXT, stale_by TEXT);
		INSERT INTO runs VALUES
			('job-2','job','2','fix-log','/tmp','done',100,200,0.05,'ok',NULL,'{"cmd":"SECRET_CMD_2"}',200,NULL,NULL,NULL),
			('job-3','job','3','secret-todo','/tmp','done',110,210,0.09,'secret',NULL,'{"cmd":"SECRET_CMD_3"}',210,NULL,NULL,NULL);
	`);
	ensureMemory(db);
	writeTopic(db, { topic: "projects/log", text: "Private memory topic content", cites: [10], by: "log", at: 1700000005000 });

	const adminTok = randomBytes(24).toString("hex");
	const scopedWildTok = randomBytes(24).toString("hex");
	const narrowTok = randomBytes(24).toString("hex");
	const narrowObsTok = randomBytes(24).toString("hex");
	const grantsFile = join(home, "mcp-grants.json");
	const writeGrants = (list: unknown[]) => writeFileSync(grantsFile, JSON.stringify(list), { mode: 0o600 });
	writeGrants([
		{ app: "admin", sha256: sha(adminTok), tier: "principal-admin" },
		{ app: "scoped_wild", sha256: sha(scopedWildTok), tier: "scoped", threads: "*", usage: "*", archived: true },
		{ app: "narrow", sha256: sha(narrowTok), tier: "scoped", threads: [2] },
		{ app: "narrow_obs", sha256: sha(narrowObsTok), tier: "scoped", threads: [2], observe: true },
	]);

	const rooms = [{ id: 2, title: "Room Two", home: 1 }, { id: 3, title: "Room Three", home: 1 }];
	const artifacts = [{ id: 8, title: "Spec Doc", home: 2 }];

	const harness = {
		snapshot: async (_docDef: any, cid: number) => {
			if (cid === 1) {
				return { rev: 42, items: [{ id: "t1", text: "Open todo", status: "active" }, { id: "t2", text: "Done todo", status: "done" }] };
			}
			if (cid === 8) {
				return {
					title: "Spec Doc",
					type: "markdown",
					version: 2,
					source: "# v2 body",
					versions: [
						{ n: 1, at: 100, message: "init", source: "# v1 body" },
						{ n: 2, at: 200, message: "edit", source: "# v2 body" },
					],
				};
			}
			throw new Error("not found");
		},
		conversation: async () => ({ entries: async () => ({ items: [] }) }),
	};

	const srv = listener({ home, dir: home, harness } as any, () => ({ root: 1, rooms, artifacts }), db);
	t.after(() => { srv.close(); db.close(); });
	srv.listen(0, "127.0.0.1");
	await once(srv, "listening");
	const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;

	async function rpc(tok: string, method: string, params: Record<string, unknown> = {}) {
		const res = await fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${tok}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		assert.equal(res.status, 200);
		const raw = await res.text();
		const line = raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim() ?? raw;
		return JSON.parse(line);
	}

	const GLOBAL_TOOLS = [
		"usage_overview", "todos_list", "memory_list", "memory_read", "memory_search",
		"config_read", "library_list", "library_read",
	];
	const SCOPED_OBS_TOOLS = ["artifact_read", "threads_search", "observe", "standing_list", "jobs_list"];

	// 1. Tool advertisement parity across all 4 tiers
	const adminTools = (await rpc(adminTok, "tools/list")).result.tools.map((x: any) => x.name);
	const scopedWildTools = (await rpc(scopedWildTok, "tools/list")).result.tools.map((x: any) => x.name);
	const narrowTools = (await rpc(narrowTok, "tools/list")).result.tools.map((x: any) => x.name);
	const narrowObsTools = (await rpc(narrowObsTok, "tools/list")).result.tools.map((x: any) => x.name);

	for (const name of [...GLOBAL_TOOLS, ...SCOPED_OBS_TOOLS, "thread_tree", "usage_summary"]) {
		assert.ok(adminTools.includes(name), `admin missing ${name}`);
	}
	// Neither narrowObsTok nor scopedWildTok may advertise ANY global private tool!
	for (const name of GLOBAL_TOOLS) {
		assert.ok(!narrowObsTools.includes(name), `narrow_obs must NOT advertise global ${name}`);
		assert.ok(!scopedWildTools.includes(name), `scoped_wild must NOT advertise global ${name}`);
		assert.ok(!narrowTools.includes(name), `narrow must NOT advertise global ${name}`);
	}
	assert.equal(narrowTools.length, 6, "narrow grant keeps exact 6-tool baseline");

	// 2. Regression fixture: narrow_obs & scoped_wild calling EVERY global tool directly MUST fail closed
	const globalCalls: Array<[string, Record<string, unknown>]> = [
		["memory_list", {}],
		["memory_read", { topic: "projects/log" }],
		["memory_search", { query: "Private" }],
		["todos_list", {}],
		["config_read", {}],
		["library_list", {}],
		["library_read", { path: "notes/design.md" }],
		["usage_overview", { days: 7 }],
	];
	for (const [tokName, tok] of [["narrow_obs", narrowObsTok], ["scoped_wild", scopedWildTok]] as const) {
		for (const [toolName, args] of globalCalls) {
			const res = await rpc(tok, "tools/call", { name: toolName, arguments: args });
			const denied = Boolean(res.error) || res.result?.isError === true;
			assert.equal(denied, true, `${tokName} must be denied global tool ${toolName}`);
			assert.doesNotMatch(JSON.stringify(res), /Private memory topic content|Open todo|Hello library/);
		}
	}

	// 3. narrow_obs thread-scoped tools: standing_list, jobs_list, observe stay strictly scoped to thread [2]
	const narrowStanding = JSON.parse((await rpc(narrowObsTok, "tools/call", { name: "standing_list", arguments: {} })).result.content[0].text);
	assert.deepEqual(narrowStanding.asks.map((a: any) => a.cid), [2]);
	assert.equal((await rpc(narrowObsTok, "tools/call", { name: "standing_list", arguments: { thread: 1 } })).result.isError, true);

	const narrowJobs = JSON.parse((await rpc(narrowObsTok, "tools/call", { name: "jobs_list", arguments: {} })).result.content[0].text);
	assert.deepEqual(narrowJobs.jobs.map((j: any) => j.id), ["job-2"]);
	assert.doesNotMatch(JSON.stringify(narrowJobs), /job-3|SECRET_CMD/);
	assert.equal((await rpc(narrowObsTok, "tools/call", { name: "jobs_list", arguments: { thread: 3 } })).result.isError, true);

	const narrowObsOk = JSON.parse((await rpc(narrowObsTok, "tools/call", { name: "observe", arguments: { threads: [2] } })).result.content[0].text);
	assert.deepEqual(narrowObsOk.threads.map((x: any) => x.id), [2]);
	assert.equal(narrowObsOk.release, undefined);
	assert.equal(narrowObsOk.workers, undefined);
	for (const badObs of [{ threads: [1] }, { release: true }, { congestion: true }, { orphans: true }, { workers: true }]) {
		const res = (await rpc(narrowObsTok, "tools/call", { name: "observe", arguments: badObs })).result;
		assert.equal(res.isError, true, `narrow_obs must be denied observe ${JSON.stringify(badObs)}`);
	}

	// 4. Wildcard dynamically sees newly added room without changing grants
	rooms.push({ id: 15, title: "Brand New Room", home: 1 });
	const treeAdmin = JSON.parse((await rpc(adminTok, "tools/call", { name: "thread_tree", arguments: { archived: true } })).result.content[0].text);
	const adminIds = treeAdmin.threads.map((x: any) => x.id);
	assert.ok(adminIds.includes(15), "principal-admin sees newly added room 15");
	assert.ok(adminIds.includes(9), "principal-admin sees archived thread 9");

	// 5. artifact_read & threads_search scoping
	const artV1 = JSON.parse((await rpc(adminTok, "tools/call", { name: "artifact_read", arguments: { thread: 8, version: 1 } })).result.content[0].text);
	assert.equal(artV1.source, "# v1 body");
	assert.equal((await rpc(narrowObsTok, "tools/call", { name: "artifact_read", arguments: { thread: 8 } })).result.isError, true);

	const searchAdmin = JSON.parse((await rpc(adminTok, "tools/call", { name: "threads_search", arguments: { query: "needle" } })).result.content[0].text);
	assert.deepEqual(searchAdmin.matches.map((m: any) => m.thread).sort(), [2, 3]);
	const searchNarrow = JSON.parse((await rpc(narrowObsTok, "tools/call", { name: "threads_search", arguments: { query: "needle" } })).result.content[0].text);
	assert.deepEqual(searchNarrow.matches.map((m: any) => m.thread), [2]);

	// 6. principal-admin full observability + library symlink/traversal guard + schema-allowlisted config_read
	const todosRes = JSON.parse((await rpc(adminTok, "tools/call", { name: "todos_list", arguments: {} })).result.content[0].text);
	assert.equal(todosRes.revision, 42);
	const memRead = JSON.parse((await rpc(adminTok, "tools/call", { name: "memory_read", arguments: { topic: "projects/log" } })).result.content[0].text);
	assert.equal(memRead.text, "Private memory topic content");
	const cfgRes = JSON.parse((await rpc(adminTok, "tools/call", { name: "config_read", arguments: {} })).result.content[0].text);
	assert.equal(typeof cfgRes.generation, "number");
	assert.ok(cfgRes.settings && typeof cfgRes.settings === "object");

	const libOk = JSON.parse((await rpc(adminTok, "tools/call", { name: "library_read", arguments: { path: "notes/design.md" } })).result.content[0].text);
	assert.match(libOk.text, /Hello library/);
	for (const bad of ["../mcp-grants.json", ".secret", "notes/escape-link.txt", "/etc/passwd"]) {
		assert.equal((await rpc(adminTok, "tools/call", { name: "library_read", arguments: { path: bad } })).result.isError, true);
	}

	// 7. Mid-session downgrade admin -> scoped+observe immediately blocks ALL global tools
	writeGrants([{ app: "admin", sha256: sha(adminTok), tier: "scoped", threads: [2], observe: true }]);
	const downgradedTools = (await rpc(adminTok, "tools/list")).result.tools.map((x: any) => x.name);
	for (const name of GLOBAL_TOOLS) {
		assert.ok(!downgradedTools.includes(name), `downgraded admin must lose ${name}`);
	}
	assert.equal((await rpc(adminTok, "tools/call", { name: "memory_read", arguments: { topic: "projects/log" } })).error !== undefined || (await rpc(adminTok, "tools/call", { name: "memory_read", arguments: { topic: "projects/log" } })).result?.isError === true, true);
});
