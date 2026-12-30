import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { replay } from "../server/mcp-events.ts";
import { Clothes, dress, garment, onClothes, outfit, prune } from "./clothes.ts";
import { Artifact, ArtifactIndex, type ArtifactDoc, type ArtifactIndexDoc } from "./docs.ts";
import { canonicalPath, fileInfo, findArtifactByPath, OUTSIDE } from "./filebacked.ts";
import { droppedNotes, notesGuard, notesOf, restoreNotes } from "./notes.ts";
import { applyEdits, deleteIn, homePath, migrateRooms, mustChange, Room, roomActIn, roomCreateIn, roomLiveContext } from "./folders.ts";
import { membraneThreadsFor, todoOrganThreadsFor } from "../server/organs.ts";
import { artifactTool, createIn, updateIn } from "./tool.ts";

// Minimal in-memory transaction stub matching pi-durable's tx shape for pure unit tests.
function makeFakeTx(initialIndex?: Partial<ArtifactIndexDoc>) {
	let nextId = 100;
	const index: ArtifactIndexDoc = {
		root: 1,
		rooms: [{ id: 1, title: "Main chat", home: null, at: 1, updatedAt: 1 }],
		items: [],
		...initialIndex,
	};
	const docs = new Map<any, Map<number | string, any>>();
	const configs: Array<{ id: number; change: any }> = [];

	const tx: any = {
		async doc(def: any, id?: number) {
			if (def === ArtifactIndex) return index;
			let byId = docs.get(def);
			if (!byId) docs.set(def, (byId = new Map()));
			const k = id ?? "session";
			if (!byId.has(k)) {
				if (def === Artifact) byId.set(k, { title: "", type: "html", source: "", version: 0, versions: [] } satisfies ArtifactDoc);
				else if (def === Room) byId.set(k, { title: "", home: null, members: [] });
				else if (def === Clothes) byId.set(k, { garments: [] });
				else byId.set(k, typeof def?.initial === "function" ? def.initial() : {});
			}
			return byId.get(k);
		},
		async createConversation() {
			return { id: ++nextId };
		},
		async configure(id: number, change: any) {
			configs.push({ id, change });
		},
		// pi-durable's configure(tx, id, change) calls tx.setAgentConfig or tx.configure depending on version;
		// check what configure uses by supporting both gracefully.
		async setAgentConfig(id: number, change: any) {
			configs.push({ id, change });
		},
		async appendEntry() {},
		async scanEntries() {
			return { items: [] };
		},
	};
	return { tx, index, docs, configs };
}

test("notes guard: detects removals and edits above ## Agent notes, ignores edits below and media swaps, restores cleanly", () => {
	const before = [
		"# Artifacts",
		"",
		"My own words at the top.",
		"Keep this paragraph intact.",
		"![flow](/media/flow-1.svg)",
		"",
		"## Agent notes",
		"",
		"Agent summary line.",
	].join("\n");

	assert.deepEqual(notesOf(before), [
		"# Artifacts",
		"",
		"My own words at the top.",
		"Keep this paragraph intact.",
		"![flow](/media/flow-1.svg)",
		"",
	]);

	// Edits below ## Agent notes and /media/ redraws never flag.
	const belowAndMediaOnly = before
		.replace("Agent summary line.", "Updated agent summary.")
		.replace("/media/flow-1.svg", "/media/flow-2.svg");
	assert.equal(droppedNotes(before, belowAndMediaOnly), undefined);

	// Editing one line and removing another above the boundary flags both and restores cleanly.
	const mutated = [
		"# Artifacts",
		"",
		"Rewritten words at the top.",
		"![flow](/media/flow-1.svg)",
		"",
		"## Agent notes",
		"",
		"Agent summary line.",
	].join("\n");
	const d = droppedNotes(before, mutated);
	assert.ok(d, "should flag dropped/changed user lines");
	assert.equal(d.lines.length, 1);
	assert.equal(d.lines[0].text, "Keep this paragraph intact.");
	assert.equal(d.changes.length, 1);
	assert.equal(d.changes[0].before, "My own words at the top.");
	assert.equal(d.changes[0].after, "Rewritten words at the top.");

	const restored = restoreNotes(mutated, d.block, d.changes);
	assert.ok(restored.includes("My own words at the top."));
	assert.ok(restored.includes("Keep this paragraph intact."));
	assert.ok(restored.includes("## Agent notes"));

	// Restoring when ## Agent notes itself was removed re-inserts the boundary heading.
	const headingRemoved = "Only replacement line.\n";
	const d2 = droppedNotes(before, headingRemoved);
	assert.ok(d2);
	const restored2 = restoreNotes(headingRemoved, d2.block, d2.changes);
	assert.ok(restored2.includes("## Agent notes"));
	assert.ok(restored2.includes("Keep this paragraph intact."));

	// notesGuard unguards AI lines moved up from below the heading while guarding user-written lines.
	const movedUp = before.replace("Keep this paragraph intact.\n", "Keep this paragraph intact.\nAgent summary line.\n");
	const guard = notesGuard([
		{ n: 1, source: before, writer: { kind: "max" } },
		{ n: 2, source: movedUp, writer: { kind: "thread" } },
	]);
	assert.ok(guard.max.has("My own words at the top."));
	assert.ok(guard.moved.has("Agent summary line."));
	assert.equal(droppedNotes(movedUp, before, guard), undefined);
});

test("rooms: ownership, cycle prevention on move, reparenting on delete, and applyEdits", async () => {
	const { tx, index } = makeFakeTx();
	const r1 = await roomCreateIn(tx, { title: "Alpha", room: 1, as: 1 });
	const r2 = await roomCreateIn(tx, { title: "Beta", room: r1.id, as: r1.id });
	const art = await createIn(tx, { title: "Doc", type: "markdown", source: "hello world", room: r2.id, as: r2.id });

	assert.deepEqual(
		homePath(index, art.id).map((x) => x.id),
		[1, r1.id, r2.id, art.id],
	);

	// Non-owner cannot mutate or move.
	assert.throws(() => mustChange(index, art.id, r1.id, "move"), /doesn't own/);
	await assert.rejects(() => roomActIn(tx, "move", { id: art.id, room: 1, as: r1.id }), /doesn't own/);

	// Cannot move a room into itself or its descendant.
	await assert.rejects(() => roomActIn(tx, "move", { id: r1.id, room: r2.id, as: 1 }), /can't move into itself/);

	// Deleting room r2 moves its homed artifact up to r2's home (r1).
	const gone = await deleteIn(tx, r2.id, r1.id);
	assert.deepEqual(gone, { title: "Beta", room: true });
	assert.equal(index.items.find((i) => i.id === art.id)?.home, r1.id);

	// Main chat cannot be deleted.
	await assert.rejects(() => deleteIn(tx, 1, 1), /main chat can't be deleted/);

	// applyEdits enforces uniqueness and presence.
	assert.equal(applyEdits("a b c", [{ oldText: "b", newText: "B" }]), "a B c");
	assert.throws(() => applyEdits("a a", [{ oldText: "a", newText: "b" }]), /occurs more than once/);
	assert.throws(() => applyEdits("abc", [{ oldText: "xyz", newText: "1" }]), /not found/);
});

test("clothes: garment validation, expiry pruning, layout updates, and live broadcast on wear { layout }", async () => {
	const g = garment({ where: "float", html: "<p>hi</p>", title: "Tip", expiresAt: 1000 });
	assert.equal(g.where, "float");
	assert.equal(g.expiresAt, 1000);
	assert.throws(() => garment({ where: "top", html: "a", svg: "b" }), /exactly one of/);
	assert.throws(() => garment({ where: "top", url: "http://insecure.local" }), /https address/);

	const full = outfit({
		garments: [
			{ id: "keep", where: "top", markdown: "stay", expiresAt: 5000 },
			{ id: "drop", where: "float", markdown: "bye", expiresAt: 1000 },
		],
		layout: { split: 0.4, side: "right" },
	});
	const pruned = prune(full, 2000);
	assert.deepEqual(
		pruned.garments.map((x: any) => x.id),
		["keep"],
	);
	assert.deepEqual(pruned.layout, { split: 0.4, side: "right" });

	// artifactTool wear { layout } must emit live onClothes broadcast for both set and clear.
	const { tx } = makeFakeTx();
	const broadcasts: Array<{ thread: number; clothes: any }> = [];
	const stop = onClothes((thread, clothes) => broadcasts.push({ thread, clothes }));
	try {
		const fakeApi: any = {
			conversationId: 42,
			commit: async (fn: any) => fn(tx),
		};
		await (artifactTool as any).execute({ action: "wear", layout: { split: 0.35, stack: true } }, fakeApi, {});
		assert.equal(broadcasts.length, 1);
		assert.equal(broadcasts[0].thread, 42);
		assert.deepEqual(broadcasts[0].clothes.layout, { split: 0.35, stack: true });

		await (artifactTool as any).execute({ action: "wear", layout: {} }, fakeApi, {});
		assert.equal(broadcasts.length, 2);
		assert.equal(broadcasts[1].clothes.layout, undefined);
	} finally {
		stop();
	}
});

test("file-backed artifacts: symlink canonicalization, by-path lookup, move guards, and conflict checks", async () => {
	const dir = mkdtempSync(join(tmpdir(), "artifacts-core-test-"));
	try {
		const realDir = realpathSync(dir);
		const targetDir = join(realDir, "real");
		const linkDir = join(realDir, "link");
		mkdirSync(targetDir, { recursive: true });
		symlinkSync(targetDir, linkDir);

		const fileA = join(targetDir, "note.md");
		const linkA = join(linkDir, "note.md");
		writeFileSync(fileA, "# Hello\n");

		// canonicalPath resolves symlinks even for not-yet-created nested files.
		assert.equal(canonicalPath(linkA), fileA);
		assert.equal(canonicalPath(join(linkDir, "sub", "new.md")), join(targetDir, "sub", "new.md"));

		// fileInfo resolves realpath and refuses binary files.
		const info = fileInfo(linkA);
		assert.equal(info.path, fileA);
		assert.equal(info.type, "markdown");
		const binFile = join(targetDir, "image.png");
		writeFileSync(binFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
		assert.throws(() => fileInfo(binFile), /binary file/);

		const { tx, index } = makeFakeTx();
		const a1 = await createIn(tx, { file: info, from: 1, as: 1 });
		const dup = await createIn(tx, { file: fileInfo(fileA), from: 1, as: 1 });
		assert.equal(dup.id, a1.id);
		assert.equal(dup.existed, true);

		// findArtifactByPath matches both canonical and symlinked query paths.
		assert.equal(findArtifactByPath(index.items, fileA)?.id, a1.id);
		assert.equal(findArtifactByPath(index.items, linkA)?.id, a1.id);

		// Conflict check refuses stale base and outside edits on disk.
		await assert.rejects(() => updateIn(tx, a1.id, { source: "# V2\n", base: 99, as: 1 }), /conflict: this change was made from v99/);
		writeFileSync(fileA, "# Outside change\n");
		await assert.rejects(() => updateIn(tx, a1.id, { source: "# V2\n", base: 1, as: 1 }), new RegExp(`conflict:.*${OUTSIDE}`));
		writeFileSync(fileA, "# Hello\n");

		// Moving a file-backed artifact refuses binary extensions and paths owned by another artifact.
		const fileB = join(targetDir, "other.md");
		writeFileSync(fileB, "# Other\n");
		const a2 = await createIn(tx, { file: fileInfo(fileB), from: 1, as: 1 });
		await assert.rejects(() => updateIn(tx, a1.id, { path: join(linkDir, "bad.png"), as: 1 }), /binary file name/);
		await assert.rejects(() => updateIn(tx, a1.id, { path: join(linkDir, "other.md"), as: 1 }), new RegExp(`already artifact ${a2.id}`));

		// Attaching a file-less artifact through a symlinked dir stores its canonical path.
		const a3 = await createIn(tx, { title: "Inline", type: "markdown", source: "body\n", as: 1 });
		const attached = await updateIn(tx, a3.id, { path: join(linkDir, "nested", "attached.md"), as: 1 });
		assert.equal(attached.path, join(targetDir, "nested", "attached.md"));
		assert.equal(readFileSync(join(targetDir, "nested", "attached.md"), "utf8"), "body\n");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("migrateRooms restores todo only for internal organs and actively applies NO_TODO to existing membrane/mesh threads", async () => {
	const { tx } = makeFakeTx({
		rooms: [
			{ id: 1, title: "Main chat", home: null, at: 1, updatedAt: 1 },
			{ id: 16670, title: "Log room", home: 1, at: 1, updatedAt: 1 },
		],
		items: [
			{ id: 17437, title: "Log", type: "markdown", version: 1, home: 16670, at: 1, updatedAt: 1 },
			{ id: 328368, title: "Mesh", type: "markdown", version: 1, home: 16670, at: 1, updatedAt: 1 },
		],
	});
	// Track AgentConfig writes issued by pi-durable configure().
	const seen = new Map<number, any>();
	const origDoc = tx.doc.bind(tx);
	tx.doc = async (def: any, id?: number) => {
		const d = await origDoc(def, id);
		if (id !== undefined && def !== ArtifactIndex && def !== Artifact && def !== Room && def !== Clothes) seen.set(id, d);
		return d;
	};

	const organs = { log: 17437, mesh: 328368, room: 16670 };
	const membrane = membraneThreadsFor(organs, new Set([328368]));
	const hasTodo = todoOrganThreadsFor(organs, membrane);

	await migrateRooms(tx, 1, { hasTodo, membrane });

	// Internal organs (Log, Log room) have todo restored (tools cleared back to host default).
	assert.equal(seen.get(17437)?.tools, undefined);
	assert.equal(seen.get(16670)?.tools, undefined);
	// Existing Mesh thread has NO_TODO actively applied (fail-closed: strips any prior restoreTodo from #78).
	const meshTools = seen.get(328368)?.tools;
	assert.deepEqual(meshTools?.remove, ["todo"]);
});

test("Gate E: pre-side-effect version CAS on in-memory and file-backed artifacts across source, edits, title, and path", async () => {
	const dir = mkdtempSync(join(tmpdir(), "artifacts-gate-e-test-"));
	try {
		const realDir = realpathSync(dir);
		const { tx, index } = makeFakeTx();

		// 1. In-memory artifact: v1 -> v2, then reject stale base: 1 on edits, source, title, path, and combined calls.
		const mem = await createIn(tx, { title: "Memo", type: "markdown", source: "alpha\n", as: 1 });
		const v2 = await updateIn(tx, mem.id, { edits: [{ oldText: "alpha", newText: "beta" }], base: 1, as: 1 });
		assert.equal(v2.version, 2);

		const attachTarget = join(realDir, "should-not-exist.md");
		await assert.rejects(
			() => updateIn(tx, mem.id, { edits: [{ oldText: "beta", newText: "stale" }], base: 1, as: 1 }),
			/conflict: this change was made from v1, but the newest is v2/,
		);
		await assert.rejects(
			() => updateIn(tx, mem.id, { source: "stale\n", base: 1, as: 1 }),
			/conflict: this change was made from v1, but the newest is v2/,
		);
		await assert.rejects(
			() => updateIn(tx, mem.id, { title: "Stale Title", base: 1, as: 1 }),
			/conflict: this change was made from v1, but the newest is v2/,
		);
		await assert.rejects(
			() => updateIn(tx, mem.id, { path: attachTarget, title: "Stale Attach", source: "stale\n", base: 1, as: 1 }),
			/conflict: this change was made from v1, but the newest is v2/,
		);

		const memDoc: ArtifactDoc = await tx.doc(Artifact, mem.id);
		assert.equal(memDoc.version, 2);
		assert.equal(memDoc.source, "beta\n");
		assert.equal(memDoc.title, "Memo");
		assert.equal(memDoc.path, undefined);
		assert.equal(existsSync(attachTarget), false);
		assert.equal(index.items.find((i) => i.id === mem.id)?.title, "Memo");

		// Matching base: 2 succeeds and creates v3.
		const v3 = await updateIn(tx, mem.id, { edits: [{ oldText: "beta", newText: "gamma" }], base: 2, as: 1 });
		assert.equal(v3.version, 3);
		assert.equal(memDoc.source, "gamma\n");

		// 2. File-backed artifact: stale base, failing edits, and outside disk changes must NOT move file or rename title.
		const origPath = join(realDir, "orig.md");
		const movedPath = join(realDir, "moved.md");
		writeFileSync(origPath, "v1\n");
		const fb = await createIn(tx, { file: fileInfo(origPath), from: 1, as: 1 });
		const fb2 = await updateIn(tx, fb.id, { source: "v2\n", base: 1, as: 1 });
		assert.equal(fb2.version, 2);

		await assert.rejects(
			() => updateIn(tx, fb.id, { path: movedPath, title: "Stale Move", source: "v3\n", base: 1, as: 1 }),
			/conflict: this change was made from v1, but the newest is v2/,
		);
		await assert.rejects(
			() => updateIn(tx, fb.id, { path: movedPath, title: "Bad Edit Move", edits: [{ oldText: "missing", newText: "x" }], base: 2, as: 1 }),
			/not found/,
		);
		writeFileSync(origPath, "outside\n");
		await assert.rejects(
			() => updateIn(tx, fb.id, { path: movedPath, title: "Outside Move", source: "v3\n", base: 2, as: 1 }),
			new RegExp(`conflict:.*${OUTSIDE}`),
		);

		const fbDoc: ArtifactDoc = await tx.doc(Artifact, fb.id);
		assert.equal(fbDoc.version, 2);
		assert.equal(fbDoc.title, "orig.md");
		assert.equal(fbDoc.path, origPath);
		assert.equal(existsSync(origPath), true);
		assert.equal(existsSync(movedPath), false);
		assert.equal(readFileSync(origPath, "utf8"), "outside\n");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Artifact and ArtifactIndex checkpointWhen inspect third-argument CheckpointInfo.deltasSinceBase", () => {
	const fakeDoc = { title: "T", type: "markdown", source: "", version: 20, versions: [] } as ArtifactDoc;
	const fakeIndex = { items: [] } as ArtifactIndexDoc;
	assert.equal(Artifact.definition.checkpointWhen(fakeDoc, [], { deltasSinceBase: 19 }), false);
	assert.equal(Artifact.definition.checkpointWhen(fakeDoc, [], { deltasSinceBase: 20 }), true);
	assert.equal(Artifact.definition.checkpointWhen({ ...(fakeDoc as any), deltasSinceBase: 999 }, [], { deltasSinceBase: 5 }), false);
	assert.equal(ArtifactIndex.definition.checkpointWhen(fakeIndex, [], { deltasSinceBase: 49 }), false);
	assert.equal(ArtifactIndex.definition.checkpointWhen(fakeIndex, [], { deltasSinceBase: 50 }), true);
	assert.equal(ArtifactIndex.definition.checkpointWhen({ ...(fakeIndex as any), deltasSinceBase: 999 }, [], { deltasSinceBase: 5 }), false);
});

test("real pi-durable metadata-only base checkpoint does not emit duplicate artifact.version_created events", async () => {
	const dir = mkdtempSync(join(tmpdir(), "artifact-ckpt-dedup-"));
	const dbPath = join(dir, "log.sqlite");
	const h = await Harness.open(
		await openNodeSqliteStorage(dbPath),
		{ models: createModels({}), registry: createRegistry() },
		BACKGROUND_CONTEXT,
	);
	let db: DatabaseSync | undefined;
	try {
		const root = await h.root(BACKGROUND_CONTEXT);
		await root.commit(async (tx: any) => {
			const ix = (await tx.doc(ArtifactIndex)) as ArtifactIndexDoc;
			const now = Date.now();
			ix.root = root.id;
			ix.rooms = [{ id: root.id, title: "Main chat", home: null, at: now, updatedAt: now }];
		}, BACKGROUND_CONTEXT);
		const created = await root.commit(
			(tx: any) => createIn(tx, { title: "Checkpointed", type: "markdown", source: "v1\n", from: root.id, as: root.id }),
			BACKGROUND_CONTEXT,
		);
		// 20 version updates (v2..v21) -> 20 deltas stored since v1 base (deltasSinceBase === 20).
		for (let v = 2; v <= 21; v++) {
			await root.commit(
				(tx: any) => updateIn(tx, created.id, { source: `v${v}\n`, base: v - 1, as: root.id }),
				BACKGROUND_CONTEXT,
			);
		}
		// Next commit is a metadata-only rename (version stays 21), triggering a real pi-durable base checkpoint.
		const renamed = await root.commit(
			(tx: any) => updateIn(tx, created.id, { title: "Checkpointed (renamed)", base: 21, as: root.id }),
			BACKGROUND_CONTEXT,
		);
		assert.equal(renamed.version, 21);
		assert.equal(renamed.renamed, true);

		db = new DatabaseSync(dbPath, { readOnly: true });
		const baseRevs = db
			.prepare(
				`SELECT r.seq, r.kind, json_extract(r.content, '$.version') AS version
				 FROM documents d JOIN document_revisions r ON r.document_id = d.id
				 WHERE d.scope_kind = 'conversation' AND d.owner_id = ?
				   AND d.kind IN ('rexcel.artifact', '"rexcel.artifact"') AND r.kind = 'base'
				 ORDER BY r.seq`,
			)
			.all(created.id) as { seq: number; kind: string; version: number }[];
		assert.deepEqual(
			baseRevs.map((r) => r.version),
			[1, 21],
			"expected a real pi-durable base checkpoint at v21 on the metadata-only rename",
		);

		const beforeV22 = replay(db, "artifact.version_created", created.id, `artifact.version_created/${created.id}/0/0`, 50);
		assert.deepEqual(
			beforeV22.events.map((e) => e.data.version),
			Array.from({ length: 21 }, (_, i) => i + 1),
		);

		const tail = replay(db, "artifact.version_created", created.id, null, 10);
		assert.equal(tail.cursor, beforeV22.cursor);

		// A subsequent real version (v22) replays cleanly from the tail cursor.
		await root.commit(
			(tx: any) => updateIn(tx, created.id, { source: "v22\n", base: 21, as: root.id }),
			BACKGROUND_CONTEXT,
		);
		const next = replay(db, "artifact.version_created", created.id, tail.cursor, 10);
		assert.equal(next.truncated, false);
		assert.deepEqual(next.events.map((e) => e.data.version), [22]);
	} finally {
		db?.close();
		await h.close(BACKGROUND_CONTEXT);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("syncRooms updates Room members without re-configuring room instructions, while room rename/move and roomLiveContext refresh instructions", async () => {
	const { tx, index } = makeFakeTx();
	const agentDocs = new Map<number, any>();
	let instWrites = 0;
	const origDoc = tx.doc.bind(tx);
	tx.doc = async (def: any, id?: number) => {
		const d = await origDoc(def, id);
		if (id !== undefined && def !== ArtifactIndex && def !== Artifact && def !== Room && def !== Clothes) {
			if (!agentDocs.has(id)) {
				let current = d.instructions;
				Object.defineProperty(d, "instructions", {
					enumerable: true,
					configurable: true,
					get: () => current,
					set: (v: any) => {
						current = v;
						instWrites++;
					},
				});
				agentDocs.set(id, d);
			}
		}
		return d;
	};

	const room = await roomCreateIn(tx, { title: "Research", room: 1, as: 1 });
	const writesAfterCreate = instWrites;
	assert.ok(writesAfterCreate >= 1, "room creation sets initial instructions");
	assert.match(agentDocs.get(room.id)?.instructions ?? "", /You are the thread of room/);

	// Creating a child artifact inside the room updates Room doc members immediately WITHOUT mutating instructions.
	const art = await createIn(tx, { title: "Draft", type: "markdown", source: "hello", room: room.id, as: room.id });
	const roomDoc = await tx.doc(Room, room.id);
	assert.equal(roomDoc.members.some((m: any) => m.id === art.id), true, "Room doc mirrors new child immediately");
	assert.equal(instWrites, writesAfterCreate + 1, "only the new artifact's own instructions are configured; room instructions stay frozen");
	assert.doesNotMatch(agentDocs.get(room.id)?.instructions ?? "", /Draft/, "room's warm instructions were not rewritten on child create");

	// roomLiveContext exposes the updated instructions (with the new child) for cold-gap / lean-wake refresh.
	const fakeHarness = { snapshot: async () => index };
	const live = await roomLiveContext(fakeHarness, {}, room.id);
	assert.deepEqual(live.scopes, ["room:1", `room:${room.id}`]);
	assert.match(live.instructions ?? "", /artifact \d+ "Draft"/);

	// Root room and non-room artifact threads do not emit room instructions in roomLiveContext.
	const artLive = await roomLiveContext(fakeHarness, {}, art.id);
	assert.equal(artLive.instructions, undefined);
	const rootLive = await roomLiveContext(fakeHarness, {}, 1);
	assert.equal(rootLive.instructions, undefined);

	// Moving the room itself DOES re-configure instructions (identity changed).
	const parent2 = await roomCreateIn(tx, { title: "Archive", room: 1, as: 1 });
	const writesBeforeMove = instWrites;
	await roomActIn(tx, "move", { id: room.id, room: parent2.id, as: 1 });
	assert.equal(instWrites, writesBeforeMove + 1, "moving a room updates its instructions");
	assert.match(agentDocs.get(room.id)?.instructions ?? "", /Archive/);
});
