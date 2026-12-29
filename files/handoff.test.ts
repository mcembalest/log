import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { flushMailbox, mailer, pendingMail, post } from "../harness/mail.ts";
import { publish, query as queryBlackboard } from "../server/blackboard.ts";
import { resolveOwner, resolveThreadHandoffs } from "./handoff.ts";

const openHarness = async (dbPath: string) =>
	Harness.open(await openNodeSqliteStorage(dbPath), { models: createModels({}), registry: createRegistry() }, BACKGROUND_CONTEXT);

test("handoff observability: proves queued -> submitted -> read -> incorporated and unknown transitions strictly from SQLite", async () => {
	const home = mkdtempSync(join(tmpdir(), "handoff-test-"));
	const dbPath = join(home, "log.sqlite");
	try {
		const h = await openHarness(dbPath);
		const root = await h.root(BACKGROUND_CONTEXT);
		const cid = root.id;
		const artifactIndex = {
			root: cid,
			rooms: [
				{ id: cid, title: "Main chat", home: null },
				{ id: 16670, title: "Log room", home: cid },
			],
			items: [{ id: 16703, title: "Artifacts", version: 36, home: 16670 }],
		};

		// Owner resolution tracks canonical room moves
		assert.deepEqual(resolveOwner(16703, artifactIndex), {
			roomId: 16670,
			roomTitle: "Log room",
			threadId: 16703,
			threadTitle: "Artifacts",
		});

		// 1. QUEUED: posted to mailbox + blackboard with real sender thread id (from: 25243)
		const at1 = Date.now();
		post(
			cid,
			{
				text: "(fyi) Shared evidence contract check",
				by: 'artifact 25243 "UI"',
				at: at1,
				data: {
					from: 25243,
					to: cid,
					kind: "fyi",
					text: "(fyi) Shared evidence contract check",
					at: at1,
					refs: [{ ref: "artifact:16703", ok: true, why: 'artifact v36 "Artifacts" in room 16670 "Log room"' }],
				},
			},
			home,
		);

		const bbQueued = queryBlackboard({ toThread: cid }, home);
		assert.equal(bbQueued.length, 1);
		assert.equal(bbQueued[0].fromThread, 25243);
		assert.equal(bbQueued[0].status, "open");
		assert.equal(pendingMail(cid, home).length, 1);
		assert.equal(pendingMail(cid, home)[0].bbId, bbQueued[0].id);

		let rows = resolveThreadHandoffs(dbPath, cid, { artifactIndex });
		assert.equal(rows.length, 1);
		assert.equal(rows[0].delivery, "queued");
		assert.equal(rows[0].fromThread, 25243);
		assert.equal(rows[0].entryId, null);
		assert.ok(rows[0].uncertain.includes("queued · unread"));

		// 2. SUBMITTED: canary ask admission keeps blackboard 'submitted' (readAt=null); legacy flush also stays 'submitted'
		//    in resolveThreadHandoffs because delivery is derived strictly from SQLite entries/submissions, never blackboard.status.
		const m = mailer({
			conversation: async () => root,
			kind: "log.third",
			home,
			ctx: BACKGROUND_CONTEXT,
			askMode: "canary",
			askOwners: String(cid),
		});
		assert.ok(m.hook);
		post(
			cid,
			{
				text: "(ask) Verify canary admission stays submitted until answered",
				by: 'artifact 17437 "Log"',
				at: at1,
				data: {
					from: 17437,
					to: cid,
					kind: "ask",
					text: "(ask) Verify canary admission stays submitted until answered",
					at: at1,
				},
			},
			home,
		);
		await m.sweep(at1 + 30_000);

		assert.equal(pendingMail(cid, home).length, 0);
		const bbRows = queryBlackboard({ toThread: cid }, home);
		assert.equal(bbRows.length, 2);
		assert.ok(bbRows.every((r) => r.status === "submitted" && r.readAt === null));

		rows = resolveThreadHandoffs(dbPath, cid, { artifactIndex });
		const fyiRow = rows.find((r) => r.fromThread === 25243);
		const askRow = rows.find((r) => r.fromThread === 17437);
		assert.ok(fyiRow && askRow);
		assert.equal(fyiRow.delivery, "submitted");
		assert.equal(askRow.delivery, "submitted");
		assert.ok(fyiRow.mailId && askRow.mailId);
		assert.ok(fyiRow.entryId !== null && askRow.entryId !== null);
		assert.ok(fyiRow.uncertain.includes("submitted · awaiting reply"));
		assert.ok(askRow.uncertain.includes("submitted · awaiting reply"));

		// 3. READ: assistant entry after delivered entry proves read
		await new Promise((r) => setTimeout(r, 20));
		const db = new DatabaseSync(dbPath);
		const maxSeq = (db.prepare("SELECT coalesce(max(commit_seq), 0) AS s FROM entries WHERE conversation_id = ?").get(cid) as { s: number }).s;
		db.prepare("INSERT INTO entries (conversation_id, head, commit_seq, record) VALUES (?, NULL, ?, ?)").run(
			cid,
			maxSeq + 1,
			JSON.stringify({ kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "·" }] }] }),
		);

		rows = resolveThreadHandoffs(dbPath, cid, { artifactIndex });
		assert.equal(rows.find((r) => r.fromThread === 25243)?.delivery, "read");
		assert.equal(rows.find((r) => r.fromThread === 17437)?.delivery, "read");
		assert.equal(rows[0].applied, null);

		// 4. INCORPORATED: verifiable downstream write (e.g. keys row written by this thread after delivery)
		const deliveredEntryId = rows.find((r) => r.fromThread === 17437)!.entryId!;
		db.exec(`CREATE TABLE IF NOT EXISTS keys (
			id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
			value TEXT NOT NULL, scope TEXT, at INTEGER NOT NULL, entry_id INTEGER NOT NULL, retired INTEGER NOT NULL DEFAULT 0
		)`);
		db.prepare("INSERT INTO keys (conversation_id, name, kind, value, scope, at, entry_id, retired) VALUES (?, ?, ?, ?, ?, ?, ?, 0)").run(
			cid,
			"handoff-verified",
			"constraint",
			"verified",
			null,
			Date.now(),
			deliveredEntryId + 1,
		);

		rows = resolveThreadHandoffs(dbPath, cid, { artifactIndex });
		assert.equal(rows[0].delivery, "incorporated");
		assert.equal(rows[0].applied, "key:handoff-verified");

		// 5. UNKNOWN: blackboard claims 'read' with zero mailbox entry and zero delivered entries -> never overclaims read
		const phantom = publish(
			{ topic: "mail", fromThread: 16670, toThread: cid, kind: "report", text: "phantom" },
			{ home, status: "read", now: at1 - 60_000 },
		);
		rows = resolveThreadHandoffs(dbPath, cid, { artifactIndex });
		const phantomRow = rows.find((r) => r.bbId === phantom.id);
		assert.ok(phantomRow);
		assert.equal(phantomRow.delivery, "unknown");
		assert.ok(phantomRow.uncertain.includes("no verified transition"));

		db.close();
		await h.close(BACKGROUND_CONTEXT);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("handoff observability: legacy flush stays submitted until reply even when blackboard.status is read", async () => {
	const home = mkdtempSync(join(tmpdir(), "handoff-legacy-"));
	const dbPath = join(home, "log.sqlite");
	try {
		const h = await openHarness(dbPath);
		const root = await h.root(BACKGROUND_CONTEXT);
		const cid = root.id;
		const at = Date.now();
		post(
			cid,
			{
				text: "(fyi) Legacy flush without reply",
				by: 'artifact 16670 "Log room"',
				at,
				data: { from: 16670, to: cid, kind: "fyi", text: "(fyi) Legacy flush without reply", at },
			},
			home,
		);
		await flushMailbox({
			cid,
			home,
			deliver: async (_cid, text, box, requestId) => {
				await root.submit(
					{
						type: "input",
						content: text,
						entry: {
							kind: "log.third",
							data: {
								text,
								at: at + 1000,
								by: "mail",
								requestId,
								letters: box.map((l: any) => ({
									...(l.data ?? { by: l.by, at: l.at }),
									...(l?.id ? { mailId: l.id } : {}),
									...(typeof l?.bbId === "number" ? { bbId: l.bbId } : {}),
								})),
							},
						},
						whenBusy: "steer",
						requestId,
					},
					BACKGROUND_CONTEXT,
				);
			},
		});
		// Legacy ackBatch marks blackboard 'read', yet resolveThreadHandoffs must still report 'submitted' before any reply.
		assert.equal(queryBlackboard({ toThread: cid, status: "read" }, home).length, 1);
		const rows = resolveThreadHandoffs(dbPath, cid);
		assert.equal(rows.length, 1);
		assert.equal(rows[0].delivery, "submitted");
		assert.ok(rows[0].uncertain.includes("submitted · awaiting reply"));
		await h.close(BACKGROUND_CONTEXT);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
