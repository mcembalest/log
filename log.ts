// The log: one durable Pi conversation in $REXCEL_HOME/log.sqlite, served to a web view at
// http://localhost:4747. It uses pi's own login and
// default model, and can read and drive cels with bash.
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, watch } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { celCwd, LABELS, loadedLabel, logHome } from "./server/places.ts";
import { docsCheck, endRun, holding, markRun, notice, quarantinedId, quarantineDocs, quarantineNews, startRun, takeWriterLock, watchWriters } from "./server/heal.ts";
import { DatabaseSync } from "node:sqlite";
import { extname, join, normalize } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { ToolCall, Usage } from "@earendil-works/pi-ai";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Conversation, ConversationView, Cursor, EntryId, EntryRecord, InboxItem, LiveState, ModelRef, TaskId } from "@earendil-works/pi-durable";
import { type ConversationId, createRegistry, defineExtension, defineTool, Harness, InboxDoc, LiveDoc, section } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { COMPACT_AT, CONTEXT_LIMIT, compaction, recordUsageDaily, readSnapshots, stream, usageReport } from "./usage/cost.ts";
import { compactionHook, compactionText, threadTodos } from "./harness/compaction.ts";
import { coreTools } from "./harness/core-tools.ts";
import { createFailoverController, resolveModelChoice } from "./harness/failover.ts";
import { createSignalBroker } from "./harness/signals.ts";
import { viewHook } from "./harness/view.ts";
import { mailer, pendingMail } from "./harness/mail.ts";
import { standingForPrompt, standingSection } from "./memory/standing.ts";
import { keysSection, openKeys } from "./memory/keys.ts";
import { memoryDb, onTopicWrite, readTopic, stringOf } from "./memory/memtable.ts";
import { handleExplorer, hear } from "./explorer/http.ts";
import { sheaf } from "./explorer/sheaf.ts";
import { observe } from "./server/observe.ts";
import { createMeshStream } from "./server/mesh-stream.ts";
import { openRecall, withRecall } from "./memory/recall.ts";
import { dispatchFeedback } from "./server/dispatch.ts";
import { checkSubmitted, type IdempotencyOpts, senderScope, submitOnce } from "./server/nonce.ts";
import { cancelQueued, conversationCutter, cuttable, findQueuedItem, heldEntry, promoteAged, queuedConversations, queueSignature, steerQueued, switchQueuedMode } from "./server/steer.ts";
import { loadOptionalModules } from "./server/optional.ts";
import { noticeJob } from "./workers/job-notify.ts";
import type { RunRecord } from "./workers/runner.ts";
import { apGeminiKeyItem, apKeyItem, hasKey, personalGeminiKeyItem, personalKeyItem, startSweep, workerReadiness } from "./workers/runner.ts";
import { handleJobs, handleWhy, openStore } from "./workers/jobs.ts";
import { handleFiles } from "./library/files.ts";
import { freshPrompt, handleMemory, pinnedLivePatch, pinnedSection, pinSections } from "./memory/memory.ts";
import { del as stateDel, get as stateGet, set as stateSet } from "./server/state.ts";
import { makeRefTrace } from "./library/provenance.ts";
import { filesFor, handleUpload, imagesFor } from "./files/media.ts";
import { startSheet } from "./workers/sheet.ts";
import { landRoutine, quietNight } from "./server/night.ts";
import { watchRex } from "./server/rexhealth.ts";
import { openTelemetry } from "./usage/telemetry.ts";
import { handleOtel, handleUse } from "./usage/use-api.ts";
import { handleView } from "./server/view.ts";
import { costHistory } from "./usage/costhistory.ts";
import { claudeCodeCalls } from "./usage/claudecode.ts";
import { costGates, WORKERS_THREAD } from "./usage/cost-items.ts";
import { MAIN, MEMBRANE_THREADS, ORGAN_THREADS, ORGANS, TODO_ORGAN_THREADS } from "./server/organs.ts";
import { errorAfter, closedPerDay, expirePending, overdueOf, gateConfig, gateCount, openGates, ownerId, pendingMs, projectTodoPrs, sharedList, sweepGates, todoLine, todoNamespace, Todos, todoView, withError, withPending, withPriority, type TodoItem } from "./todos/todos.ts";
import { applyBoundaryCommitOnDoc, boundaryView, type BoundaryCommitResult } from "./todos/boundary-http.ts";
import { startPush } from "./server/push.ts";
import { secrets } from "./server/secrets.ts";
import { createPluginRegistry, declaredConfigSchemas } from "./server/plugins.ts";
import { scopedMcp } from "./server/scoped-mcp.ts";
import { custodianPlugin } from "./server/custodian-plugin.ts";
import { libraryPlugin } from "./server/library-plugin.ts";
import { usagePlugin } from "./server/usage-plugin.ts";
import { LISTENER_TOOL, type ListenerOpArgs, listenerOp, openListenerStore, dailySource, softwareSource, startListeners } from "./server/listeners.ts";
import { createGithubPrReader, createPrReconciler, gitOriginRepoSlug, type PrReconciler } from "./server/pr-reconcile.ts";
import { jobLandHooks } from "./server/mcp-job-land.ts";
import { rawView } from "./files/raw.ts";
import { contextView } from "./harness/context.ts";
import { CLI as TAILSCALE, startTailnet } from "./server/tailnet.ts";
import { startArtifacts } from "./files/files.ts";
import { ownersKeepTodos } from "./todos/owners.ts";
import { Artifact, THIRD, thirdInput } from "./files/docs.ts";
import { artifactExtension } from "./files/tool.ts";
import { roomLiveContext, roomScopes } from "./files/folders.ts";
import { configureOrigins, embedOrigin, ensureToken, frontDoor, readOriginsFile, rendersAsPage, tailnetOrigin, toEmbed, tokenFile, webOrigins } from "./server/origin.ts";
import { drivers, notReady, signedIn, warmAccounts } from "./harness/drivers.ts";
import { isThreadMuted } from "./server/activity.ts";
import { conf, importOld, registerPluginSchema } from "./server/config.ts";
import { configRoutes } from "./server/config-api.ts";
import { makeSidebarAiComplete } from "./server/sidebar-ai.ts";
import { agyAdapter, NEON_KEY_PRICES, neonPlan, PLANS, writePlugin } from "./harness/agy.ts";
import { quotaReport, recordQuota } from "./usage/quota.ts";
import { createOverview } from "./usage/overview.ts";
import { buildShadowRoutingSnapshot } from "./usage/shadow-routing.ts";
import { ownerCongestionSignal, readCongestion } from "./usage/congestion.ts";
import { createCodemodeInspector, createCodemodeMeterStore, createSqlPlanStore, createSys1ResultStore, createSys2ResultStore, sqlTool, tracepressTool } from "./server/codemode-calls.ts";
import { createHarnessRegistry } from "./harness/harness.ts";
import { makeDecisionClassifier } from "./harness/google-decisions.ts";
import { authPath, credentials, modelName, MODELS, piAdapters } from "./harness/models.ts";
import { bashCap, codemodeMaxOutputTokens, codemodeMeter, codemodeModelConcurrency, createLlmQuery, replaySafe, sys1Description } from "./harness/codemode.ts";
import { frozenSection, harnessText, latentText, memoryText, preambleText, workersText, threadShellEnv, OWNER_ROLE, TODOS_ROLE, WORKERS_ROLE } from "./harness/prompt.ts";
import { EVENT, excerpt, normalizeWhenBusy, sender, USER, userInput } from "./server/inputs.ts";
import { COMPACTION, emptyAnswerRetry, liveThinking, initialTurns, recent, text, toMessage } from "./server/messages.ts";
import { readToolImage } from "./server/tool-image.ts";
import { startFlow } from "./usage/daily-flow.ts";
import { body, buildId, json, readBuilt, send, TYPES } from "./server/http.ts";
import { ensureRuns } from "./server/runs.ts";
import { serveHealth } from "./server/health.ts";
import { startEmbed } from "./server/embed.ts";

// A thrown value's field as e?.[k] reads it (an Error's message, name or cause; undefined for anything else).
const fieldOf = (e: unknown, k: "message" | "name" | "cause"): unknown => (typeof e === "object" && e !== null && k in e ? Reflect.get(e, k) : undefined);
// pi-durable's Session has two getters its types leave out (session/session.js): failure, the { error } that failed it
// (undefined while it is well), and failed, which rejects with SessionFailed the moment it fails.
type SessionInternals = { readonly failure: { readonly error: unknown } | undefined; readonly failed: Promise<never> };
const withInternals = (h: Harness): Harness & SessionInternals => {
	if (!("failed" in h) || !(h.failed instanceof Promise) || !("failure" in h)) throw new Error("pi-durable's Harness has no failure/failed getters");
	return h as Harness & SessionInternals;
};
// heal.ts reads members SqliteStorage keeps TypeScript-private (its tables, document read and id counter); at runtime
// they are plain members, checked here once.
type HealStorage = Parameters<typeof quarantineDocs>[0];
const isHealStorage = (s: unknown): s is HealStorage =>
	typeof s === "object" && s !== null && "schema" in s && typeof s.schema === "object" && "materializeDocument" in s && typeof s.materializeDocument === "function" && "nextId" in s && typeof s.nextId === "number";
// pi-durable's ids are numbers branded by kind; ids read back from the view, a request or another module's records are
// plain numbers.
const entryId = (n: number) => n as EntryId;
const convId = (n: number) => n as ConversationId;
// What log.ts reads of a message as the view shows it (server/messages.ts toMessage).
type ViewMessage = { id: number; role: string; text: string; images?: string[]; at?: number };
// An input entry's data (server/inputs.ts userInput, files/docs.ts thirdInput write it): what log.ts reads of it.
type InputData = { text?: string; at?: number; replyTo?: JsonValue; images?: JsonValue[]; by?: string };
const inputData = (d: JsonValue | undefined): InputData | undefined => {
	if (!d || typeof d !== "object" || Array.isArray(d)) return undefined;
	const { text, at, replyTo, images, by } = d;
	return { text: typeof text === "string" ? text : undefined, at: typeof at === "number" ? at : undefined, replyTo, images: Array.isArray(images) ? images : undefined, by: typeof by === "string" ? by : undefined };
};
// The inbox's items in a view (ConversationView.docs holds documents as JSON; pi.inbox is InboxDoc's).
const isInboxItem = (x: JsonValue): x is InboxItem => typeof x === "object" && x !== null && !Array.isArray(x) && typeof x.id === "number" && typeof x.mode === "string";
export const PORT = Number(process.env.REXCEL_PORT) || conf("system.port");
// The Rex session that holds the sheet (REXCEL_SESSION, else config system.rexSession).
const SHEET = process.env.REXCEL_SESSION || conf("system.rexSession");
export const SERVER_LABEL = loadedLabel("server") ?? LABELS.server[LABELS.server.length - 1];
// One log server, ever: take PORT before anything starts and exit 3 if taken, so a second copy does nothing.
// The HTTP handler is attached below.
const server = createServer();
await new Promise<void>((resolve) => {
	server.once("error", (e: NodeJS.ErrnoException) => {
		if (e.code !== "EADDRINUSE") throw e;
		console.log(`log: port ${PORT} is taken (another log server is running); exiting`);
		process.exit(3);
	});
	server.listen(PORT, "127.0.0.1", resolve);
});
// Under launchd (rexcel daemon) log outlives Rex server restarts; under `rexcel serve` it runs in a Rex block and
// ends with it.
export const LAUNCHD = !!process.env.REXCEL_LAUNCHD;
export const dir = realpathSync(import.meta.dirname);
const { alertNote, backupScript, instanceDir, personalPlugins, shareLine, migrateSideFiles } = await loadOptionalModules(dir);
export const home = logHome();
export const dbPath = `${home}/log.sqlite`;
const memDb = memoryDb(home);
// One writer on log.sqlite, ever (heal.ts): pi-durable mints IDs from memory, so a second process on the same file
// collides with this one's IDs and fails its Session ("ID N already belongs to entry"). Any second process on a home
// already served refuses to start, by the kernel's lock, not the port.
{
	// On the file's real path: a log.sqlite reached through a symlink shares the lock of the file it names.
	const lock = takeWriterLock(existsSync(dbPath) ? realpathSync(dbPath) : dbPath, { port: PORT });
	if (!lock.ok) {
		const o = lock.owner;
		console.log(`log: ${dbPath} already has a writer${o ? ` (pid ${o.pid}${o.port ? `, port ${o.port}` : ""})` : ""}; exiting`);
		process.exit(3);
	}
}
// ~/.log's side files, imported once into log_state (scripts/one-record.ts, state.ts) before anything reads a store.
migrateSideFiles(home);
// Origins (origin.ts): the web view's own origins (origins.json, and the tailnet's
// https name once `tailscale status` answers), and the local token non-browser clients send (x-log-token) for a
// state-changing request; the file is outside ~/.log, which the contained shell can read.
configureOrigins({ file: readOriginsFile(home) });
const API_TOKEN = ensureToken(tokenFile());
const tailnetEnabled = process.env.LOG_TAILNET !== "0";
// Tailscale may be stopped at boot (tailnet.ts starts it): asked again every minute until it answers with a name.
if (tailnetEnabled) {
	let tries = 0;
	const learn = () =>
		execFile(TAILSCALE, ["status", "--json"], { timeout: 10_000, maxBuffer: 8e6 }, (e, out) => {
			const t = tailnetOrigin(out ?? e?.stdout ?? "");
			if (t) configureOrigins({ tailnet: t });
			else if (++tries < 60) return void setTimeout(learn, 60_000).unref();
			console.log(`log: web-view origins ${[...webOrigins()].join(" ")}; embed ${embedOrigin() ?? "(none for the tailnet: set EMBED_ORIGIN)"}`);
		});
	learn();
}
// The run ledger (heal.ts, log_state "heal"): each run's start, end and why it ended, for /api/health, the notice to
// The user after an unplanned restart, and the crash-loop brake: after 3 fast unplanned exits in a row, check that every
// live document replays before opening the Session, and set aside a broken pi.live tail (copied to repair/ first).
const startedAt = Date.now();
let settleMs: number; // how long this run holds before telling the user about the exits before it (startRun: past the last run's length)
{
	const run = startRun(home, startedAt, 15_000);
	settleMs = run.settleMs;
	if (run.brake) {
		const why = run.fastExits >= 3 ? `${run.fastExits} fast exits in a row` : `${run.sameCause.n} exits in a row on the same cause (${run.sameCause.cause})`;
		console.log(`log: ${why}; checking the live documents before opening the session`);
		let r: ReturnType<typeof docsCheck> | { error: string };
		try {
			r = docsCheck(dbPath, { repair: true, repairDir: `${home}/repair` });
		} catch (e) {
			r = { error: String(fieldOf(e, "message") ?? e) };
		}
		markRun(home, { brake: { fastExits: run.fastExits, sameCause: run.sameCause.n, cause: run.sameCause.cause, ...r } });
		console.log(`log: documents check: ${JSON.stringify(r)}`);
	}
}
process.on("exit", (code) => endRun(home, code === 0 ? "exit" : `exit ${code}`));
// Listeners (listeners.ts): thread-defined outside streams in log.sqlite; script-only tool + 60 s tick.
const listenerStore = openListenerStore(dbPath, { busyTimeout: 0 });
const keysDb = openKeys(dbPath);
const congestionContext = () => {
	const titles = new Map<number, string>([[root?.id ?? MAIN, "Main"]]);
	try {
		for (const r of artifacts.rooms()) if (typeof r?.id === "number" && r.title) titles.set(r.id, r.title);
		for (const a of artifacts.list()) if (typeof a?.id === "number" && a.title) titles.set(a.id, a.title);
	} catch {}
	const todoOwners = new Map<string, number | string>();
	try {
		for (const t of todos ?? []) {
			const owner: unknown = t?.owner; // the list's JSON: an owner may be "" there
			if (t?.id && t.owner != null && owner !== "") todoOwners.set(t.id, t.owner);
		}
	} catch {}
	return { titles, todoOwners, root: root?.id ?? MAIN };
};
let prReconciler: PrReconciler | undefined;
const listenerSources = {
	software: softwareSource(),
	daily: dailySource({
		db: listenerStore.db,
		congestionFor: (thread) => {
			const c = congestionContext();
			return ownerCongestionSignal(thread, { home, dbPath, root: c.root, titles: c.titles, todoOwners: c.todoOwners }).signal;
		},
		onDailyRound: async () => {
			await prReconciler?.reconcile({ includeGithub: true }).catch((e) => console.log("log: pr reconcile (daily) failed", e));
		},
	}),
};
const listenerTool = defineTool({
	...LISTENER_TOOL,
	subject: (a: ListenerOpArgs | undefined) => ({ action: a?.action ?? "list", ...(a?.name ? { name: a.name } : {}), ...(a?.id != null ? { id: a.id } : {}) }),
	// args: as the tool's parameters schema has them (ListenerOpArgs, every field optional); listenerOp checks each.
	execute: async (args: ListenerOpArgs, api) => ({ output: [{ type: "text", text: await listenerOp({ store: listenerStore, sources: listenerSources }, api.conversationId, args) }] }),
});
let harnessRef: (Harness & SessionInternals) | undefined;
let healing = false;
const tellPush = (line: string) => { try { push.notify(line, "log-heal"); } catch {} };
let held: (NonNullable<ReturnType<typeof holding>> & { at: number }) | undefined;
const heal = (reason: string, error: unknown) => {
	if (healing) return;
	healing = true;
	const cause = fieldOf(error, "cause") ?? error;
	const name = fieldOf(cause, "name");
	const said = `${reason}: ${name && name !== "Error" ? `${name}: ` : ""}${fieldOf(cause, "message") ?? cause}`;
	// A braked run that fails on its loop's cause again would only come back to it: it stays up (health says failed),
	// tells the user once, and exits after HOLD_MS to try again, so a loop is a restart every 15 min, not every minute.
	const h = holding(home, said);
	if (h) {
		held = { ...h, at: Date.now() };
		const line = `Log is stuck: it failed the same way again after restarting (${said.slice(0, 160)}). It stopped restarting and tries again every ${Math.round(h.holdMs / 60_000) || 1} min; the main chat can't answer until then.`;
		console.log(`log: holding instead of exiting (${Math.round(h.holdMs / 1000)}s): ${said}`);
		if (h.first) tellPush(line);
		setTimeout(() => {
			endRun(home, "heal", said);
			process.exit(75);
		}, h.holdMs);
		return;
	}
	console.log(`log: ${said}; exiting so log starts again on a fresh session`);
	endRun(home, "heal", said);
	server.close();
	Promise.race([tel?.telemetry.flush().catch(() => {}), new Promise((r) => setTimeout(r, 1000))]).finally(() => process.exit(75));
};
process.on("uncaughtException", (e) => {
	// A quarantined document's read that nothing caught (a stream, a timer): that read failed, log stays up.
	if (quarantinedId(e) !== undefined && !harnessRef?.failure) return console.log(`log: uncaught read of quarantined document ${quarantinedId(e)}; staying up: ${e?.message}`);
	if (e?.name === "SessionFailed" || harnessRef?.failure) return heal("session failed", e);
	console.error(e);
	endRun(home, "crash", e?.stack ?? e);
	process.exit(1);
});

// The todo list (todos.ts): the Todos doc, the todo tool, and each todo's detail for its modal.

const models = createModels({ credentials });
const decide = makeDecisionClassifier(models);
// Harnesses (harness.ts): direct pi-ai (models.ts piAdapters) and Neon via agy ACP (agy.ts).
export const harnesses = createHarnessRegistry();
const mail = mailer({ askOwners: conf("threads.askOwners", home), askMode: conf("threads.askMode", home), conversation: (cid: ConversationId) => harness.conversation(cid, ctx), kind: THIRD, home, ctx, classify: decide });
for (const a of piAdapters(home)) harnesses.register(a);
let neonRunning: (thread: unknown) => Promise<boolean> = async () => true;
harnesses.register(
	agyAdapter({
		home,
		mcpUrl: `http://127.0.0.1:${PORT}/api/mcp`,
		mcpTokenFile: tokenFile(),
		isRunning: (thread: unknown) => neonRunning(thread),
	}),
);
harnesses.installModels(models);
try {
	writePlugin({ home, url: `http://127.0.0.1:${PORT}/api/mcp`, tokenFile: tokenFile() });
} catch (e) {
	console.log(`log: agy plugin not written: ${fieldOf(e, "message")}`);
}
recordQuota(models); // Anthropic rate-limit headers onto each request span (quota.ts); before cuttable, so compaction calls count
const cutSession = cuttable(models); // lets a steer cut only that conversation's streaming answer (steer.ts)
const registry = createRegistry();
const images = await createNodePiImages(), llmQuery = createLlmQuery({ isTripped: (p) => failover?.isTripped(p) ?? false });
for (const e of [createCodingTools({ images }), createFitImagesExtension(images), replaySafe, bashCap, createCodemodeExtension({ sandbox: new CodemodeSandbox({ memoryLimitBytes: 256 << 20 }), maxOutputTokens: codemodeMaxOutputTokens(), maxConcurrentModelCalls: codemodeModelConcurrency(), globals: [llmQuery.global] }), sys1Description, llmQuery.extension()]) registry.install(e);
const scopes = (cid: number) => roomScopes(harness, ctx, cid);
const liveSections = async (cid: number): Promise<Record<string, string | null>> => {
	const [{ scopes: s, instructions }, conv] = await Promise.all([
		roomLiveContext(harness, ctx, cid),
		harness.conversation(cid as typeof root.id, ctx).catch(() => undefined),
	]);
	const [p, agent] = await Promise.all([
		pinnedSection(s),
		conv?.agent(ctx).catch(() => undefined),
	]);
	return {
		preamble: preambleText(),
		rexcel: workersText(),
		...(agent ? { harness: `<harness>\n${harnessText({ agent, harnesses, dbPath, PORT, LAUNCHD, SERVER_LABEL: SERVER_LABEL ?? "" })}\n</harness>` } : {}),
		memory: `<memory>\n${memoryText(dbPath)}\n</memory>`,
		latent: latentText(),
		...pinnedLivePatch(p),
		standing: `<standing>\n${standingSection(home, cid)}\n</standing>`,
		keys: `<keys>\n${keysSection(keysDb, cid, { live: true })}\n</keys>`,
		...(instructions ? { instructions: `<instructions>\n${instructions}\n</instructions>` } : {}),
	};
};
registry.install(defineExtension({
		name: "rexcel", namespaces: [todoNamespace],
		tools: coreTools({
			harness: () => harness, home, keysDb, memDb, listenerTool, dbPath, recordPlan: createSqlPlanStore(dbPath),
			worker: { live: id => !MEMBRANE_THREADS.has(id) && (id === root.id || !!artifacts.title(id)) },
		}),
		// Every compaction, in every thread, is lossless and makes no model call: pi's verbatim tail plus a fixed text of
		// the thread's open todos and the user's own messages from the replaced range (compaction.ts); scripts search the
		// rest, verbatim in log.sqlite, with tools.history (history.ts).
		hooks: [
			compactionHook({
				text: async (c, api) => {
					const todos = await openTodos(api.conversationId).catch((e) => (console.log(`log: compaction of ${api.conversationId}: todos not read: ${e?.message ?? e}`), []));
					return compactionText({ todos, entries: c.entries ?? [] });
				},
				midTurn: (cid) => harnesses.midTurn(cid),
			}),
			// Each call reads a view of the record (harness/view.ts): append-only while warm, collapsed across cold gaps.
			// Snapshots persist in log_state "view-snap" so deploys/restarts never re-evaluate live sections mid-session.
			viewHook({
				leanSections: liveSections,
				store: {
					get: (cid) => stateGet("view-snap", String(cid), undefined, home),
					set: (cid, v) => stateSet("view-snap", String(cid), v, home),
					del: (cid) => stateDel("view-snap", String(cid), home),
				},
			}),
			mail.hook, // tells wait in a mailbox until a natural wake or policy sweep (harness/mail.ts)
		],
		sections: [
			// Static & live sections freeze while warm so deploys, pin edits, and room updates never rewrite
			// system_instruction at byte 0 mid-epoch; cold gaps, lean wakes (liveSections), and compactions refresh them.
			section("preamble", (input) => frozenSection({ name: "preamble", shown: input.shown, fresh: freshPrompt(dbPath, input.conversationId), tag: false, compute: preambleText }), { tag: false }),
			section("rexcel", (input) => frozenSection({ name: "rexcel", shown: input.shown, fresh: freshPrompt(dbPath, input.conversationId), tag: false, compute: workersText }), { tag: false }),
			section("harness", (input) => frozenSection({
				name: "harness",
				shown: input.shown,
				fresh: freshPrompt(dbPath, input.conversationId),
				compute: () => harnessText({ agent: input.agent, harnesses, dbPath, PORT, LAUNCHD, SERVER_LABEL }),
				keep: (existing) => { const d = harnesses.describe(input.agent.model).trimEnd(); return !d || existing.includes(d); },
			})),
			section("memory", (input) => frozenSection({ name: "memory", shown: input.shown, fresh: freshPrompt(dbPath, input.conversationId), compute: () => memoryText(dbPath) })),
			// Latent: notes, drop-ins and a reply of exactly `·` fold out of the user's view (web/src/App.tsx foldLatent).
			section("latent", (input) => frozenSection({ name: "latent", shown: input.shown, fresh: freshPrompt(dbPath, input.conversationId), tag: false, compute: latentText }), { tag: false }),
			// Pinned memory topics (global + room-scoped ancestors): frozen while warm; refreshed at cold gaps, lean wakes, and compactions.
			section("pinned", async (input) => pinSections({ shown: input.shown, current: await pinnedSection(await scopes(input.conversationId)), fresh: freshPrompt(dbPath, input.conversationId) }).pinned),
			section("pinned-changes", async (input) => pinSections({ shown: input.shown, current: await pinnedSection(await scopes(input.conversationId)), fresh: freshPrompt(dbPath, input.conversationId) }).changes, { tag: false }),
			// Standing asks (standing.ts): frozen between compactions so mid-epoch writes don't bust Gemini's KV cache.
			section("standing", (input) => standingForPrompt({ home, cid: input.conversationId, shown: input.shown, fresh: freshPrompt(dbPath, input.conversationId) })),
			// The keys (keys.ts), in every thread; as of the newest compaction, so the cache holds between them.
			section("keys", (input) => keysSection(keysDb, input.conversationId)),
			// An artifact thread's share state, from the record (log_state "shares"), read each turn; empty for any other thread.
			section("share", (input) => { const l = shareLine(input.conversationId, home); return l ? `This artifact's share: ${l}. The record is the source; don't keep share versions in notes.` : ""; }, { tag: false }),
		],
	}),
);

const signals = createSignalBroker({ home, harness: () => harness, ctx });
for (const e of [artifactExtension, signals.extension(), codemodeMeter(createCodemodeMeterStore(dbPath), createSys1ResultStore(dbPath), createSys2ResultStore(dbPath))]) registry.install(e);
registry.install(harnesses.extension());

// One environment per thread: REXCEL_THREAD routes `rexcel run` notes back here, LOG_THREAD attributes fkit calls,
// and exists-gated fkit PATH entries expose `fk` and linked functions when fkit is installed.
const envs = new Map<string, NodeExecutionEnv>();
const envFor = ({ conversationId }: { conversationId?: ConversationId } = {}) => {
	const key = String(conversationId ?? "");
	if (!envs.has(key)) {
		const shellEnv = threadShellEnv({ conversationId: key || undefined });
		envs.set(key, new NodeExecutionEnv({
			cwd: process.cwd(),
			...(process.platform === "darwin" && { shellPath: `${dir}/harness/background-shell.sh` }),
			...(Object.keys(shellEnv).length && { shellEnv }),
		}));
	}
	return envs.get(key);
};
const storage = await openNodeSqliteStorage(dbPath);
// A document that won't replay is quarantined, not a failed Session (heal.ts).
if (!isHealStorage(storage)) throw new Error("pi-durable's SqliteStorage has no schema, materializeDocument or nextId");
quarantineDocs(storage, home);
// Cost (cost.ts): compaction starts at 400k tokens and keeps a 20k verbatim tail; the prompt cache lives 1h.
const settings = { compaction, stream };
// Telemetry (telemetry.ts): pi's spans and metrics, IDs and numbers only, in telemetry.sqlite, kept 90 days.
// var, not const: heal() (above) may run before this line and flushes it if it is there.
// What a span means (who looped, what was billed) is asked of the harness registry; log.sqlite fills in native tool
// calls for traces recorded before harnesses wrote log.harness.tool spans.
var tel = await openTelemetry(`${home}/telemetry.sqlite`, { capabilitiesOf: (p: string) => harnesses.capabilitiesOf(p), billingOf: (x: Parameters<typeof harnesses.billingOf>[0]) => harnesses.billingOf(x), logDbPath: dbPath });
export const harness = withInternals(await Harness.open(storage, { models, registry, settings, env: envFor, telemetry: tel.telemetry }, ctx));
harnessRef = harness;
const cut = conversationCutter(harness, cutSession, ctx);
neonRunning = async (thread) => (await harness.snapshot(LiveDoc, convId(Number(thread)), ctx))?.run !== undefined;
// The Session's failure, the moment it happens (pi-durable: `failed` rejects then), and a 5 s look at it besides.
harness.failed.catch((e) => heal("session failed", e));
setInterval(() => harness.failure && heal("session failed", harness.failure.error), 5000).unref(), mail.start();
// Another process writing log.sqlite (one on code from before the writer lock): restart on a fresh Session and say so.
watchWriters(storage, dbPath, (stored, ours) => {
	const line = `Log found a second process writing its database (next id ${stored}, its own ${ours}) and restarted on a fresh session. Find and stop the other one.`;
	console.log(`log: ${line}`);
	tellPush(line);
	heal("second writer", new Error(`log.sqlite next_id ${stored} > ours ${ours}`));
}, 15_000);
const root = await harness.root(ctx, { agent: { model: MODELS.Opus } });
// A thread's open todos for its compaction text (compaction.ts threadTodos): those it owns on the user's one list, and its
// own plan's.
const openTodos = async (cid: number) =>
	threadTodos({
		cid,
		rootId: root.id,
		main: (await harness.snapshot(Todos, root.id, ctx))?.items ?? [],
		own: Number(cid) === Number(root.id) ? [] : ((await harness.snapshot(Todos, convId(cid), ctx).catch(() => undefined))?.items ?? []),
	});
let model = (await root.agent(ctx)).model;
importOld(home, modelName(model));

const applyModelRef = async (ref: ModelRef) => {
	await root.configure({ model: ref }, ctx);
	model = (await root.agent(ctx)).model;
	await artifacts.setModel(ref);
	broadcast({ type: "config" }); // the contact card shows what threads run on
};
const setModel = async (name: string) => { const r = resolveModelChoice(name, { authPath, home }); if (!r.ok) return r; await applyModelRef(r.ref); failover.resetProvider(r.ref.provider); return r; };
const failover = createFailoverController({
	home, authPath, tree: () => workspaceTree(), currentModel: () => model, switchAll: applyModelRef,
	switchThread: async (tid, ref) => { const c = await harness.conversation(tid as typeof root.id, ctx).catch(() => undefined); if (!c) return false; await c.configure({ model: ref }, ctx); if (Number(tid) === Number(root.id)) model = (await root.agent(ctx)).model; return true; },
	continueThread: async (tid, expected) => {
		const c = await harness.conversation(tid as typeof root.id, ctx);
		if (!c) return false;
		const actual = (await c.agent(ctx)).model;
		if (actual?.provider !== expected.provider || actual?.modelId !== expected.modelId) return false;
		await c.submit({ type: "continue" }, ctx);
		return true;
	},
	notify: async (text) => { tellPush(text); await root.submit({ type: "input", content: text, entry: { kind: EVENT, data: { text, at: Date.now() } }, whenBusy: "followUp" }, ctx).catch(() => {}); },
});
registry.install(failover.extension());

// ---- Inputs ----

// The message a reply points at, by its id in the view: who said it, and what. list: the conversation it is in (an
// artifact's thread passes its own).
const replyTarget = (id: number | undefined, list: readonly ViewMessage[] = messages) => {
	const m = list.find((m) => m.id === id);
	return m && { id, author: m.role === "user" ? "me" : m.role === "event" ? "event" : "log", excerpt: excerpt(m.text) || (m.images?.length ? (m.images.every((s) => /\.(jpe?g|png|gif|webp)$/i.test(s)) ? "[image]" : "[file]") : "") };
};

// ---- What the web view sees ----

// One tool call in full, fetched when someone opens it in the view: its arguments and, once it has run, its result.
// Images come back as data URLs.
// The server keeps only where each call is (toolEntries), and reads the two entries when asked.
const entryById = async (n: number | undefined, conv: Conversation = root) => {
	const id = n === undefined ? undefined : entryId(n);
	return (await conv.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, ctx)).items[0];
};
// A step of log's, or of an open artifact thread's (artifacts.toolWhere: its conversation and entries).
const toolCall = async (id: string) => {
	const where = toolEntries.get(id) ?? artifacts.toolWhere(id);
	if (!where) return undefined;
	const conv: Conversation = ("conv" in where ? where.conv : undefined) ?? root;
	// The call's entry is the answer that made it, the result's the tool's result (addEntry; files.ts toolWhere).
	const callMessage = (await entryById(where.call, conv))?.model?.[0];
	const call = callMessage?.role === "assistant" ? callMessage.content.find((c): c is ToolCall => c.type === "toolCall" && c.id === id) : undefined;
	const resultEntry = where.result === undefined ? undefined : await entryById(where.result, conv);
	const resultMessage = resultEntry?.model?.[0];
	const result = resultMessage?.role === "toolResult" ? resultMessage : undefined;
	if (!call) return undefined;
	return {
		id,
		name: call.name,
		arguments: call.arguments ?? {},
		result: result && {
			isError: !!result.isError,
			durationMs: result.durationMs,
			content: (result.content ?? []).map((c) =>
				c.type === "image" ? { type: "image", src: `data:${c.mimeType};base64,${c.data}` } : { type: "text", text: c.text ?? "" },
			),
		},
		...(call.name === "codemode" && inspectCodemode(id, result, resultEntry?.byTaskId, where.call)),
	};
};
const inspectCodemode = createCodemodeInspector(dbPath);

const clients = new Set<ServerResponse>();
const broadcast = (event: object) => {
	const data = `data: ${JSON.stringify(event)}\n\n`;
	for (const res of clients) res.write(data);
};

// The whole history (pi's fork-aware entries, compactions in place), oldest first, read once at startup and then
// followed through the conversation watch. pi 1.5's watch holds only a window of the newest 50-100 entries, so the
// server keeps the messages itself, keyed by entry id, and only where each tool call is (toolEntries).
let messages: ViewMessage[] = [];
let lastEntry = 0; // the newest entry folded in
const toolEntries = new Map<string, { call: EntryId; result?: EntryId }>(); // tool call id -> { call, result } entry ids
let lastUsage: Usage | undefined; // the newest answer's usage, unless a compaction came after it (the startup check below)
let queue: ReturnType<typeof queueOf> = [];
let queueSig = "";
let live = { busy: false, text: "", thinking: "" };
let restarting = false; // /api/restart is exiting
// Web Push to the Home Screen app, for each new gate (push.ts).
const push = startPush({ home });
const addEntry = (entry: EntryRecord) => {
	if (entry.id <= lastEntry) return undefined;
	lastEntry = entry.id;
	const message = entry.model?.[0];
	if (entry.kind === COMPACTION) lastUsage = undefined;
	if (message?.role === "assistant") {
		if (message.usage) lastUsage = message.usage;
		for (const c of message.content ?? []) if (c.type === "toolCall") toolEntries.set(c.id, { call: entry.id });
	} else if (message?.role === "toolResult") {
		const where = toolEntries.get(message.toolCallId);
		if (where) where.result = entry.id;
	}
	const m = toMessage(entry);
	if (m) messages.push(m);
	return m;
};
// Entries after `after` (to `until`, when given), oldest first.
const entriesAfter = async (after: number, until?: EntryId) => {
	const out: EntryRecord[] = [];
	let cursor: Cursor | undefined;
	do {
		const page = await root.entries({ minEntryId: entryId(after + 1), ...(until !== undefined && { maxEntryId: until }), order: "ascending" }, 500, cursor, ctx);
		out.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return out;
};
// The watch first, so nothing committed during the history read is missed; addEntry skips what it already has.
const view = await root.watch(ctx);
for (const entry of await entriesAfter(0)) addEntry(entry);
let viewValue = view.value;
// Inputs sent while log is busy wait in pi.inbox until placed: follow-ups when the run answers, steers after
// the current tool round (a Steer click also ends the current step at once, see steer()). A follow-up that is not the
// user's own waits at most threads.promoteAfterSec before it becomes a steer (steer.ts promoteAged).
const inbox = (value: ConversationView) => {
	const items = value.docs["pi.inbox"]?.items ?? [];
	return (Array.isArray(items) ? items : []).filter(isInboxItem).filter((item): item is Exclude<InboxItem, { mode: "write" }> => item.mode !== "write");
};
// What waits in a conversation's inbox, as the view shows it (QueuedBubble); an artifact's thread uses it too.
const queueOf = (value: ConversationView) =>
	inbox(value).map((item) => {
		const data = item.entry?.kind === USER || item.entry?.kind === EVENT || item.entry?.kind === THIRD ? inputData(item.entry.data) : undefined;
		return {
			id: item.id,
			mode: item.mode,
			text: data ? data.text : text(item),
			...(data?.replyTo && { replyTo: data.replyTo }),
			...(data?.images && { images: data.images }),
			...(item.entry?.kind === EVENT && { event: true }),
			...(item.entry?.kind === THIRD && { by: data?.by }),
		};
	});
const update = async (value: ConversationView) => {
	viewValue = value;
	// A window that starts past what we have (many entries at once) leaves a gap: read it from the history.
	const gap = value.before !== undefined && value.before > lastEntry ? await entriesAfter(lastEntry, value.before) : [];
	for (const entry of [...gap, ...value.entries]) {
		const m = addEntry(entry);
		if (m) broadcast({ type: "message", message: m });
		if (m && viewReady) onAnswer(entry);
		lastActivity = Date.now();
	}
	const nextQueue = queueOf(value);
	const nextSig = queueSignature(nextQueue);
	if (nextSig !== queueSig) {
		queueSig = nextSig;
		broadcast({ type: "queue", queue: nextQueue });
	}
	queue = nextQueue;
};
const onAnswer = emptyAnswerRetry(input => root.submit(input, ctx), tellUser);
let viewReady = false; // past the history read: entries from here on are new
let lastActivity = Date.now(); // the last new entry in the main chat (the held-message watch)
await update(view.value);
viewReady = true;
view.start(async (call) => {
	if (call.kind === "value") await update(call.value);
});

// Act on a Steer click: promote a queued follow-up to steer (or keep an already-queued steer in place),
// then interrupt the run's current step (a running tool call or streaming answer) so it places immediately.
const steerMain = async (req: IncomingMessage, itemId: number | string, nonce: unknown) => {
	const idemp = { scope: "steer", sender: senderScope(req), nonce, payload: { item: itemId }, ctx };
	const seen = await checkSubmitted(root, idemp);
	if (seen === "conflict") return "conflict";
	if (seen === "duplicate") return "duplicate";
	const inboxDoc = await harness.snapshot(InboxDoc, root.id, ctx).catch(() => undefined);
	const item = findQueuedItem(inboxDoc, itemId);
	return steerQueued({
		item,
		harness,
		conversationId: root.id,
		ctx,
		resubmit: async (queued) => {
			// Keeps the original send time; an item queued before inputs were stamped is stamped now.
			const input = queued.entry ? { type: "input", content: queued.content, entry: queued.entry } : userInput(text(queued));
			const sub = await submitOnce(root, { ...input, whenBusy: "steer" }, idemp);
			return sub.status === "conflict" ? "conflict" : "ok";
		},
		getLive: () => harness.snapshot(LiveDoc, root.id, ctx).catch(() => liveValue),
		cut: () => cut(root.id),
	});
};

// Stop aborts only the current run, not the conversation: root.abort() would also withdraw the queued inputs, and
// they stay queued. What had streamed is kept as an aborted answer.
let runTask: TaskId | undefined;
let liveValue: Readonly<LiveState> | undefined;
const stop = async () => {
	if (runTask !== undefined) await harness.abortTask(runTask, ctx);
	harnesses.stop(root.id);
};

const meshStream = createMeshStream({ home, rootId: root.id });

const liveWatch = await harness.watchDoc(LiveDoc, root.id, ctx);
liveValue = liveWatch?.value; // the revision at acquisition: a compaction left from before a restart is in it
if (!liveWatch) throw new Error("the main chat's live document has no watch");
liveWatch.start(async (call) => {
	if (call.kind !== "value") return;
	const { value } = call;
	liveValue = value;
	runTask = value?.run?.taskId;
	const block = value?.generation?.message?.content?.find((c) => c.type === "text");
	const next = { busy: value?.run !== undefined, text: block?.text ?? "", thinking: liveThinking(value) };
	if (next.busy !== live.busy || next.text !== live.text || next.thinking !== live.thinking) {
		broadcast({ type: "live", ...next });
		meshStream.pushThinking(root.id, next.thinking, next.busy);
	}
	live = next;
});

// watchDoc needs the document to exist, so create it (empty) on first run.
await root.commit(async (tx) => void (await tx.doc(Todos, root.id)), ctx);
const todoSnap = await harness.snapshot(Todos, root.id, ctx);
// Todos are served as the Todos document holds them.
const served = <T>(items: T): T => items;
let todos = served(todoSnap?.items ?? []);
let dismissedReviews: Record<string, number> | undefined = todoSnap?.dismissedReviews;
let invalidateBoundary: (() => void) | undefined;
const keepTodos = ownersKeepTodos({ root, ctx, todos: () => todos });
keepTodos(todos);
push.todos(todos);
const todoWatch = await harness.watchDoc(Todos, root.id, ctx);
if (!todoWatch) throw new Error("the main chat's todo list has no watch");
todoWatch.start(async (call) => {
	if (call.kind !== "value") return;
	const next = served(call.value?.items ?? []);
	if (JSON.stringify(next) !== JSON.stringify(todos)) broadcast({ type: "todos", todos: next });
	push.todos(next);
	todos = next;
	dismissedReviews = call.value?.dismissedReviews;
	invalidateBoundary?.();
	keepTodos(next);
});
harness.resume();

// Artifacts' list, threads, frames and bundle (files/files.ts); a thread's input is stamped like log's, its reply
// resolved within the thread's own messages, and its queue shaped like log's.
export const artifacts = await startArtifacts({
	harness, root, ctx, dir, home, toMessage, queueOf, leanSections: liveSections, cut,
	deliverMail: (id: number) => mail.deliverNow(id),
	onStop: (id: number) => harnesses.stop(id),
	onLive: (id, next) => meshStream.pushThinking(id, next.thinking, next.busy),
	// A thread's input as POST /api/send's body has it (JSON), stamped like log's.
	input: async (req: IncomingMessage, { text: raw, images: srcs, replyTo, via, whenBusy }: { text?: unknown; images?: unknown; replyTo?: number; via?: unknown; whenBusy?: unknown }, thread: readonly ViewMessage[] = [], id: ConversationId) => {
		const t = typeof raw === "string" ? raw.trim() : "";
		const images = await imagesFor(srcs, media);
		const docs = await filesFor(srcs, media);
		return recalled(t || images.length || docs.length ? userInput(t, await sender(req), Date.now(), replyTarget(replyTo, thread), images, docs, via === "card" ? "card" : undefined, normalizeWhenBusy(whenBusy)) : undefined, id);
	},
});

// ---- Cost ----

// A manual compaction (compaction.ts builds its text, as for every other). One at a time, whoever asks (the startup
// check, POST /api/compact): an ask while one is starting, running or placed (also one left from before a restart) gets
// that one, { taskId, done, already }.
type ManualCompaction = { taskId: Promise<TaskId>; done: Promise<unknown>; already?: true };
let compacting: ManualCompaction | undefined;
const manualCompactions = () => (liveValue?.compactions ?? []).filter((c) => c.trigger === "manual");
const compact = (): ManualCompaction => {
	if (compacting) return { ...compacting, already: true };
	let already: true | undefined; // set before the first await below, so before mine is made
	const taskId = (async () => {
		const placed = manualCompactions()[0];
		if (placed) return ((already = true), placed.taskId);
		return root.compact(undefined, ctx);
	})();
	const mine: ManualCompaction = { ...(already && { already }), taskId, done: taskId.then((id) => harness.waitForTask(id, ctx)).finally(() => compacting === mine && (compacting = undefined)) };
	mine.done.catch(() => {});
	compacting = mine;
	return mine;
};
// Over the band at startup (the last request's context, as the provider counted it, unless a compaction came since),
// compact now rather than send the next request at full size.
{
	const last = lastUsage;
	// totalTokens first, as pi-durable measures it: a Neon answer's is its last model call's context (agy.ts).
	const size = last ? last.totalTokens || last.input + last.cacheRead + last.cacheWrite + last.output : 0;
	if (size > COMPACT_AT) compact().done.catch((e) => console.log("log: startup compaction failed", e));
}

// Lifetime usage per model, snapshotted to log_state "usage" at startup and once a day; GET /api/usage adds per-day
// deltas. Kept beside telemetry: the snapshots hold lifetime totals from before telemetry began, which spans can't rebuild.
const lifetime = async () => (await harness.usage(ctx)).models;
recordUsageDaily(home, lifetime);
// Daily snapshots of log.sqlite (memory included) and this repo, kept locally and in R2 (backup.ts). It runs in a child so
// the server never blocks: at startup, then hourly (a day already snapshotted and uploaded is skipped).
const runBackup = () => !process.env.LOG_CANARY && backupScript && existsSync(backupScript) &&
	execFile(process.execPath, [backupScript], { timeout: 1_800_000, env: { ...process.env, LOG_CORE_DIR: dir, LOG_HOME: home, LOG_INSTANCE: instanceDir } }, (e, out, err) => {
		if (out.trim()) console.log(out.trim());
		if (e) console.log("log: backup failed", err.trim() || e.message);
		const note = alertNote(e, err);
		if (note) root.submit({ ...thirdInput(note, "log backup"), whenBusy: "followUp" }, ctx).catch((x) => console.log("log: backup alert failed", x));
	});
runBackup();
setInterval(runBackup, 3_600_000).unref();
// Recall (recall.ts): memory and the user's past words near a new message of their ride along with it, in the threads listed in
// <home>/recall.json.
const recaller = openRecall({ dbPath, home, classify: decide, scopesOf: scopes });
// An input (userInput's) with what recall found near its text.
type Draft = ReturnType<typeof userInput>;
async function recalled(draft: Draft, thread: number | string): Promise<Draft>;
async function recalled(draft: Draft | undefined, thread: number | string): Promise<Draft | undefined>;
async function recalled(draft: Draft | undefined, thread: number | string): Promise<Draft | undefined> {
	return draft ? { ...draft, content: withRecall(draft.content, await recaller.recall(draft.entry.data.text, thread)) } : draft;
}

startFlow({ dir, home, harness, ctx });

// ---- Jobs ----

// The Rex server, watched (rexhealth.ts).
const rex = watchRex({ onChange: () => broadcast({ type: "sheet" }) });

const jobStore = openStore(home);
// A job (workers/runner.ts) writes its own record. Its sender chose whether the end wakes anyone (job-notify.ts). A wake is
// one note to the thread that ran it (its from); the Workers thread hears the rest, or the main chat if either is gone.
// The view shows it as a grey system line.
const tellJob = async (job: RunRecord) => {
	const find = (id: unknown) => harness.conversation(convId(Number(id)), ctx).catch(() => undefined);
	await noticeJob(job, {
		home,
		quiet: quietNight(job),
		deliverJob: (id, p) => signals.deliverJob(id, p, true),
		clearJobDeliveries: signals.clearJobDeliveries,
		wake: async (line, requestId) => {
			const own = job.from && (Number(job.from) === root.id ? root : await find(job.from));
			if (!own && job.via) return false; // submitted over MCP for a thread that is gone: a receipt, never another thread's turn
			const workers = !own && (await find(WORKERS_THREAD));
			const text = `${line}\n(A job, not the user. Record: jobs/${job.id}.json)`;
			await (own || workers || root).submit({ type: "input", content: workers ? `${text}\n${WORKERS_ROLE}` : text, entry: { kind: EVENT, data: { text, at: Date.now() } }, whenBusy: "followUp", requestId }, ctx);
		},
	});
};
// A todo whose jobs keep failing is marked #ERR, and a success clears it (errorAfter, todos.ts).
const markTodo = async (job: RunRecord) => {
	const error = errorAfter(todos, job.todo && job.outcome === "FAILED" ? jobStore.all() : [], job);
	const todo = job.todo; // errorAfter answers undefined for a job with no todo
	if (error !== undefined && todo !== undefined) await root.commit(async (tx) => {
		const doc = await tx.doc(Todos, root.id);
		doc.items = withError(doc.items ?? [], todo, error ?? undefined);
	}, ctx);
};
const deliverLatentEvent = async (thread: number, text: string, meta?: { requestId?: string }) => {
	const conv = await harness.conversation(convId(thread), ctx).catch(() => undefined);
	if (!conv) throw new Error(`thread ${thread} is gone`);
	return conv.submit({ type: "input", content: text, entry: { kind: EVENT, data: { text, at: Date.now() } }, whenBusy: "followUp", ...(meta?.requestId ? { requestId: meta.requestId } : {}) }, ctx);
};
prReconciler = createPrReconciler({
	store: listenerStore,
	rootId: root.id,
	readTodos: () => todos,
	commitTodos: async (fn) => {
		await root.commit(async (tx) => {
			const doc = await tx.doc(Todos, root.id);
			const r = fn(doc.items ?? []);
			if (!r.changed) return;
			const rev = (doc.rev ?? 0) + 1;
			doc.items = r.items;
			doc.rev = rev;
			if (r.changedIds.length) doc.revs = { ...(doc.revs ?? {}), ...Object.fromEntries(r.changedIds.map((id) => [id, rev])) };
		}, ctx);
	},
	deliver: deliverLatentEvent,
	github: createGithubPrReader(),
	defaultRepos: async () => {
		const slug = await gitOriginRepoSlug(dir);
		return slug ? [slug] : [];
	},
});
jobLandHooks.follow = (job) => prReconciler!.onJobDone(job, { quiet: true });
setTimeout(() => {
	prReconciler?.drainPending().catch((e) => console.log("log: pr pending drain failed", e));
	prReconciler?.reconcile({ includeGithub: true }).catch((e) => console.log("log: pr reconcile (startup) failed", e));
}, 5_000).unref();

ensureRuns(home);
const jobsSweep = startSweep(async (job) => {
	await tellJob(job);
	if (job.outcome === "DONE") {
		landRoutine(job, home);
		await prReconciler?.onJobDone(job, { quiet: job.notify === "passive" }).catch((e) => console.log("log: pr reconcile (job) failed", e));
	}
	await markTodo(job);
}, home);

// Gate time-out (todos.ts sweepGates): every 10 minutes a gate older than parkDays (7) is parked
// silently (listed apart, out of the cap and the menu bar's count). The Sunday weekly review is the one asker.
const sweep = async () => {
	await root.commit(async (tx) => {
		const doc = await tx.doc(Todos, root.id);
		const r = sweepGates(doc.items ?? [], Date.now(), gateConfig(home));
		if (r.changed) doc.items = r.items;
	}, ctx);
	await prReconciler?.reconcile({ includeGithub: false });
};
// The user's taps the Todos thread left past limits.todoPendingMin without acting on turn into "not handled" (expirePending, todos.ts).
const expire = () =>
	todos.some((t) => t.pending) &&
	root.commit(async (tx) => {
		const doc = await tx.doc(Todos, root.id);
		const r = expirePending(doc.items ?? [], Date.now(), pendingMs(home));
		if (r.changed) doc.items = r.items;
	}, ctx);
setInterval(() => Promise.resolve(expire()).catch((e) => console.log("log: pending expiry failed", e)), Math.min(60_000, Math.max(1000, pendingMs(home) / 3))).unref();
setTimeout(() => sweep().catch((e) => console.log("log: gate sweep failed", e)), 60_000).unref();
setInterval(() => sweep().catch((e) => console.log("log: gate sweep failed", e)), 600_000).unref();

// Tailnet guard (tailnet.ts): every 5 min, if Tailscale is Stopped run `up` once and drop one [event] note into the main chat.
if (tailnetEnabled) startTailnet({
	every: 300_000,
	tell: (note) => root.submit({ type: "input", content: note, entry: { kind: EVENT, data: { text: note, at: Date.now() } }, whenBusy: "followUp" }, ctx),
});
// The sheet viewer and remote control (sheet.ts): layout, live cel streams, typing into a cel.
const sheetView = startSheet({ home, session: SHEET, jobs: () => jobStore.all(), todos: () => todos, threadTitle: (id) => (id === root.id ? "main" : artifacts.title(id)) });
const usageOverview = createOverview({ home, getTree: () => workspaceTree(), getQuota: (since?: number) => quotaReport({ home, prices: NEON_KEY_PRICES, since, claudeCode: since ? claudeCodeCalls({ since }) : undefined }) });
let congestionCache: { key: string; at: number; value: ReturnType<typeof readCongestion> } | null = null;
const usageCongestion = (owner: string | null, fresh: boolean) => {
	const key = owner ?? "*";
	if (!fresh && congestionCache && congestionCache.key === key && Date.now() - congestionCache.at < 5_000) return congestionCache.value;
	const c = congestionContext();
	const value = readCongestion({
		home,
		dbPath,
		root: c.root,
		titles: c.titles,
		todoOwners: c.todoOwners,
		...(owner !== null && { owner }),
	});
	congestionCache = { key, at: Date.now(), value };
	return value;
};
// Lifetime cost per day and moments, for the Cost explorer (costhistory.ts): GET /api/cost/daily.
// tell: cost-items.ts's $100 alert, a third-person note into a thread (the Todos thread), as `artifact tell` sends it.
const costView = costHistory({
	home,
	...(process.env.REXCEL_CLAUDE_PROJECTS && { claude: process.env.REXCEL_CLAUDE_PROJECTS }),
	tell: async (id: number | string, text: string) => {
		const conv = await harness.conversation(convId(Number(id)), ctx);
		if (!conv) throw new Error(`no thread ${id}`);
		return conv.submit({ ...thirdInput(text, "Usage (cost alert)"), whenBusy: "followUp" }, ctx);
	},
});
// Each todo's modal (todos.ts): GET /api/todos/<id>.
// "Give log a secret…" (secrets.ts): the value goes to the Keychain only; the main chat is told the name.
const secretsView = secrets(home, {
	onStored: async (name) => {
		const note = `[event · secret stored] ${name} (value in Keychain, not here)`;
		const at = Date.now();
		await root.submit({ type: "input", content: note, entry: { kind: EVENT, data: { text: note, at } }, whenBusy: "followUp" }, ctx).catch((e) => console.log("log: secret note failed", e.message));
	},
});
const workspaceTree = () => ({ root: root.id, rooms: artifacts.rooms(), artifacts: artifacts.list() });
// Files log shows in the chat, as ![](/media/name.jpg) or [notes](/media/notes.md): kept outside dist, which every
// build wipes. files.ts serves them, and lets the view open any file under ~/.rexcel, ~/Ref.
export const media = join(home, "media");
mkdirSync(media, { recursive: true });
// Usage and Library (usage-plugin.ts, library-plugin.ts): standard plugins over log.ts's data, behind frontDoor like
// every plugin route. Library (mentions, and the library.provenance operation dispatched before any legacy route) stays
// after the personal plugins; the file transport it sits beside, /media/*, /api/file and /api/dir, is the kernel's
// (handleFiles in serve), on whatever plugins are on.
const usage = usagePlugin({
	home,
	dir,
	overview: (day) => usageOverview(day),
	routingShadow: (threadId) => buildShadowRoutingSnapshot({ home, tree: workspaceTree(), ...(threadId !== undefined && { threadId }), quota: quotaReport({ home, prices: NEON_KEY_PRICES, since: undefined, claudeCode: undefined }) }),
	congestion: (owner, fresh) => usageCongestion(owner, fresh),
	quota: (since) => quotaReport({ home, prices: NEON_KEY_PRICES, since, ...(since && { claudeCode: claudeCodeCalls({ since }) }) }),
	report: async () => ({ ...usageReport(readSnapshots(home), await lifetime()), telemetry: await tel.rollup(undefined /* now: its default */) }),
	cost: costView,
	use: (req, res, url) => handleUse(req, res, url, { home, sender }), // how the user uses the view (log_state "use")
	otel: (req, res, url) => handleOtel(req, res, url, { home }), // the laptops' Claude Code, OTLP logs (log_state "cc-otel")
});
const library = libraryPlugin({
	// mentions & Library provenance (mentions.ts, provenance.ts)
	refTrace: () => makeRefTrace({ dbPath, title: artifacts.title, artifacts: artifacts.list, readSnapshot: async (id) => (await harness.snapshot(Artifact, id as typeof root.id, ctx).catch(() => undefined))?.source, allTodos: async () => (await harness.snapshot(Todos, root.id, ctx))?.items ?? [] }),
});
// Plugins' declared settings become live config (config.ts registerPluginSchema) before the config file is reconciled.
const pluginList = [custodianPlugin({ home }), usage, ...(process.env.LOG_MCP_PORT ? [scopedMcp(workspaceTree, (id) => harnesses.stop(id), (ask, meta) => configApi.apply(ask, meta))] : []), ...personalPlugins, library];
for (const r of registerPluginSchema(declaredConfigSchemas(pluginList, [library])).rejected) console.log(`log: plugin ${r.plugin} setting ${r.path} ignored: ${r.why}`);
const configApi = configRoutes({
	home, json, body, sender, watchers: listenerStore, tree: workspaceTree, plugins: () => plugins.manifests(), pluginSchemas: () => plugins.configSchemas(), pluginStatuses: () => plugins.status(), threadTitle: (id) => (id === root.id ? "main" : artifacts.title(id)), currentModel: () => modelName(model),
	sidebarAiComplete: makeSidebarAiComplete({ models, activeModel: () => model, isTripped: (p) => failover?.isTripped(p) ?? false }),
	picks: async () => (await warmAccounts(authPath), drivers({ home, models: MODELS, model: modelName(model), neonPlan: neonPlan(home), plans: PLANS, authPath, ...workerReadiness(home) })),
	refuse: (set) => {
		const m = set["threads.model"] === undefined ? undefined : resolveModelChoice(String(set["threads.model"]), { authPath, home, account: set["threads.account"] as "ap" | "personal" | undefined });
		return m && !m.ok ? m.error : notReady(set, authPath, (a) => hasKey(a === "personal" ? personalKeyItem(home) : apKeyItem(home)), (a) => hasKey(a === "personal" ? personalGeminiKeyItem(home) : apGeminiKeyItem(home)), home);
	},
	effects: async (paths) => {
		const r = paths.includes("threads.model") ? await setModel(conf("threads.model", home)) : { ok: true as const };
		if (!r.ok) throw new Error(r.error);
		if (paths.some((p) => p.startsWith("limits.todo") || p === "limits.prOverdueHours")) invalidateBoundary?.();
		broadcast({ type: "config" });
	},
	evidence: {
		stalls: () => {
			const now = Date.now();
			const stallMs = conf("limits.todoStallHours", home) * 3_600_000;
			const open = (todos as TodoItem[]).filter((t: TodoItem) => t.status !== "done" && !t.someday);
			const stalledGoals = open.filter((t: TodoItem) => (t.scope ?? "goal") === "goal" && now - (t.touched ?? t.created ?? now) >= stallMs).length;
			const overduePrs = open.reduce((n: number, t: TodoItem) => n + projectTodoPrs(t, now).filter((p) => p.overdue).length, 0);
			return { openTodos: open.length, openGates: openGates(todos).length, stalledGoals, overduePrs };
		},
	},
});
await configApi.reconcileStartup().then((r) => !r.ok && console.log(`log: startup config reconciliation skipped (${r.stage}): ${r.error}`));
const todoDetail = todoView({ todos: () => todos, messages: () => messages, threadMessages: (id) => artifacts.threadMessages(id ?? TODOS_THREAD), dbPath, jobs: () => jobStore.all() });
// The job records over time, for the Usage modal's Workers view: GET /api/jobs.
const jobsView = handleJobs(jobStore);
// The job behind a commit (its Job trailer): GET /api/why/<repo>/<commit>, what `rexcel why` prints, as JSON.
const whyView = handleWhy(home);
// The Todos memo thread (in the Log room) keeps the user's one list and gets the daily todo notes.
const TODOS_THREAD = ORGANS.todos ?? MAIN;
sharedList.root = root.id;
for (const id of TODO_ORGAN_THREADS) sharedList.threads.add(id); // internal organ threads and the Log room share the list (membrane/mesh excluded)
sharedList.ids = () => new Set(todos.map((t) => t.id));
// The user's word on todo `id` (draft: its input), to the Todos thread with the todo as it stands. mark: it shows on the todo
// at once (pending, todos.ts), so every open view sees the tap landed; the Todos thread's next todo write clears it
//. A card's words don't mark it: a live block can't take a gate off his list. note: what the
// server adds (an approval it wrote). false when there is no Todos thread (the word goes to the main chat).
const todoWord = async (id: string, said: string, draft: Draft, { mark = true, note, idempotency }: { mark?: boolean; note?: string; idempotency?: Omit<IdempotencyOpts, "ctx"> } = {}) => {
	signals.deliverGate(id, { choice: said, by: "max" }).catch(() => {});
	if (mark && todos.some((t) => t.id === id))
		await root
			.commit(async (tx) => {
				const doc = await tx.doc(Todos, root.id);
				if ((doc.items ?? []).some((t) => t.id === id)) doc.items = withPending(doc.items, id, said, Date.now(), todos.find((t) => t.id === id)?.request ? ["Not now"] : []);
			}, ctx)
			.catch((e) => console.log("log: pending write failed", e));
	const t = todos.find((x) => x.id === id);
	// A todo owned by a thread goes straight to that thread
	// thread); one owned by main, or by a thread that's gone, goes to the Todos thread as before.
	const owner = typeof t?.owner === "number" && t.owner !== TODOS_THREAD && t.owner !== root.id ? await harness.conversation(convId(t.owner), ctx).catch(() => undefined) : undefined;
	const conv = owner ?? (await harness.conversation(convId(TODOS_THREAD), ctx).catch(() => undefined));
	if (!conv) return false;
	const about = `${note ? `\n\n${note}` : ""}${t ? `\n\n(The todo as it stands: ${JSON.stringify(t)})\n${owner ? OWNER_ROLE : TODOS_ROLE}` : `\n${owner ? OWNER_ROLE : TODOS_ROLE}`}`;
	const content = typeof draft.content === "string" ? draft.content + about : [...draft.content, { type: "text" as const, text: about }];
	const next = { ...draft, content, whenBusy: "followUp" as const };
	if (idempotency && (await submitOnce(conv, next, { ...idempotency, ctx })).status === "conflict") return "conflict";
	if (!idempotency) await conv.submit(next, ctx);
	return true;
};
const todoBoundary = boundaryView({
	home,
	root: root.id,
	todos: () => todos,
	dismissedReviews: () => dismissedReviews,
	jobs: () => jobStore.all(),
	rooms: () => artifacts.rooms(),
	artifacts: () => artifacts.list(),
	goalsMarkdown: () => stringOf(readTopic(memDb, "goals/index")?.text ?? ""),
	systemRoomIds: () => (ORGANS.room ? [ORGANS.room] : []),
	systemOwnerIds: () => [...ORGAN_THREADS],
	observe: (now) => observe({ threads: true, workers: true }, { home, now }),
	sheaf: ({ days, room }) => sheaf({ dbPath, home, rooms: artifacts.rooms(), items: artifacts.list(), todos, days, root: root.id, ...(room !== undefined ? { room } : {}) }),
	commitAction: async (action, now): Promise<BoundaryCommitResult> => {
		let out: BoundaryCommitResult | undefined;
		await root.commit(async (tx) => {
			const doc = await tx.doc(Todos, root.id);
			out = applyBoundaryCommitOnDoc(doc, action, now, root.id);
		}, ctx);
		return out ?? { ok: false, error: "commit did not execute", doc: { items: todos }, changed: false };
	},
	dispatch: async (d, { req, item }) => {
		const from = await sender(req);
		if (d.kind === "gate_answer") {
			if (!d.todoId) return false;
			const draft = await recalled(userInput(`[todo ${d.todoId}] ${d.text}`, from, Date.now()), root.id);
			return (await todoWord(d.todoId, d.text, draft, { mark: false })) === true;
		}
		const target = (ownerId(d.target, root.id) ?? root.id) as typeof root.id;
		const conv = await harness.conversation(target, ctx).catch(() => undefined);
		if (!conv) return false;
		if (d.kind === "advance") {
			const tag = d.todoId ? `[todo ${d.todoId}]` : d.goalId ? `[goal ${d.goalId}]` : d.roomId ? `[room ${d.roomId}]` : "[goal]";
			const body = item ? `${tag} ${d.text}\n${todoLine(item)}` : `${tag} ${d.text}`;
			const draft = await recalled(userInput(body, from, Date.now()), target);
			await conv.submit({ ...draft, whenBusy: "followUp" }, ctx);
			return true;
		}
		if (d.kind === "room_dispatch") {
			const prefix = d.todoId ? `[todo ${d.todoId}] ` : "";
			const draft = await recalled(userInput(`${prefix}${d.text}`, from, Date.now()), target);
			await conv.submit({ ...draft, whenBusy: "followUp" }, ctx);
			return true;
		}
		const note = `The user started todo ${d.todoId ?? ""} ("${d.text}") from the #todos boundary.${item ? `\n${todoLine(item)}` : ""}`;
		await conv.submit({ ...thirdInput(note, "The user (Todos boundary)"), type: "input", whenBusy: "followUp" }, ctx);
		return true;
	},
});
invalidateBoundary = todoBoundary.invalidate;
onTopicWrite((topic) => {
	if (topic === "goals/index") invalidateBoundary?.();
});
// Only the reviewed Library instance can occupy the early operation dispatch lane.
const plugins = createPluginRegistry({ operationPlugins: [library] })
	.registerAll(pluginList)
	.start({ home, dir, port: PORT, harness, thirdInput, ctx, token: API_TOKEN, submitUser: (text, from) => root.submit(userInput(text, from), ctx), note: (text) => root.submit({ type: "input", content: text, entry: { kind: EVENT, data: { text, at: Date.now() } }, whenBusy: "followUp" }, ctx) });
for (const ext of plugins.extensions()) registry.install(ext);

// Listeners' one tick (listeners.ts): every 60 s, each due listener polls its source and notes its matches to its own
// thread.
startListeners({
	store: listenerStore,
	sources: listenerSources,
	shouldSkip: (l) => isThreadMuted(l.thread, workspaceTree(), home).muted,
	deliver: deliverLatentEvent,
});

// The cost gate (cost-items.ts costGates): once a minute, a todo whose cost (GET /api/cost/items)
// first reaches $100, or reaches its cap, gets one "Still worth it?" gate, written like a todo write (the list's
// revision bumped and the item marked changed, so a writer from an older copy is refused rather than dropping it) and
// pushed like any gate (push.todos). The Todos thread is told once, so it knows how to handle the answer.
// A gate costGates opened (usage/cost-items.ts): the todo, its cost and its cap.
type CostGateOpened = { id: string; text: string; usd: number; cap?: number };
// cost-items.ts's costGates is untyped: its explain parameter's inferred type is its default's, () => undefined, while it
// calls explain(todoId) for a gate's detail. Its contract, as log.ts calls it (the type its default can't give):
const openCostGates = costGates as (items: readonly TodoItem[], costs: unknown, now: number, explain: (id: string) => unknown) => { items: TodoItem[]; opened: CostGateOpened[] };
const costGate = async () => {
	const costs = (await costView.refresh()).todos ?? {};
	const explain = (id: string) => costView.items.explain(id, "todo");
	if (!costGates(todos, costs, Date.now()).opened.length) return;
	let opened: CostGateOpened[] = [];
	await root.commit(async (tx) => {
		const doc = await tx.doc(Todos, root.id);
		const r = openCostGates(doc.items ?? [], costs, Date.now(), explain);
		if (!r.opened.length) return;
		const rev = (doc.rev ?? 0) + 1;
		doc.items = r.items;
		doc.rev = rev;
		doc.revs = { ...(doc.revs ?? {}), ...Object.fromEntries(r.opened.map((o) => [o.id, rev])) };
		opened = r.opened;
	}, ctx);
	for (const o of opened) {
		const note =
			`cost gate opened on todo ${o.id} "${o.text}": $${o.usd.toFixed(2)}${o.cap ? `, past its cap of $${o.cap}` : ", past $100"}. ` +
			`The user answers [todo ${o.id}] Keep going / Cap at $N / Stop. Keep going: remove the gate. Cap at $N: remove it and send cap: N. ` +
			`Stop: stop its work and close it with an outcome saying so.\n${TODOS_ROLE}`;
		console.log(`log: ${note.split("\n")[0]}`);
		const conv = await harness.conversation(convId(TODOS_THREAD), ctx).catch(() => undefined);
		const at = Date.now();
		await (conv ?? root).submit({ type: "input", content: note, entry: { kind: EVENT, data: { text: note, at } }, whenBusy: "followUp" }, ctx);
	}
};
{
	const tick = () => costGate().catch((e) => console.log("log: cost gate failed", e));
	setTimeout(tick, 90_000).unref();
	setInterval(tick, 60_000).unref();
}

// ---- Server ----

let closedCache: { at: number; value?: ReturnType<typeof closedPerDay> } = { at: -Infinity }; // refreshed on first use

// REXCEL_DIST: another build to serve in place of web/dist.
export const dist = process.env.REXCEL_DIST ?? join(dir, "web", "dist");

// Rebuilt UI: notify open views once per real hash change (never mid-build or on pdfjs copies).
let build = buildId(dist), reloadTimer: NodeJS.Timeout | undefined;
watch(dist, { recursive: true }, () => {
	clearTimeout(reloadTimer);
	reloadTimer = setTimeout(() => {
		const next = buildId(dist);
		if (!next || !existsSync(join(dist, "assets", next))) return;
		files = new Map();
		if (next !== build) broadcast({ type: "reload", build: (build = next) });
	}, 1200);
});

// Cache only requested assets and encodings. Never compress the entire build at startup.
let files = new Map();

const serve = async (req: IncomingMessage, res: ServerResponse) => {
	const url = new URL(req.url ?? "", "http://localhost");
	// origin.ts frontDoor, before any route: what others wrote is served on the embed origin only (a 302 there); a
	// state-changing request comes from the web view itself (sameOrigin) or carries the local token, or is refused
	// (another site, a page on the embed origin, a sandboxed frame's "null", a script without the token).
	// A plugin route that checks its own caller (voice.ts: the user's tailnet login) comes before the page-origin check:
	// only the one plugin that declared that path in ownAuth runs here, never any other.
	if (await plugins.handleOwnAuth(req, res, url, { json, body, send })) return;
	if (frontDoor(req, res, url, API_TOKEN)) return;
	// Declared operations (server/operations.ts), before every legacy route: the one owning this exact path answers it
	// (405 for another method), so no legacy matcher or plugin catchall below ever sees an operation's path.
	if (await plugins.handleOperation(req, res, url, { json, body, send })) return;
	if (url.pathname === "/api/health") return serveHealth(res, { dir, home, build, startedAt, failure: harness.failure, plugins });
	// A failed Session (log is about to restart, or holds): a send is answered now, not left hanging until the process
	// ends. The client's one retry (lib/send.ts) takes a 503 as the gateway errors.
	if (harness.failure && req.method === "POST" && /^\/api\/(send|dispatch|retry|steer|stop)$/.test(url.pathname)) {
		res.writeHead(503, { "content-type": "application/json", "retry-after": "5" });
		return res.end('{"error":"log is restarting after a storage error"}');
	}
	if (url.pathname === "/api/events") {
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		// Not compressed: each event must reach the view the moment it's written.
		res.write(`data: ${JSON.stringify({ type: "reset", ...recent(messages), ...live, todos, queue, build })}\n\n`);
		clients.add(res);
		const leaveArtifacts = artifacts.attach(res, url); // artifact events ride this stream too (files/files.ts)
		req.on("close", () => (clients.delete(res), leaveArtifacts()));
		return;
	}
	if (meshStream.handle(req, res, url, { json })) return;
	// The raw durable view of the main chat: every entry as stored (raw.ts). Read-only.
	if (url.pathname === "/api/raw") {
		const out = await rawView(root, ctx, url.searchParams).catch(() => undefined);
		return out ? json(req, res, out) : res.writeHead(404).end();
	}
	// What fills the main chat's context, live (context.ts). Read-only.
	if (url.pathname === "/api/context") {
		const out = await contextView(root, ctx, { compactAt: COMPACT_AT, limit: CONTEXT_LIMIT, leanSections: liveSections }).catch((e) => (console.log(`log: context: ${e?.message ?? e}`), undefined));
		return out ? json(req, res, out) : res.writeHead(404).end();
	}
	if (url.pathname === "/api/messages") {
		// For Show earlier: the threads.initialTurns turns before message `before`, or all of them with turns=all.
		const before = Number(url.searchParams.get("before"));
		const end = messages.findIndex((m) => m.id >= before);
		const older = messages.slice(0, end < 0 ? messages.length : end);
		return json(req, res, recent(older, url.searchParams.get("turns") === "all" ? Infinity : initialTurns()));
	}
	if (url.pathname === "/api/send" && req.method === "POST") {
		// With dryRun it answers the input it would submit (images as their size), and submits nothing.
		// via "card": from a live block, after the user's click in it (App.tsx LiveBlock); marked for the model and kept on the
		// entry (userInput). whenBusy defaults to "steer" (8c0bdaa); pass "followUp" to wait until the current answer ends.
		const { text: raw, replyTo, images: srcs, dryRun, nonce, via: how, whenBusy: rawBusy } = JSON.parse(await body(req));
		const via = how === "card" ? "card" : undefined;
		const whenBusy = normalizeWhenBusy(rawBusy);
		const input = typeof raw === "string" ? raw.trim() : "";
		const images = await imagesFor(srcs, media);
		const docs = await filesFor(srcs, media);
		if (!input && !images.length && !docs.length) return res.writeHead(204).end();
		const idemp = { scope: "send", sender: senderScope(req), nonce, payload: { text: input, replyTo: replyTo ?? null, images: srcs ?? [], via: via ?? null, ...(whenBusy !== "steer" && { whenBusy }) } };
		const draft = await recalled(userInput(input, await sender(req), Date.now(), replyTarget(replyTo), images, docs, via, whenBusy), root.id);
		if (dryRun) {
			const content = typeof draft.content === "string" ? draft.content : draft.content.map((c) => (c.type === "image" ? { type: "image", mimeType: c.mimeType, bytes: c.data.length } : c));
			return json(req, res, { content, entry: draft.entry });
		}
		const tagged = /^\[todo ([^\]\s]+)\]/.exec(input), t0 = Date.now();
		if (tagged) {
			const said = input.slice(tagged[0].length).trim();
			const routed = await todoWord(tagged[1], said, draft, { mark: !!said && !via, idempotency: idemp });
			if (routed === "conflict") return void res.writeHead(409, { "content-type": "text/plain" }).end("nonce reused with different payload");
			if (routed) return void (Date.now() - t0 > 400 && console.log(`log: slow todo tap ${tagged[1]}: ${Date.now() - t0} ms`), res.writeHead(204).end());
		}
		res.writeHead((await submitOnce(root, draft, { ...idemp, ctx })).status === "conflict" ? 409 : 204).end();
		return;
	}
	// A harness's MCP shim (mcp-shim.ts) during its turn, routed by the registry: the local token only, never a page.
	// /api/agy/mcp is the name Neon's plugin used first, kept as an alias.
	if ((url.pathname === "/api/mcp" || url.pathname === "/api/agy/mcp") && req.method === "POST") {
		if (req.headers["x-log-token"] !== API_TOKEN) return void res.writeHead(403, { "content-type": "application/json" }).end('{"error":"the local token only"}');
		return json(req, res, await harnesses.mcp(JSON.parse((await body(req)) || "{}")));
	}
	if (await configApi(req, res, url)) return; // every setting (server/config.ts), the contact card's
	if (url.pathname === "/api/steer" && req.method === "POST") {
		const { id, nonce } = JSON.parse((await body(req)) || "{}");
		if (id === undefined || id === null || id === "") return void res.writeHead(400, { "content-type": "application/json" }).end('{"error":"missing id"}');
		const outcome = await steerMain(req, id, nonce);
		if (outcome === "not_found") return void res.writeHead(404).end();
		if (outcome === "conflict") return void res.writeHead(409).end();
		res.writeHead(204).end();
		return;
	}
	if (url.pathname === "/api/queue/cancel" && req.method === "POST") {
		const { id } = JSON.parse((await body(req)) || "{}");
		if (id === undefined || id === null || id === "") return void res.writeHead(400, { "content-type": "application/json" }).end('{"error":"missing id"}');
		const out = await cancelQueued({ itemId: id, harness, conversationId: root.id, ctx });
		if (out.status !== "cancelled") return void res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: out.status }));
		return json(req, res, { ok: true, ...out.item });
	}
	if (url.pathname === "/api/queue/mode" && req.method === "POST") {
		const { id, mode, nonce } = JSON.parse((await body(req)) || "{}");
		if (id === undefined || id === null || id === "" || (mode !== "steer" && mode !== "followUp")) {
			return void res.writeHead(400, { "content-type": "application/json" }).end('{"error":"invalid id or mode"}');
		}
		const idemp = { scope: "queue-mode", sender: senderScope(req), nonce, payload: { item: id, mode }, ctx };
		const seen = await checkSubmitted(root, idemp);
		if (seen === "conflict") return void res.writeHead(409, { "content-type": "application/json" }).end('{"ok":false,"error":"conflict"}');
		if (seen === "duplicate") return json(req, res, { ok: true, id, mode, duplicate: true });
		const out = await switchQueuedMode({
			itemId: id,
			mode,
			harness,
			conversationId: root.id,
			ctx,
			resubmit: async (queued, nextMode) => {
				const input = queued.entry ? { type: "input", content: queued.content, entry: heldEntry(queued.entry, nextMode) } : userInput(text(queued));
				const sub = await submitOnce(root, { ...input, whenBusy: nextMode }, idemp);
				return sub.status === "conflict" ? "conflict" : "ok";
			},
		});
		if (out.status === "not_found" || out.status === "already_placed") {
			return void res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: out.status }));
		}
		if (out.status === "conflict") return void res.writeHead(409, { "content-type": "application/json" }).end('{"ok":false,"error":"conflict"}');
		return json(req, res, { ok: true, id: out.id, mode: out.mode, ...(out.status === "unchanged" && { unchanged: true }) });
	}
	if (url.pathname === "/api/mail/deliver" && req.method === "POST") {
		const delivered = await mail.deliverNow(root.id);
		return json(req, res, { ok: true, delivered, pendingMail: pendingMail(root.id, home) });
	}
	if (url.pathname === "/api/compact" && req.method === "POST") {
		// Answers once the compaction has started; it is placed when log is next idle. If one is already going, its
		// taskId with already: true. The text is fixed (compaction.ts), so a body's instructions are not used.
		await body(req);
		const c = compact();
		const taskId = await c.taskId;
		return json(req, res, { taskId, ...(c.already && { already: true }) });
	}
	// One answer's trace, for the timeline under its steps: ?entry=<id>[,<id>...] (the turn's first and last message).
	if (url.pathname === "/api/trace") {
		const ids = (url.searchParams.get("entry") ?? "").split(",").map(Number).filter(Number.isInteger);
		const at = (messages.find((m) => m.id === ids[0]) ?? artifacts.message(ids[0]))?.at;
		return json(req, res, (ids.length && (await tel.traceFor(ids, at))) || null);
	}
	// Retry after a failed reply: continue the conversation without a new message (409 while it's busy).
	if (url.pathname === "/api/retry" && req.method === "POST") {
		const ok = await root.submit({ type: "continue" }, ctx).then(() => true, () => false);
		res.writeHead(ok ? 204 : 409).end();
		return;
	}
	if (url.pathname === "/api/stop" && req.method === "POST") {
		await stop();
		res.writeHead(204).end();
		return;
	}
	// The contact card's Restart: answer, then exit; launchd's KeepAlive (or `rexcel serve`'s loop) starts log again.
	// While a run is going it answers 409 unless forced: the conversation and the queue survive in log.sqlite, but the
	// running tool call is cut off. A second request while one is pending just answers 202 again.
	// log.app's menu has a restart of its own (launchctl kickstart) for when this server can't answer at all.
	if (url.pathname === "/api/restart" && req.method === "POST") {
		const { force } = JSON.parse((await body(req)) || "{}");
		if (live.busy && !force && !restarting) return res.writeHead(409, { "content-type": "application/json" }).end('{"busy":true}');
		res.writeHead(202).end();
		if (!restarting) {
			restarting = true;
			console.log(`log: restart asked from the view${live.busy ? " (interrupting a run)" : ""}`);
			endRun(home, "restart");
			setTimeout(() => tel.telemetry.flush().catch(() => {}).finally(() => process.exit(0)), 300);
		}
		return;
	}
	if (await secretsView(req, res, url, { json })) return;
	if (url.pathname.startsWith("/api/tool-image/")) {
		const m = /^\/api\/tool-image\/(\d+)\/(\d+)$/.exec(url.pathname);
		if (!m) return void res.writeHead(404, { "cache-control": "no-store" }).end();
		const img = readToolImage(dbPath, Number(m[1]), Number(m[2]));
		if (!img) return void res.writeHead(404, { "cache-control": "no-store" }).end();
		res.writeHead(200, {
			"content-type": img.mimeType,
			"x-content-type-options": "nosniff",
			"cache-control": "public, max-age=31536000, immutable",
		}).end(img.data);
		return;
	}
	if (url.pathname.startsWith("/api/tool/")) {
		const call = await toolCall(decodeURIComponent(url.pathname.slice("/api/tool/".length)));
		if (!call) return res.writeHead(404).end();
		return json(req, res, call);
	}
	// What waits on the user, for the menu bar: open todos with a gate (their decision), newest last. Cel states aren't here;
	// those are log's to handle (events.ts wakes log), and only become the user's as a gate.
	// Parked gates aren't counted. count is what the cap is about; closedPerDay, the user's rate over
	// the last 7 days, from the todo tool's history (cached 10 min), so the cap can be judged against it (L = λW).
	// overdue: open items whose due day has passed.
	if (url.pathname === "/api/needs") {
		const gates = openGates(todos).map(({ id, text, gate, choices }) => ({ id, text, gate, ...(choices && { choices }) }));
		if (!(closedCache.at > Date.now() - 600_000)) closedCache = { at: Date.now(), value: closedPerDay(dbPath) };
		return json(req, res, { needs: gates.length, gates, count: gateCount(todos), overdue: overdueOf(todos).length, cap: gateConfig(home).cap, closedPerDay: closedCache.value ?? null });
	}
	// The user's star on a todo: instant, no LLM turn. On notes the owner thread once; off is silent.
	const star = url.pathname.match(/^\/api\/todos\/([^/]+)\/priority$/);
	if (star && req.method === "POST") {
		const id = decodeURIComponent(star[1]);
		let want: boolean | undefined;
		try {
			const b = JSON.parse((await body(req)) || "{}");
			if (typeof b.priority === "boolean") want = b.priority;
		} catch {
			return res.writeHead(400).end();
		}
		const cur = todos.find((t) => t.id === id);
		if (!cur) return res.writeHead(404).end();
		if (cur.status === "done") return res.writeHead(409).end();
		let out: { changed: false } | { changed: true; prevPriority: boolean; wasSomeday: boolean; item: TodoItem } | undefined;
		await root.commit(async (tx) => {
			const doc = await tx.doc(Todos, root.id);
			const r = withPriority(doc.items ?? [], id, want ?? !(doc.items ?? []).find((t) => t.id === id)?.priority);
			if (!r.changed) return void (out = { changed: false });
			const rev = (doc.rev ?? 0) + 1;
			doc.items = r.items;
			doc.rev = rev;
			doc.revs = { ...(doc.revs ?? {}), [id]: rev };
			// Copy plain values before tx settles (chord proxies throw outside commit).
			out = { changed: true, prevPriority: !!r.prev?.priority, wasSomeday: !!r.wasSomeday, item: JSON.parse(JSON.stringify(r.item)) };
		}, ctx);
		if (!out?.changed) return res.writeHead(409).end();
		const { item, prevPriority, wasSomeday } = out;
		let notified = false;
		if (item.priority && !prevPriority) {
			const target = ownerId(item.owner, root.id);
			const note = `The user starred todo ${item.id} ("${item.text}") as priority.${wasSomeday ? " (Unparked from Someday.)" : ""}\n${todoLine(item)}`;
			try {
				const conv = target === undefined ? undefined : await harness.conversation(convId(target), ctx);
				if (!conv) throw new Error(`no thread ${target}`);
				await conv.submit({ ...thirdInput(note, "The user (Todos star)"), whenBusy: "followUp" }, ctx);
				notified = true;
			} catch (e) {
				console.log("log: priority note failed", fieldOf(e, "message"));
			}
		}
		return json(req, res, { id, priority: !!item.priority, someday: !!item.someday, notified });
	}
	if (url.pathname === "/api/todos/boundary" || url.pathname.startsWith("/api/todos/boundary/")) if (await todoBoundary.handle(req, res, url, { json, body })) return;
	if (url.pathname === "/api/todos" || url.pathname.startsWith("/api/todos/")) if (await todoDetail.handle(req, res, url, { json })) return;
	if (jobsView(req, res, url)) return;
	if (whyView(req, res, url)) return;
	if (url.pathname.startsWith("/api/sheet") || url.pathname.startsWith("/api/cel/") || url.pathname === "/api/runs" || url.pathname.startsWith("/api/runs/") || url.pathname === "/api/blackboard") if (await sheetView.handle(req, res, url, { json })) return;
	if (url.pathname === "/api/dispatch" && req.method === "POST") {
		const result = await dispatchFeedback(JSON.parse((await body(req)) || "{}"), {
			root, room: ORGANS.room ?? MAIN, ctx, sender: senderScope(req),
			home, indexMode: conf("threads.feedbackIndex", home) === "passive" ? "passive" : "copy",
			organs: ORGAN_THREADS, organMode: conf("threads.organFeedback", home) === "direct" ? "direct" : "main",
			title: (id) => artifacts.title(id),
			find: (id) => harness.conversation(id as typeof root.id, ctx).catch(() => undefined),
		});
		if (result.status !== 200) return void res.writeHead(result.status, { "content-type": "text/plain" }).end(result.error);
		return json(req, res, result.value);
	}
	const allTodos = async () => (await harness.snapshot(Todos, root.id, ctx))?.items ?? [];
	const decisions = () => stringOf(readTopic(memDb, "decisions")?.text ?? "");
	if (await handleExplorer(req, res, url, { dbPath, home, rooms: artifacts.rooms, items: artifacts.list, decisions, openTodos, allTodos, root: root.id, json })) return;
	if (await artifacts.handle(req, res, url, { json, body, send })) return;
	if (await handleUpload(req, res, url, { media, json })) return;
	if (await plugins.handle(req, res, url, { json, body, send })) return; // standard plugins (usage, library, custodian…) and personal organs (plugins/personal.ts)
	if (await signals.handle(req, res, url, { json, body }) || await failover.handle(req, res, url, { json, body })) return;
	if (await push.handle(req, res, url, { json, body })) return;
	if (await handleFiles(req, res, url, { media, send, pageOnEmbed: (q, r) => rendersAsPage(q) && (toEmbed(q, r), true) })) return; // kernel file transport: /media/*, /api/file, /api/dir
	if (await handleMemory(req, res, url, { json, dbPath, body })) return;
	if (await handleView(req, res, url, { json, body, home })) return; // every view's remembered state, to log_state "view" (view.ts)
	const file = normalize(join(dist, url.pathname === "/" || plugins.isSpaPath(url.pathname) ? "index.html" : url.pathname));
	if (!file.startsWith(dist)) return res.writeHead(403).end();
	try {
		let entry = files.get(file);
		if (!entry) files.set(file, (entry = { data: await readBuilt(file) }));
		// /assets are content-hashed; index.html uses no-store so iOS Safari never serves a stale build.
		const cache = url.pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : extname(file) === ".html" ? "no-store, no-cache, must-revalidate" : "public, max-age=86400";
		send(req, res, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": cache }, entry.data, entry);
	} catch {
		res.writeHead(404).end();
	}
};
// A request that throws answers with its error instead of taking log down: the handlers await storage reads, and a
// quarantined document's read rejects (heal.ts quarantineDocs; uncaught, every read of one would exit log). A
// quarantined doc answers 503 with why; anything else 500. hear() counts each request by caller (server/services.ts).
server.on("request", (req, res) =>
	(hear(req, home), serve(req, res)).catch((e) => {
		const q = quarantinedId(e);
		console.log(`log: ${req.method} ${req.url} failed: ${q !== undefined ? `document ${q} is quarantined` : (e?.stack ?? e)}`);
		const failed = q === undefined && (e?.name === "SessionFailed" || !!harnessRef?.failure);
		if (res.headersSent) res.destroy();
		else {
			const out = { error: String(e?.message ?? e).slice(0, 500), ...(q !== undefined && { quarantined: q }) };
			res.writeHead(q !== undefined || failed ? 503 : 500, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(out));
		}
		if (failed) heal("session failed", e); // as the uncaught path did: a failed Session restarts log
	}),
);
console.log(`log: http://localhost:${PORT}`);
startEmbed({ media, artifacts });

// One row in the main chat (written, not sent: it doesn't wake log) and one push.
function tellUser(line: string, tag = "restarted") {
	if (!harness.failure)
		Promise.resolve(root.submit({ type: "write", entry: { kind: EVENT, data: { text: `[event · ${tag}] ${line}`, at: Date.now() } } }, ctx)).catch((e) => console.log("log: note failed", e?.message ?? e));
	push.notify(line, "log-heal");
}
// Quarantined documents (heal.ts quarantineDocs): each told once.
setInterval(() => {
	if (healing || harness.failure) return;
	for (const d of quarantineNews(home))
		tellUser(
			d.served
				? `Log set aside ${d.skipped.length} change${d.skipped.length === 1 ? "" : "s"} to document ${d.id} (${d.kind}) that wouldn't load (${d.error}) and kept going; the rest of it is intact.`
				: `Document ${d.id} (${d.kind}) won't load (${d.error}); log skips it and kept going. What uses it fails until it is repaired (bun server/heal.ts check).`,
			"quarantined",
		);
}, 5000).unref();
// Routine mail to a busy thread waits at most threads.promoteAfterSec, then goes in at the next tool call (steer.ts).
{
	const seen = new Map();
	let sweeping = false;
	setInterval(() => {
		const afterMs = conf("threads.promoteAfterSec", home) * 1000;
		if (sweeping || healing || harness.failure || !(afterMs > 0)) return;
		sweeping = true;
		Promise.resolve()
			.then(() => promoteAged({ harness, ctx, conversations: queuedConversations(dbPath), afterMs, seen }))
			.then((done) => { for (const p of done) console.log(`log: promoted queued ${p.id} in ${p.conversationId} to steer after ${Math.round(p.waitedMs / 1000)}s`); })
			.catch((e) => console.log("log: promote sweep failed", e?.message ?? e))
			.finally(() => { sweeping = false; if (seen.size > 1000) seen.clear(); });
	}, 15_000).unref();
}
// A message that waits too long (and two
// copies of the 14:11 choice to 17:15, while the Session was dead): after threads.heldNoticeMin in the inbox, the user is told once, with why.
const heldTold = new Set();
setInterval(() => {
	const now = Date.now();
	const heldMs = conf("threads.heldNoticeMin", home) * 60_000;
	// Only while the chat is silent too: a long run that is working keeps its queue, as it should.
	if ((healing && !held) || now - lastActivity < heldMs) return; // a hold keeps watching: the user hears by push
	for (const item of inbox(viewValue)) {
		const data = inputData(item.entry?.data);
		const at = data?.at;
		if (item.entry?.kind !== USER || !at || now - at < heldMs || heldTold.has(item.id)) continue;
		heldTold.add(item.id);
		const t = data?.text ?? "";
		const why = harness.failure
			? "log's storage failed and it is restarting; it goes out when log is back"
			: live.busy
				? "log is still on an earlier answer; Stop it to send this now"
				: "log hasn't picked it up; send it again";
		const line = `Not delivered yet: "${t.length > 80 ? t.slice(0, 80) + "…" : t}" (sent ${new Date(at).toTimeString().slice(0, 5)}, waiting ${Math.round((now - at) / 60_000)} min): ${why}.`;
		console.log(`log: held: ${item.id}: ${line}`);
		tellUser(line, "held");
	}
}, 30_000).unref();

// After an unplanned exit (a heal, a crash, a crash loop), once this run has held for a while: one row in the main
// chat (written, not sent: it doesn't wake log) and one push, not silence. In a crash loop no run holds, so it's one
// notice when it ends, not one per restart.
{
	const readyAt = Date.now();
	setTimeout(() => {
		if (healing || harness.failure) return;
		const line = notice(home, readyAt);
		if (!line) return;
		console.log(`log: ${line}`);
		const text = `[event · restarted] ${line}`;
		Promise.resolve(root.submit({ type: "write", entry: { kind: EVENT, data: { text, at: Date.now() } } }, ctx)).catch((e) => console.log("log: restart note failed", e?.message ?? e));
		push.notify(line, "log-heal");
	}, settleMs).unref();
}

// launchd stops log with SIGTERM (kickstart -k, unload, logout), and Ctrl-C under `rexcel serve` is SIGINT. Telemetry
// is flushed first, as /api/restart does, so the spans of calls that just ended are kept: a compaction call is in the
// cost history only through its span. Two seconds at most, then exit either way.
let exiting = false;
for (const signal of ["SIGTERM", "SIGINT"])
	process.on(signal, () => {
		if (exiting) return;
		exiting = true;
		console.log(`log: ${signal}, flushing telemetry before exit`);
		jobsSweep.stop();
		endRun(home, signal);
		Promise.race([Promise.all([plugins.stop().catch(() => {}), tel.telemetry.flush().catch(() => {})]), new Promise((r) => setTimeout(r, 2000))]).finally(() => process.exit(0));
	});
