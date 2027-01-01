import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startArtifacts } from "../files/files.ts";
import { migrateRooms } from "../files/folders.ts";
import { createIn } from "../files/tool.ts";
import { mailer, pendingMail, post } from "../harness/mail.ts";
import { normalizeWhenBusy, userInput } from "./inputs.ts";
import { emptyAnswerRetry, toMessage } from "./messages.ts";
import { thirdInput } from "../files/docs.ts";
import { checkSubmitted, inputReceipt, scopedRequestId, submitOnce } from "./nonce.ts";
import {
	cancelQueued,
	conversationCutter,
	cuttable,
	heldEntry,
	interrupt,
	promoteAged,
	queuedConversations,
	queueSignature,
	switchQueuedMode,
} from "./steer.ts";

const TEST_MODEL = {
	id: "mock-steer-1",
	name: "Mock Steer 1",
	api: "anthropic-messages",
	provider: "mock",
	baseUrl: "https://mock.local",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 4096,
};

const emptyUsage = () => ({
	input: 10,
	output: 5,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 15,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const mkAssistant = (text: string, stopReason = "stop") => ({
	role: "assistant",
	content: [{ type: "text", text }],
	api: TEST_MODEL.api,
	provider: TEST_MODEL.provider,
	model: TEST_MODEL.id,
	usage: emptyUsage(),
	stopReason,
	timestamp: Date.now(),
});

const until = async (fn: () => Promise<boolean> | boolean, ms = 8000, step = 20): Promise<void> => {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (await fn()) return;
		await new Promise((r) => setTimeout(r, step));
	}
	throw new Error(`condition timed out after ${ms}ms`);
};

const flattenText = (messages: any[]): string =>
	messages
		.map((m) =>
			typeof m.content === "string"
				? m.content
				: Array.isArray(m.content)
					? m.content.map((b: any) => b.text ?? b.name ?? "").join(" ")
					: "",
		)
		.join("\n");

const deferred = <T = void>() => {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

const mockHttp = async (
	handle: (req: any, res: any, url: URL, helpers: any) => Promise<boolean>,
	method: string,
	path: string,
	payload?: unknown,
	headers: Record<string, string> = {},
) => {
	const rawBody = payload === undefined ? "" : JSON.stringify(payload);
	let status = 200;
	let resBody = "";
	const resHeaders: Record<string, string> = {};
	const req: any = { method, url: path, headers: { "content-type": "application/json", ...headers }, socket: { remoteAddress: "127.0.0.1" } };
	const res: any = {
		writeHead(code: number, h?: Record<string, string>) {
			status = code;
			if (h) Object.assign(resHeaders, h);
			return res;
		},
		end(chunk?: string | Buffer) {
			if (chunk !== undefined) resBody += typeof chunk === "string" ? chunk : chunk.toString("utf8");
			return res;
		},
	};
	const helpers = {
		body: async () => rawBody,
		json: (_req: any, r: any, data: unknown) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data)),
		send: () => {},
	};
	const handled = await handle(req, res, new URL(`http://127.0.0.1${path}`), helpers);
	return { handled, status, body: resBody, json: resBody ? JSON.parse(resBody) : undefined };
};

test("cuttable(models) isolates cuts by conversation sessionId and never aborts other threads or llm_query", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-steer-isolation-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		const startedA = deferred<void>();
		const startedB = deferred<void>();
		const startedLlmQuery = deferred<void>();
		const releaseB = deferred<void>();
		const releaseLlmQuery = deferred<void>();
		let aCut = false;
		let bAborted = false;
		let llmQueryAborted = false;

		const models: any = createModels({});
		models.getModel = (provider: string, id: string) =>
			provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;

		models.streamSimple = (_model: any, context: any, options?: any) => {
			const history = flattenText(context.messages ?? []);
			// 1. Non-conversation call (tools.llm_query): passes NO sessionId
			if (!options?.sessionId) {
				startedLlmQuery.resolve();
				const done = new Promise<any>((resolve) => {
					const onAbort = () => {
						llmQueryAborted = true;
						resolve(mkAssistant("llm_query aborted", "aborted"));
					};
					if (options?.signal?.aborted) return onAbort();
					options?.signal?.addEventListener("abort", onAbort, { once: true });
					releaseLlmQuery.promise.then(() => {
						options?.signal?.removeEventListener("abort", onAbort);
						resolve(mkAssistant("llm_query completed cleanly", "stop"));
					});
				});
				return {
					async *[Symbol.asyncIterator]() {
						const msg = await done;
						yield { type: "done", reason: msg.stopReason, message: msg };
					},
					result: () => done,
				};
			}

			// 2. Thread A first turn: hangs until cut
			if (history.includes("THREAD-A-FIRST") && !history.includes("STEER-A-NOW")) {
				startedA.resolve();
				const done = new Promise<any>((resolve) => {
					const partial = mkAssistant("partial A", "aborted");
					if (options?.signal?.aborted) {
						aCut = true;
						return resolve(partial);
					}
					const timer = setTimeout(() => resolve(mkAssistant("A timed out", "stop")), 15_000);
					options?.signal?.addEventListener(
						"abort",
						() => {
							aCut = true;
							clearTimeout(timer);
							resolve(partial);
						},
						{ once: true },
					);
				});
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "text_delta", delta: "partial A", partial: mkAssistant("partial A", "stop") };
						const msg = await done;
						yield { type: "done", reason: msg.stopReason, message: msg };
					},
					result: () => done,
				};
			}

			// 3. Thread B first turn: must NOT be aborted when Thread A is cut
			if (history.includes("THREAD-B-FIRST")) {
				startedB.resolve();
				const done = new Promise<any>((resolve) => {
					const onAbort = () => {
						bAborted = true;
						resolve(mkAssistant("B unexpectedly aborted", "aborted"));
					};
					if (options?.signal?.aborted) return onAbort();
					options?.signal?.addEventListener("abort", onAbort, { once: true });
					releaseB.promise.then(() => {
						options?.signal?.removeEventListener("abort", onAbort);
						resolve(mkAssistant("B finished intact", "stop"));
					});
				});
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "text_delta", delta: "working on B...", partial: mkAssistant("working on B...", "stop") };
						const msg = await done;
						yield { type: "done", reason: msg.stopReason, message: msg };
					},
					result: () => done,
				};
			}

			// 4. Thread A post-steer turn
			const msg = mkAssistant(history.includes("STEER-A-NOW") ? "ACK: handled STEER-A-NOW" : "ACK: other", "stop");
			return {
				async *[Symbol.asyncIterator]() {
					yield { type: "done", reason: "stop", message: msg };
				},
				result: async () => msg,
			};
		};

		const cutSession = cuttable(models);
		const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry: createRegistry() }, ctx);
		h.resume();
		try {
			const convA = await h.root(ctx);
			await convA.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);
			const convB = await h.createConversation(
				{ ownership: { kind: "ownerless" }, agent: { model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } } },
				ctx,
			);
			const cut = conversationCutter(h, cutSession, ctx);

			// Start Thread A, Thread B, and a concurrent llm_query stream (no sessionId)
			await convA.submit(userInput("THREAD-A-FIRST"), ctx);
			await convB.submit(userInput("THREAD-B-FIRST"), ctx);
			const llmQueryStream = models.streamSimple(TEST_MODEL, { messages: [{ role: "user", content: "subcall" }] }, {});
			const llmQueryPromise = llmQueryStream.result();

			await Promise.all([startedA.promise, startedB.promise, startedLlmQuery.promise]);

			// Fail-closed check: undefined sessionId must abort nothing
			assert.equal(cutSession(undefined), false);
			assert.equal(aCut, false);
			assert.equal(bAborted, false);
			assert.equal(llmQueryAborted, false);

			// Queue steer on Thread A and cut ONLY Thread A
			await convA.submit(userInput("STEER-A-NOW"), ctx);
			const liveA = await h.snapshot(LiveDoc, convA.id, ctx);
			const interrupted = await interrupt(h, liveA, () => cut(convA.id), ctx);
			assert.equal(interrupted, "generation");
			assert.equal(aCut, true);

			// Thread A finishes its steer while Thread B and llm_query are STILL untouched
			await until(async () => (await h.snapshot(LiveDoc, convA.id, ctx))?.run === undefined);
			assert.equal(bAborted, false, "cutting Thread A must NEVER abort Thread B");
			assert.equal(llmQueryAborted, false, "cutting Thread A must NEVER abort tools.llm_query");

			// Release Thread B and llm_query and verify both complete cleanly
			releaseB.resolve();
			releaseLlmQuery.resolve();
			const llmResult = await llmQueryPromise;
			assert.equal(llmResult.stopReason, "stop");
			assert.equal(llmResult.content[0].text, "llm_query completed cleanly");

			await until(async () => (await h.snapshot(LiveDoc, convB.id, ctx))?.run === undefined);
			const entriesB = (await convB.entries({ order: "ascending" }, 50, undefined, ctx)).items;
			assert.ok(
				entriesB.some((e: any) => e.kind === "pi.assistant" && JSON.stringify(e.model).includes("B finished intact")),
				"Thread B must finish with its intact answer",
			);
		} finally {
			releaseB.resolve();
			releaseLlmQuery.resolve();
			await h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("cancelQueued, switchQueuedMode, queueSignature, and userInput whenBusy preserve metadata without cutting active stream", async () => {
	assert.equal(normalizeWhenBusy(undefined), "steer");
	assert.equal(normalizeWhenBusy("steer"), "steer");
	assert.equal(normalizeWhenBusy("followUp"), "followUp");
	assert.equal(normalizeWhenBusy("bogus"), "steer");
	assert.equal(userInput("default mode").whenBusy, "steer");
	assert.equal(userInput("queued mode", undefined, Date.now(), undefined, [], [], undefined, "followUp").whenBusy, "followUp");

	const sig1 = queueSignature([{ id: 1, mode: "steer", text: "abc" }]);
	const sig2 = queueSignature([{ id: 1, mode: "followUp", text: "abc" }]);
	const sig3 = queueSignature([{ id: 1, mode: "followUp", text: "abcd" }]);
	assert.notEqual(sig1, sig2);
	assert.notEqual(sig2, sig3);

	const dir = mkdtempSync(join(tmpdir(), "log-queue-ops-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		const started = deferred<void>();
		const release = deferred<void>();
		let streamAborted = false;

		const models: any = createModels({});
		models.getModel = (provider: string, id: string) =>
			provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;
		models.streamSimple = (_model: any, context: any, options?: any) => {
			const history = flattenText(context.messages ?? []);
			if (history.includes("LONG-RUN")) {
				started.resolve();
				const done = new Promise<any>((resolve) => {
					const onAbort = () => {
						streamAborted = true;
						resolve(mkAssistant("aborted", "aborted"));
					};
					if (options?.signal?.aborted) return onAbort();
					options?.signal?.addEventListener("abort", onAbort, { once: true });
					release.promise.then(() => {
						options?.signal?.removeEventListener("abort", onAbort);
						resolve(mkAssistant("finished LONG-RUN", "stop"));
					});
				});
				return {
					async *[Symbol.asyncIterator]() {
						const msg = await done;
						yield { type: "done", reason: msg.stopReason, message: msg };
					},
					result: () => done,
				};
			}
			const msg = mkAssistant("follow-up answer", "stop");
			return {
				async *[Symbol.asyncIterator]() {
					yield { type: "done", reason: "stop", message: msg };
				},
				result: async () => msg,
			};
		};

		cuttable(models);
		const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry: createRegistry() }, ctx);
		h.resume();
		try {
			const root = await h.root(ctx);
			await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);

			await root.submit(userInput("LONG-RUN"), ctx);
			await started.promise;

			// Queue item 1 (default steer) with replyTo + image metadata
			const replyTo = { id: 1, author: "log", excerpt: "earlier line" };
			const imgs = [{ src: "/media/shot.png", content: { type: "image" as const, data: "AAAA", mimeType: "image/png" } }];
			await root.submit(userInput("edit me later", "Mac", 1_700_000_000_000, replyTo, imgs), ctx);
			// Queue item 2 (explicit followUp)
			await root.submit(userInput("switch my mode", "Mac", 1_700_000_001_000, undefined, [], [], undefined, "followUp"), ctx);

			await until(async () => ((await h.snapshot(InboxDoc, root.id, ctx))?.items ?? []).length === 2);
			const inbox0 = await h.snapshot(InboxDoc, root.id, ctx);
			const item1: any = inbox0!.items.find((i: any) => i.entry?.data?.text === "edit me later")!;
			const item2: any = inbox0!.items.find((i: any) => i.entry?.data?.text === "switch my mode")!;
			assert.equal(item1.mode, "steer");
			assert.equal(item2.mode, "followUp");

			// 1. Cancel item 1 -> recalls text, replyTo, images cleanly
			const cancelled = await cancelQueued({ itemId: item1.id, harness: h, conversationId: root.id, ctx });
			assert.equal(cancelled.status, "cancelled");
			if (cancelled.status === "cancelled") {
				assert.equal(cancelled.item.text, "edit me later");
				assert.deepEqual(cancelled.item.replyTo, replyTo);
				assert.deepEqual(cancelled.item.images, ["/media/shot.png"]);
				assert.equal(cancelled.item.mode, "steer");
			}
			// Second cancel returns not_found
			assert.deepEqual(await cancelQueued({ itemId: item1.id, harness: h, conversationId: root.id, ctx }), { status: "not_found" });

			// 2. Switch item 2 from followUp -> steer WITHOUT interrupting active stream
			const idemp = { scope: "queue-mode", sender: "local", nonce: "mode-1", payload: { item: item2.id, mode: "steer" }, ctx };
			const switched = await switchQueuedMode({
				itemId: item2.id,
				mode: "steer",
				harness: h,
				conversationId: root.id,
				ctx,
				resubmit: async (q, nextMode) => {
					const sub = await submitOnce(root, { type: "input", content: q.content, entry: q.entry, whenBusy: nextMode }, idemp);
					return sub.status === "conflict" ? "conflict" : "ok";
				},
			});
			assert.equal(switched.status, "switched");
			assert.equal(streamAborted, false, "switching queue mode must NOT interrupt the running stream");

			// Retrying same nonce detects duplicate; changing payload detects conflict
			assert.equal(await checkSubmitted(root, idemp), "duplicate");
			assert.equal(await checkSubmitted(root, { ...idemp, payload: { item: item2.id, mode: "followUp" } }), "conflict");

			// Verify item 2 is now queued as steer with preserved metadata, and switching to steer again is unchanged
			const inbox1 = await h.snapshot(InboxDoc, root.id, ctx);
			const promoted: any = inbox1!.items.find((i: any) => i.entry?.data?.text === "switch my mode")!;
			assert.equal(promoted.mode, "steer");
			assert.equal(promoted.entry?.data?.at, 1_700_000_001_000);
			assert.equal((await switchQueuedMode({
				itemId: promoted.id,
				mode: "steer",
				harness: h,
				conversationId: root.id,
				ctx,
				resubmit: async () => "ok",
			})).status, "unchanged");

			// Demote steer -> followUp
			const demoted = await switchQueuedMode({
				itemId: promoted.id,
				mode: "followUp",
				harness: h,
				conversationId: root.id,
				ctx,
				resubmit: async (q, nextMode) => root.submit({ type: "input", content: q.content, entry: q.entry, whenBusy: nextMode }, ctx),
			});
			assert.equal(demoted.status, "switched");
			const inbox2 = await h.snapshot(InboxDoc, root.id, ctx);
			assert.equal(inbox2!.items.find((i: any) => i.entry?.data?.text === "switch my mode")?.mode, "followUp");
			assert.equal(streamAborted, false);
		} finally {
			release.resolve();
			await h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("artifact threads have full queue/steer/cancel/mode/mail-deliver parity and isolated cut(cid) without cold hydration", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-artifact-queue-parity-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		const startedA = deferred<void>();
		const startedB = deferred<void>();
		const releaseB = deferred<void>();
		let aCut = false;
		let bAborted = false;

		const models: any = createModels({});
		models.getModel = (provider: string, id: string) =>
			provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;
		models.streamSimple = (_model: any, context: any, options?: any) => {
			const history = flattenText(context.messages ?? []);
			if (history.includes("ART-A-STREAM") && !history.includes("ART-A-STEER")) {
				startedA.resolve();
				const done = new Promise<any>((resolve) => {
					const partial = mkAssistant("art A partial", "aborted");
					if (options?.signal?.aborted) {
						aCut = true;
						return resolve(partial);
					}
					const timer = setTimeout(() => resolve(mkAssistant("art A timeout", "stop")), 15_000);
					options?.signal?.addEventListener(
						"abort",
						() => {
							aCut = true;
							clearTimeout(timer);
							resolve(partial);
						},
						{ once: true },
					);
				});
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "text_delta", delta: "art A partial", partial: mkAssistant("art A partial", "stop") };
						const msg = await done;
						yield { type: "done", reason: msg.stopReason, message: msg };
					},
					result: () => done,
				};
			}
			if (history.includes("ART-B-STREAM")) {
				startedB.resolve();
				const done = new Promise<any>((resolve) => {
					const onAbort = () => {
						bAborted = true;
						resolve(mkAssistant("art B aborted", "aborted"));
					};
					if (options?.signal?.aborted) return onAbort();
					options?.signal?.addEventListener("abort", onAbort, { once: true });
					releaseB.promise.then(() => {
						options?.signal?.removeEventListener("abort", onAbort);
						resolve(mkAssistant("art B completed intact", "stop"));
					});
				});
				return {
					async *[Symbol.asyncIterator]() {
						const msg = await done;
						yield { type: "done", reason: msg.stopReason, message: msg };
					},
					result: () => done,
				};
			}
			const msg = mkAssistant("art reply ok", "stop");
			return {
				async *[Symbol.asyncIterator]() {
					yield { type: "done", reason: "stop", message: msg };
				},
				result: async () => msg,
			};
		};

		const cutSession = cuttable(models);
		const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry: createRegistry() }, ctx);
		h.resume();
		try {
			const root = await h.root(ctx);
			await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);
			const cut = conversationCutter(h, cutSession, ctx);
			const mail = mailer({
				conversation: (cid: number) => h.conversation(cid as any, ctx),
				kind: "log.third",
				home: dir,
				ctx,
			});

			const modelRef = { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id };
			await root.commit((tx: any) => migrateRooms(tx, root.id), ctx);
			const artA: any = await root.commit(
				(tx: any) => createIn(tx, { title: "Art A", type: "markdown", source: "# A", room: root.id, from: root.id, model: modelRef }),
				ctx,
			);
			const artB: any = await root.commit(
				(tx: any) => createIn(tx, { title: "Art B", type: "markdown", source: "# B", room: root.id, from: root.id, model: modelRef }),
				ctx,
			);
			const artMail: any = await root.commit(
				(tx: any) => createIn(tx, { title: "Art Mail", type: "markdown", source: "# Mail", room: root.id, from: root.id, model: modelRef }),
				ctx,
			);

			// Spy on harness.conversation() to prove cold send/steer/cancel/mode NEVER hydrate conv.watch().
			let coldWatches = 0;
			const origConv = h.conversation.bind(h);
			const spiedHarness = new Proxy(h, {
				get(target, prop, receiver) {
					if (prop === "conversation") {
						return async (cid: any, c: any) => {
							const conv = await origConv(cid, c);
							if (!conv) return conv;
							return new Proxy(conv, {
								get(t2, p2, r2) {
									if (p2 === "watch") {
										return (...args: any[]) => {
											coldWatches++;
											return (t2.watch as any)(...args);
										};
									}
									const v = Reflect.get(t2, p2, r2);
									return typeof v === "function" ? v.bind(t2) : v;
								},
							});
						};
					}
					const v = Reflect.get(target, prop, receiver);
					return typeof v === "function" ? v.bind(target) : v;
				},
			});

			const arts = await startArtifacts({
				harness: spiedHarness,
				root,
				ctx,
				dir: process.cwd(),
				home: dir,
				toMessage,
				queueOf: () => [],
				onStop: () => {},
				cut,
				deliverMail: (id) => mail.deliverNow(id),
				input: async (_req: any, { text, whenBusy }: any) =>
					text ? userInput(String(text).trim(), "Mac", Date.now(), undefined, [], [], undefined, normalizeWhenBusy(whenBusy)) : undefined,
			});

			// Send to both cold artifact threads via HTTP (no SSE client open -> cold threads!)
			assert.equal((await mockHttp(arts.handle, "POST", `/api/artifacts/${artA.id}/send`, { text: "ART-A-STREAM" })).status, 204);
			assert.equal((await mockHttp(arts.handle, "POST", `/api/artifacts/${artB.id}/send`, { text: "ART-B-STREAM" })).status, 204);
			await Promise.all([startedA.promise, startedB.promise]);

			// Queue a followUp and a steer on cold Artifact A
			assert.equal(
				(await mockHttp(arts.handle, "POST", `/api/artifacts/${artA.id}/send`, { text: "ART-A-CANCEL-ME", whenBusy: "followUp" })).status,
				204,
			);
			assert.equal(
				(await mockHttp(arts.handle, "POST", `/api/artifacts/${artA.id}/send`, { text: "ART-A-STEER", whenBusy: "followUp" })).status,
				204,
			);

			await until(async () => ((await h.snapshot(InboxDoc, artA.id, ctx))?.items ?? []).length === 2);
			const inboxA = await h.snapshot(InboxDoc, artA.id, ctx);
			const cancelItem: any = inboxA!.items.find((i: any) => i.entry?.data?.text === "ART-A-CANCEL-ME")!;
			const steerItem: any = inboxA!.items.find((i: any) => i.entry?.data?.text === "ART-A-STEER")!;
			assert.equal(cancelItem.mode, "followUp");
			assert.equal(steerItem.mode, "followUp");

			// Switch steerItem followUp -> steer via HTTP without cutting Art A
			const modeRes = await mockHttp(arts.handle, "POST", `/api/artifacts/${artA.id}/queue/mode`, {
				id: steerItem.id,
				mode: "steer",
				nonce: "art-mode-1",
			});
			assert.equal(modeRes.status, 200);
			assert.equal(modeRes.json.ok, true);
			assert.equal(modeRes.json.mode, "steer");
			assert.equal(aCut, false);

			// Cancel cancelItem via HTTP and verify recalled text
			const cancelRes = await mockHttp(arts.handle, "POST", `/api/artifacts/${artA.id}/queue/cancel`, { id: cancelItem.id });
			assert.equal(cancelRes.status, 200);
			assert.equal(cancelRes.json.ok, true);
			assert.equal(cancelRes.json.text, "ART-A-CANCEL-ME");
			assert.equal((await mockHttp(arts.handle, "POST", `/api/artifacts/${artA.id}/queue/cancel`, { id: cancelItem.id })).status, 404);

			// Steer the promoted item on Artifact A -> cuts Art A's stream ONLY, NOT Art B!
			const inboxA2 = await h.snapshot(InboxDoc, artA.id, ctx);
			const promoted: any = inboxA2!.items.find((i: any) => i.entry?.data?.text === "ART-A-STEER")!;
			assert.equal(promoted.mode, "steer");
			const steerRes = await mockHttp(arts.handle, "POST", `/api/artifacts/${artA.id}/steer`, {
				id: promoted.id,
				nonce: "art-steer-1",
			});
			assert.equal(steerRes.status, 204);
			assert.equal(aCut, true, "artifact steer must cut that artifact's streaming answer");
			assert.equal(bAborted, false, "artifact A steer must NEVER cut artifact B");
			assert.equal(coldWatches, 0, "cold send/steer/cancel/mode must NOT hydrate full transcript watch");

			// Mail deliver endpoint on idle thread with queued mail
			post(artMail.id, { by: "Log", at: Date.now(), text: "queued letter for artMail", data: { text: "queued letter for artMail", by: "Log", kind: "fyi", at: Date.now() } }, dir);
			assert.equal(pendingMail(artMail.id, dir).length, 1);
			const mailRes = await mockHttp(arts.handle, "POST", `/api/artifacts/${artMail.id}/mail/deliver`);
			assert.equal(mailRes.status, 200);
			assert.equal(mailRes.json.ok, true);
			assert.equal(mailRes.json.delivered, 1);
			assert.deepEqual(mailRes.json.pendingMail, []);
			assert.equal(pendingMail(artMail.id, dir).length, 0);

			// Clean finish for Art B
			releaseB.resolve();
			await until(async () => (await h.snapshot(LiveDoc, artB.id, ctx))?.run === undefined);
		} finally {
			releaseB.resolve();
			await h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("promoteAged moves aged mail on a busy thread to steer, keeping order, receipt and holds, without interrupting", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-promote-aged-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		const started = deferred<void>();
		const release = deferred<void>();
		let streamAborted = false;
		let longStarted = false;
		const models: any = createModels({});
		models.getModel = (provider: string, id: string) =>
			provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;
		models.streamSimple = (_model: any, context: any, options?: any) => {
			const long = flattenText(context.messages ?? []).includes("LONG-RUN") && !longStarted;
			const done = long
				? new Promise<any>((resolve) => {
					longStarted = true;
					started.resolve();
					options?.signal?.addEventListener("abort", () => { streamAborted = true; resolve(mkAssistant("aborted", "aborted")); }, { once: true });
					release.promise.then(() => resolve(mkAssistant("finished LONG-RUN", "stop")));
				})
				: Promise.resolve(mkAssistant("ok", "stop"));
			return {
				async *[Symbol.asyncIterator]() {
					const msg = await done;
					yield { type: "done", reason: msg.stopReason, message: msg };
				},
				result: () => done,
			};
		};
		const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry: createRegistry() }, ctx);
		h.resume();
		try {
			const root = await h.root(ctx);
			await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);
			const now = Date.now();
			const old = now - 10 * 60_000;
			const items = async () => ((await h.snapshot(InboxDoc, root.id, ctx))?.items ?? []) as any[];
			const byText = async (t: string) => (await items()).find((i) => i.entry?.data?.text === t);

			// Idle: nothing to do, and nothing starts a turn.
			assert.deepEqual(await promoteAged({ harness: h, ctx, conversations: [root.id], afterMs: 120_000, now }), []);
			assert.equal((await h.snapshot(LiveDoc, root.id, ctx))?.run, undefined);

			await root.submit(userInput("LONG-RUN"), ctx);
			await started.promise;
			const mailIdemp = { scope: "mcp", sender: "app", nonce: "n1", payload: { text: "mail A" }, ctx };
			await submitOnce(root, { ...thirdInput("mail A", "MCP app app / send", old), whenBusy: "followUp" }, mailIdemp);
			await root.submit(userInput("my own later", "Mac", old, undefined, [], [], undefined, "followUp"), ctx);
			await root.submit({ ...thirdInput("held B", "thread 7", old), entry: heldEntry(thirdInput("held B", "thread 7", old).entry, "followUp"), whenBusy: "followUp" } as any, ctx);
			await root.submit({ ...thirdInput("young C", "thread 7", now), whenBusy: "followUp" } as any, ctx);
			await root.submit({ ...thirdInput("old D", "thread 7", old), whenBusy: "followUp" } as any, ctx);
			await until(async () => (await items()).length === 5);
			const first = await byText("mail A");
			const receiptBefore = await inputReceipt(root, scopedRequestId("mcp", "app", "n1"), ctx);
			assert.equal(receiptBefore.submissionId, first.id);

			assert.deepEqual(queuedConversations(dbPath), [root.id]);
			assert.deepEqual(await promoteAged({ harness: h, ctx, conversations: [root.id], afterMs: 0, now }), []);
			const done = await promoteAged({ harness: h, ctx, conversations: [root.id], afterMs: 120_000, now });
			// A is promoted; the user's own followUp and the held one stay; young C is not due, so D behind it waits too.
			assert.deepEqual(done.map((p) => [p.id, p.waitedMs]), [[first.id, 10 * 60_000]]);
			const a = await byText("mail A");
			assert.equal(a.mode, "steer");
			assert.equal(a.id, first.id, "changed in place, never withdrawn and resubmitted");
			assert.equal(a.entry.kind, "log.third");
			assert.equal(a.entry.data.by, "MCP app app / send");
			assert.equal(a.entry.data.at, old);
			assert.deepEqual(a.entry.data.promoted, { at: now, waitedMs: 10 * 60_000 });
			for (const t of ["my own later", "held B", "young C", "old D"]) assert.equal((await byText(t)).mode, "followUp", t);
			assert.equal(streamAborted, false, "promotion must not interrupt the running step");
			// The receipt follows the message; the nonce still deduplicates a retry.
			const receipt = await inputReceipt(root, scopedRequestId("mcp", "app", "n1"), ctx);
			assert.equal(receipt.submissionId, receiptBefore.submissionId);
			assert.equal(receipt.delivery, "queued");
			assert.equal((await submitOnce(root, { ...thirdInput("mail A", "MCP app app / send", old), whenBusy: "followUp" }, mailIdemp)).status, "duplicate");

			// Idempotent: a second sweep (as after a restart, with a fresh memory) finds nothing more to do.
			assert.deepEqual(await promoteAged({ harness: h, ctx, conversations: [root.id], afterMs: 120_000, now }), []);

			// Later C is due too: C then D, in order, bounded by limit.
			const later = now + 5 * 60_000;
			assert.equal((await promoteAged({ harness: h, ctx, conversations: [root.id], afterMs: 120_000, now: later, limit: 1 })).length, 1);
			assert.equal((await byText("young C")).mode, "steer");
			assert.equal((await byText("old D")).mode, "followUp");
			assert.equal((await promoteAged({ harness: h, ctx, conversations: [root.id], afterMs: 120_000, now: later })).length, 1);
			// A steer the user queued after old mail keeps that mail waiting, so it never goes in ahead of his steer.
			await root.submit({ ...thirdInput("old E", "thread 7", old), whenBusy: "followUp" } as any, ctx);
			await root.submit(userInput("steer after E", "Mac", later), ctx);
			await until(async () => (await items()).length === 7);
			assert.deepEqual(await promoteAged({ harness: h, ctx, conversations: [root.id], afterMs: 120_000, now: later }), []);
			const steers = (await items()).filter((i) => i.mode === "steer").map((i) => i.entry?.data?.text);
			assert.deepEqual(steers, ["mail A", "young C", "old D", "steer after E"]);
			assert.equal(streamAborted, false);
		} finally {
			release.resolve();
			await h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("only an unanswered empty reply submits a retry, with one Pi receipt", async t => {
	const dir = mkdtempSync(join(tmpdir(), "log-empty-"));
	const models = createModels({});
	let calls = 0;
	Object.assign(models, {
		getModel: () => TEST_MODEL,
		streamSimple: () => {
			const message = mkAssistant(++calls === 2 ? "answered" : "");
			return { result: async () => message, async *[Symbol.asyncIterator]() { yield { type: "done", reason: "stop", message }; } };
		},
	});
	const h = await Harness.open(await openNodeSqliteStorage(join(dir, "log.sqlite")), { models, registry: createRegistry() }, ctx);
	t.after(async () => { await h.close(ctx); rmSync(dir, { recursive: true, force: true }); });
	const root = await h.root(ctx);
	await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);
	const timers: (() => void)[] = [], failures: string[] = [];
	const retries: ReturnType<typeof root.submit>[] = [];
	const onAnswer = emptyAnswerRetry(input => {
		assert.equal(input.whenBusy, "followUp");
		const sub = root.submit(input, ctx);
		retries.push(sub);
		return sub;
	}, line => failures.push(line), (fn, ms) => { assert.equal(ms, 300); timers.push(fn); });
	const deliver = async (sub: Awaited<ReturnType<typeof root.submit>>) => {
		const receipt = await sub.wait(ctx);
		assert.ok(receipt.type === "input" && receipt.status === "done");
		const entries = (await root.entries({ order: "ascending" }, 20, undefined, ctx)).items;
		for (const id of [receipt.entry, receipt.answer]) {
			const entry = entries.find(e => e.id === id)!;
			assert.ok(toMessage(entry));
			onAnswer(entry);
		}
		return entries.find(e => e.id === receipt.answer)!;
	};
	const empty = await deliver(await root.submit(userInput("first"), ctx));
	await deliver(await root.submit(userInput("second"), ctx));
	await deliver(await root.submit(userInput("third"), ctx));
	assert.equal(timers.length, 2);
	timers.shift()!(); // the first timer must not spend the third answer's retry
	assert.equal(retries.length, 0);
	timers.shift()!();
	await deliver(await retries[0]);
	assert.equal(calls, 4);
	assert.equal(retries.length, 1);
	assert.equal(failures.length, 1);
	const answer = empty.model![0];
	assert.ok(answer.role === "assistant");
	for (const stopReason of ["aborted", "error"] as const) onAnswer({ ...empty, model: [{ ...answer, stopReason }] });
	assert.equal(timers.length, 0);
	onAnswer(empty);
	onAnswer({ ...empty, model: [{ ...answer, content: [{ type: "toolCall", id: "call", name: "tool", arguments: {} }] }] });
	timers.shift()!();
	assert.equal(retries.length, 1);
});
