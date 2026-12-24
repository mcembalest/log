import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { once } from "node:events";
import { makeMentions } from "./mentions.ts";

async function serve(handler: ReturnType<typeof makeMentions>, check: (get: (path: string) => Promise<Response>) => Promise<void>) {
	const server = createServer((req, res) => {
		if (req.url === "/ping") return res.end("ok");
		void handler(req, res, new URL(req.url!, "http://localhost"), { json: (_, r, v) => r.end(JSON.stringify(v)) });
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const addr = server.address();
	assert.ok(addr && typeof addr !== "string");
	try {
		await check((path) => fetch("http://127.0.0.1:" + addr.port + (path === "/ping" ? path : "/api/mentions?path=" + encodeURIComponent(path))));
	} finally {
		server.close();
		server.closeAllConnections();
	}
}

test("real scan matches text twins, hides inner tasks and refreshes titles", async () => {
	const dir = mkdtempSync(join(tmpdir(), "mentions-"));
	try {
		const dbPath = join(dir, "test.sqlite");
		const db = new DatabaseSync(dbPath);
		db.exec("CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT); INSERT INTO entries VALUES(1,7,'demo.txt'),(2,8,'demo'),(3,7,'demo.pdf')");
		db.close();
		let title = "Project";
		await serve(makeMentions({ dbPath, title: id => id === 7 ? title : undefined }), async get => {
			assert.deepEqual(await (await get("~/Ref/demo.pdf")).json(), [{thread:7,title,count:2,lastId:3}]);
			title = "Updated";
			assert.deepEqual(await (await get("demo.txt")).json(), [{thread:7,title,count:2,lastId:3}]);
			assert.deepEqual(await (await get("abc.pdf")).json(), []);
			assert.equal((await get("x\0y")).status, 400);
		});
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("concurrent clients share scans, keep HTTP responsive and retry failures", async () => {
	let calls = 0;
	let start!: () => void, release!: () => void;
	const started = new Promise<void>(r => start = r);
	const gate = new Promise<void>(r => release = r);
	const handler = makeMentions({dbPath:"", title: () => "Room"}, async (_, name) => {
		calls++;
		start();
		await gate;
		if (name === "fail") throw new Error("busy");
		return [];
	});
	await serve(handler, async get => {
		const a = get("demo.pdf");
		await started;
		const b = get("demo.txt");
		const c = get("other.pdf");
		try {
			assert.equal(await (await get("/ping")).text(), "ok");
			assert.equal(calls, 1);
		} finally { release(); }
		for (const response of await Promise.all([a,b,c])) assert.equal(response.status, 200);
		assert.equal(calls, 2);
		assert.equal((await get("fail")).status, 503);
		assert.equal((await get("fail")).status, 503);
		assert.equal(calls, 4);
	});
});
