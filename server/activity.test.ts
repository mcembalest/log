import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { change } from "./config.ts";
import { ancestorsOf, buildActivitySnapshot, isThreadMuted, type WorkspaceTree } from "./activity.ts";

const TREE: WorkspaceTree = {
	root: 1,
	rooms: [
		{ id: 10, title: "Log room", home: 1 },
		{ id: 20, title: "AP", home: 1 },
		{ id: 21, title: "APlang", home: 20 },
	],
	artifacts: [
		{ id: 11, title: "Log", home: 10 },
		{ id: 22, title: "APlang doc", home: 21 },
	],
};

test("activity: room mutes cascade to subrooms and artifacts and reflect in snapshot", () => {
	const home = mkdtempSync(join(tmpdir(), "log-activity-"));
	try {
		assert.deepEqual(ancestorsOf(22, TREE), [22, 21, 20, 1]);
		assert.equal(isThreadMuted(22, TREE, home).muted, false);

		change({ set: { "activity.mutedRooms": [20] } }, "test", home);
		assert.deepEqual(isThreadMuted(20, TREE, home), { muted: true, by: "room", roomId: 20 });
		assert.deepEqual(isThreadMuted(21, TREE, home), { muted: true, by: "room", roomId: 20 });
		assert.deepEqual(isThreadMuted(22, TREE, home), { muted: true, by: "room", roomId: 20 });
		assert.equal(isThreadMuted(11, TREE, home).muted, false);

		change({ set: { "activity.mutedThreads": [11] } }, "test", home);
		assert.deepEqual(isThreadMuted(11, TREE, home), { muted: true, by: "thread" });

		const snap = buildActivitySnapshot({
			home,
			tree: TREE,
			watchers: [
				{ id: 1, thread: 11, name: "daily-round", source: "daily", every: 60_000, cap: 20, paused: 0, last_run: null },
				{ id: 2, thread: 22, name: "daily-round", source: "daily", every: 60_000, cap: 20, paused: 0, last_run: null },
				{ id: 3, thread: 1, name: "daily-round", source: "daily", every: 60_000, cap: 20, paused: 0, last_run: null },
			],
		});
		assert.equal(snap.totalWatchers, 3);
		assert.equal(snap.activeWatchers, 1); // only main (thread 1) is unmuted + unpaused
		const ap = snap.tree.find((n) => n.id === 20);
		assert.equal(ap?.mutedSelf, true);
		assert.equal(ap?.activeWatchers, 0);
		assert.equal(ap?.totalWatchers, 1);
		const aplang = ap?.children.find((c) => c.id === 21);
		assert.equal(aplang?.mutedBy, 20);
		assert.equal(aplang?.mutedByTitle, "AP");
		const doc = aplang?.children.find((c) => c.id === 22);
		assert.equal(doc?.watchers[0].on, true);
		assert.equal(doc?.watchers[0].effective, false);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
