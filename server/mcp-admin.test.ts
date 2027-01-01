import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Artifact, type ArtifactDoc } from "../files/docs.ts";
import { ensureMemory, topicHistory } from "../memory/memtable.ts";
import { Todos, type TodosDoc } from "../todos/todos.ts";
import { readMcpClients } from "./mesh-stream.ts";
import { configRoutes } from "./config-api.ts";
import { change, configFile, generations, latestGeneration, registerPluginSchema, unregisterPluginSchema } from "./config.ts";
import { append } from "./state.ts";
import { listener } from "./scoped-mcp.ts";

const sha = (tok: string) => createHash("sha256").update(tok).digest("hex");

test("principal-admin tier exposes full observability + attributed reversible controls while scoped grants and hygiene boundaries hold", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-mcp-admin-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));

	const db = new DatabaseSync(":memory:");
	db.exec(`
		CREATE TABLE conversations(id INTEGER PRIMARY KEY);
		INSERT INTO conversations VALUES (1),(2),(8);
		CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT);
		INSERT INTO entries VALUES (1, 1, 1, '{"kind":"log.user","data":{"text":"cite target","at":1700000001000}}');
		CREATE TABLE standing(id INTEGER PRIMARY KEY AUTOINCREMENT, cid INTEGER, key TEXT, at TEXT, how TEXT, topic TEXT, quote TEXT, replaces TEXT DEFAULT '[]', state TEXT, by TEXT, ts INTEGER, history INTEGER DEFAULT 0);
		CREATE TABLE tasks(id INTEGER PRIMARY KEY, status TEXT, conversation_id INTEGER);
		CREATE TABLE submissions(id INTEGER PRIMARY KEY, conversation_id INTEGER, status TEXT);
		CREATE TABLE runs(id TEXT PRIMARY KEY, kind TEXT, thread TEXT, todo TEXT, place TEXT, status TEXT, started INTEGER, ended INTEGER, cost REAL, result TEXT, checks TEXT, record TEXT, at INTEGER, parent TEXT, depends_on TEXT, stale_by TEXT);
	`);
	ensureMemory(db);

	const adminTok = randomBytes(24).toString("hex");
	const scopedTok = randomBytes(24).toString("hex");
	const adminDigest = sha(adminTok);
	const scopedDigest = sha(scopedTok);
	const grantsFile = join(home, "mcp-grants.json");
	const writeGrants = (list: unknown[]) => writeFileSync(grantsFile, JSON.stringify(list), { mode: 0o600 });
	writeGrants([
		{ app: "owner_admin", sha256: adminDigest, tier: "principal-admin" },
		{ app: "other_scoped", sha256: scopedDigest, threads: [2] },
	]);

	// Verify readMcpClients projects principal-admin accurately without exposing digests
	const projected = readMcpClients(home);
	const adminClient = projected.find((c) => c.id === "owner_admin");
	const scopedClient = projected.find((c) => c.id === "other_scoped");
	assert.equal(adminClient?.tier, "principal-admin");
	assert.equal(adminClient?.allThreads, true);
	assert.equal(adminClient?.allSend, true);
	assert.equal(adminClient?.readOnly, false);
	assert.equal(scopedClient?.allThreads, undefined);
	assert.equal(scopedClient?.readOnly, true);
	assert.doesNotMatch(JSON.stringify(projected), new RegExp(adminDigest));

	// Minimal in-memory doc store backing Todos and Artifact #8 for CAS verification
	const todosDoc: TodosDoc = {
		rev: 3,
		revs: { alpha: 3 },
		items: [{ id: "alpha", text: "Ship alpha", status: "active" }],
	};
	const artifactDoc: ArtifactDoc = {
		title: "Spec",
		type: "markdown",
		version: 1,
		source: "hello world",
		versions: [{ n: 1, at: 100, message: "init", source: "hello world" }],
	};
	const indexDoc: any = { root: 1, items: [{ id: 8, title: "Spec", type: "markdown", version: 1, home: 1, at: 100, updatedAt: 100 }], rooms: [{ id: 2, title: "Room 2", home: 1, at: 100, updatedAt: 100 }] };
	const jobCalls: string[][] = [];

	const tx = {
		doc: async (def: any, id?: number) => {
			if (def === Todos) return todosDoc;
			if (def === Artifact && id === 8) return artifactDoc;
			return indexDoc;
		},
	};
	const harness = {
		snapshot: async (def: any, cid: number) => {
			if (def === Todos) return todosDoc;
			if (def === Artifact && cid === 8) return artifactDoc;
			throw new Error("missing");
		},
		conversation: async () => ({
			commit: async (fn: any) => fn(tx),
			entries: async () => ({ items: [] }),
		}),
	};

	const effects: string[][] = [];
	let failEffects = false;
	let holdEffects: (() => Promise<void>) | undefined;
	let queuedConfig: (() => void) | undefined;
	const config = configRoutes({
		home, body: async () => "", sender: async () => undefined, json: () => {},
		picks: async () => ({}), threadTitle: () => undefined, watchers: { all: () => [], setPaused: () => {} },
		refuse: set => set["threads.model"] === "Fable" ? "unavailable fixture model" : undefined,
		effects: async paths => {
			effects.push(paths);
			await holdEffects?.();
			if (failEffects) throw Error("private fixture detail");
		},
	});
	const srv = listener(
		{
			home,
			dir: home,
			harness,
			mcpMemoryDb: db,
			applyConfig: (ask: Parameters<typeof config.apply>[0], meta: Parameters<typeof config.apply>[1]) => { queuedConfig?.(); return config.apply(ask, meta); },
			mcpJobRunner: (argv: string[]) => {
				jobCalls.push(argv);
				return { status: 0, stdout: "ok", stderr: "" };
			},
		} as any,
		() => ({ root: 1, rooms: [{ id: 2, title: "Room 2", home: 1 }], artifacts: [{ id: 8, title: "Spec", home: 1 }] }),
		db,
	);
	t.after(() => { srv.close(); db.close(); });
	srv.listen(0, "127.0.0.1");
	await once(srv, "listening");
	const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;

	async function rpc(tok: string, method: string, params: Record<string, unknown> = {}) {
		const res = await fetch(url, {
			method: "POST",
			headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		assert.equal(res.status, 200);
		const raw = await res.text();
		const line = raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim() ?? raw;
		return JSON.parse(line);
	}

	// 1. Tool surface parity: admin gets full observability + admin tools; scoped gets exact 6-tool baseline
	const adminTools = (await rpc(adminTok, "tools/list")).result.tools.map((x: any) => x.name);
	const scopedTools = (await rpc(scopedTok, "tools/list")).result.tools.map((x: any) => x.name);
	for (const name of [
		"usage_overview", "usage_summary", "observe", "artifact_read", "todos_list",
		"todo_update", "artifact_create", "artifact_update", "room_create",
		"memory_write", "memory_archive", "config_set", "room_mute",
		"job_control", "grants_list", "grants_set", "message_submit",
	]) {
		assert.ok(adminTools.includes(name), `admin missing ${name}`);
		assert.ok(!scopedTools.includes(name), `scoped must not advertise ${name}`);
	}
	assert.equal(scopedTools.length, 6);

	// 2. todo_update CAS conflict + soft-archive (no hard drop)
	const staleTodo = (await rpc(adminTok, "tools/call", {
		name: "todo_update",
		arguments: { base: 1, set: [{ id: "alpha", next: "stale" }] },
	})).result;
	assert.equal(staleTodo.isError, true);
	assert.match(staleTodo.content[0].text, /conflict:/);

	const okTodo = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "todo_update",
		arguments: { base: 3, archive: ["alpha"], set: [{ id: "beta", text: "New task", status: "pending" }] },
	})).result.content[0].text);
	assert.equal(okTodo.revision, 4);
	assert.equal(todosDoc.items.find((x) => x.id === "alpha")?.status, "done");
	assert.match(todosDoc.items.find((x) => x.id === "alpha")?.outcome ?? "", /Archived by MCP app owner_admin/);
	assert.ok(todosDoc.items.find((x) => x.id === "beta"));

	// 3. artifact_update pre-side-effect base CAS conflict + valid v2 append
	const staleArt = (await rpc(adminTok, "tools/call", {
		name: "artifact_update",
		arguments: { id: 8, base: 99, edits: [{ oldText: "world", newText: "stale" }] },
	})).result;
	assert.equal(staleArt.isError, true);
	assert.match(staleArt.content[0].text, /conflict:/);
	assert.equal(artifactDoc.source, "hello world");

	const okArt = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "artifact_update",
		arguments: { id: 8, base: 1, edits: [{ oldText: "world", newText: "admin" }] },
	})).result.content[0].text);
	assert.equal(okArt.version, 2);
	assert.equal(artifactDoc.source, "hello admin");

	// 4. memory_write + reversible memory_archive (preserves version history)
	const memW = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "memory_write",
		arguments: { topic: "projects/mcp", text: "v1 text", cites: [1] },
	})).result.content[0].text);
	assert.equal(memW.by, "mcp:owner_admin");
	const memA = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "memory_archive",
		arguments: { topic: "projects/mcp", cites: [1] },
	})).result.content[0].text);
	assert.equal(memA.archived, true);
	assert.equal(memA.reversible, true);
	assert.equal(topicHistory(db, "projects/mcp").length, 2);

	// 5. config_set + room_mute + generation rollback + secret-key block
	const muteRes = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "room_mute",
		arguments: { room: 2, muted: true, why: "quiet test" },
	})).result.content[0].text);
	assert.deepEqual(muteRes.list, [2]);
	const unmuteRes = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "room_mute",
		arguments: { room: 2, muted: false, why: "unmute test" },
	})).result.content[0].text);
	assert.deepEqual(unmuteRes.list, []);
	const rollbackRes = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "config_set",
		arguments: { to: muteRes.generation, why: "revert to muted gen" },
	})).result.content[0].text);
	assert.ok(rollbackRes.generation > unmuteRes.generation);
	const secretCfg = (await rpc(adminTok, "tools/call", {
		name: "config_set",
		arguments: { set: { api_secret_token: "bad" } },
	})).result;
	assert.equal(secretCfg.isError, true);
	assert.deepEqual(effects, Array(3).fill(["activity.mutedRooms"]));
	assert.equal(config.syncStatus().applied, rollbackRes.generation);
	assert.equal(generations(home)[0].by, "mcp:owner_admin");

	const configure = async (args: object) =>
		(await rpc(adminTok, "tools/call", { name: "config_set", arguments: args })).result;
	const set = { "limits.gates": 17 };
	const expectedGeneration = rollbackRes.generation;
	const scopedConfig = await rpc(scopedTok, "tools/call", { name: "config_set", arguments: { set } });
	assert.ok(scopedConfig.error || scopedConfig.result?.isError);
	assert.equal((await configure({ set, to: unmuteRes.generation })).isError, true);
	assert.equal((await configure({ set: { "threads.model": "Fable" } })).isError, true);
	assert.equal(latestGeneration(home), expectedGeneration);
	const savedConfig = (await configure({ set, expectedGeneration })).structuredContent;
	assert.equal(savedConfig.generation, expectedGeneration + 1);
	assert.equal(savedConfig.by, "mcp:owner_admin");
	assert.deepEqual(effects.at(-1), ["limits.gates"]);
	const stale = await configure({ to: unmuteRes.generation, expectedGeneration });
	assert.match(stale.content[0].text, /^conflict:/);
	assert.equal(latestGeneration(home), savedConfig.generation);
	assert.equal(effects.length, 4);

	// Offline/native generations can contain settings MCP cannot change. Check
	// additions AND removals, even a plugin override absent from the display diff.
	for (const patch of [{ "threads.model": "Fable" }, { "threads.verbatimMaxTokens": 5100 }, { "plugin.dormant": "private fixture detail" }]) {
		append("generation", { by: "fixture", set: { ...patch, "limits.gates": 19 } }, home);
		const target = latestGeneration(home);
		change({ replace: set }, "fixture", home);
		const before = latestGeneration(home);
		const file = readFileSync(configFile(home), "utf8");
		const refused = await configure({ to: target });
		assert.equal(refused.isError, true);
		assert.doesNotMatch(JSON.stringify(refused), /private fixture detail|unavailable fixture model/);
		assert.equal(latestGeneration(home), before);
		assert.equal(readFileSync(configFile(home), "utf8"), file);
	}
	change({ set: { "threads.verbatimMaxTokens": 5300, "limits.gates": 22 } }, "fixture", home);
	const before = latestGeneration(home);
	assert.equal((await configure({ to: savedConfig.generation })).isError, true);
	assert.equal(latestGeneration(home), before);
	assert.equal(effects.length, 4);
	failEffects = true;
	const failed = await configure({ set });
	assert.equal(failed.isError, true);
	assert.match(failed.content[0].text, /saved but effects failed/);
	assert.doesNotMatch(JSON.stringify(failed), /private fixture detail/);
	assert.equal(config.syncStatus().desired, before + 1);
	assert.equal(config.syncStatus().applied, savedConfig.generation);
	failEffects = false;

	// A queued MCP write must recheck its live grant after the earlier native effect finishes.
	let release!: () => void, entered!: () => void, queued!: () => void;
	const held = new Promise<void>(ok => { release = ok; });
	const firstEntered = new Promise<void>(ok => { entered = ok; });
	const secondQueued = new Promise<void>(ok => { queued = ok; });
	holdEffects = async () => { entered(); await held; };
	const native = config.apply({ set: { "limits.gates": 18 } }, { by: "native" });
	await firstEntered;
	const beforeQueued = latestGeneration(home);
	queuedConfig = queued;
	const pending = configure({ set: { "limits.gates": 23 } });
	await secondQueued;
	const priorGrants = JSON.parse(readFileSync(grantsFile,"utf8"));
	writeGrants([{ app: "owner_admin", sha256: adminDigest, tier: "scoped", threads: [2] }]);
	release();
	assert.equal((await native).ok, true);
	const rejected = await pending;
	assert.equal(rejected.isError, true);
	assert.equal(latestGeneration(home), beforeQueued);
	assert.equal(generations(home)[0].by, "native");
	writeGrants(priorGrants);
	queuedConfig = undefined;
	holdEffects = undefined;
	const bothTargets = (await rpc(adminTok, "tools/call", { name: "room_mute", arguments: { room:2, thread:8, muted:true } })).result;
	assert.equal(bothTargets.isError, true);
	assert.equal(latestGeneration(home), beforeQueued);

	// Actual credential destinations are not non-secret settings. Native config remains available;
	// owner MCP may neither inspect nor redirect them, including via rollback addition/removal.
	for (const [key, value] of [
		["local.url", "https://fixture.invalid/v1?private=route-fixture"],
		["local.keyItem", "fixture-key-item"],
		["wiring.deadman", "https://fixture.invalid/watch?private=beat-fixture"],
	] as const) {
		const without = latestGeneration(home);
		change({ set: { [key]: value } }, "native", home);
		const withKey = latestGeneration(home);
		assert.equal(generations(home)[0].set[key], value);
		const read = (await rpc(adminTok, "tools/call", { name: "config_read", arguments: { full: true } })).result;
		assert.equal(Object.hasOwn(read.structuredContent.settings,key), false);
		assert.ok(!JSON.stringify(read).includes(value));
		assert.equal((await configure({ set: { [key]: value } })).isError, true); // explicit no-op
		assert.equal((await configure({ to: without })).isError, true); // removal
		assert.equal(latestGeneration(home),withKey);
		change({ set: { [key]: null } }, "native", home);
		const reset = latestGeneration(home);
		assert.equal((await configure({ to: withKey })).isError,true); // addition
		assert.equal(latestGeneration(home),reset);
	}

	// A live plugin declaration is not a new grant to MCP, regardless of its name or value.
	registerPluginSchema({ fixture: { "fixture.setting": { group:"system", type:"text", default:"", label:"Fixture", help:"" } } });
	t.after(() => unregisterPluginSchema("fixture"));
	change({ set: { "fixture.setting":"private fixture plugin" } }, "native", home);
	const pluginGeneration = latestGeneration(home);
	const pluginRead = (await rpc(adminTok, "tools/call", { name:"config_read", arguments:{ full:true } })).result;
	assert.equal(Object.hasOwn(pluginRead.structuredContent.settings,"fixture.setting"), false);
	assert.doesNotMatch(JSON.stringify(pluginRead), /private fixture plugin/);
	assert.equal((await configure({ set:{"fixture.setting":"other"} })).isError,true);
	assert.equal(latestGeneration(home),pluginGeneration);
	change({set:{"fixture.setting":null}},"native",home);
	const afterPlugin = latestGeneration(home);
	assert.equal((await configure({to:pluginGeneration})).isError,true);
	assert.equal(latestGeneration(home),afterPlugin);

	// Ordinary settings remain writable after the credential boundary.
	const ordinary = await configure({ set: { "limits.gates": 19 }, expectedGeneration:afterPlugin });
	assert.equal(ordinary.isError,undefined);
	assert.equal(ordinary.structuredContent.generation,afterPlugin+1);

	// 6. job_control attribution + injection guard
	const jobOk = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "job_control",
		arguments: { id: "run-20261227-180000-abc123", action: "reply", text: "check tests" },
	})).result.content[0].text);
	assert.equal(jobOk.ok, true);
	assert.deepEqual(jobCalls[0], ["reply", "run-20261227-180000-abc123", "[MCP app owner_admin] check tests"]);
	for (const action of ["answer", "resume"]) {
		const r = (await rpc(adminTok, "tools/call", { name: "job_control", arguments: { id: "run-20261227-180000-abc123", action, text: "check tests", attempt: 3 } })).result;
		assert.equal(JSON.parse(r.content[0].text).ok, true);
		assert.deepEqual(jobCalls.at(-1), [action, "run-20261227-180000-abc123", "[MCP app owner_admin] check tests", "--attempt", "3"]);
	}
	const jobBad = (await rpc(adminTok, "tools/call", {
		name: "job_control",
		arguments: { id: "../bad;rm -rf /", action: "stop" },
	})).result;
	assert.equal(jobBad.isError, true);

	// Direct workers follow the authenticated owner tier, not a second per-app opt-in.
	assert.ok(adminTools.includes("job_submit") && !scopedTools.includes("job_submit"));
	assert.ok(adminTools.includes("job_receipt") && !scopedTools.includes("job_receipt"));

	// 7. grants_list redacts digests; grants_set preserves sha256 atomically with mode 0600
	const gListRaw = (await rpc(adminTok, "tools/call", { name: "grants_list", arguments: {} })).result.content[0].text;
	assert.doesNotMatch(gListRaw, new RegExp(adminDigest));
	assert.doesNotMatch(gListRaw, new RegExp(scopedDigest));

	const gSet = JSON.parse((await rpc(adminTok, "tools/call", {
		name: "grants_set",
		arguments: { app: "other_scoped", revoke: true },
	})).result.content[0].text);
	assert.equal(gSet.revoked, true);
	assert.equal(statSync(grantsFile).mode & 0o777, 0o600);
	const saved = JSON.parse(readFileSync(grantsFile, "utf8"));
	assert.equal(saved.find((g: any) => g.app === "other_scoped").sha256, scopedDigest);
	assert.deepEqual(saved.find((g: any) => g.app === "other_scoped").threads, []);

	// 8. usage_overview returns structured canonical envelope
	const uOver = JSON.parse((await rpc(adminTok, "tools/call", { name: "usage_overview", arguments: { days: 7 } })).result.content[0].text);
	assert.equal(uOver.days, 7);
	assert.equal(uOver.window.timezone, "America/New_York");

	// 9. Mid-session downgrade from principal-admin -> scoped immediately fails closed
	writeGrants([{ app: "owner_admin", sha256: adminDigest, tier: "scoped", threads: [2] }]);
	const downgradedTools = (await rpc(adminTok, "tools/list")).result.tools.map((x: any) => x.name);
	assert.ok(!downgradedTools.includes("todo_update"));
	assert.ok(!downgradedTools.includes("grants_set"));
});
