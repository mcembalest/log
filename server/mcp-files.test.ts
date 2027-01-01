import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc, LiveDoc, type ConversationId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Artifact, ArtifactIndex, type ArtifactIndexDoc } from "../files/docs.ts";
import { deleteIn, migrateRooms, Room, roomActIn, roomCreateIn, roomMoveWouldCycle } from "../files/folders.ts";
import { createIn, updateIn } from "../files/tool.ts";
import { startArtifacts } from "../files/files.ts";
import { frontDoor, TOKEN_HEADER } from "./origin.ts";
import { fileState, fileUpdate } from "./mcp-files.ts";
import { listener, mcpToolReference } from "./scoped-mcp.ts";

const model = {
	id: "files-test", name: "files-test", api: "anthropic-messages", provider: "mock",
	baseUrl: "https://unused.invalid", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 512,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const agent = { model: { provider: model.provider, modelId: model.id } };

// A synthetic Log: Main › Alpha › Beta, a file in Alpha and one in Main. Any model call is counted and refused.
async function fixture(t: TestContext) {
	const home = mkdtempSync(join(tmpdir(), "log-files-"));
	const models = createModels({});
	let calls = 0;
	Object.assign(models, { getModel: () => model, streamSimple: () => { calls++; throw Error("no model in this test"); } });
	const harness = await Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")), { models, registry: createRegistry() }, ctx);
	t.after(async () => { await harness.close(ctx); rmSync(home, { recursive: true, force: true }); });
	const root = await harness.root(ctx);
	await root.configure(agent, ctx);
	const made = await root.commit(async (tx: any) => {
		await migrateRooms(tx, root.id);
		const alpha = await roomCreateIn(tx, { title: "Alpha", room: root.id });
		const beta = await roomCreateIn(tx, { title: "Beta", room: alpha.id });
		const notes = await createIn(tx, { title: "Notes", type: "markdown", source: "# synthetic", room: alpha.id, message: "made", from: "http" });
		const loose = await createIn(tx, { title: "Loose", type: "markdown", source: "loose", room: root.id, message: "made", from: "http" });
		return { alpha: alpha.id as ConversationId, beta: beta.id as ConversationId, notes: notes.id as ConversationId, loose: loose.id as ConversationId };
	}, ctx);
	const index = async () => (await harness.snapshot(ArtifactIndex, ctx)) as ArtifactIndexDoc;
	let ix = await index();
	const refresh = async () => { ix = await index(); };
	const tree = () => ({ root: root.id, rooms: (ix.rooms ?? []).filter(r => r.id !== root.id), artifacts: ix.items });
	const host = { harness, ctx, root: root.id };
	// Without the index timestamps: what the Web list and each folder's Room doc show.
	const shape = async () => {
		const now = await index();
		const strip = ({ at: _a, updatedAt: _u, ...rest }: any) => rest;
		const rooms = [];
		for (const r of now.rooms ?? []) rooms.push({ ...strip(r), doc: await harness.snapshot(Room, r.id as ConversationId, ctx) });
		return { root: now.root, items: now.items.map(strip), rooms };
	};
	return { home, harness, host, root, ...made, index, refresh, tree, shape, calls: () => calls };
}

async function serve(t: TestContext, f: Awaited<ReturnType<typeof fixture>>) {
	const db = new DatabaseSync(":memory:");
	const tok = () => randomBytes(24).toString("hex");
	const owner = tok(), scoped = tok();
	const hash = (x: string) => createHash("sha256").update(x).digest("hex");
	const grants = (admin: boolean) => writeFileSync(join(f.home, "mcp-grants.json"), JSON.stringify([
		{ app: "owner", sha256: hash(owner), tier: admin ? "principal-admin" : "scoped", threads: "*" },
		{ app: "reader", sha256: hash(scoped), tier: "scoped", threads: "*", send: "*", observe: true, control: true, archived: true },
	]), { mode: 0o600 });
	grants(true);
	const srv = listener({ harness: f.harness, ctx, home: f.home, dir: f.home, port: 0, token: "", thirdInput: () => ({}),
		submitUser: async () => assert.fail("no user input"), note: async () => assert.fail("no note") } as any, f.tree, db);
	t.after(() => { srv.close(); db.close(); });
	srv.listen(0, "127.0.0.1");
	await once(srv, "listening");
	const url = "http://127.0.0.1:" + (srv.address() as { port: number }).port + "/mcp";
	async function send(key: string, method: string, params: { name?: string; [key: string]: unknown }, version?: string) {
		const modern = version === "2026-07-28";
		const meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} };
		const res = await fetch(url, {
			method: "POST",
			headers: { authorization: "Bearer " + key, "content-type": "application/json", accept: "application/json, text/event-stream",
				...(version && method !== "initialize" && { "Mcp-Protocol-Version": version }),
				...(modern && { "Mcp-Method": method, ...(params.name && { "Mcp-Name": params.name }) }) },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, ...(modern && { _meta: meta }) } }),
		});
		assert.equal(res.status, 200);
		const raw = await res.text();
		return JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
	}
	const call = async (key: string, name: string, args: object, version?: string) => {
		const r = await send(key, "tools/call", { name, arguments: args }, version);
		await f.refresh();
		return r.result ?? { isError: true, content: [{ text: r.error?.message ?? "error" }] };
	};
	const names = async (key: string, version?: string) => {
		if (version && version !== "2026-07-28") {
			const init = await send(key, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
			assert.equal(init.result.protocolVersion, version);
		}
		return (await send(key, "tools/list", {}, version)).result.tools.map((x: { name: string }) => x.name) as string[];
	};
	return { owner, scoped, grants, call, names };
}

const ok = (r: any) => { assert.ok(!r.isError, JSON.stringify(r.content)); return r.structuredContent; };
const err = (r: any) => { assert.ok(r.isError); return String(r.content?.[0]?.text ?? ""); };

test("owner renames and moves files and folders over the MCP listener; scoped clients neither see nor call it", async t => {
	const f = await fixture(t);
	const { owner, scoped, grants, call, names } = await serve(t, f);
	const before = await f.shape();
	const notesDoc = await f.harness.snapshot(Artifact, f.notes, ctx);
	assert.ok(notesDoc);

	// Discovery: owner only, on the current and older (Claude-era) protocol versions. Existing names stay.
	for (const version of [undefined, "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]) {
		const own = await names(owner, version), other = await names(scoped, version);
		for (const name of ["file_state", "file_update"]) {
			assert.ok(own.includes(name), `${name} for owner at ${version}`);
			assert.ok(!other.includes(name), `${name} hidden from scoped at ${version}`);
		}
		for (const name of ["artifact_update", "room_create", "thread_tree"]) assert.ok(own.includes(name));
	}

	// A scoped client with every scoped grant is still denied, and changes nothing.
	const state = ok(await call(owner, "file_state", { id: f.notes }));
	assert.deepEqual({ ...state, revision: undefined }, { id: f.notes, kind: "file", title: "Notes", parent: f.alpha, version: 1, revision: undefined });
	const rename = { id: f.notes, revision: state.revision, nonce: "rename-notes", change: { action: "rename", title: "Field notes" } };
	err(await call(scoped, "file_state", { id: f.notes }));
	err(await call(scoped, "file_update", rename));
	assert.deepEqual(await f.shape(), before);

	// Owner rename: same id, thread and versions; a receipt; replay is a duplicate; a reused nonce conflicts.
	const receipt = ok(await call(owner, "file_update", rename));
	assert.equal(receipt.status, "changed");
	assert.equal(receipt.duplicate, false);
	assert.equal(receipt.revision, state.revision);
	assert.notEqual(receipt.nextRevision, state.revision);
	assert.equal(receipt.nextRevision, ok(await call(owner, "file_state", { id: f.notes })).revision);
	assert.equal(receipt.by, "mcp:owner");
	assert.deepEqual([receipt.id, receipt.kind, receipt.title, receipt.parent, receipt.version], [f.notes, "file", "Field notes", f.alpha, 1]);
	const renamed = await f.harness.snapshot(Artifact, f.notes, ctx);
	assert.ok(renamed);
	assert.equal(renamed.title, "Field notes");
	assert.deepEqual(renamed.versions, notesDoc.versions);
	assert.equal(renamed.source, notesDoc.source);
	assert.deepEqual(ok(await call(owner, "file_update", rename)), { ...receipt, duplicate: true });
	assert.match(err(await call(owner, "file_update", { ...rename, change: { action: "rename", title: "Other" } })), /^conflict: nonce already used/);
	// The revision read before the rename is stale now, even under a new nonce.
	assert.match(err(await call(owner, "file_update", { ...rename, nonce: "again" })), /^conflict: stale target/);

	// Folder rename and move, with parent semantics: Beta moves out of Alpha to Main, its contents with it.
	const alpha = ok(await call(owner, "file_state", { id: f.alpha }));
	ok(await call(owner, "file_update", { id: f.alpha, revision: alpha.revision, nonce: "alpha", change: { action: "rename", title: "Alpha room" } }));
	const beta = ok(await call(owner, "file_state", { id: f.beta }));
	assert.equal(beta.kind, "folder");
	assert.equal(beta.parent, f.alpha);
	const out = ok(await call(owner, "file_update", { id: f.beta, revision: beta.revision, nonce: "beta-up", change: { action: "move", parent: f.root.id } }));
	assert.deepEqual([out.status, out.parent], ["changed", f.root.id]);
	const moved = ok(await call(owner, "file_state", { id: f.notes }));
	ok(await call(owner, "file_update", { id: f.notes, revision: moved.revision, nonce: "notes-in", change: { action: "move", parent: f.beta } }));
	assert.deepEqual((await f.harness.snapshot(Room, f.beta, ctx))!.members.map((m: any) => m.id), [f.notes]);
	assert.deepEqual((await f.harness.snapshot(Artifact, f.notes, ctx))!.versions, notesDoc.versions);

	// Invalid parents and cycles are refused before any change.
	const mid = await f.shape();
	const a2 = ok(await call(owner, "file_state", { id: f.alpha }));
	const b2 = ok(await call(owner, "file_state", { id: f.beta }));
	ok(await call(owner, "file_update", { id: f.alpha, revision: a2.revision, nonce: "alpha-in-beta", change: { action: "move", parent: f.beta } }));
	// Moving a child leaves the parent's own revision alone.
	const b3 = ok(await call(owner, "file_state", { id: f.beta }));
	assert.equal(b3.revision, b2.revision);
	const cycle = await f.shape();
	for (const [nonce, parent] of [["cycle", f.alpha], ["self", f.beta], ["into-file", f.loose]] as const)
		assert.match(err(await call(owner, "file_update", { id: f.beta, revision: b3.revision, nonce, change: { action: "move", parent } })), /^denied:/);
	assert.match(err(await call(owner, "file_update", { id: f.beta, revision: b3.revision, nonce: "nowhere", change: { action: "move", parent: 9999 } })), /^Unavailable$/);
	assert.deepEqual(await f.shape(), cycle);
	assert.notDeepEqual(cycle, mid);
	// Main is not a file or folder here, and unknown ids and malformed changes disclose nothing.
	assert.match(err(await call(owner, "file_state", { id: f.root.id })), /^denied:/);
	assert.equal(err(await call(owner, "file_state", { id: 9999 })), "Unavailable");
	err(await call(owner, "file_update", { id: f.loose, revision: b3.revision, nonce: "n", change: { action: "delete" } }));
	err(await call(owner, "file_update", { id: f.loose, revision: b3.revision, nonce: "n", change: { action: "move", parent: f.root.id, path: "/tmp/x" } }));

	// Demoted to scoped: denied, and the tools disappear.
	grants(false);
	const loose = await fileState(f.host, { id: f.loose }, () => {});
	assert.ok(err(await call(owner, "file_update", { id: f.loose, revision: loose.revision, nonce: "late", change: { action: "rename", title: "x" } })));
	assert.ok(!(await names(owner)).includes("file_update"));
	assert.equal((await f.harness.snapshot(Artifact, f.loose, ctx))!.title, "Loose");

	// No administrative operation woke a model or queued input anywhere.
	assert.equal(f.calls(), 0);
	for (const cid of [f.root.id, f.alpha, f.beta, f.notes, f.loose]) {
		assert.equal((await f.harness.snapshot(LiveDoc, cid, ctx))?.run, undefined);
		assert.equal((await f.harness.snapshot(InboxDoc, cid, ctx))?.items?.length ?? 0, 0);
	}
});

test("MCP rename and move match the actual Web POST /api/rooms and respect its front door", async t => {
	const mcp = await fixture(t);
	const { owner, call } = await serve(t, mcp);
	const web = await fixture(t);
	// Web handler's auxiliary log_state points only at this synthetic fixture.
	const prior = process.env.LOG_HOME;
	process.env.LOG_HOME = web.home;
	t.after(() => { if (prior === undefined) delete process.env.LOG_HOME; else process.env.LOG_HOME = prior; });
	const arts = await startArtifacts({ harness: web.harness, root: web.root, ctx, dir: process.cwd(), home: web.home,
		toMessage: () => assert.fail("no conversation messages"), queueOf: () => [], input: () => assert.fail("no input"), onStop: () => {} });
	const token = randomBytes(32).toString("hex");
	const http = createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		if (frontDoor(req, res, url, token)) return;
		if (!await arts.handle(req, res, url, {
			json: (_req, r, data) => { r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data)); },
			body: async r => { let text = ""; for await (const chunk of r) text += chunk; return text; },
			send: () => assert.fail("unexpected file transport"),
		})) res.writeHead(404).end();
	});
	t.after(() => http.close());
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const endpoint = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/api/rooms";
	const webPost = async (body: object, authorized = true) => {
		const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json",
			...(authorized && { [TOKEN_HEADER]: token }) }, body: JSON.stringify(body) });
		return { status: response.status, body: await response.text() };
	};
	const untouched = await web.shape();
	assert.equal((await webPost({ action: "rename", id: web.notes, title: "blocked" }, false)).status, 403);
	assert.deepEqual(await web.shape(), untouched);
	assert.deepEqual([web.alpha, web.beta, web.notes, web.loose], [mcp.alpha, mcp.beta, mcp.notes, mcp.loose]);
	// Hold the Web entry's original timestamp constant for all changes, including A→B→A.
	const now = (await web.index()).items.find(x => x.id === web.notes)!.updatedAt;
	t.mock.method(Date, "now", () => now);
	const webRead = await fileState(web.host, { id: web.notes }, () => {});
	const steps = [
		{ id: mcp.notes, change: { action: "rename", title: "Field notes" } },
		{ id: mcp.notes, change: { action: "rename", title: "Notes" } },
		{ id: mcp.alpha, change: { action: "rename", title: "Alpha room" } },
		{ id: mcp.beta, change: { action: "move", parent: mcp.root.id } },
		{ id: mcp.notes, change: { action: "move", parent: mcp.beta } },
		{ id: mcp.loose, change: { action: "move", parent: mcp.alpha } },
		{ id: mcp.loose, change: { action: "move", parent: mcp.alpha } },
	] as const;
	let n = 0;
	for (const { id, change } of steps) {
		const { revision } = ok(await call(owner, "file_state", { id }, "2026-07-28"));
		ok(await call(owner, "file_update", { id, revision, nonce: "step" + n++, change }, "2026-07-28"));
		const response = await webPost(change.action === "rename" ? { id, ...change } : { id, action: "move", room: change.parent });
		assert.equal(response.status, 200, response.body);
		if (n === 2) {
			const back = await fileState(web.host, { id: web.notes }, () => {});
			assert.equal(back.title, webRead.title);
			assert.equal((await web.index()).items.find(x => x.id === web.notes)!.updatedAt, now);
			assert.notEqual(back.revision, webRead.revision);
			await assert.rejects(fileUpdate(web.host, { id: web.notes, revision: webRead.revision, nonce: "web-aba", change: { action: "rename", title: "stale" } }, "owner", () => {}), /stale target/);
		}
	}
	assert.deepEqual(await mcp.shape(), await web.shape());
	assert.equal(mcp.calls() + web.calls(), 0);
});

test("a revocation between the check and the mutation line rolls the change back", async t => {
	const f = await fixture(t);
	const { revision } = await fileState(f.host, { id: f.beta }, () => {});
	const before = await f.shape();
	let checks = 0;
	await assert.rejects(fileUpdate(f.host, { id: f.beta, revision, nonce: "r", change: { action: "move", parent: f.root.id } }, "owner", () => {
		if (++checks === 3) throw Error("revoked");
	}), /revoked/);
	assert.deepEqual(await f.shape(), before);
	// The nonce was not consumed.
	const done = await fileUpdate(f.host, { id: f.beta, revision, nonce: "r", change: { action: "move", parent: f.root.id } }, "owner", () => {});
	assert.equal(done.duplicate, false);
	assert.equal(done.parent, f.root.id);
});

test("reference discovery lists file tools for owners only", async () => {
	const profiles = await mcpToolReference();
	for (const p of profiles) {
		const has = p.tools.some(x => x.name === "file_update") && p.tools.some(x => x.name === "file_state");
		assert.equal(has, p.id.startsWith("owner"), p.id);
	}
	const update = profiles.find(p => p.id === "owner")!.tools.find(x => x.name === "file_update")!;
	assert.equal(update.annotations?.readOnlyHint, false);
	assert.deepEqual((update.inputSchema.required as string[]).sort(), ["change", "id", "nonce", "revision"]);
});

test("frozen-clock ABA across native and MCP edits, receipts chain and no-ops hold still", async t => {
	const f = await fixture(t);
	const { owner, scoped, call } = await serve(t, f);
	const modern = "2026-07-28";
	const initialIndex = await f.index();
	const at = initialIndex.items.find(x => x.id === f.notes)!.updatedAt;
	assert.equal(initialIndex.items.find(x => x.id === f.notes)!.changeSeq, undefined);
	t.mock.method(Date, "now", () => at);
	const read = async (id: number) => ok(await call(owner, "file_state", { id }, modern));
	const rename = (id: number, revision: string, title: string, nonce: string) =>
		call(owner, "file_update", { id, revision, nonce, change: { action: "rename", title } }, modern);
	const move = (id: number, revision: string, parent: number, nonce: string) =>
		call(owner, "file_update", { id, revision, nonce, change: { action: "move", parent } }, modern);
	const a = await read(f.notes);
	// Native/Web's shared operation, not a second MCP mutation.
	for (const title of ["B", "Notes"])
		await f.root.commit((tx: any) => updateIn(tx, f.notes, { title }), ctx);
	await f.refresh();
	const b = await read(f.notes);
	assert.equal(b.title, a.title);
	assert.equal((await f.index()).items.find(x => x.id === f.notes)!.updatedAt, at);
	assert.notEqual(b.revision, a.revision);
	assert.match(err(await rename(f.notes, a.revision, "stale!", "stale-a")), /stale target/);
	// A no-op changes neither the timestamp nor sequence.
	const same = ok(await rename(f.notes, b.revision, b.title, "noop"));
	assert.equal(same.status, "unchanged");
	assert.equal(same.nextRevision, b.revision);
	const c = ok(await move(f.notes, b.revision, f.beta, "in"));
	assert.notEqual(c.nextRevision, c.revision);
	const d = ok(await move(f.notes, c.nextRevision, f.alpha, "out"));
	assert.notEqual(d.nextRevision, b.revision);
	assert.equal((await read(f.notes)).parent, a.parent);
	assert.match(err(await rename(f.notes, b.revision, "stale!", "stale-b")), /stale target/);
	assert.deepEqual(ok(await move(f.notes, b.revision, f.beta, "in")), { ...c, duplicate: true });
	assert.equal((await read(f.notes)).revision, d.nextRevision);
	// Folder moves and renames use the same mutation stamps, including legacy entries at implicit zero.
	const folder = await read(f.beta);
	for (const parent of [f.root.id, f.alpha])
		await f.root.commit((tx: any) => roomActIn(tx, "move", { id: f.beta, room: parent }), ctx);
	await f.refresh();
	const changed = await read(f.beta);
	assert.equal(changed.parent, folder.parent);
	assert.notEqual(changed.revision, folder.revision);
	const renamed = ok(await rename(f.beta, changed.revision, "new", "folder-new"));
	const restored = ok(await rename(f.beta, renamed.nextRevision, folder.title, "folder-back"));
	assert.notEqual(restored.nextRevision, changed.revision);
	assert.match(err(await move(f.beta, folder.revision, f.root.id, "stale-folder")), /stale target/);
	err(await call(scoped, "file_update", { id: f.beta, revision: restored.nextRevision, nonce: "nope", change: { action: "rename", title: "x" } }, modern));
	assert.equal(f.calls(), 0);
});

test("native move rejects cycles beyond the 64-node display path and pre-existing cycles", async () => {
	const ix: ArtifactIndexDoc = {
		root: 1, items: [], rooms: Array.from({ length: 70 }, (_, i) => ({
			id: i + 1, title: String(i + 1), home: i === 0 ? null : i, updatedAt: 1, at: 1,
		})),
	};
	assert.equal(roomMoveWouldCycle(ix, 2, 70), true);
	assert.equal(roomMoveWouldCycle(ix, 70, 1), false);
	await assert.rejects(roomActIn({ doc: async () => ix }, "move", { id: 2, room: 70 }), /inside it/);
	assert.equal(ix.rooms![1].home, 1);
	ix.rooms![1].home = 4; // Already cyclic chain must not admit a new parent.
	assert.equal(roomMoveWouldCycle(ix, 70, 3), true);
});

test("native parent deletion and startup repair advance child revisions; migration is idempotent", async t => {
	const f = await fixture(t);
	const before = await fileState(f.host, { id: f.notes }, () => {});
	await f.root.commit((tx: any) => deleteIn(tx, f.alpha), ctx);
	const removed = await fileState(f.host, { id: f.notes }, () => {});
	assert.notEqual(removed.revision, before.revision);
	assert.equal(removed.parent, f.root.id);
	assert.equal((await f.index()).items.find(x => x.id === f.notes)!.changeSeq, 1);
	await f.root.commit(async (tx: any) => {
		const ix: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
		ix.items.find(x => x.id === f.notes)!.home = 999999;
		await migrateRooms(tx, f.root.id);
	}, ctx);
	assert.equal((await f.index()).items.find(x => x.id === f.notes)!.changeSeq, 2);
	const repaired = await fileState(f.host, { id: f.notes }, () => {});
	assert.notEqual(repaired.revision, removed.revision);
	await f.root.commit((tx: any) => migrateRooms(tx, f.root.id), ctx);
	assert.equal((await fileState(f.host, { id: f.notes }, () => {})).revision, repaired.revision);
});
