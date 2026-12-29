import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { prTransitionKey, type TodoItem } from "../todos/todos.ts";
import { dailySource, listenerRequestId, openListenerStore, type ListenerDeliverMeta } from "./listeners.ts";
import {
	PR_INTENT_LISTENER_ID,
	createGithubPrReader,
	createPrReconciler,
	mapGhChecks,
	mapGhPrJson,
	parsePrHintsFromJob,
	prIntentEventId,
	repoSlugFromRemote,
	stagePrActions,
	type ExecCommand,
	type GhPrPayload,
} from "./pr-reconcile.ts";

const withStore = async (fn: (dbPath: string, home: string) => Promise<void>) => {
	const dir = mkdtempSync(join(tmpdir(), "log-pr-reconcile-"));
	try {
		await fn(join(dir, "log.sqlite"), dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

describe("pr-reconcile parsing & GitHub mapping", () => {
	it("parses PR URLs, PR #num with origin slug, head SHA, CI hint, and draft state from worker receipts", () => {
		assert.equal(repoSlugFromRemote("git@github.com:mcembalest/log.git"), "mcembalest/log");
		assert.equal(repoSlugFromRemote("https://github.com/mcembalest/log.git"), "mcembalest/log");

		const fromUrl = parsePrHintsFromJob({
			outcome: "DONE",
			todo: "scoped-mcp",
			branch: "fix/mcp-gateway-duet-probes",
			commit: "131777c397316bf",
			result: "Opened https://github.com/mcembalest/log/pull/31 (131777c), CI green.",
		});
		assert.equal(fromUrl.length, 1);
		assert.equal(fromUrl[0].repo, "mcembalest/log");
		assert.equal(fromUrl[0].number, 31);
		assert.equal(fromUrl[0].head, "131777c");
		assert.equal(fromUrl[0].checks, "pass");
		assert.equal(fromUrl[0].todoId, "scoped-mcp");
		assert.equal(fromUrl[0].state, "open");

		const fromNum = parsePrHintsFromJob(
			{
				outcome: "DONE",
				commit: "a1b2c3d4",
				result: "Draft PR #77 ready for early look; checks failed on lint.",
			},
			"mcembalest/log",
		);
		assert.equal(fromNum.length, 1);
		assert.equal(fromNum[0].number, 77);
		assert.equal(fromNum[0].head, "a1b2c3d4");
		assert.equal(fromNum[0].state, "draft");
		assert.equal(fromNum[0].checks, "fail");
		assert.equal(fromNum[0].todoId, undefined);
	});

	it("maps GitHub PR JSON into PrObservation with commit Todo trailers and ignores author login", () => {
		const raw: GhPrPayload = {
			number: 31,
			headRefOid: "131777c397316bf767270f5670b365f8bb8de063",
			headRefName: "fix/mcp-gateway-duet-probes",
			title: "MCP gateway probes",
			url: "https://github.com/mcembalest/log/pull/31",
			state: "OPEN",
			isDraft: false,
			author: { login: "mcembalest" },
			statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
			reviewDecision: "REVIEW_REQUIRED",
			commits: [{ messageHeadline: "fix", messageBody: "Todo: scoped-mcp" }],
		};
		const obs = mapGhPrJson("mcembalest/log", raw);
		assert.ok(obs);
		assert.equal(obs.state, "open");
		assert.equal(obs.checks, "pass");
		assert.equal(obs.review?.status, "pending");
		assert.deepEqual(obs.commitTrailers, ["scoped-mcp"]);
		assert.equal(obs.author, undefined);
	});
});

describe("pr-reconcile lifecycle, durability, caching, and bounded escalation", () => {
	it("wires worker DONE receipts into canonical TodoItem.prs and emits one idempotent followUp handoff", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_798_388_000_000;
			const store = openListenerStore(dbPath, { home });
			let items: TodoItem[] = [
				{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 },
			];
			const delivered: Array<{ thread: number; text: string; meta: ListenerDeliverMeta }> = [];
			const rec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async (fn) => {
					const r = fn(items);
					if (r.changed) items = r.items;
				},
				deliver: async (thread, text, meta) => {
					delivered.push({ thread, text, meta });
					return { status: "delivered" };
				},
				now: () => t,
				log: () => {},
			});

			const job = {
				id: "job-1",
				outcome: "DONE",
				todo: "scoped-mcp",
				branch: "fix/mcp-gateway-duet-probes",
				result: "Opened https://github.com/mcembalest/log/pull/31 at 131777c, CI green.",
			};
			const r1 = await rec.onJobDone(job);
			assert.equal(r1.changed, true);
			assert.equal(items[0].prs?.length, 1);
			assert.equal(items[0].prs?.[0].number, 31);
			assert.equal(items[0].prs?.[0].checks, "pass");
			assert.equal(delivered.length, 1);
			assert.equal(delivered[0].thread, 17437);
			assert.match(delivered[0].text, /^\[event · pr\]/);
			assert.match(delivered[0].text, /mcembalest\/log#31/);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 0);

			// Re-running with the same head & phase emits zero duplicate handoffs.
			t += 60_000;
			const r2 = await rec.onJobDone(job);
			assert.equal(r2.actions.length, 0);
			assert.equal(delivered.length, 1);
			store.close();
		});
	});

	it("a passive job's PR lands on its Todo without waking anyone; other news still goes out", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_798_388_000_000;
			const store = openListenerStore(dbPath, { home });
			let items: TodoItem[] = [{ id: "ship", text: "Ship", status: "active", owner: 7 }];
			const delivered: string[] = [];
			const rec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async (fn) => {
					const r = fn(items);
					if (r.changed) items = r.items;
				},
				deliver: async (thread, text) => (delivered.push(`${thread} ${text}`), { status: "delivered" }),
				now: () => t,
				log: () => {},
			});
			const job = { id: "job-1", outcome: "DONE", todo: "ship", result: "Opened https://github.com/o/r/pull/31 at 131777c, CI green." };
			assert.equal((await rec.onJobDone(job, { quiet: true })).changed, true);
			assert.deepEqual([items[0].prs?.[0].number, items[0].prs?.[0].checks], [31, "pass"]);
			// Nor does the periodic check send it late.
			await rec.drainPending();
			await rec.reconcile();
			assert.deepEqual(delivered, []);
			// A PR with no todo isn't sent to the triage thread, and isn't marked as sent.
			await rec.onJobDone({ ...job, todo: undefined, result: "Opened https://github.com/o/r/pull/32 at 231777c, CI green." }, { quiet: true });
			assert.deepEqual(delivered, []);
			// New news about the same PR is its own event.
			t += 60_000;
			await rec.onJobDone({ ...job, result: "Pushed https://github.com/o/r/pull/31 at 331777c, CI green." });
			assert.equal(delivered.length, 1);
			assert.match(delivered[0], /^7 .*o\/r#31/s);
			store.close();
		});
	});

	it("recovers crashed/pending PR handoff intents idempotently with identical requestId", async () => {
		await withStore(async (dbPath, home) => {
			const t = 1_798_388_000_000;
			const store = openListenerStore(dbPath, { home });
			const action = {
				key: "mcembalest/log#31@131777c:ready",
				target: 17437 as const,
				todoId: "scoped-mcp",
				repo: "mcembalest/log",
				number: 31,
				head: "131777c397316bf767270f5670b365f8bb8de063",
				phase: "ready",
				kind: "handoff" as const,
				delivery: "followUp" as const,
				text: "[todo scoped-mcp] PR mcembalest/log#31 (131777c) [ready]",
			};
			const fullEventId = prIntentEventId(action);
			assert.equal(fullEventId, "mcembalest/log#31@131777c397316bf767270f5670b365f8bb8de063:ready");

			// Two distinct full SHAs sharing the same 7-char prefix get distinct durable intent keys.
			const sibling = { ...action, head: "131777c000000000000000000000000000000000" };
			assert.notEqual(prIntentEventId(sibling), fullEventId);

			// Simulate crash right after atomic staging (before deliver).
			assert.equal(await stagePrActions(store, [action], 1, t), 1);
			assert.equal(await stagePrActions(store, [action], 1, t + 1000), 0); // idempotent
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 1);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID)[0].event_id, fullEventId);

			let accept = false;
			const seenReqIds: string[] = [];
			const rec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => [],
				commitTodos: async () => {},
				deliver: async (_thread, _text, meta) => {
					seenReqIds.push(meta.requestId);
					if (!accept) return { status: "pending" };
					return { status: "delivered" };
				},
				log: () => {},
			});

			// First drain returns pending -> stays matched=2.
			const d1 = await rec.drainPending();
			assert.equal(d1.pending, 1);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 1);

			// Restart / second drain accepts -> confirmed once with the exact same requestId.
			accept = true;
			const d2 = await rec.drainPending();
			assert.equal(d2.delivered, 1);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 0);
			assert.deepEqual(seenReqIds, [
				listenerRequestId(PR_INTENT_LISTENER_ID, 17437, fullEventId),
				listenerRequestId(PR_INTENT_LISTENER_ID, 17437, fullEventId),
			]);
			store.close();
		});
	});

	it("stages full-SHA pending intent BEFORE committing Todos so a crash between todo commit and delivery never loses handoff", async () => {
		await withStore(async (dbPath, home) => {
			const t = 1_798_388_000_000;
			const fullSha = "131777c397316bf767270f5670b365f8bb8de063";
			const store = openListenerStore(dbPath, { home });
			let items: TodoItem[] = [{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 }];
			let stagedAtCommitTime = 0;

			// Simulate crash immediately after commitTodos succeeds (before promote 3->2 / deliver is reached).
			const crashingRec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async (fn) => {
					stagedAtCommitTime = store.prepared(PR_INTENT_LISTENER_ID).length;
					const r = fn(items);
					if (r.changed) items = r.items;
					throw new Error("simulated crash right after Todos commit before delivery");
				},
				deliver: async () => {
					throw new Error("should not be reached before crash");
				},
				now: () => t,
				log: () => {},
			});

			await assert.rejects(
				() =>
					crashingRec.reconcile({
						observations: [
							{
								repo: "mcembalest/log",
								number: 31,
								head: fullSha,
								state: "open",
								checks: "pass",
								todoId: "scoped-mcp",
								source: "github",
							},
						],
					}),
				/simulated crash/,
			);

			// Intent was ALREADY durably prepared (matched=3) with full SHA BEFORE commitTodos mutated notifiedKey,
			// and NOT yet blindly pending (matched=2).
			assert.equal(stagedAtCommitTime, 1);
			assert.ok(items[0].prs?.[0].notifiedKey);
			assert.equal(store.prepared(PR_INTENT_LISTENER_ID).length, 1);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 0);
			assert.ok(store.prepared(PR_INTENT_LISTENER_ID)[0].event_id.includes(fullSha));

			// Restarted server reconciles prepared intent against committed Todos, promotes 3->2, and delivers once.
			const delivered: Array<{ thread: number; text: string; reqId: string }> = [];
			const recoveredRec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async (fn) => {
					const r = fn(items);
					if (r.changed) items = r.items;
				},
				deliver: async (thread, text, meta) => {
					delivered.push({ thread, text, reqId: meta.requestId });
					return { status: "delivered" };
				},
				now: () => t + 5_000,
				log: () => {},
			});

			const drained = await recoveredRec.drainPending();
			assert.equal(drained.delivered, 1);
			assert.equal(delivered.length, 1);
			assert.equal(delivered[0].thread, 17437);
			assert.ok(delivered[0].reqId.includes(fullSha));
			assert.equal(store.prepared(PR_INTENT_LISTENER_ID).length, 0);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 0);

			// Re-running reconcile with the same observation emits zero duplicates.
			await recoveredRec.reconcile({
				observations: [
					{
						repo: "mcembalest/log",
						number: 31,
						head: fullSha,
						state: "open",
						checks: "pass",
						todoId: "scoped-mcp",
						source: "github",
					},
				],
			});
			assert.equal(delivered.length, 1);
			store.close();
		});
	});

	it("handles concurrent owner reassignment (17437 -> 16694) inside commitTodos via CAS without delivering to stale owner, and discards uncommitted prepared intents on crash", async () => {
		await withStore(async (dbPath, home) => {
			const t = 1_798_388_000_000;
			const fullSha = "131777c397316bf767270f5670b365f8bb8de063";
			const store = openListenerStore(dbPath, { home });
			let items: TodoItem[] = [{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 }];
			let ownerFlips = 0;
			const delivered: Array<{ thread: number; text: string; reqId: string }> = [];

			const rec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async (fn) => {
					// Simulate owner changing 17437 -> 16694 AFTER Phase 1 preview prepared for 17437.
					if (ownerFlips === 0) {
						ownerFlips++;
						items = items.map((item) => (item.id === "scoped-mcp" ? { ...item, owner: 16694 } : item));
					}
					const r = fn(items);
					if (r.changed) items = r.items;
				},
				deliver: async (thread, text, meta) => {
					delivered.push({ thread, text, reqId: meta.requestId });
					return { status: "delivered" };
				},
				now: () => t,
				log: () => {},
			});

			const res = await rec.reconcile({
				observations: [
					{
						repo: "mcembalest/log",
						number: 31,
						head: fullSha,
						state: "open",
						checks: "pass",
						todoId: "scoped-mcp",
						source: "github",
					},
				],
			});

			// Canonical owner is 16694, returned action targets 16694, and delivery went SOLELY to 16694 (0 to 17437).
			assert.equal(res.changed, true);
			assert.equal(items[0].owner, 16694);
			assert.equal(res.actions.length, 1);
			assert.equal(res.actions[0].target, 16694);
			assert.equal(delivered.length, 1);
			assert.equal(delivered[0].thread, 16694);
			assert.equal(delivered.filter((d) => d.thread === 17437).length, 0);
			assert.equal(store.prepared(PR_INTENT_LISTENER_ID).length, 0);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 0);

			// Crash BEFORE commitTodos commits (after Phase 1 prepared matched=3): drainPending cancels uncommitted intent (0 deliveries).
			const sha2 = "242888d408427cf87838106781c47609cc9ef174";
			const preCommitCrash = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async () => {
					throw new Error("crash before Todos commit");
				},
				deliver: async (thread, text, meta) => {
					delivered.push({ thread, text, reqId: meta.requestId });
					return { status: "delivered" };
				},
				now: () => t + 10_000,
				log: () => {},
			});

			await assert.rejects(
				() =>
					preCommitCrash.reconcile({
						observations: [
							{
								repo: "mcembalest/log",
								number: 31,
								head: sha2,
								state: "open",
								checks: "pass",
								todoId: "scoped-mcp",
								source: "github",
							},
						],
					}),
				/crash before Todos commit/,
			);
			assert.equal(store.prepared(PR_INTENT_LISTENER_ID).length, 1);
			const drained = await rec.drainPending();
			assert.equal(drained.delivered, 0);
			assert.equal(delivered.length, 1); // still only the earlier 16694 delivery
			assert.equal(store.prepared(PR_INTENT_LISTENER_ID).length, 0);
			assert.equal(store.pending(PR_INTENT_LISTENER_ID).length, 0);
			store.close();
		});
	});

	it("never replays stale TTL cache hits or failed-refresh fallbacks over newer worker/merged state, while allowing fresh live updates", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_798_388_000_000;
			const shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
			const shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
			const shaC = "cccccccccccccccccccccccccccccccccccccccc";
			const mergeSha = "7c289121531dd9dea3ca5fd1b87dd51554b91dc8";
			const store = openListenerStore(dbPath, { home });
			let items: TodoItem[] = [{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 }];

			let ghMode: "open-A" | "fail" | "reopen-C" = "open-A";
			let ghListCalls = 0;
			const fakeExec: ExecCommand = async (_file, args) => {
				if (args[0] === "pr" && args[1] === "list") {
					ghListCalls++;
					if (ghMode === "fail") throw new Error("network timeout");
					if (ghMode === "open-A") {
						return {
							stdout: JSON.stringify([
								{
									number: 31,
									headRefOid: shaA,
									state: "OPEN",
									statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
									commits: [{ messageHeadline: "a", messageBody: "Todo: scoped-mcp" }],
								} satisfies GhPrPayload,
							]),
							stderr: "",
						};
					}
					return {
						stdout: JSON.stringify([
							{
								number: 31,
								headRefOid: shaC,
								state: "OPEN",
								statusCheckRollup: [{ status: "IN_PROGRESS" }],
								commits: [{ messageHeadline: "c", messageBody: "Todo: scoped-mcp" }],
							} satisfies GhPrPayload,
						]),
						stderr: "",
					};
				}
				throw new Error(`unexpected gh args: ${args.join(" ")}`);
			};

			const github = createGithubPrReader({ ttlMs: 15 * 60_000, now: () => t, exec: fakeExec, log: () => {} });
			const rec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async (fn) => {
					const r = fn(items);
					if (r.changed) items = r.items;
				},
				deliver: async () => ({ status: "delivered" }),
				github,
				defaultRepos: () => ["mcembalest/log"],
				now: () => t,
				log: () => {},
			});

			// 1. Initial fresh GH fetch seeds A/open/pass.
			await rec.reconcile({ includeGithub: true });
			assert.equal(ghListCalls, 1);
			assert.equal(items[0].prs?.[0].head, shaA);
			assert.equal(items[0].prs?.[0].checks, "pass");

			// 2. Newer worker receipt updates PR #31 to B/open/unknown (checks omitted on head change).
			t += 60_000;
			await rec.onJobDone({
				outcome: "DONE",
				todo: "scoped-mcp",
				commit: shaB,
				result: `Updated https://github.com/mcembalest/log/pull/31 to ${shaB}`,
			});
			assert.equal(items[0].prs?.[0].head, shaB);
			assert.equal(items[0].prs?.[0].checks, "unknown");

			// 3. Mock TTL hit (within 15m): throttles fetch (0 new gh calls) and NEVER reverts B/unknown back to A/pass.
			t += 5 * 60_000;
			await rec.reconcile({ includeGithub: true });
			assert.equal(ghListCalls, 1);
			assert.equal(items[0].prs?.[0].head, shaB);
			assert.equal(items[0].prs?.[0].checks, "unknown");

			// 4. Past TTL with failed GH refresh: NEVER falls back to stale A/pass; B/unknown stays intact.
			ghMode = "fail";
			t += 20 * 60_000;
			await rec.reconcile({ includeGithub: true });
			assert.equal(ghListCalls, 2);
			assert.equal(items[0].prs?.[0].head, shaB);
			assert.equal(items[0].prs?.[0].checks, "unknown");

			// 5. Cached-open-after-merged: PR #31 is merged (preserving pending deployGate); TTL hit & failed refresh keep merged state.
			t += 60_000;
			await rec.reconcile({
				observations: [
					{
						repo: "mcembalest/log",
						number: 31,
						head: shaB,
						state: "merged",
						mergeSha,
						deployGate: { status: "pending", summary: "mcp-edge-method-parity" },
						todoId: "scoped-mcp",
						source: "manual",
					},
				],
			});
			assert.equal(items[0].prs?.[0].state, "merged");
			assert.equal(items[0].prs?.[0].mergeSha, mergeSha);
			assert.equal(items[0].prs?.[0].deployGate?.status, "pending");

			// Failed refresh cannot revert merged -> open.
			t += 60_000;
			await rec.reconcile({ includeGithub: true });
			assert.equal(items[0].prs?.[0].state, "merged");
			assert.equal(items[0].prs?.[0].mergeSha, mergeSha);

			// 6. Legitimate fresh live GH fetch (e.g. reopen / force-push to head C) STILL applies cleanly.
			ghMode = "reopen-C";
			t += 20 * 60_000;
			await rec.reconcile({ includeGithub: true });
			assert.equal(items[0].prs?.[0].head, shaC);
			assert.equal(items[0].prs?.[0].state, "open");
			assert.equal(items[0].prs?.[0].checks, "pending");
			store.close();
		});
	});

	it("caches read-only GitHub queries, detects squash-merge preserving deployGate, flags unknown PR once, and emits one bounded overdue escalation", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_798_388_000_000;
			const store = openListenerStore(dbPath, { home });
			const pr31Seed = {
				repo: "mcembalest/log",
				number: 31,
				head: "131777c",
				state: "open" as const,
				checks: "pass" as const,
				deployGate: { status: "pending" as const, summary: "mcp-edge-method-parity before remote deploy" },
				updatedAt: t,
			};
			const pr99Seed = {
				repo: "mcembalest/log",
				number: 99,
				head: "abcdef1",
				state: "open" as const,
				checks: "pass" as const,
				updatedAt: t,
			};
			let items: TodoItem[] = [
				{
					id: "scoped-mcp",
					text: "Scoped MCP",
					status: "active",
					owner: 17437,
					prs: [{ ...pr31Seed, notifiedKey: prTransitionKey(pr31Seed) }],
				},
				{
					id: "fix-log",
					text: "Fix Log",
					status: "active",
					owner: 17437,
					prs: [{ ...pr99Seed, notifiedKey: prTransitionKey(pr99Seed) }],
				},
			];

			const ghCalls: string[] = [];
			let pr31Merged = false;
			const fakeExec: ExecCommand = async (_file, args) => {
				ghCalls.push(args.join(" "));
				if (args[0] === "pr" && args[1] === "list") {
					const open: GhPrPayload[] = [
						{
							number: 99,
							headRefOid: "abcdef1234567",
							state: "OPEN",
							statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
						},
						{
							number: 404,
							headRefOid: "deadbeef1234",
							title: "External unlinked PR",
							state: "OPEN",
							author: { login: "mcembalest" },
							statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
						},
					];
					if (!pr31Merged) {
						open.push({
							number: 31,
							headRefOid: "131777c397316bf",
							state: "OPEN",
							statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
						});
					}
					return { stdout: JSON.stringify(open), stderr: "" };
				}
				if (args[0] === "pr" && args[1] === "view" && args[2] === "31") {
					return {
						stdout: JSON.stringify({
							number: 31,
							headRefOid: "131777c397316bf",
							state: "MERGED",
							mergeCommit: { oid: "7c289121531dd9d" },
						} satisfies GhPrPayload),
						stderr: "",
					};
				}
				throw new Error(`unexpected gh args: ${args.join(" ")}`);
			};

			const delivered: Array<{ thread: number; text: string }> = [];
			const github = createGithubPrReader({ ttlMs: 15 * 60_000, now: () => t, exec: fakeExec, log: () => {} });
			const rec = createPrReconciler({
				store,
				rootId: 1,
				readTodos: () => items,
				commitTodos: async (fn) => {
					const r = fn(items);
					if (r.changed) items = r.items;
				},
				deliver: async (thread, text) => {
					delivered.push({ thread, text });
					return { status: "delivered" };
				},
				github,
				defaultRepos: () => ["mcembalest/log"],
				triageTarget: 16694,
				overdueMs: 6 * 3_600_000,
				now: () => t,
				log: () => {},
			});

			// Pass 1: fetches open list once; flags unlinked #404 once to triageTarget (16694), never guesses owner.
			await rec.reconcile({ includeGithub: true });
			assert.equal(ghCalls.length, 1);
			assert.equal(delivered.length, 1);
			assert.equal(delivered[0].thread, 16694);
			assert.match(delivered[0].text, /External PR mcembalest\/log#404/);

			// Pass 2 within TTL: zero extra gh calls, zero duplicate unknown-owner flags.
			t += 5 * 60_000;
			await rec.reconcile({ includeGithub: true });
			assert.equal(ghCalls.length, 1);
			assert.equal(delivered.length, 1);

			// Pass 3 after TTL with PR #31 squash-merged: queries gh pr view 31, updates PR #31 to merged + mergeSha,
			// preserves pending deployGate & todo active status, and emits zero duplicate #404 flags.
			pr31Merged = true;
			t += 20 * 60_000;
			await rec.reconcile({ includeGithub: true });
			assert.equal(ghCalls.length, 3); // list + view 31
			const pr31 = items.find((i) => i.id === "scoped-mcp")?.prs?.find((p) => p.number === 31);
			assert.equal(pr31?.state, "merged");
			assert.equal(pr31?.mergeSha, "7c289121531dd9d");
			assert.equal(pr31?.deployGate?.status, "pending");
			assert.equal(items.find((i) => i.id === "scoped-mcp")?.status, "active");

			// Pass 4: pure overdue check (includeGithub: false, zero gh calls) after 6h emits at most one bounded escalation for #99.
			const callsBeforeOverdue = ghCalls.length;
			const deliveredBeforeOverdue = delivered.length;
			t += 7 * 3_600_000;
			await rec.reconcile({ includeGithub: false });
			assert.equal(ghCalls.length, callsBeforeOverdue);
			const overdueNotes = delivered.slice(deliveredBeforeOverdue).filter((d) => d.text.includes("#99"));
			assert.equal(overdueNotes.length, 1);
			assert.equal(overdueNotes[0].thread, 17437);
			assert.match(overdueNotes[0].text, /Overdue PR handoff/);

			// Repeating pure overdue check emits zero further escalations.
			t += 2 * 3_600_000;
			await rec.reconcile({ includeGithub: false });
			assert.equal(delivered.slice(deliveredBeforeOverdue).filter((d) => d.text.includes("#99")).length, 1);
			store.close();
		});
	});

	it("hooks dailySource onDailyRound only on active daily-round wakes (never on idle skips)", async () => {
		const db = new DatabaseSync(":memory:");
		db.exec(`
			CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL, record TEXT NOT NULL);
			CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT NOT NULL);
			CREATE TABLE document_revisions (document_id INTEGER PRIMARY KEY, seq INTEGER NOT NULL, content TEXT NOT NULL);
		`);
		let calls = 0;
		let t = new Date(2026, 11, 27, 7, 0, 0, 0).getTime();
		const src = dailySource({
			db,
			now: () => t,
			mailboxOf: () => (calls === 0 ? [] : [{ id: "m1" }]),
			onDailyRound: () => {
				calls++;
			},
		});
		const l = { id: 7, thread: 17437, name: "daily-round", params: { at: "07:30", label: "Log" } };
		const cur0 = await src.start(l.params, l);

		// Idle round skipped -> onDailyRound not called.
		t = new Date(2026, 11, 27, 7, 35, 0, 0).getTime();
		const r1 = await src.poll(l.params, cur0, l);
		assert.deepEqual(r1.ids, []);
		assert.equal(calls, 0);

		// Non-idle round next day (entry arrived) -> onDailyRound called once.
		db.prepare("INSERT INTO entries (conversation_id, record) VALUES (?, ?)").run(
			17437,
			JSON.stringify({ kind: "log.third", data: { text: "hello" } }),
		);
		t = new Date(2026, 11, 28, 7, 35, 0, 0).getTime();
		const r2 = await src.poll(l.params, r1.cursor, l);
		assert.equal(r2.ids.length, 1);
		assert.equal(calls, 1);
		db.close();
	});
});

it("mapGhChecks fails closed on skipped-only, unknown completed conclusion, stale green headSha, and missing/skipped required suites", () => {
	const headA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
	const headB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

	// Explicit success passes.
	assert.equal(
		mapGhChecks([{ name: "check", status: "COMPLETED", conclusion: "SUCCESS", headSha: headA }], { expectedHead: headA, requiredChecks: ["check"] }),
		"pass",
	);

	// Skipped-only or neutral-only or unknown completed conclusion MUST NOT pass.
	assert.equal(mapGhChecks([{ name: "check", status: "COMPLETED", conclusion: "SKIPPED" }]), "unknown");
	assert.equal(mapGhChecks([{ name: "check", status: "COMPLETED", conclusion: "NEUTRAL" }]), "unknown");
	assert.equal(mapGhChecks([{ name: "check", status: "COMPLETED", conclusion: "MYSTERY_STATE" }]), "unknown");
	assert.equal(mapGhChecks([{ name: "check", status: "COMPLETED", conclusion: "" }]), "unknown");

	// Stale conclusion -> fail; stale green check bound to an older headSha -> unknown (never pass).
	assert.equal(mapGhChecks([{ name: "check", status: "COMPLETED", conclusion: "STALE" }]), "fail");
	assert.equal(
		mapGhChecks([{ name: "check", status: "COMPLETED", conclusion: "SUCCESS", headSha: headB }], { expectedHead: headA }),
		"unknown",
	);
	const staleObs = mapGhPrJson("mcembalest/log", {
		number: 108,
		headRefOid: headA,
		state: "OPEN",
		statusCheckRollup: [{ name: "check", status: "COMPLETED", conclusion: "SUCCESS", headSha: headB }],
	});
	assert.equal(staleObs?.checks, "unknown");

	// Skipped or missing required suite MUST NOT pass even if another check succeeded.
	assert.equal(
		mapGhChecks(
			[
				{ name: "docs-typecheck", status: "COMPLETED", conclusion: "SUCCESS", headSha: headA },
				{ name: "server-tests", status: "COMPLETED", conclusion: "SKIPPED", headSha: headA },
			],
			{ expectedHead: headA, requiredChecks: ["docs-typecheck", "server-tests"] },
		),
		"unknown",
	);
	assert.equal(
		mapGhChecks(
			[{ name: "docs-typecheck", status: "COMPLETED", conclusion: "SUCCESS", headSha: headA }],
			{ expectedHead: headA, requiredChecks: ["docs-typecheck", "server-tests"] },
		),
		"unknown",
	);
});
