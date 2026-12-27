import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linesOf } from "./use-api.ts";
import { run as runView } from "./view.ts";
import { MEDIA_OBSERVER_SCRIPT, normalizeMediaTarget } from "../web/src/lib/media-use.ts";
import { buildLiveBridge } from "../web/src/lib/liveSend.ts";

const seedDb = (home: string) => {
	const db = new DatabaseSync(join(home, "log.sqlite"));
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
		CREATE TABLE log_state (store TEXT, key TEXT, value TEXT, at INTEGER);
		CREATE TABLE documents (id INTEGER, kind TEXT, retired_at INTEGER, owner_id INTEGER, scope_kind TEXT);
		CREATE TABLE document_revisions (document_id INTEGER, kind TEXT, seq INTEGER, content TEXT);
	`);
	return db;
};

test("normalizeMediaTarget strips query tokens and collapses blob/data URIs cleanly", () => {
	assert.equal(normalizeMediaTarget("https://example.ts.net/media/cuts/track5.mp4?token=secret&v=2"), "/media/cuts/track5.mp4");
	assert.equal(normalizeMediaTarget("/api/file?path=%2Ftmp%2Fdemo.mp4&v=999"), "file:/tmp/demo.mp4");
	assert.equal(normalizeMediaTarget("blob:https://example.ts.net/abc-123", "Preview Cut"), "blob:Preview Cut");
	assert.equal(normalizeMediaTarget("data:video/mp4;base64,AAAA", "", "video"), "data:video");
	assert.equal(normalizeMediaTarget("https://cdn.example.com/v/clip.mp4?sig=xyz"), "cdn.example.com/v/clip.mp4");
});

test("use-api linesOf validates ev=media events strictly and rejects invalid shapes", () => {
	const now = Date.parse("2027-02-20T12:00:00Z");
	const ok = linesOf(
		JSON.stringify({
			events: [
				{
					t: now,
					ev: "media",
					target: "/media/cuts/t5.mp4",
					where: "garment",
					id: "room/42:film-viewer",
					ms: 30_000,
					media: { kind: "video", action: "heartbeat", pos: 45.2, dur: 180, rate: 1.25, muted: false },
				},
			],
		}),
		"phone",
		now,
	);
	assert.ok(ok);
	assert.equal(ok.length, 1);
	assert.equal(ok[0].dev, "phone");
	assert.equal(ok[0].media?.action, "heartbeat");

	// Reject unknown extra key inside media
	assert.equal(
		linesOf(
			JSON.stringify({
				events: [{ t: now, ev: "media", target: "/media/a.mp4", media: { kind: "video", action: "play", secret: "nope" } }],
			}),
			"phone",
			now,
		),
		undefined,
	);
	// Reject invalid action or out-of-range rate
	assert.equal(
		linesOf(
			JSON.stringify({
				events: [{ t: now, ev: "media", target: "/media/a.mp4", media: { kind: "video", action: "bogus" } }],
			}),
			"phone",
			now,
		),
		undefined,
	);
	assert.equal(
		linesOf(
			JSON.stringify({
				events: [{ t: now, ev: "media", target: "/media/a.mp4", media: { kind: "audio", action: "play", rate: 99 } }],
			}),
			"phone",
			now,
		),
		undefined,
	);
});

test("media-watches and media-watch-summary aggregate active playback, completion %, devices, and thread filters", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-media-views-"));
	try {
		mkdirSync(join(home, "jobs"));
		const db = seedDb(home);
		const t0 = Date.parse("2027-02-20T15:00:00Z");
		const ins = db.prepare("INSERT INTO log_state VALUES ('use', ?, ?, ?)");
		const events = [
			{ t: t0, dev: "iphone", ev: "media", target: "/media/cuts/t5.mp4", where: "garment", id: "room/42:viewer", ms: 0, media: { kind: "video", action: "play", pos: 0, dur: 120, rate: 1, muted: false } },
			{ t: t0 + 30_000, dev: "iphone", ev: "media", target: "/media/cuts/t5.mp4", where: "garment", id: "room/42:viewer", ms: 30_000, media: { kind: "video", action: "heartbeat", pos: 30, dur: 120, rate: 1, muted: false } },
			{ t: t0 + 50_000, dev: "iphone", ev: "media", target: "/media/cuts/t5.mp4", where: "garment", id: "room/42:viewer", ms: 20_000, media: { kind: "video", action: "seek", pos: 90, dur: 120, rate: 1, muted: false } },
			{ t: t0 + 80_000, dev: "mac", ev: "media", target: "/media/cuts/t5.mp4", where: "garment", id: "room/42:viewer", ms: 30_000, media: { kind: "video", action: "ended", pos: 120, dur: 120, rate: 1, muted: false } },
			{ t: t0 + 90_000, dev: "mac", ev: "media", target: "file:/tmp/sample.mp3", where: "file", id: "artifact/77", ms: 0, media: { kind: "audio", action: "play", pos: 0, dur: 60, rate: 1, muted: false } },
			{ t: t0 + 105_000, dev: "mac", ev: "media", target: "file:/tmp/sample.mp3", where: "file", id: "artifact/77", ms: 15_000, media: { kind: "audio", action: "pause", pos: 15, dur: 60, rate: 1, muted: false } },
			// Non-media use event ignored by media views
			{ t: t0 + 110_000, dev: "mac", ev: "tap", target: "Play", where: "chat" },
		];
		events.forEach((e, idx) => ins.run(String(idx + 1), JSON.stringify(e), e.t));
		db.close();

		const from = Date.parse("2027-02-20T00:00:00Z");
		const to = Date.parse("2027-02-21T00:00:00Z");
		const summary = runView("media-watch-summary", { home, jobsHome: home, params: { from, to } }) as Array<Record<string, unknown>>;
		assert.equal(summary.length, 2);

		const vid = summary[0];
		assert.equal(vid.target, "/media/cuts/t5.mp4");
		assert.equal(vid.kind, "video");
		assert.equal(vid.context, "room/42:viewer");
		assert.equal(vid.plays, 1);
		assert.equal(vid.completes, 1);
		assert.equal(vid.seeks, 1);
		assert.equal(vid.watched_s, 80);
		assert.equal(vid.max_pct, 100);
		assert.ok(String(vid.devices).includes("iphone"));
		assert.ok(String(vid.devices).includes("mac"));

		const aud = summary[1];
		assert.equal(aud.target, "file:/tmp/sample.mp3");
		assert.equal(aud.kind, "audio");
		assert.equal(aud.watched_s, 15);
		assert.equal(aud.max_pct, 25);

		const roomOnly = runView("media-watches", { home, jobsHome: home, params: { from, to, thread: 42 } }) as Array<Record<string, unknown>>;
		assert.equal(roomOnly.length, 4);
		assert.ok(roomOnly.every((r) => r.context === "room/42:viewer"));
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("live bridge injects shared media observer script", () => {
	const bridge = buildLiveBridge({ dark: true, mobile: false });
	assert.ok(bridge.includes("__logMediaObs"));
	assert.ok(bridge.includes(MEDIA_OBSERVER_SCRIPT));
});
