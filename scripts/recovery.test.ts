// Offline restore drill. No source/destination arguments, instance plugins, provider, or HTTP listener.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const open = async (home: string) => Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")),
	{ models: createModels({}), registry: createRegistry() }, ctx);
const digest = (file: string) => {
	assert.ok(lstatSync(file).isFile(), "expected regular file");
	return createHash("sha256").update(readFileSync(file)).digest("hex");
};
const copy = (source: string, dest: string, path: string) => {
	mkdirSync(dirname(join(dest, path)), { recursive: true });
	copyFileSync(join(source, path), join(dest, path), constants.COPYFILE_EXCL);
};

test("offline recovery: WAL, Pi receipt, attachment and worker state survive loss of the original home", async t => {
	const dir = mkdtempSync(join(tmpdir(), "log-restore-test-"));
	const source = mkdtempSync(join(dir, "source-"));
	const snapshot = mkdtempSync(join(dir, "snapshot-"));
	const restored = join(dir, "restored");
	const env = { HOME: dir, LOG_HOME: source, REXCEL_HOME: source, LOG_INSTANCE: join(dir, "absent") };
	for (const [key, value] of Object.entries(env)) {
		const old = process.env[key];
		process.env[key] = value;
		t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
	}
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { mailbox } = await import("../server/mcp-mail.ts");
	const { prepareInlineAttachment, extForMime, loadStoredAttachment } = await import("../artifacts/media.ts");
	const { stateDb, setDoc, getDoc } = await import("../server/state.ts");
	const { openStore } = await import("../workers/jobs-store.ts");
	const { readRun } = await import("../server/runs.ts");
	const allow = () => {};
	const media = (home: string) => ({
		mediaDir: join(home, "media"), authorizeAttach: allow, authorizeSourceRead: allow,
		resolveHandle: async (): Promise<never> => { throw Error("no external handles"); },
	});
	const file = { type: "inline" as const, name: "note.txt", mimeType: "text/plain" as const,
		data: Buffer.from("synthetic recovery fixture").toString("base64") };
	const meta = prepareInlineAttachment(file);
	const attachment = "media/" + meta.sha256 + extForMime(meta.mimeType);
	const job = { id: "drill", runner: "structured", outcome: "waiting", from: "1", requestKey: "restore-once" };
	const paths = ["log.sqlite", attachment, "jobs/drill.json", "config.json"];
	const hash = new Map<string, string>();
	const h = await open(source);
	const root = await h.root(ctx);
	job.from = String(root.id);
	const key = { thread: root.id, nonce: "restore-one" };
	const message = { ...key, text: "synthetic", kind: "request" as const, attachments: [file] };
	let receipt;
	const db: DatabaseSync = stateDb(source);
	try {
		db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
		receipt = await mailbox(root, ctx, "drill", message, allow, media(source));
		assert.equal(receipt.acceptance, "submitted");
		assert.ok(receipt.submissionId);
		openStore(source).write(job);
		assert.deepEqual(readRun(job.id, source)?.record, job);
		writeFileSync(join(source, "config.json"), "{}");
		setDoc("drill", "committed", source);
		assert.ok(lstatSync(join(source, "log.sqlite-wal")).size > 0);
		// Snapshot committed WAL frames while the database is open. Other writers are quiescent.
		await backup(db, join(snapshot, "log.sqlite"));
		for (const path of paths.slice(1)) copy(source, snapshot, path);
		for (const path of paths) hash.set(path, digest(join(snapshot, path)));
		setDoc("drill", "after snapshot", source);
	} finally {
		db.close();
		await h.close(ctx);
	}
	rmSync(source, { recursive: true });
	process.env.LOG_HOME = process.env.REXCEL_HOME = restored;
	const start = performance.now();
	const restore = (dest = restored) => {
		for (const path of paths) assert.equal(digest(join(snapshot, path)), hash.get(path), "snapshot mismatch");
		mkdirSync(dest); // Refuse to overlay any existing home.
		for (const path of paths) copy(snapshot, dest, path);
	};
	restore();
	assert.throws(restore, { code: "EEXIST" });
	const probe = new DatabaseSync(join(restored, "log.sqlite"), { readOnly: true });
	try {
		assert.equal(probe.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
		assert.deepEqual(probe.prepare("PRAGMA foreign_key_check").all(), []);
	} finally { probe.close(); }
	try {
		assert.equal(getDoc("drill", null, restored), "committed");
		assert.deepEqual(openStore(restored).read(job.id), job);
		assert.deepEqual(readRun(job.id, restored)?.record, job);
		await loadStoredAttachment(media(restored).mediaDir, meta);
		const recovered = await open(restored);
		try {
			const conv = await recovered.root(ctx);
			const status = await mailbox(conv, ctx, "drill", key, allow);
			assert.equal(status.submissionId, receipt.submissionId);
			assert.equal(status.delivery, receipt.delivery);
			const replay = await mailbox(conv, ctx, "drill", message, allow, media(restored));
			assert.equal(replay.acceptance, "duplicate");
			assert.equal(replay.submissionId, receipt.submissionId);
			const changed = await mailbox(conv, ctx, "drill", { ...message, text: "changed" }, allow, media(restored));
			assert.equal(changed.acceptance, "conflict");
		} finally { await recovered.close(ctx); }
	} finally { stateDb(restored).close(); }
	t.diagnostic("Synthetic restore and verification: " + (performance.now() - start).toFixed(1) + " ms");
	// Missing and modified members must both fail before creating a destination.
	const refused = join(dir, "refused");
	for (const path of paths) {
		const member = join(snapshot, path);
		const original = readFileSync(member);
		rmSync(member);
		assert.throws(() => restore(refused), { code: "ENOENT" });
		writeFileSync(member, "corrupt");
		assert.throws(() => restore(refused), /snapshot mismatch/);
		assert.equal(existsSync(refused), false);
		writeFileSync(member, original);
	}
	assert.equal(existsSync(source), false);
});
