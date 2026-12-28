import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTool, Harness, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { userInput } from "../server/inputs.ts";
import { submitOnce } from "../server/nonce.ts";
import { conversationCutter, cuttable, interrupt, steerQueued } from "../server/steer.ts";

const TEST_MODEL = {
	id: "mock-1",
	name: "Mock 1",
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

const mkAssistant = (content: any[], stopReason = "stop") => ({
	role: "assistant",
	content,
	api: TEST_MODEL.api,
	provider: TEST_MODEL.provider,
	model: TEST_MODEL.id,
	usage: emptyUsage(),
	stopReason,
	timestamp: Date.now(),
});

const until = async (fn: () => Promise<boolean> | boolean, ms = 8000, step = 25): Promise<void> => {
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

const allEntries = async (conv: any) => {
	const out: any[] = [];
	let cursor: any;
	do {
		const page = await conv.entries({ order: "ascending" }, 200, cursor, ctx);
		out.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return out;
};

test("in-flight steer during active tool call survives server restart with single delivery and clean completion", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-steer-restart-tool-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		let toolStartedResolve!: () => void;
		const toolStarted = new Promise<void>((r) => {
			toolStartedResolve = r;
		});
		let toolRuns = 0;

		const makeHarness = async (phase: "before" | "after") => {
			const calls: string[] = [];
			const models: any = createModels({});
			models.getModel = (provider: string, id: string) =>
				provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;
			models.streamSimple = (_model: any, context: any, _options?: any) => {
				const msgs = context.messages ?? [];
				const history = flattenText(msgs);
				calls.push(`${phase}:${history}`);
				const hasAssistant = msgs.some((m: any) => m.role === "assistant");
				let msg: any;
				if (phase === "before" && !hasAssistant) {
					msg = mkAssistant(
						[{ type: "toolCall", id: "call-a-1", name: "slow_work", arguments: { goal: "A" } }],
						"toolUse",
					);
				} else if (history.includes("steer B: redirect to /v2")) {
					msg = mkAssistant([{ type: "text", text: "ACK: preserved A, applied steer B (/v2)" }], "stop");
				} else {
					msg = mkAssistant([{ type: "text", text: "ACK: A only" }], "stop");
				}
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "done", reason: msg.stopReason, message: msg };
					},
					result: async () => msg,
				};
			};
			models.completeSimple = async () => mkAssistant([{ type: "text", text: "summary" }], "stop");
			const cutSession = cuttable(models);
			const registry = createRegistry();
			registry.install(
				defineExtension({
					name: "test-slow-tool",
					tools: [
						defineTool({
							name: "slow_work",
							description: "Slow work representing Goal A",
							parameters: { type: "object", properties: { goal: { type: "string" } } } as any,
							replay: "unsafe",
							execute: async (_args: any, _api: any, callCtx: any) => {
								toolRuns++;
								toolStartedResolve();
								const sig: AbortSignal | undefined = callCtx?.abortSignal;
								await new Promise<void>((resolve) => {
									if (sig?.aborted) return resolve();
									const t = setTimeout(resolve, 15_000);
									sig?.addEventListener(
										"abort",
										() => {
											clearTimeout(t);
											resolve();
										},
										{ once: true },
									);
								});
								return { content: [{ type: "text", text: "interrupted during restart" }], isError: true };
							},
						}),
					],
				}),
			);
			const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry }, ctx);
			h.resume();
			const root = await h.root(ctx);
			const cut = conversationCutter(h, cutSession, ctx);
			if (phase === "before") {
				await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);
			}
			return { h, root, cut: () => cut(root.id), calls };
		};

		// Phase 1: Goal A enters slow_work, then an in-flight steer B is submitted before restart.
		const s1 = await makeHarness("before");
		const rA = await submitOnce(s1.root, userInput("build docs skeleton A"), {
			scope: "send",
			sender: "max",
			nonce: "goal-a-1",
			payload: { text: "build docs skeleton A" },
			ctx,
		});
		assert.equal(rA.status, "submitted");

		await toolStarted;
		await until(async () => {
			const live = await s1.h.snapshot(LiveDoc, s1.root.id, ctx);
			return (live?.tools ?? []).some((t: any) => t.status !== "done");
		});

		const steerOpts = {
			scope: "send",
			sender: "max",
			nonce: "steer-b-1",
			payload: { text: "steer B: redirect to /v2" },
			ctx,
		};
		const rB1 = await submitOnce(s1.root, userInput("steer B: redirect to /v2"), steerOpts);
		assert.equal(rB1.status, "submitted");

		// Confirm steer B is queued in pi.inbox with mode === "steer" while A's tool is still in-flight.
		const inboxBefore = (await s1.h.snapshot(InboxDoc, s1.root.id, ctx))?.items ?? [];
		assert.equal(inboxBefore.some((i: any) => i.mode === "steer" && i.entry?.data?.text === "steer B: redirect to /v2"), true);

		// Simulate server restart mid-flight (tool running + steer queued).
		await s1.h.close(ctx);

		// Phase 2: Reopen harness on the exact same log.sqlite and verify recovery.
		const s2 = await makeHarness("after");
		try {
			// Client retry with the same nonce after restart must not duplicate the steer.
			const rB2 = await submitOnce(s2.root, userInput("steer B: redirect to /v2"), steerOpts);
			assert.equal(rB2.status, "duplicate");

			// Wait for the recovered run to drain inbox and finish answering steer B.
			await until(async () => {
				const live = await s2.h.snapshot(LiveDoc, s2.root.id, ctx);
				const inbox = (await s2.h.snapshot(InboxDoc, s2.root.id, ctx))?.items ?? [];
				const entries = await allEntries(s2.root);
				const answeredB = entries.some(
					(e) =>
						e.kind === "pi.assistant" &&
						JSON.stringify(e.model).includes("ACK: preserved A, applied steer B (/v2)"),
				);
				return live?.run === undefined && inbox.length === 0 && answeredB;
			});

			const entries = await allEntries(s2.root);
			const userTexts = entries.filter((e) => e.kind === "log.user").map((e) => e.data?.text);
			assert.deepEqual(
				userTexts.filter((t) => t === "steer B: redirect to /v2"),
				["steer B: redirect to /v2"],
			);
			assert.deepEqual(
				userTexts.filter((t) => t === "build docs skeleton A"),
				["build docs skeleton A"],
			);
			// Unsafe tool from before restart must NOT have been blindly re-executed on recovery.
			assert.equal(toolRuns, 1);
		} finally {
			await s2.h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("follow-up promoted to steer during streaming generation survives restart after cut()", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-steer-restart-stream-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		let streamStartedResolve!: () => void;
		const streamStarted = new Promise<void>((r) => {
			streamStartedResolve = r;
		});
		let postRestartCalls = 0;

		const makeHarness = async (phase: "before" | "after") => {
			const models: any = createModels({});
			models.getModel = (provider: string, id: string) =>
				provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;
			models.streamSimple = (_model: any, context: any, options?: any) => {
				const history = flattenText(context.messages ?? []);
				if (phase === "before") {
					streamStartedResolve();
					const partial = mkAssistant([{ type: "text", text: "Working on A..." }], "aborted");
					const done = new Promise<any>((resolve) => {
						if (options?.signal?.aborted) return resolve(partial);
						const t = setTimeout(() => resolve(partial), 15_000);
						options?.signal?.addEventListener(
							"abort",
							() => {
								clearTimeout(t);
								resolve(partial);
							},
							{ once: true },
						);
					});
					return {
						async *[Symbol.asyncIterator]() {
							yield { type: "text_delta", delta: "Working on A..." };
							const msg = await done;
							yield { type: "done", reason: msg.stopReason, message: msg };
						},
						result: () => done,
					};
				}
				postRestartCalls++;
				const reply = history.includes("promoted steer B")
					? "ACK: post-restart handled promoted steer B"
					: "ACK: unexpected missing steer";
				const msg = mkAssistant([{ type: "text", text: reply }], "stop");
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "done", reason: "stop", message: msg };
					},
					result: async () => msg,
				};
			};
			models.completeSimple = async () => mkAssistant([{ type: "text", text: "summary" }], "stop");
			const cutSession = cuttable(models);
			const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry: createRegistry() }, ctx);
			h.resume();
			const root = await h.root(ctx);
			const cut = conversationCutter(h, cutSession, ctx);
			if (phase === "before") {
				await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);
			}
			return { h, root, cut: () => cut(root.id) };
		};

		// Phase 1: Turn A starts streaming; a followUp is queued and promoted to steer via cut()+interrupt().
		const s1 = await makeHarness("before");
		await s1.root.submit(userInput("start long answer A"), ctx);
		await streamStarted;

		await until(async () => (await s1.h.snapshot(LiveDoc, s1.root.id, ctx))?.run !== undefined);

		const followDraft = { ...userInput("promoted steer B"), whenBusy: "followUp" as const };
		await s1.root.submit(followDraft, ctx);

		let queuedId: any;
		await until(async () => {
			const items = (await s1.h.snapshot(InboxDoc, s1.root.id, ctx))?.items ?? [];
			const item = items.find((i: any) => i.mode === "followUp" && i.entry?.data?.text === "promoted steer B");
			if (item) queuedId = item.id;
			return Boolean(item);
		});

		// Mirror log.ts steer(id): abort followUp, resubmit as steer, interrupt running generation with cut().
		assert.equal(await s1.h.abortSubmission(queuedId, ctx, s1.root.id), "aborted");
		await s1.root.submit({ ...userInput("promoted steer B"), whenBusy: "steer" }, ctx);
		const live = await s1.h.snapshot(LiveDoc, s1.root.id, ctx);
		const interrupted = await interrupt(s1.h, live, s1.cut, ctx);
		assert.equal(interrupted, "generation");

		// Simulate immediate server restart while the cut/steer handoff is in flight.
		await s1.h.close(ctx);

		// Phase 2: Reopen on same sqlite; promoted steer must survive and complete once.
		const s2 = await makeHarness("after");
		try {
			await until(async () => {
				const live2 = await s2.h.snapshot(LiveDoc, s2.root.id, ctx);
				const inbox2 = (await s2.h.snapshot(InboxDoc, s2.root.id, ctx))?.items ?? [];
				const entries = await allEntries(s2.root);
				const done = entries.some(
					(e) =>
						e.kind === "pi.assistant" &&
						JSON.stringify(e.model).includes("ACK: post-restart handled promoted steer B"),
				);
				return live2?.run === undefined && inbox2.length === 0 && done;
			});

			const entries = await allEntries(s2.root);
			const steerEntries = entries.filter((e) => e.kind === "log.user" && e.data?.text === "promoted steer B");
			assert.equal(steerEntries.length, 1);
			assert.ok(postRestartCalls >= 1);
		} finally {
			await s2.h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("in-flight steer interrupting a running tool via interrupt() survives immediate restart without re-running unsafe tool", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-steer-restart-int-tool-"));
	const dbPath = join(dir, "log.sqlite");
	try {
		let toolStartedResolve!: () => void;
		const toolStarted = new Promise<void>((r) => {
			toolStartedResolve = r;
		});
		let toolAborted = false;
		let toolRuns = 0;

		const makeHarness = async (phase: "before" | "after") => {
			const models: any = createModels({});
			models.getModel = (provider: string, id: string) =>
				provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;
			models.streamSimple = (_model: any, context: any, options?: any) => {
				const msgs = context.messages ?? [];
				const history = flattenText(msgs);
				const hasAssistant = msgs.some((m: any) => m.role === "assistant");
				if (phase === "before" && !hasAssistant) {
					const msg = mkAssistant(
						[{ type: "toolCall", id: "call-int-1", name: "slow_work", arguments: { goal: "A" } }],
						"toolUse",
					);
					return {
						async *[Symbol.asyncIterator]() {
							yield { type: "done", reason: "toolUse", message: msg };
						},
						result: async () => msg,
					};
				}
				if (phase === "before") {
					// Hang the post-interrupt generation until close() simulates a mid-flight restart.
					const partial = mkAssistant([{ type: "text", text: "Pivoting..." }], "aborted");
					const done = new Promise<any>((resolve) => {
						if (options?.signal?.aborted) return resolve(partial);
						const t = setTimeout(() => resolve(partial), 15_000);
						options?.signal?.addEventListener(
							"abort",
							() => {
								clearTimeout(t);
								resolve(partial);
							},
							{ once: true },
						);
					});
					return {
						async *[Symbol.asyncIterator]() {
							yield { type: "text_delta", delta: "Pivoting..." };
							const msg = await done;
							yield { type: "done", reason: msg.stopReason, message: msg };
						},
						result: () => done,
					};
				}
				const reply = history.includes("urgent steer C")
					? "ACK: handled urgent steer C after tool interrupt + restart"
					: "ACK: missing steer C";
				const msg = mkAssistant([{ type: "text", text: reply }], "stop");
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "done", reason: "stop", message: msg };
					},
					result: async () => msg,
				};
			};
			models.completeSimple = async () => mkAssistant([{ type: "text", text: "summary" }], "stop");
			const cutSession = cuttable(models);
			const registry = createRegistry();
			registry.install(
				defineExtension({
					name: "test-slow-tool",
					tools: [
						defineTool({
							name: "slow_work",
							description: "Slow work representing Goal A",
							parameters: { type: "object", properties: { goal: { type: "string" } } } as any,
							replay: "unsafe",
							execute: async (_args: any, _api: any, callCtx: any) => {
								toolRuns++;
								toolStartedResolve();
								const sig: AbortSignal | undefined = callCtx?.abortSignal;
								await new Promise<void>((resolve) => {
									if (sig?.aborted) {
										toolAborted = true;
										return resolve();
									}
									const t = setTimeout(resolve, 15_000);
									sig?.addEventListener(
										"abort",
										() => {
											toolAborted = true;
											clearTimeout(t);
											resolve();
										},
										{ once: true },
									);
								});
								return { content: [{ type: "text", text: "tool aborted by steer" }], isError: true };
							},
						}),
					],
				}),
			);
			const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry }, ctx);
			h.resume();
			const root = await h.root(ctx);
			const cut = conversationCutter(h, cutSession, ctx);
			if (phase === "before") {
				await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);
			}
			return { h, root, cut: () => cut(root.id) };
		};

		const s1 = await makeHarness("before");
		await s1.root.submit(userInput("start tool A"), ctx);
		await toolStarted;
		await until(async () => {
			const live = await s1.h.snapshot(LiveDoc, s1.root.id, ctx);
			return (live?.tools ?? []).some((t: any) => t.status !== "done");
		});

		// Queue steer C while tool A is running, then interrupt the running tool and restart immediately.
		const steerOpts = {
			scope: "send",
			sender: "max",
			nonce: "urgent-steer-c",
			payload: { text: "urgent steer C" },
			ctx,
		};
		assert.equal((await submitOnce(s1.root, userInput("urgent steer C"), steerOpts)).status, "submitted");
		const live1 = await s1.h.snapshot(LiveDoc, s1.root.id, ctx);
		assert.equal(await interrupt(s1.h, live1, s1.cut, ctx), "tools");
		assert.equal(toolAborted, true);

		// Restart immediately after tool interruption (while steer C is being placed/answered).
		await s1.h.close(ctx);

		const s2 = await makeHarness("after");
		try {
			assert.equal((await submitOnce(s2.root, userInput("urgent steer C"), steerOpts)).status, "duplicate");
			await until(async () => {
				const live2 = await s2.h.snapshot(LiveDoc, s2.root.id, ctx);
				const inbox2 = (await s2.h.snapshot(InboxDoc, s2.root.id, ctx))?.items ?? [];
				const entries = await allEntries(s2.root);
				const done = entries.some(
					(e) =>
						e.kind === "pi.assistant" &&
						JSON.stringify(e.model).includes("ACK: handled urgent steer C after tool interrupt + restart"),
				);
				return live2?.run === undefined && inbox2.length === 0 && done;
			});

			const entries = await allEntries(s2.root);
			assert.equal(
				entries.filter((e) => e.kind === "log.user" && e.data?.text === "urgent steer C").length,
				1,
			);
			assert.equal(toolRuns, 1);
		} finally {
			await s2.h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("steerQueued interrupts immediately for already-queued mode:'steer' userInput without abort/resubmit", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-steer-queued-"));
	const dbPath = join(dir, "test.sqlite");
	let toolAborted = false;
	let markToolStarted!: () => void;
	const toolStarted = new Promise<void>((resolve) => {
		markToolStarted = resolve;
	});

	try {
		const models: any = createModels({});
		models.getModel = (provider: string, id: string) =>
			provider === TEST_MODEL.provider && id === TEST_MODEL.id ? TEST_MODEL : undefined;
		models.streamSimple = (_model: any, context: any) => {
			const messages = context.messages ?? [];
			const hasSteer = flattenText(messages).includes("cut step now");
			const hasAssistant = messages.some((m: any) => m.role === "assistant");
			const msg = !hasAssistant
				? mkAssistant([{ type: "toolCall", id: "c_slow", name: "slow_step", arguments: {} }], "toolUse")
				: mkAssistant(
						[{ type: "text", text: hasSteer ? "ACK: placed mode:steer immediately after interrupt" : "unexpected: missed steer" }],
						"stop",
					);
			return {
				async *[Symbol.asyncIterator]() {
					yield { type: "done", reason: msg.stopReason, message: msg };
				},
				result: async () => msg,
			};
		};
		models.completeSimple = async () => mkAssistant([{ type: "text", text: "summary" }], "stop");
		const cutSession = cuttable(models);
		const registry = createRegistry();
		registry.install(
			defineExtension({
				name: "slow-step-test",
				tools: [
					defineTool({
						name: "slow_step",
						description: "waits until aborted",
						parameters: { type: "object", properties: {} } as any,
						execute: async (_args: any, _api: any, callCtx: any) => {
							markToolStarted();
							const sig: AbortSignal | undefined = callCtx?.abortSignal;
							await new Promise<void>((resolve) => {
								if (sig?.aborted) {
									toolAborted = true;
									return resolve();
								}
								const t = setTimeout(resolve, 15_000);
								sig?.addEventListener(
									"abort",
									() => {
										toolAborted = true;
										clearTimeout(t);
										resolve();
									},
									{ once: true },
								);
							});
							return { content: [{ type: "text", text: "aborted slow_step" }], isError: true };
						},
					}),
				],
			}),
		);

		const h = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry }, ctx);
		h.resume();
		const cut = conversationCutter(h, cutSession, ctx);
		try {
			const root = await h.root(ctx);
			await root.configure({ model: { provider: TEST_MODEL.provider, modelId: TEST_MODEL.id } }, ctx);

			await root.submit(userInput("run slow step"), ctx);
			await toolStarted;
			await until(async () => {
				const live = await h.snapshot(LiveDoc, root.id, ctx);
				return (live?.tools ?? []).some((t: any) => t.status !== "done");
			});

			// userInput defaults to whenBusy: "steer" — previously steer() checked mode !== "followUp" and silently no-oped.
			await root.submit(userInput("cut step now"), ctx);
			await until(async () => ((await h.snapshot(InboxDoc, root.id, ctx))?.items ?? []).length > 0);
			const inboxItem = ((await h.snapshot(InboxDoc, root.id, ctx))?.items ?? [])[0];
			assert.equal(inboxItem.mode, "steer");

			assert.equal(
				await steerQueued({
					item: undefined,
					harness: h,
					conversationId: root.id,
					ctx,
					resubmit: async () => "ok",
					getLive: () => h.snapshot(LiveDoc, root.id, ctx),
					cut: () => cut(root.id),
				}),
				"not_found",
			);

			let resubmitCalls = 0;
			const outcome = await steerQueued({
				item: inboxItem,
				harness: h,
				conversationId: root.id,
				ctx,
				resubmit: async () => {
					resubmitCalls++;
					return "ok";
				},
				getLive: () => h.snapshot(LiveDoc, root.id, ctx),
				cut: () => cut(root.id),
			});
			assert.equal(outcome, "interrupted");
			assert.equal(resubmitCalls, 0);
			assert.equal(toolAborted, true);

			await until(async () => {
				const live = await h.snapshot(LiveDoc, root.id, ctx);
				const inbox = (await h.snapshot(InboxDoc, root.id, ctx))?.items ?? [];
				const entries = await allEntries(root);
				return (
					live?.run === undefined &&
					inbox.length === 0 &&
					entries.some((e) => e.kind === "pi.assistant" && JSON.stringify(e.model).includes("ACK: placed mode:steer immediately after interrupt"))
				);
			});

			const entries = await allEntries(root);
			assert.equal(entries.filter((e) => e.kind === "log.user" && e.data?.text === "cut step now").length, 1);
		} finally {
			await h.close(ctx);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
