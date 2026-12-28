import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { preflightCodemode, readFileTool, SYS1_CAPABILITY_SPEC } from "./codemode.ts";
import { GEMINI_4_HELIUM } from "./google-decisions.ts";
import {
	buildGeminiImagePayload,
	GEMINI_IMAGE_MODELS,
	GOOGLE_IMAGES_API,
	googleImagesApi,
	parseGeminiImageResponse,
} from "./google-images.ts";
import {
	createLlmQuery,
	effectiveMaxTokensForModel,
	parseJsonReply,
	resolveChatModel,
	resolveReasoningForModel,
} from "./llm-query.ts";
import { piAdapters } from "./models.ts";
import { toMessage } from "../server/messages.ts";
import { readToolImage } from "../server/tool-image.ts";

test("toMessage emits lightweight toolImages and readToolImage serves safe raster bytes from log.sqlite", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-tool-img-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
		const pngB64 = pngBytes.toString("base64");
		const entry = {
			id: 4242,
			at: 1_700_000_000_000,
			model: [
				{
					role: "toolResult",
					toolCallId: "call_img_1",
					toolName: "codemode",
					timestamp: 1_700_000_000_123,
					content: [
						{ type: "text", text: "rendered diagram" },
						{ type: "image", data: pngB64, mimeType: "image/png" },
					],
				},
			],
		};

		const msg = toMessage(entry) as any;
		assert.ok(msg);
		assert.equal(msg.role, "assistant");
		assert.equal(msg.id, 4242);
		assert.deepEqual(msg.toolImages, [
			{
				callId: "call_img_1",
				toolName: "codemode",
				index: 0,
				src: "/api/tool-image/4242/0",
				mimeType: "image/png",
			},
		]);

		// Text-only toolResult stays suppressed
		assert.equal(
			toMessage({
				id: 4243,
				model: [{ role: "toolResult", toolCallId: "c2", toolName: "bash", content: [{ type: "text", text: "ok" }] }],
			}),
			undefined,
		);

		const db = new DatabaseSync(dbPath);
		db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, head INTEGER, commit_seq INTEGER, record TEXT)");
		db.prepare("INSERT INTO entries VALUES (4242, 1, NULL, 1, ?)").run(JSON.stringify(entry));
		db.prepare("INSERT INTO entries VALUES (4244, 1, NULL, 2, ?)").run(
			JSON.stringify({
				id: 4244,
				model: [
					{
						role: "toolResult",
						toolCallId: "c_svg",
						toolName: "read",
						content: [{ type: "image", data: Buffer.from("<svg/>").toString("base64"), mimeType: "image/svg+xml" }],
					},
				],
			}),
		);
		db.close();

		const img = readToolImage(dbPath, 4242, 0);
		assert.ok(img);
		assert.equal(img.mimeType, "image/png");
		assert.deepEqual(img.data, pngBytes);
		assert.equal(readToolImage(dbPath, 4242, 1), undefined);
		assert.equal(readToolImage(dbPath, 4244, 0), undefined, "must refuse inline svg+xml");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("llm_query fixes: resilient JSON, safe reasoning clamping, thinking headroom + retry, aliases, and softBudget", async () => {
	// 1. Resilient JSON parsing
	assert.deepEqual(parseJsonReply('Here is the JSON:\n```json\n{"ok":true,"n":3}\n```\nDone.'), {
		ok: true,
		value: { ok: true, n: 3 },
	});
	assert.deepEqual(parseJsonReply('Sure! {"items":[1,2]} Hope that helps.'), {
		ok: true,
		value: { items: [1, 2] },
	});

	// 2. Safe reasoning clamping (gemini-4-neon rejects off/minimal -> clamps to "low"; helium -> "minimal")
	const neonModel: any = {
		provider: "google",
		id: "gemini-4-neon",
		reasoning: true,
		maxTokens: 65_536,
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null },
	};
	assert.equal(resolveReasoningForModel("off", neonModel), "low");
	assert.equal(resolveReasoningForModel("minimal", neonModel), "low");
	assert.equal(resolveReasoningForModel(undefined, neonModel, { json: true, maxTokens: 512 }), "low");
	assert.equal(resolveReasoningForModel("off", GEMINI_4_HELIUM), "minimal");
	assert.equal(resolveReasoningForModel(undefined, GEMINI_4_HELIUM, { json: true }), "minimal");
	assert.ok(effectiveMaxTokensForModel(512, neonModel, "low") >= 2560, "adds thinking headroom on Gemini");

	// 3. Model alias & dot-vs-dash normalization
	const catalog: any[] = [
		neonModel,
		GEMINI_4_HELIUM,
		{ provider: "anthropic", id: "claude-opus-5-6", api: "anthropic-messages", name: "Opus 5.6" },
		{ provider: "anthropic", id: "claude-sonnet-5-6", api: "anthropic-messages", name: "Sonnet 5.6" },
		{ provider: "anthropic", id: "claude-haiku-5-5", api: "anthropic-messages", name: "Haiku 5.5" },
	];
	let calls = 0;
	const seenOpts: any[] = [];
	const models: any = {
		getModelsOfType: (t: string) => (t === "chat" ? catalog : []),
		getAvailableOfType: async (t: string) => (t === "chat" ? catalog : []),
		getModelOfType: (t: string, p: string, id: string) =>
			t === "chat" ? catalog.find((m) => m.provider === p && m.id === id) : undefined,
		completeSimple: async (model: any, _ctx: any, opts: any) => {
			calls++;
			seenOpts.push({ model: model.id, maxTokens: opts.maxTokens, reasoning: opts.reasoning });
			if (calls === 1) {
				// Simulate thinking tokens starving JSON output on first attempt
				return {
					role: "assistant",
					content: [{ type: "thinking", thinking: "long chain of thought..." }],
					stopReason: "length",
					usage: { input: 50, output: 512, cacheRead: 0, cacheWrite: 0, totalTokens: 562, cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 } },
				};
			}
			return {
				role: "assistant",
				content: [{ type: "text", text: '{"recovered":true}' }],
				stopReason: "stop",
				usage: { input: 50, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 70, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } },
			};
		},
	};

	assert.equal((await resolveChatModel("Neon", models, {})).id, "gemini-4-neon");
	assert.equal((await resolveChatModel("Helium", models, {})).id, "gemini-4-helium");
	assert.equal((await resolveChatModel("claude-opus-5.6", models, {})).id, "claude-opus-5-6");
	assert.equal((await resolveChatModel("anthropic/claude-opus-5.6", models, {})).id, "claude-opus-5-6");
	assert.equal((await resolveChatModel("Sonnet", models, {})).id, "claude-sonnet-5-6");
	assert.equal((await resolveChatModel("Haiku", models, {})).id, "claude-haiku-5-5");

	// 4. Auto-retry on thinking-starved JSON + softBudget checkpoint return
	const lq = createLlmQuery({ maxCalls: () => 2, maxUsd: () => 1.0 });
	const api = (callId: string): any => ({
		taskId: 1,
		conversationId: 1,
		callId,
		now: () => Date.now(),
		agent: async () => ({ model: { provider: "google", modelId: "gemini-4-neon" } }),
		models,
	});

	const r1: any = await lq.tool.execute({ prompt: "extract", model: "Neon", reasoning: "off", json: true, maxTokens: 512 } as any, api("cm1/c1"), {} as any);
	assert.ok(!r1.isError);
	assert.deepEqual(r1.structuredOutput.parsed, { recovered: true });
	assert.equal(seenOpts.length, 2, "retried once after thinking starved output");
	assert.equal(seenOpts[0].reasoning, "low", "clamped off -> low on neon");
	assert.ok(seenOpts[1].maxTokens >= 4096, "retry raised maxTokens");
	assert.equal(r1.structuredOutput.budget.calls, 2);
	assert.equal(r1.structuredOutput.budget.remainingCalls, 0);

	// Soft budget returns structured budget_exceeded instead of throwing away script state
	const r2: any = await lq.tool.execute({ prompt: "one more", softBudget: true } as any, api("cm1/c2"), {} as any);
	assert.equal(r2.isError, true);
	assert.equal(r2.structuredOutput.stopReason, "budget_exceeded");
	assert.equal(r2.structuredOutput.budgetExceeded, true);
	assert.equal(r2.structuredOutput.budget.callLimit, 2);
});

test("Gemini image-gen models register in Google provider and generateImages parses Gemini responses", async () => {
	const googleAdapter = piAdapters().find((a: any) => a.id === "pi-ai-google");
	assert.ok(googleAdapter?.provider);
	const models = createModels({
		credentials: {
			read: async (id: string) => (id === "google" ? { type: "api_key", key: "test-key" } : undefined),
			list: async () => [{ providerId: "google", type: "api_key" }],
		} as any,
	});
	models.setProvider(googleAdapter.provider);

	const availImages = await models.getAvailableOfType("image");
	const ids = availImages.map((m) => m.id);
	assert.ok(ids.includes("gemini-nano-banana-3"), `missing gemini-nano-banana-3 in ${ids}`);
	assert.ok(ids.includes("gemini-3.1-flash-image"), `missing gemini-3.1-flash-image in ${ids}`);
	assert.ok(ids.includes("gemini-3-pro-image"), `missing gemini-3-pro-image in ${ids}`);

	const payload = buildGeminiImagePayload(
		{
			input: [
				{ type: "text", text: "draw a Tufte sparkline" },
				{ type: "image", data: "AAAA", mimeType: "image/png" },
			],
		},
		{ aspectRatio: "16:9", size: "2K" },
	);
	assert.deepEqual(payload.generationConfig, {
		responseModalities: ["TEXT", "IMAGE"],
		imageConfig: { aspectRatio: "16:9", imageSize: "2K" },
	});
	assert.equal(payload.contents[0].parts.length, 2);

	const parsed = parseGeminiImageResponse(
		{
			responseId: "resp-img-1",
			candidates: [
				{
					content: {
						parts: [
							{ thought: true, text: "internal planning" },
							{ text: "Generated diagram." },
							{ inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } },
						],
					},
				},
			],
			usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 1290, totalTokenCount: 1410 },
		},
		GEMINI_IMAGE_MODELS[0],
	);
	assert.equal(parsed.responseId, "resp-img-1");
	assert.equal(parsed.output.length, 2);
	assert.deepEqual(parsed.output[0], { type: "text", text: "Generated diagram." });
	assert.deepEqual(parsed.output[1], { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" });
	assert.equal(parsed.usage?.totalTokens, 1410);

	// Mocked fetch through googleImagesApi
	let fetchedUrl = "";
	const res = await googleImagesApi.generateImages(
		GEMINI_IMAGE_MODELS[0],
		{ input: [{ type: "text", text: "clean diagram" }] },
		{
			apiKey: "test-key",
			aspectRatio: "16:9",
			fetch: (async (url: string) => {
				fetchedUrl = url;
				return new Response(
					JSON.stringify({
						candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/webp", data: "UklGRg==" } }] } }],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}) as any,
		} as any,
	);
	assert.equal(res.api, GOOGLE_IMAGES_API);
	assert.equal(res.stopReason, "stop");
	assert.match(fetchedUrl, /models\/gemini-nano-banana-3:generateContent$/);
	assert.deepEqual(res.output, [{ type: "image", data: "UklGRg==", mimeType: "image/webp" }]);
});

test("read_file loads >100KB JSON manifests without truncation and refuses oversized files cleanly", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-read-file-"));
	try {
		const bigObj = {
			items: Array.from({ length: 2500 }, (_, i) => ({ id: i, label: `item-${i}`, payload: "x".repeat(40) })),
		};
		const bigPath = join(dir, "manifest.json");
		writeFileSync(bigPath, JSON.stringify(bigObj, null, 2), "utf8");

		const res: any = await readFileTool.execute({ path: bigPath, json: true } as any, {} as any, {} as any);
		assert.ok(res.structuredOutput.bytes > 100_000);
		assert.equal(res.structuredOutput.data.items.length, 2500);
		assert.equal(res.structuredOutput.data.items[2499].id, 2499);

		await assert.rejects(
			() => readFileTool.execute({ path: bigPath, maxBytes: 1024 } as any, {} as any, {} as any),
			/over 1,024-byte limit/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("SYS1_CAPABILITY_SPEC documents exact classify/llm_query/image/read_file shapes & preflightCodemode catches bugs in <5ms", () => {
	assert.match(SYS1_CAPABILITY_SPEC, /\.probability.*NEVER `\.probabilities\.true`/);
	assert.match(SYS1_CAPABILITY_SPEC, /0-indexed/);
	assert.match(SYS1_CAPABILITY_SPEC, /read `r\.parsed` directly/);
	assert.match(SYS1_CAPABILITY_SPEC, /gemini-nano-banana-3/);
	assert.match(SYS1_CAPABILITY_SPEC, /tools\.read_file/);

	// Syntax error caught immediately
	const t0 = performance.now();
	const syn = preflightCodemode("const x = `unterminated;");
	assert.equal(syn.ok, false);
	assert.ok(performance.now() - t0 < 50);

	// Wrong tool arg keys caught
	const badArgs = preflightCodemode(`
		await tools.keys({ list: true });
		await tools.history({ kinds: ["user"] });
		await tools.bash({ cmd: "ls" });
		await tools.read({ filePath: "a.txt" });
		await tools.sql({ sql: "SELECT 1" });
	`);
	assert.equal(badArgs.ok, false);
	if (!badArgs.ok) assert.equal(badArgs.errors.length, 5);

	// llm_query JSON.parse & bool .probabilities.true traps caught
	const badShapes = preflightCodemode(`
		const a = JSON.parse(await tools.llm_query({ prompt: "hi", json: true }));
		const c = await models.classify(m, { state: {}, questions: { ok: { type: "bool", instructions: "?", criteria: { true: "y", false: "n" } } } });
		return c.answers.ok.probabilities.true;
	`);
	assert.equal(badShapes.ok, false);
	if (!badShapes.ok) assert.equal(badShapes.errors.length, 2);

	// Bad entries SQL columns caught
	const badSql = preflightCodemode(`await tools.sql({ db: "log", query: "SELECT id, at, kind FROM entries LIMIT 5" })`);
	assert.equal(badSql.ok, false);

	// Valid scripts pass with zero false positives (incl. choice .probabilities, valid SQL, valid CTEs)
	const valid = preflightCodemode(`
		const keys = await tools.keys({});
		const rows = await tools.sql({ db: "log", query: "SELECT id, conversation_id, json_extract_string(record, '$.kind') AS k FROM entries LIMIT 5" });
		const cte = await tools.sql({ db: "log", query: "WITH entries AS (SELECT 1 AS at, 'x' AS kind) SELECT at, kind FROM entries" });
		const r = await tools.llm_query({ prompt: "hi", json: true });
		const c = await models.classify(m, { state: {}, questions: { pick: { type: "choice", instructions: "?", criteria: { a: "A", b: "B" } } } });
		return { keys, rows, cte, parsed: r.parsed, p: c.answers.pick.probabilities.a };
	`);
	assert.deepEqual(valid, { ok: true });
});
