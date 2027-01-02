import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureMemory, writeTopic } from "../memory/memtable.ts";
import { listener, mcpToolReference } from "./scoped-mcp.ts";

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

test("observe mail uses the existing SDK grants, explicit thread filter and native read budget", async t => {
	const profiles = await mcpToolReference();
	for (const profile of profiles) {
		const tool = profile.tools.find(tool => tool.name === "observe");
		if (["scoped-read", "scoped-legacy-jobs"].includes(profile.id)) assert.equal(tool, undefined);
		else assert.equal((tool?.inputSchema.properties as any)?.mail?.type, "boolean", profile.id);
	}

	const home = mkdtempSync(join(tmpdir(), "log-mcp-observe-mail-"));
	const db = new DatabaseSync(join(home, "log.sqlite"));
	db.exec(`CREATE TABLE log_state(store TEXT, key TEXT, value TEXT, at INTEGER, PRIMARY KEY(store,key));
		CREATE TABLE conversations(id INTEGER PRIMARY KEY);
		INSERT INTO conversations VALUES(2),(7),(9);
		CREATE TABLE documents(id, scope_kind, owner_id, kind);
		CREATE TABLE entries(id, record, conversation_id);
		CREATE TABLE submissions(id, status, conversation_id);`);
	const put = db.prepare("INSERT OR REPLACE INTO log_state VALUES ('mail',?,?,1)");
	const ids = [2, 4, 5, 6, 7];
	const letter = (from: number, by?: string) => ({ by, data: { from, kind: "ask", text: "PRIVATE_BODY", source: "PRIVATE_SOURCE" } });
	put.run("2", JSON.stringify([letter(9), letter(9, "Unlisted sender"), letter(7)]));
	put.run("7", JSON.stringify([letter(2)]));
	put.run("9", JSON.stringify([letter(9, "Unlisted sender")]));
	for (const key of ["02", "+2", "2 ", "2e0"]) put.run(key, "{invalid");
	const grants = [
		{ threads: ids, observe: true }, { tier: "principal-admin" }, { threads: [2] },
		{ threads: [2], send: [2] }, { threads: [], observe: true }, { threads: "*", archived: true },
		{ threads: [2], observe: true, send: [2] },
	];
	const tokens = grants.map(() => randomBytes(24).toString("hex"));
	const save = (revoke = false) => writeFileSync(join(home, "mcp-grants.json"), JSON.stringify(
		grants.map((g, i) => ({ ...g, app: "fixture" + i, sha256: sha(tokens[i]) })).slice(revoke ? 1 : 0)));
	save();
	let revoke = false;
	const http = listener({ home, dir: home } as any, () => {
		if (revoke) save(true);
		return { root: 1, rooms: ids.map(id => ({ id, title: "Room " + id, home: 1 })), artifacts: [] };
	}, db);
	t.after(() => { http.close(); db.close(); rmSync(home, { recursive: true, force: true }); });
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	const rpc = async (i: number, args?: object, modern = true) => {
		const method = args ? "tools/call" : "tools/list";
		const version = "2026-07-28";
		const _meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} };
		const response = await fetch(url, { method: "POST", headers: {
			authorization: "Bearer " + tokens[i], accept: "application/json, text/event-stream", "content-type": "application/json",
			...(modern && { "Mcp-Protocol-Version": version, "Mcp-Method": method, ...(args && { "Mcp-Name": "observe" }) }),
		}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {
			...(modern && { _meta }), ...(args && { name: "observe", arguments: args }),
		} }) });
		const raw = await response.text();
		assert.doesNotMatch(raw, /PRIVATE_BODY|PRIVATE_SOURCE/);
		if (i !== 1) assert.doesNotMatch(raw, /Unlisted sender/);
		if (response.status === 401) return { unauthorized: true };
		assert.equal(response.status, 200);
		const r = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
		if (r.result?.structuredContent) {
			assert.deepEqual(JSON.parse(r.result.content[0].text), r.result.structuredContent);
			assert.ok(Buffer.byteLength(r.result.content[0].text) <= 4000);
		}
		return r;
	};
	const mail = { mail: true };
	for (const i of [0, 1, 2, 3, 5, 6]) {
		const tool = (await rpc(i)).result.tools.find((x: any) => x.name === "observe");
		if (i === 2 || i === 3) assert.equal(tool, undefined);
		else assert.equal(tool.inputSchema.properties.mail.type, "boolean");
	}
	for (const i of [2, 3, 4]) {
		const denied = await rpc(i, mail);
		assert.ok(denied.error || denied.result?.isError);
		assert.equal(denied.result?.structuredContent, undefined);
	}
	for (const threads of [[], [2, 9], ["02"]]) {
		const denied = await rpc(0, { ...mail, threads });
		assert.ok(denied.error || denied.result?.isError);
	}
	assert.equal((await rpc(0, { ...mail, workers: true })).result.isError, true);
	const defaults = (await rpc(0, {})).result.structuredContent;
	assert.deepEqual(defaults.threads.map((x: any) => x.id), ids.slice(0, 4));
	assert.equal(defaults.mail, undefined);
	const scoped = (await rpc(0, mail)).result.structuredContent;
	assert.equal(scoped.threads, undefined);
	assert.equal(scoped.mail.totalUnread, 4);
	assert.equal(scoped.mail.partial, false);
	assert.deepEqual(scoped.mail.mailboxes.map((m: any) => [m.thread, m.senders]), [[2, ["7"]], [7, ["2"]]]);
	assert.equal((await rpc(5, mail)).result.structuredContent.mail.totalUnread, 4);
	const owner = (await rpc(1, mail)).result.structuredContent.mail;
	assert.equal(owner.totalUnread, 5);
	assert.ok(owner.partial && !owner.truncated); // Malformed keys are skipped.
	assert.equal((await rpc(6, mail)).result.structuredContent.mail.totalUnread, 3);
	for (const i of [0, 1, 6]) {
		const filtered = (await rpc(i, { ...mail, threads: [2] }, false)).result.structuredContent.mail;
		assert.equal(filtered.totalUnread, 3);
		assert.deepEqual(filtered.mailboxes[0].senders, []);
	}
	for (const id of ids) put.run(String(id), JSON.stringify([{ ...letter(9), text: "x".repeat(240_000) }]));
	const partial = (await rpc(0, mail)).result.structuredContent;
	assert.deepEqual(partial.partial, ["mail"]);
	assert.equal(partial.mail.totalUnread, 4);
	assert.ok(partial.mail.partial && partial.mail.truncated);
	revoke = true;
	const denied = (await rpc(0, mail)).result;
	assert.ok(denied.isError && !denied.structuredContent);
	assert.equal((await rpc(0, mail)).unauthorized, true);
});
