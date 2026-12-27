import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openRecall, resolveModelPath, selectDiverse, shouldSkipRecall, withRecall } from "./recall.ts";

test("shouldSkipRecall skips short replies, todo gate clicks, and agent relays", () => {
	assert.equal(shouldSkipRecall("ok thanks"), true);
	assert.equal(shouldSkipRecall("[todo pin-core] Do it right now"), true);
	assert.equal(shouldSkipRecall("[From Claude Code on laptop] please check this file"), true);
	assert.equal(shouldSkipRecall("[Handoff] continuing work on context management"), true);
	assert.equal(shouldSkipRecall("Can we check how recall handles duplicate topics today?"), false);
});

test("selectDiverse caps memory hits to 1 per topic unless exceptional and deduplicates near-identical the user hits", () => {
	const v1 = new Float32Array([1, 0, 0]);
	const v1Near = new Float32Array([0.98, 0.199, 0]); // dot = 0.98 >= 0.90
	const v2 = new Float32Array([0, 1, 0]);
	const ranked = [
		{ kind: "memory", ref: "projects/log", text: "para A about recall", p: 0.92 },
		{ kind: "memory", ref: "projects/log", text: "para B about recall (mediocre)", p: 0.74 },
		{ kind: "memory", ref: "projects/log", text: "para C about recall (exceptional)", p: 0.91 },
		{ kind: "memory", ref: "projects/log", text: "para D third from same topic", p: 0.90 },
		{ kind: "memory", ref: "infra", text: "para E infra", p: 0.80 },
		{ kind: "max", ref: "e100", text: "check context bloat across threads", p: 0.93, v: v1 },
		{ kind: "max", ref: "e101", text: "please check context bloat across threads", p: 0.90, v: v1Near },
		{ kind: "max", ref: "e102", text: "ap company break starts tomorrow", p: 0.85, v: v2 },
	];
	const picked = selectDiverse(ranked);
	const mem = picked.filter((x) => x.kind === "memory");
	const max = picked.filter((x) => x.kind === "max");
	assert.deepEqual(
		mem.map((x) => x.text),
		["para A about recall", "para C about recall (exceptional)", "para E infra"],
	);
	assert.deepEqual(
		max.map((x) => x.ref),
		["e100", "e102"],
	);
});

test("withRecall appends cleanly to string or content array", () => {
	assert.equal(withRecall("hello", "\n\n<recall>x</recall>"), "hello\n\n<recall>x</recall>");
	assert.deepEqual(withRecall([{ type: "text", text: "hi" }], "\n<recall>y</recall>"), [{ type: "text", text: "hi\n<recall>y</recall>" }]);
});

test("resolveModelPath prefers <home>/models over HF cache and returns undefined if neither exists", () => {
	const home = "/tmp/test-log-home";
	const durable = `${home}/models/nomic-embed-text-v1.5.Q8_0.gguf`;
	assert.equal(resolveModelPath(home, () => true), durable);
	const hfFallback = resolveModelPath(home, (p) => p !== durable && p.includes(".cache/huggingface"));
	assert.ok(hfFallback && hfFallback.includes(".cache/huggingface"));
	assert.equal(resolveModelPath(home, () => false), undefined);
});

const makeRecallFixture = () => {
	const dir = mkdtempSync(join(tmpdir(), "log-recall-test-"));
	const dbPath = join(dir, "log.sqlite");
	const db = new DatabaseSync(dbPath);
	db.exec(`
		CREATE TABLE memory (id INTEGER PRIMARY KEY, topic TEXT NOT NULL, text TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, record TEXT NOT NULL);
	`);
	db.prepare("INSERT INTO memory (id, topic, text, deleted) VALUES (1, 'infra', ?, 0)").run(
		"# Recall\nKeep nomic-embed-text inside ~/.log-server/models so Hugging Face cache sweeps never break auto-recall.",
	);
	db.close();
	return { dir, dbPath };
};

test("openRecall logs explicit outage error, Companion Noul block, and anyP in recall.jsonl", async () => {
	const { dir, dbPath } = makeRecallFixture();
	try {
		const unitVec = new Float32Array([1, 0, 0, 0]);
		const embedTexts = async (texts: string[]) => texts.map(() => unitVec);

		// 1) Embedding model missing -> explicit error in recall.jsonl (never silent pool: 0)
		const down = openRecall({
			dbPath,
			home: dir,
			autoIndex: false,
			ensureServer: async () => ({ ok: false, reason: "embedding model missing" }),
			embedTexts,
		});
		assert.equal(await down.recall("where should we store the local embedding model?", 1), "");

		// 2) Companion Noul gate blocks recall -> logs anyP + companionBlocked: true
		const blocked = openRecall({
			dbPath,
			home: dir,
			autoIndex: false,
			ensureServer: async () => ({ ok: true }),
			embedTexts,
			classify: async () => ({
				answers: {
					any_relevant: { type: "bool", value: false, probability: 0.214 },
					c0: { type: "bool", value: true, probability: 0.85 },
				},
				usage: { cost: { total: 0.0001 } },
			}) as any,
		});
		assert.equal(await blocked.recall("where should we store the local embedding model?", 1), "");

		// 3) Classifier passes -> returns <recall> and logs anyP without companionBlocked
		const passed = openRecall({
			dbPath,
			home: dir,
			autoIndex: false,
			ensureServer: async () => ({ ok: true }),
			embedTexts,
			classify: async () => ({
				answers: {
					any_relevant: { type: "bool", value: true, probability: 0.912 },
					c0: { type: "bool", value: true, probability: 0.881 },
				},
				usage: { cost: { total: 0.0001 } },
			}) as any,
		});
		const out = await passed.recall("where should we store the local embedding model?", 1);
		assert.match(out, /<recall>/);
		assert.match(out, /memory infra:/);

		const rows = readFileSync(join(dir, "recall.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		assert.equal(rows.length, 3);
		assert.equal(rows[0].error, "embedding model missing");
		assert.equal(rows[0].pool, 0);
		assert.equal(rows[1].anyP, 0.214);
		assert.equal(rows[1].companionBlocked, true);
		assert.equal(rows[1].filtered, true);
		assert.deepEqual(rows[1].hits, []);
		assert.equal(rows[2].anyP, 0.912);
		assert.equal(rows[2].companionBlocked, undefined);
		assert.equal(rows[2].hits.length, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
