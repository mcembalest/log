// Tests for room-scoped pins (memory/pins.ts), ancestry inheritance (artifacts/rooms.ts homePath),
// and cross-room recall diversity threshold (memory/recall.ts selectDiverse).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { addPin, pinPaths, pinPathsFor, pinRows, removePin } from "./pins.ts";
import { pinSections } from "./memory.ts";
import { selectDiverse } from "./recall.ts";
import { homePath } from "../artifacts/rooms.ts";

describe("room-scoped pins & recall diversity", () => {
	const home = mkdtempSync(join(tmpdir(), "log-pins-test-"));
	after(() => rmSync(home, { recursive: true, force: true }));

	it("migrates legacy pins table without scope column and scopes room pins to descendants only", () => {
		// Seed a legacy pins table (4 columns, no scope) to verify forward-only ALTER migration.
		const d = new DatabaseSync(join(home, "log.sqlite"));
		d.exec("CREATE TABLE pins (path TEXT PRIMARY KEY, position INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL)");
		d.prepare("INSERT INTO pins (path, position, at, by) VALUES (?, ?, ?, ?)").run("core.md", 1, 1000, "max");
		d.prepare("INSERT INTO pins (path, position, at, by) VALUES (?, ?, ?, ?)").run("projects/garden.md", 2, 1001, "agent");
		d.close();

		// Before scoping, both are global.
		assert.deepEqual(pinPaths(home), ["core.md", "projects/garden.md"]);

		// Atomically scope projects/garden.md to room:12 in place.
		assert.equal(addPin("projects/garden.md", "agent", home, 2000, "room:12"), true);
		assert.equal(addPin("projects/garden.md", "agent", home, 2001, "room:12"), false);

		// Global pinPaths() excludes room-scoped pins (so openRecall indexes them for cross-room bridging).
		assert.deepEqual(pinPaths(home), ["core.md"]);
		assert.equal(pinRows(home).find((r) => r.path === "projects/garden.md")?.scope, "room:12");

		// Room hierarchy: main(1) -> Projects -> Garden -> seeds -> artifact
		// Plus unrelated Recipes -> Bread
		const ix = {
			root: 1,
			rooms: [
				{ id: 1, title: "main", home: null },
				{ id: 11, title: "Projects", home: 1 },
				{ id: 12, title: "Garden", home: 11 },
				{ id: 13, title: "Seeds", home: 12 },
				{ id: 21, title: "Recipes", home: 1 },
				{ id: 22, title: "Bread", home: 21 },
			],
			items: [{ id: 14, title: "seeds.md", home: 13 }],
		};
		const scopesOf = (cid: number) => homePath(ix, cid).map((t: { id: number }) => `room:${t.id}`);

		// Garden room, child room, and child artifact all inherit room:12.
		assert.deepEqual(pinPathsFor(scopesOf(12), home), ["core.md", "projects/garden.md"]);
		assert.deepEqual(pinPathsFor(scopesOf(13), home), ["core.md", "projects/garden.md"]);
		assert.deepEqual(pinPathsFor(scopesOf(14), home), ["core.md", "projects/garden.md"]);

		// Main, Projects parent, and unrelated Recipes / Bread receive ONLY core.md.
		assert.deepEqual(pinPathsFor(scopesOf(1), home), ["core.md"]);
		assert.deepEqual(pinPathsFor(scopesOf(11), home), ["core.md"]);
		assert.deepEqual(pinPathsFor(scopesOf(21), home), ["core.md"]);
		assert.deepEqual(pinPathsFor(scopesOf(22), home), ["core.md"]);

		// Remove works cleanly.
		assert.equal(removePin("projects/garden.md", home), true);
		assert.deepEqual(pinPathsFor(scopesOf(12), home), ["core.md"]);
	});

	it("allows a second bridged-topic paragraph at p >= 0.75 in selectDiverse", () => {
		const picked = selectDiverse([
			{ kind: "memory", ref: "projects/garden", text: "Garden layout", p: 0.802 },
			{ kind: "memory", ref: "projects/garden", text: "Measured rainfall", p: 0.752 },
			{ kind: "memory", ref: "projects/garden", text: "Third paragraph should be capped at 2.", p: 0.751 },
		]);
		assert.equal(picked.length, 2);
		assert.match(picked[1].text, /^Measured/);
	});

	it("pinSections freezes pinned and existing pinned-changes while warm, refreshing on fresh prompt", () => {
		// Initial prompt writes current pins and empty pinned-changes.
		assert.deepEqual(pinSections({ shown: {}, current: "pin-v1", fresh: false }), { pinned: "pin-v1", changes: "" });

		// Warm prompt with changed pins stays byte-identical (no mid-epoch pinned-changes diff emitted).
		assert.deepEqual(
			pinSections({ shown: { pinned: "<pinned>\npin-v1\n</pinned>", "pinned-changes": "" }, current: "pin-v2", fresh: false }),
			{ pinned: "pin-v1", changes: "" },
		);
		assert.deepEqual(
			pinSections({ shown: { pinned: "<pinned>\npin-v1\n</pinned>" }, current: "pin-v2", fresh: false }),
			{ pinned: "pin-v1", changes: undefined },
		);
		// Existing legacy pinned-changes stays untouched until compaction/cold-gap clears it.
		assert.deepEqual(
			pinSections({ shown: { pinned: "<pinned>\npin-v1\n</pinned>", "pinned-changes": "old-diff" }, current: "pin-v2", fresh: false }),
			{ pinned: "pin-v1", changes: "old-diff" },
		);

		// Fresh prompt (after compaction) refreshes pinned to current and clears pinned-changes.
		assert.deepEqual(
			pinSections({ shown: { pinned: "<pinned>\npin-v1\n</pinned>", "pinned-changes": "old-diff" }, current: "pin-v2", fresh: true }),
			{ pinned: "pin-v2", changes: "" },
		);
	});
});
