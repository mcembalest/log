import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { summarizeFkitReuse, summarizeMediaWatch } from "./health-extras.ts";
import { run } from "./view.ts";

test("summarizeMediaWatch rolls up plays, completes, seeks, watchedSec, and maxPct in window", () => {
	const db = new DatabaseSync(":memory:");
	db.exec(`CREATE TABLE log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (store, key))`);
	const ins = db.prepare("INSERT INTO log_state VALUES ('use', ?, ?, ?)");
	const base = 1_798_000_000_000;

	ins.run("001", JSON.stringify({ t: base + 1000, ev: "media", target: "/media/cut.mp4", id: "room/289677", ms: 0, media: { kind: "video", action: "play", pos: 0, dur: 120 } }), base + 1000);
	ins.run("002", JSON.stringify({ t: base + 31_000, ev: "media", target: "/media/cut.mp4", id: "room/289677", ms: 30_000, media: { kind: "video", action: "heartbeat", pos: 30, dur: 120 } }), base + 31_000);
	ins.run("003", JSON.stringify({ t: base + 40_000, ev: "media", target: "/media/cut.mp4", id: "room/289677", ms: 5_000, media: { kind: "video", action: "seek", pos: 90, dur: 120 } }), base + 40_000);
	ins.run("004", JSON.stringify({ t: base + 70_000, ev: "media", target: "/media/cut.mp4", id: "room/289677", ms: 30_000, media: { kind: "video", action: "ended", pos: 120, dur: 120 } }), base + 70_000);
	// Outside window — excluded.
	ins.run("005", JSON.stringify({ t: base - 10_000, ev: "media", target: "/media/old.mp4", id: "room/289677", ms: 60_000, media: { kind: "video", action: "play", pos: 10, dur: 60 } }), base - 10_000);

	const out = summarizeMediaWatch(db, base, base + 100_000);
	assert.equal(out.events, 4);
	assert.equal(out.plays, 1);
	assert.equal(out.completes, 1);
	assert.equal(out.seeks, 1);
	assert.equal(out.watchedSec, 65);
	assert.equal(out.uniqueTargets, 1);
	assert.equal(out.items.length, 1);
	assert.equal(out.items[0].target, "/media/cut.mp4");
	assert.equal(out.items[0].maxPct, 100);
	db.close();
});

test("summarizeFkitReuse aggregates hits, misses, avoided seconds/USD, and measured vs estimated split", () => {
	const dir = mkdtempSync(join(tmpdir(), "usage-fkit-extras-"));
	try {
		const callsPath = join(dir, "calls.jsonl");
		const base = Date.now() - 3_600_000;
		const lines = [
			JSON.stringify({ time: new Date(base).toISOString(), fn: "video-proxy", status: 0, seconds: 4.0, usd: 0.2, key: "k1" }),
			JSON.stringify({ time: new Date(base + 5000).toISOString(), fn: "video-proxy", status: 0, reused: true, seconds: 0.1, usd: 0, avoided_seconds: 4.0, avoided_usd: 0.2, key: "k1" }),
			JSON.stringify({ time: new Date(base + 9000).toISOString(), fn: "video-proxy", status: 0, reused: true, seconds: 0, usd: 0, key: "k2" }),
			JSON.stringify({ time: new Date(base + 12_000).toISOString(), fn: "bs-render", status: 0, seconds: 2.0, usd: 0 }),
		];
		writeFileSync(callsPath, `${lines.join("\n")}\n`);

		const out = summarizeFkitReuse(base - 1000, base + 60_000, callsPath);
		assert.equal(out.calls, 4);
		assert.equal(out.hits, 2);
		assert.equal(out.misses, 2);
		assert.equal(out.hitRate, 0.5);
		assert.equal(out.avoidedSec, 8);
		assert.equal(out.avoidedUsd, 0.4);
		assert.equal(out.measuredAvoidedHits, 1);
		assert.equal(out.estimatedAvoidedHits, 1);
		assert.equal(out.items[0].fn, "video-proxy");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("empty-turns SQL view excludes folded turns that performed edits or tells", () => {
	const dir = mkdtempSync(join(tmpdir(), "usage-empty-turns-"));
	try {
		const db = new DatabaseSync(join(dir, "log.sqlite"));
		db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, record TEXT NOT NULL)`);
		db.exec(`CREATE TABLE log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (store, key))`);
		const ins = db.prepare("INSERT INTO entries VALUES (?, ?, ?)");
		const t = Date.now() - 60_000;
		// Thread 16103: ended '·' after calling top-level `tell` (worked=1 -> excluded from empty-turns)
		ins.run(3001, 16103, JSON.stringify({ kind: "log.third", data: { at: t, by: "artifact 17437" } }));
		ins.run(3002, 16103, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t + 1000, stopReason: "toolUse", usage: { cost: { total: 0.5 } }, content: [{ type: "toolCall", name: "tell", arguments: { to: "17437", text: "done" } }] }] }));
		ins.run(3003, 16103, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t + 2000, stopReason: "stop", usage: { cost: { total: 0.1 } }, content: [{ type: "text", text: "·" }] }] }));
		// Thread 9260: ended '·' after read-only check (worked=0 -> included in empty-turns)
		ins.run(3010, 9260, JSON.stringify({ kind: "log.event", data: { at: t, text: "[event · daily round] check" } }));
		ins.run(3011, 9260, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t + 1000, stopReason: "stop", usage: { cost: { total: 0.25 } }, content: [{ type: "text", text: "·" }] }] }));
		db.close();

		const res = run("empty-turns", { home: dir, params: { from: t - 5000, to: t + 10_000 } });
		assert.deepEqual(res.map((r) => ({ ...r })), [{ thread: 9260, calls: 1, usd: 0.25 }]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("artifacts/render.ts CSP permits same-origin media playback for tracked artifact video/audio", () => {
	const src = readFileSync(new URL("../artifacts/render.ts", import.meta.url), "utf8");
	assert.match(src, /media-src data: blob: \$\{ORIGIN\};/);
});
