import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import type { WebhookSendRequest } from "@modelcontextprotocol/server/ext/events";
import { webhooks, type Owner } from "./mcp-webhooks.ts";

for (const profile of ["standard", "openai"] as const) test(profile + " retains the first unacknowledged event and enforces live scope", async t => {
	const dir = mkdtempSync(tmpdir() + "/hooks-");
	const file = dir + "/hooks.sqlite";
	const db = new DatabaseSync(":memory:");
	db.exec("CREATE TABLE entries(id,conversation_id,commit_seq,record)");
	const append = (id: number, by?: string) => db.prepare("INSERT INTO entries VALUES(?,2,?,?)")
		.run(id, id, JSON.stringify({ kind: by ? "log.third" : "log.user", data: { at: 500 - id, text: "private", by } }));
	let now = 1700000000000, granted = true, status = 500, challenges = 0;
	const owner: Owner = { app: "probe", sha256: "test", profile };
	const posts: WebhookSendRequest[] = [];
	const url = "https://receiver.example/hook";
	const args = { name: "message.created", arguments: { thread: 2 },
		delivery: { url, mode: "webhook", secret: "whsec_" + randomBytes(32).toString("base64") } };
	const open = () => webhooks(file, db, (o, thread, dest) => granted && o.app === owner.app && thread === 2 && dest === url,
		async req => {
			assert.equal(req.trusted, false);
			if (JSON.parse(req.body).type === "verification") {
				challenges++;
				return { status: 200, body: req.body };
			}
			posts.push(req);
			return { status, body: "" };
		}, () => now);
	let hooks = open();
	t.after(() => { hooks.close(); db.close(); rmSync(dir, { recursive: true }); });
	assert.equal(statSync(file).mode & 0o777, 0o600);
	await assert.rejects(hooks.control(owner, { ...args, arguments: { thread: 3 } }));
	await assert.rejects(hooks.control(owner, { ...args, delivery: { ...args.delivery, url: url + "/other" } }));
	assert.equal(challenges, 0);
	append(1);
	const sub = await hooks.control(owner, args);
	assert.equal(sub.id, (await hooks.control(owner, args)).id);
	assert.equal(challenges, 1);
	append(2);
	await hooks.tick();
	assert.equal(posts.length, 1);
	const first = posts[0];
	const body = JSON.parse(first.body);
	assert.equal(body.cursor, sub.cursor);
	assert.equal(body.data.entityId, 2);
	assert.equal(body.eventId === first.headers["webhook-id"], profile === "openai");
	assert.equal(first.headers["x-mcp-subscription-id"], sub.id);
	assert.doesNotMatch(first.body, /private|probe|whsec/);
	hooks.close();
	hooks = open();
	await hooks.tick();
	assert.equal(posts.length, 1);
	now += 1000;
	status = 200;
	await hooks.tick();
	assert.equal(posts[1].body, first.body);
	assert.equal(posts[1].headers["webhook-id"], first.headers["webhook-id"]);
	assert.notEqual(posts[1].headers["webhook-signature"], first.headers["webhook-signature"]);
	assert.equal((await hooks.control(owner, { ...args, cursor: sub.cursor })).cursor, body.eventId);
	append(3, "MCP app probe / send");
	await hooks.tick();
	assert.equal(posts.length, 2);
	now += 5000;
	append(4);
	granted = false;
	await hooks.tick();
	granted = true;
	await hooks.tick();
	assert.equal(posts.length, 2);
	await hooks.control(owner, { ...args, ttlMs: 1200 });
	append(5);
	now += 1201;
	await hooks.tick();
	assert.equal(posts.length, 2);
	await hooks.control(owner, args);
	append(6);
	await assert.rejects(hooks.control({ ...owner, app: "other" }, args, true));
	await hooks.control(owner, args, true);
	await hooks.control(owner, args, true);
	await hooks.tick();
	assert.equal(posts.length, 2);
});

test("a leased delivery survives concurrent ticks, key rotation, a gap and terminal HTTP responses", async t => {
	const dir = mkdtempSync(tmpdir() + "/hooks-");
	const db = new DatabaseSync(":memory:");
	db.exec("CREATE TABLE entries(id,conversation_id,commit_seq,record)");
	let time = 100000;
	const owner: Owner = { app: "test", profile: "standard", sha256: "test" };
	const args = { name: "message.created", arguments: { thread: 1 }, delivery: { mode: "webhook",
		url: "https://receiver.example/test", secret: "whsec_" + randomBytes(32).toString("base64") } };
	const posts: WebhookSendRequest[] = [];
	let resume!: () => void;
	const pause = new Promise<void>(resolve => { resume = resolve; });
	const hooks = webhooks(dir + "/private.sqlite", db, () => true, async req => {
		if (JSON.parse(req.body).type === "verification") return { status: 200, body: req.body };
		posts.push(req);
		if (posts.length === 1) await pause;
		return { status: posts.length === 1 ? 410 : posts.length === 2 ? 413 : 200, body: "" };
	}, () => time);
	t.after(() => { hooks.close(); db.close(); rmSync(dir, { recursive: true }); });
	await hooks.control(owner, args);
	args.delivery.secret = "whsec_" + randomBytes(32).toString("base64");
	await hooks.control(owner, args);
	db.exec(`INSERT INTO entries VALUES(1,1,1,'{"kind":"log.user"}'), (2,1,1,'{"kind":"log.user"}')`);
	const pending = hooks.tick();
	await hooks.tick();
	assert.equal(posts.length, 1);
	resume();
	await pending;
	assert.equal(posts[0].headers["webhook-signature"].split(" ").length, 2);
	time += 61000;
	await hooks.tick();
	assert.equal(posts[1].headers["webhook-signature"].split(" ").length, 1);
	assert.equal(JSON.parse(posts[1].body).data.entityId, 2);
	db.exec("DELETE FROM entries WHERE id=2");
	await hooks.tick();
	assert.equal(JSON.parse(posts[2].body).type, "gap");
	await hooks.tick();
	assert.equal(posts.length, 3);
});

for (const profile of ["standard", "openai"] as const) test(profile + " resumes after a deleted cursor without skipping survivors at the same commit", async t => {
	const dir = mkdtempSync(tmpdir() + "/hooks-gap-");
	const file = dir + "/private.sqlite";
	const db = new DatabaseSync(":memory:");
	db.exec(`CREATE TABLE entries(id,conversation_id,commit_seq,record);
		INSERT INTO entries VALUES(1,1,1,'{"kind":"log.user"}'),(2,1,2,'{"kind":"log.user"}')`);
	const owner: Owner = { app: "test", profile, sha256: "test" };
	const posts: any[] = [];
	const open = () => webhooks(file, db, () => true, async req => {
		const body = JSON.parse(req.body);
		if (body.type === "verification") return { status: 200, body: req.body };
		posts.push(body);
		return { status: 200, body: "" };
	});
	let hooks = open();
	t.after(() => { hooks.close(); db.close(); rmSync(dir, { recursive: true }); });
	await hooks.control(owner, { name: "message.created", arguments: { thread: 1 }, delivery: { mode: "webhook",
		url: "https://receiver.example/test", secret: "whsec_" + randomBytes(32).toString("base64") } });
	db.exec(`DELETE FROM entries WHERE id=2;
		INSERT INTO entries VALUES(3,1,2,'{"kind":"log.user"}'),(4,1,3,'{"kind":"log.user"}')`);
	await hooks.tick();
	hooks.close();
	hooks = open();
	await hooks.tick();
	await hooks.tick();
	assert.deepEqual(posts.map(p => p.type ?? p.data.entityId), profile === "standard" ? ["gap", 3, 4] : [3, 4]);
});
