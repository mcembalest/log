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

test("wildcard '*' grants expose dynamic threads + full read-only observability while narrow grants stay fail-closed", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-mcp-obs-"));
	const outside = mkdtempSync(join(tmpdir(), "log-mcp-outside-"));
	t.after(() => {
		rmSync(home, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});

	// Set up private library dir + symlink escape attempt + dot-secret
	const lib = join(home, "library");
	mkdirSync(join(lib, "notes"), { recursive: true });
	writeFileSync(join(lib, "notes", "design.md"), "# Design\nHello library");
	writeFileSync(join(lib, ".secret"), "SHOULD_NEVER_LEAK");
	writeFileSync(join(outside, "escape.txt"), "OUTSIDE_SECRET");
	symlinkSync(join(outside, "escape.txt"), join(lib, "notes", "escape-link.txt"));

	// Build isolated sqlite DB with entries, standing, memory, runs, tasks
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
		INSERT INTO runs VALUES ('job-1','job','2','fix-log','/tmp','done',100,200,0.05,'ok',NULL,'{"cmd":"SECRET_CMD"}',200,NULL,NULL,NULL);
	`);
	ensureMemory(db);
	writeTopic(db, { topic: "projects/log", text: "Wildcard MCP design notes", cites: [10], by: "log", at: 1700000005000 });

	const wildTok = randomBytes(24).toString("hex");
	const narrowTok = randomBytes(24).toString("hex");
	const narrowObsTok = randomBytes(24).toString("hex");
	const grantsFile = join(home, "mcp-grants.json");
	const writeGrants = (list: unknown[]) => writeFileSync(grantsFile, JSON.stringify(list), { mode: 0o600 });
	writeGrants([
		{ app: "wild", sha256: sha(wildTok), threads: "*", usage: "*", send: "*", archived: true },
		{ app: "narrow", sha256: sha(narrowTok), threads: [2], usage: [], send: [], archived: false },
		{ app: "narrow_obs", sha256: sha(narrowObsTok), threads: [2], usage: [], send: [], observe: true, archived: false },
	]);

	// Dynamic tree: starts with rooms [2,3] & artifact [8], then adds room [15] dynamically
	const rooms = [{ id: 2, title: "Room Two", home: 1 }, { id: 3, title: "Room Three", home: 1 }];
	const artifacts = [{ id: 8, title: "Spec Doc", home: 2 }];

	const harness = {
		snapshot: async (docDef: any, cid: number) => {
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

	// 1. Tool advertisement parity
	const wildTools = (await rpc(wildTok, "tools/list")).result.tools.map((x: any) => x.name);
	const narrowTools = (await rpc(narrowTok, "tools/list")).result.tools.map((x: any) => x.name);
	for (const name of [
		"thread_tree", "usage_summary", "artifact_read", "threads_search",
		"observe", "todos_list", "memory_list", "memory_read", "memory_search",
		"standing_list", "config_read", "library_list", "library_read", "jobs_list",
	]) {
		assert.ok(wildTools.includes(name), `wild missing ${name}`);
	}
	for (const name of ["artifact_read", "threads_search", "observe", "todos_list", "memory_list", "standing_list", "config_read", "library_list", "jobs_list", "usage_summary"]) {
		assert.ok(!narrowTools.includes(name), `narrow must not advertise ${name}`);
	}
	assert.equal(narrowTools.length, 6, "narrow grant keeps exact 6-tool baseline");

	// 2. Wildcard dynamically sees newly added room without changing grants
	rooms.push({ id: 15, title: "Brand New Room", home: 1 });
	const treeWild = JSON.parse((await rpc(wildTok, "tools/call", { name: "thread_tree", arguments: { archived: true } })).result.content[0].text);
	const wildIds = treeWild.threads.map((x: any) => x.id);
	assert.ok(wildIds.includes(15), "wildcard sees newly added room 15");
	assert.ok(wildIds.includes(9), "wildcard + archived sees archived thread 9");

	// 3. artifact_read works for wild (incl. version=1), denied for narrow_obs on ungranted artifact 8
	const artV1 = JSON.parse((await rpc(wildTok, "tools/call", { name: "artifact_read", arguments: { thread: 8, version: 1 } })).result.content[0].text);
	assert.equal(artV1.source, "# v1 body");
	const artDenied = (await rpc(narrowObsTok, "tools/call", { name: "artifact_read", arguments: { thread: 8 } })).result;
	assert.equal(artDenied.isError, true);

	// 4. threads_search authorize-before-SQL: wild sees thread 2 & 3; narrow_obs sees ONLY thread 2
	const searchWild = JSON.parse((await rpc(wildTok, "tools/call", { name: "threads_search", arguments: { query: "needle" } })).result.content[0].text);
	assert.deepEqual(searchWild.matches.map((m: any) => m.thread).sort(), [2, 3]);
	const searchNarrow = JSON.parse((await rpc(narrowObsTok, "tools/call", { name: "threads_search", arguments: { query: "needle" } })).result.content[0].text);
	assert.deepEqual(searchNarrow.matches.map((m: any) => m.thread), [2]);

	// 5. Todos, memory, standing, config, jobs, observe, usage_summary all return clean structured data
	const todosRes = JSON.parse((await rpc(wildTok, "tools/call", { name: "todos_list", arguments: {} })).result.content[0].text);
	assert.equal(todosRes.revision, 42);
	assert.equal(todosRes.open.length, 1);
	assert.equal(todosRes.doneCount, 1);

	const memList = JSON.parse((await rpc(wildTok, "tools/call", { name: "memory_list", arguments: {} })).result.content[0].text);
	assert.deepEqual(memList.topics.map((x: any) => x.topic), ["projects/log"]);
	const memRead = JSON.parse((await rpc(wildTok, "tools/call", { name: "memory_read", arguments: { topic: "projects/log" } })).result.content[0].text);
	assert.equal(memRead.text, "Wildcard MCP design notes");
	const memSearch = JSON.parse((await rpc(wildTok, "tools/call", { name: "memory_search", arguments: { query: "Wildcard" } })).result.content[0].text);
	assert.equal(memSearch.hits.length, 1);

	const standRes = JSON.parse((await rpc(wildTok, "tools/call", { name: "standing_list", arguments: {} })).result.content[0].text);
	assert.equal(standRes.asks.length, 2);

	const cfgRes = JSON.parse((await rpc(wildTok, "tools/call", { name: "config_read", arguments: {} })).result.content[0].text);
	assert.equal(typeof cfgRes.generation, "number");
	assert.ok(cfgRes.settings && typeof cfgRes.settings === "object");

	const jobsRes = JSON.parse((await rpc(wildTok, "tools/call", { name: "jobs_list", arguments: {} })).result.content[0].text);
	assert.equal(jobsRes.jobs.length, 1);
	assert.equal(jobsRes.jobs[0].id, "job-1");
	assert.doesNotMatch(JSON.stringify(jobsRes), /SECRET_CMD/);

	const obsRes = JSON.parse((await rpc(wildTok, "tools/call", { name: "observe", arguments: { threads: [1] } })).result.content[0].text);
	assert.equal(obsRes.source, "local");
	assert.equal(obsRes.threads[0].id, 1);

	const usageWild = JSON.parse((await rpc(wildTok, "tools/call", { name: "usage_summary", arguments: {} })).result.content[0].text);
	assert.ok(usageWild.threads.some((x: any) => x.thread === 1));
	assert.ok(usageWild.threads.some((x: any) => x.thread === 15));

	// 6. Library read + traversal/symlink/dotfile blocks
	const libList = JSON.parse((await rpc(wildTok, "tools/call", { name: "library_list", arguments: { path: "notes" } })).result.content[0].text);
	assert.ok(libList.entries.some((e: any) => e.name === "design.md"));
	const libOk = JSON.parse((await rpc(wildTok, "tools/call", { name: "library_read", arguments: { path: "notes/design.md" } })).result.content[0].text);
	assert.match(libOk.text, /Hello library/);
	for (const bad of ["../mcp-grants.json", ".secret", "notes/escape-link.txt", "/etc/passwd"]) {
		const res = (await rpc(wildTok, "tools/call", { name: "library_read", arguments: { path: bad } })).result;
		assert.equal(res.isError, true, `expected denial for ${bad}`);
	}

	// 7. Downgrading wild -> narrow immediately fails closed on observability
	writeGrants([{ app: "wild", sha256: sha(wildTok), threads: [2], usage: [], send: [], archived: false }]);
	const downgradedTools = (await rpc(wildTok, "tools/list")).result.tools.map((x: any) => x.name);
	assert.ok(!downgradedTools.includes("observe"));
	assert.ok(!downgradedTools.includes("todos_list"));
});
