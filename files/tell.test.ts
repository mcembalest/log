import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as BG } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Artifact, ArtifactIndex, type ArtifactDoc, type ArtifactIndexDoc } from "./docs.ts";
import { resolveTarget, resolveTargetInfo, Room, type ArtifactIndexView } from "./folders.ts";
import { artifactExtension, artifactTool, executeTell, submissionStatus, tellStep, tellTool } from "./tool.ts";
import { userInput } from "../server/inputs.ts";
import { harnessText } from "../harness/prompt.ts";
import { flushMailbox, mailbox } from "../harness/mail.ts";
import { Todos } from "../todos/todos.ts";

const IX: ArtifactIndexView = {
	root: 1,
	rooms: [
		{ id: 1, title: "Main chat", home: null },
		{ id: 17437, title: "Log", home: 1 },
		{ id: 25243, title: "UI", home: 17437 },
		{ id: 16712, title: "Library", home: 1 },
		{ id: 267519, title: "Code Mode", home: 1 },
		{ id: 328368, title: "Mesh", home: 1 },
	],
	items: [
		{ id: 40001, title: "Library notes", home: 16712 },
		{ id: 40002, title: "Picasso Draft A", home: 267519 },
		{ id: 40003, title: "Picasso Draft B", home: 267519 },
	],
};

test("resolveTarget handles numeric ids, exact names, slugs, unique prefixes, and room preference", () => {
	assert.equal(resolveTarget(IX, 267519), 267519);
	assert.equal(resolveTarget(IX, "267519"), 267519);
	assert.equal(resolveTarget(IX, "main"), 1);
	assert.equal(resolveTarget(IX, "Main Chat"), 1);
	assert.equal(resolveTarget(IX, "UI"), 25243);
	assert.equal(resolveTarget(IX, "ui"), 25243);
	assert.equal(resolveTarget(IX, "codemode"), 267519);
	assert.equal(resolveTarget(IX, "Code Mode"), 267519);
	assert.equal(resolveTarget(IX, "mesh"), 328368);
	// Room wins cleanly over artifact when exact title matches a room or unique room matches prefix
	assert.equal(resolveTarget(IX, "library"), 16712);
	assert.equal(resolveTarget(IX, "lib"), 16712);
});

test("resolveTarget rejects ambiguous or unknown targets clearly", () => {
	assert.throws(() => resolveTarget(IX, "Picasso Draft"), /ambiguous thread "Picasso Draft".*40002.*40003/);
	assert.throws(() => resolveTarget(IX, "nonexistent-thread"), /no thread matching "nonexistent-thread"/);
	assert.throws(() => resolveTarget(IX, "   "), /tell needs a thread id or name/);
});

test("tellTool is registered directly in artifactExtension and formats tellStep cleanly", () => {
	const names = (artifactExtension.tools ?? []).map((t: any) => t.name);
	assert.ok(names.includes("tell"), "tell tool should be registered on artifactExtension");
	assert.ok(names.includes("artifact"), "artifact tool should remain registered");
	assert.equal((tellTool as any).name, "tell");

	const step = tellStep({ id: "c1", name: "tell", arguments: { to: "codemode", text: "weave Iteration Depth" } });
	assert.equal(step.name, "tell");
	assert.equal(step.summary, "tell codemode (fyi)");
	assert.deepEqual(step.artifact, { action: "tell", id: "codemode", text: "weave Iteration Depth", call: "c1" });
});

test("harnessText removes the obsolete Nov 15 codemode replay timestamp-comment workaround", () => {
	const txt = harnessText({
		agent: { model: { provider: "google", id: "gemini-4-neon" } },
		harnesses: { describe: () => "Model: Gemini 4 Neon." },
		dbPath: "/tmp/log.sqlite",
		PORT: 4747,
		LAUNCHD: false,
		SERVER_LABEL: "test",
	});
	assert.doesNotMatch(txt, /replays the journaled tool results/i);
	assert.doesNotMatch(txt, /start every script with a unique comment/i);
	assert.match(txt, /call the tool directly/i);
});

const makeHarnessApi = (opts: {
	from?: number;
	callId?: string;
	getIndex: () => ArtifactIndexView;
	busyIds?: Set<number>;
	memo?: Map<string, unknown>;
	failOnceOnSubmit?: { pending: boolean };
}) => {
	const submits: { id: number; draft: any }[] = [];
	const details: any[] = [];
	const memoStore = opts.memo ?? new Map<string, unknown>();
	const busyIds = opts.busyIds ?? new Set<number>();
	const api = {
		conversationId: opts.from ?? 1,
		callId: opts.callId ?? "call-1",
		snapshot: async (doc: unknown) => {
			if (doc === ArtifactIndex) return opts.getIndex();
			if (doc === Todos) return { items: [] };
			return undefined;
		},
		conversation: async (id: number) => ({
			id,
			submit: async (draft: any) => {
				if (opts.failOnceOnSubmit?.pending) {
					opts.failOnceOnSubmit.pending = false;
					throw new Error("transient storage error");
				}
				const busy = busyIds.has(id);
				if (!busy && draft.whenIdle === "reject") {
					const err = new Error(`Conversation ${id} is idle`);
					err.name = "ConversationIdle";
					throw err;
				}
				submits.push({ id, draft });
				// Pi-shaped Submission: the record comes from status(context), an async method, not a field.
				const record = { status: busy ? "queued" : "placed" };
				return { id: `sub-${submits.length}`, status: async () => record, wait: async () => record, abort: async () => "settled" };
			},
		}),
		memo: async (...args: unknown[]) => {
			const name = String(args[0]);
			if (memoStore.has(name)) return memoStore.get(name);
			if (args.length >= 3 && args[1] !== undefined) {
				memoStore.set(name, args[1]);
				return args[1];
			}
			return undefined;
		},
		details: async (d: unknown) => {
			details.push(d);
		},
	};
	return { api, submits, details, memoStore };
};

test("synthetic acceptance: busy thread queues routine FYI (no mid-turn steer) while explicit urgent correction steers only intended target", async () => {
	const busyIds = new Set([25243, 267519]); // both UI and Code Mode are busy
	const { api: fyiApi, submits: fyiSubmits, details: fyiDetails } = makeHarnessApi({
		from: 1,
		callId: "call-fyi",
		getIndex: () => IX,
		busyIds,
	});

	// 1. Default routine FYI to busy UI thread -> queues followUp, zero mid-turn steer, sibling Code Mode untouched.
	const fyiRes = await executeTell({ to: "ui", text: "note: keep sidebar density compact" }, fyiApi, {});
	assert.equal(fyiSubmits.length, 1);
	assert.equal(fyiSubmits[0].id, 25243);
	assert.equal(fyiSubmits[0].draft.whenBusy, "followUp");
	assert.equal(fyiSubmits[0].draft.whenIdle, "reject");
	assert.equal(fyiSubmits[0].draft.entry.data.how, "followUp");
	assert.equal(fyiSubmits[0].draft.entry.data.steer, undefined);
	const fyiOut = fyiRes.output[0].text;
	assert.match(fyiOut, /25243 \("UI"\)/);
	assert.match(fyiOut, /delivery: queued followUp, no mid-turn interrupt/);
	assert.match(fyiOut, /handling: pending/);
	assert.deepEqual(fyiDetails[0], { tell: { id: 25243, title: "UI", delivery: "queued_followUp", handling: "pending" } });

	// 2. Explicit urgent correction (steer: true) -> steers ONLY intended busy UI thread, Code Mode untouched.
	const { api: steerApi, submits: steerSubmits, details: steerDetails } = makeHarnessApi({
		from: 1,
		callId: "call-steer",
		getIndex: () => IX,
		busyIds,
	});
	const steerRes = await executeTell({ to: "ui", text: "stop: wrong branch, switch to main", kind: "ask", steer: true }, steerApi, {});
	assert.equal(steerSubmits.length, 1);
	assert.equal(steerSubmits[0].id, 25243);
	assert.equal(steerSubmits[0].draft.whenBusy, "steer");
	assert.equal(steerSubmits[0].draft.whenIdle, "reject");
	assert.equal(steerSubmits[0].draft.entry.data.how, "steer");
	assert.equal(steerSubmits[0].draft.entry.data.steer, true);
	const steerOut = steerRes.output[0].text;
	assert.match(steerOut, /25243 \("UI"\)/);
	assert.match(steerOut, /delivery: queued steer/);
	assert.match(steerOut, /handling: pending/);
	assert.deepEqual(steerDetails[0], { tell: { id: 25243, title: "UI", delivery: "queued_steer", handling: "pending", steer: true } });

	// Sibling busy thread 267519 received neither submission.
	assert.equal([...fyiSubmits, ...steerSubmits].filter((s) => s.id === 267519).length, 0);

	// tellStep formats steer flag cleanly.
	assert.equal(tellStep({ id: "c2", name: "tell", arguments: { to: "ui", text: "stop", kind: "ask", steer: true } }).summary, "tell ui (ask) steer");
});

test("idle target falls back to idempotent mailbox on routine FYI and wakes without mid-turn steer on now: true", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-tell-mail-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));

	const memo = new Map<string, unknown>();
	const { api: mailApi, submits: mailSubmits } = makeHarnessApi({
		from: 1,
		callId: "call-mail-1",
		getIndex: () => IX,
		busyIds: new Set(),
		memo,
	});
	const res1 = await executeTell({ to: "mesh", text: "summary for next wake", kind: "fyi" }, mailApi, {}, { home });
	assert.equal(mailSubmits.length, 0);
	assert.match(res1.output[0].text, /328368 \("Mesh"\)/);
	assert.match(res1.output[0].text, /delivery: mailbox; handling: pending next wake/);
	assert.equal(mailbox(328368, home).length, 1);
	assert.equal(mailbox(328368, home)[0].data.how, "mail");

	// Retrying the same callId does not duplicate the mailbox letter.
	await executeTell({ to: "mesh", text: "summary for next wake", kind: "fyi" }, mailApi, {}, { home });
	assert.equal(mailbox(328368, home).length, 1);

	// now: true wakes an idle target cleanly without setting steer.
	const { api: nowApi, submits: nowSubmits } = makeHarnessApi({
		from: 1,
		callId: "call-now-1",
		getIndex: () => IX,
		busyIds: new Set(),
	});
	const nowRes = await executeTell({ to: "mesh", text: "urgent check", kind: "ask", now: true }, nowApi, {}, { home });
	assert.equal(nowSubmits.length, 1);
	assert.equal(nowSubmits[0].draft.whenBusy, "followUp");
	assert.equal(nowSubmits[0].draft.whenIdle, undefined);
	assert.match(nowRes.output[0].text, /328368 \("Mesh"\)/);
	assert.match(nowRes.output[0].text, /delivery: placed\/wake; handling: pending/);
});

test("pins resolved target and requestId across retries even if titles rename or collide before retry", async () => {
	// Room-priority lookup resolves "library" -> room 16712 ("Library") unambiguously over artifact 40001 ("Library notes").
	assert.deepEqual(resolveTargetInfo(IX, "library"), { id: 16712, title: "Library", room: true, address: "library" });

	let currentIndex: ArtifactIndexView = {
		root: IX.root,
		rooms: IX.rooms!.map((r) => ({ ...r })),
		items: IX.items.map((i) => ({ ...i })),
	};
	const memo = new Map<string, unknown>();
	const failOnce = { pending: true };
	const { api, submits } = makeHarnessApi({
		from: 1,
		callId: "call-retry-lib",
		getIndex: () => currentIndex,
		busyIds: new Set([16712, 99999]),
		memo,
		failOnceOnSubmit: failOnce,
	});

	// Attempt 1 resolves "library" -> 16712, pins it in memo, then fails transiently during submit.
	await assert.rejects(() => executeTell({ to: "library", text: "keep pinned on retry", kind: "fyi" }, api, {}), /transient storage error/);
	assert.equal(submits.length, 0);

	// Before retry, room 16712 is renamed and a competing room "Library" (99999) is created.
	currentIndex = {
		root: IX.root,
		rooms: [
			...IX.rooms!.map((r) => (r.id === 16712 ? { ...r, title: "Docs Archive" } : { ...r })),
			{ id: 99999, title: "Library", home: 1 },
		],
		items: IX.items.map((i) => ({ ...i })),
	};

	// Retry stays pinned to 16712 (never retargets to 99999) and uses the pinned requestId.
	const retryRes = await executeTell({ to: "library", text: "keep pinned on retry", kind: "fyi" }, api, {});
	assert.equal(submits.length, 1);
	assert.equal(submits[0].id, 16712);
	assert.equal(submits[0].draft.requestId, "tell:1:call-retry-lib");
	assert.equal(submits[0].draft.whenBusy, "followUp");
	assert.match(retryRes.output[0].text, /16712 \("Docs Archive"\)/);
});

test("tell resolves hierarchical addresses and organ aliases, and pins the numeric id", async () => {
	const { api, submits, memoStore } = makeHarnessApi({ from: 1, callId: "call-addr", getIndex: () => IX, busyIds: new Set([25243, 40002, 17437]) });
	const res = await executeTell({ to: "log/ui", text: "compact sidebar" }, api, {}, { aliases: {} });
	assert.equal(submits[0].id, 25243);
	assert.match(res.output[0].text, /25243 \("UI"\)/);
	assert.deepEqual(memoStore.get("tell.target"), { id: 25243, title: "UI", requestId: "tell:1:call-addr" });

	const two = makeHarnessApi({ from: 1, callId: "call-addr-2", getIndex: () => IX, busyIds: new Set([40002]) });
	await executeTell({ to: "/code-mode/picasso-draft-a", text: "tighten" }, two.api, {}, { aliases: {} });
	assert.equal(two.submits[0].id, 40002);

	// core: the log organ's alias, as tellTool's description advertises.
	const three = makeHarnessApi({ from: 25243, callId: "call-core", getIndex: () => IX, busyIds: new Set([17437]) });
	await executeTell({ to: "core", text: "fyi" }, three.api, {}, { aliases: { core: 17437, log: 17437 } });
	assert.equal(three.submits[0].id, 17437);
	assert.equal(three.submits[0].draft.entry.data.to, 17437);
	await assert.rejects(() => executeTell({ to: "core", text: "fyi" }, makeHarnessApi({ getIndex: () => IX }).api, {}, { aliases: {} }), /no thread matching "core"/);

	// A retry after the room is renamed and moved still goes to the pinned id, not whatever now sits at the address.
	let ix: ArtifactIndexView = IX;
	const memo = new Map<string, unknown>();
	const failOnce = { pending: true };
	const four = makeHarnessApi({ from: 1, callId: "call-addr-retry", getIndex: () => ix, busyIds: new Set([25243, 55555]), memo, failOnceOnSubmit: failOnce });
	await assert.rejects(() => executeTell({ to: "log/ui", text: "x" }, four.api, {}, { aliases: {} }), /transient/);
	ix = { ...IX, rooms: [...IX.rooms!.map((r) => (r.id === 25243 ? { ...r, title: "Views", home: 1 } : r)), { id: 55555, title: "UI", home: 17437 }] };
	assert.equal(resolveTarget(ix, "log/ui"), 55555);
	const retry = await executeTell({ to: "log/ui", text: "x" }, four.api, {}, { aliases: {} });
	assert.equal(four.submits[0].id, 25243);
	assert.match(retry.output[0].text, /25243 \("Views"\)/);
});

test("tellTool description advertises hierarchical addresses", () => {
	const d = (tellTool as any).description as string;
	assert.match(d, /log-room\/ui/);
	assert.match(d, /codemode\/figures/);
	assert.match(d, /'core'/);
});

// An in-memory tx and tool api over one index, for the artifact tool.
const artifactHarness = (from = 1) => {
	let nextId = 90000;
	const index: ArtifactIndexDoc = {
		root: 1,
		rooms: IX.rooms!.map((r) => ({ ...r, at: 1, updatedAt: 1 })) as any,
		items: IX.items.map((i) => ({ ...i, type: "markdown", version: 1, at: 1, updatedAt: 1 })) as any,
	};
	const docs = new Map<any, Map<number | string, any>>();
	const doc = (def: any, id: number | string) => {
		let byId = docs.get(def);
		if (!byId) docs.set(def, (byId = new Map()));
		if (!byId.has(id)) {
			const item = index.items.find((i) => i.id === id);
			if (def === Artifact) byId.set(id, item ? ({ title: item.title, type: "markdown", source: `# ${item.title}`, version: 1, versions: [{ n: 1, at: 1, message: "", source: `# ${item.title}` }] } as ArtifactDoc) : { title: "", type: "html", source: "", version: 0, versions: [] });
			else if (def === Room) byId.set(id, { title: "", home: null, members: [] });
			else byId.set(id, typeof def?.initial === "function" ? def.initial() : {});
		}
		return byId.get(id);
	};
	const tx: any = {
		doc: async (def: any, id?: number) => (def === ArtifactIndex ? index : doc(def, id ?? "session")),
		createConversation: async () => ({ id: ++nextId }),
		configure: async () => {},
		setAgentConfig: async () => {},
		appendEntry: async () => {},
		scanEntries: async () => ({ items: [] }),
	};
	const api: any = {
		conversationId: from,
		callId: "call-artifact",
		agent: async () => ({}),
		commit: async (fn: any) => fn(tx),
		details: async () => {},
		snapshot: async (def: any, a?: any) => {
			if (def === ArtifactIndex) return index;
			if (def === Artifact) return docs.get(Artifact)?.get(a) ?? (index.items.some((i) => i.id === a) ? doc(Artifact, a) : undefined);
			return undefined;
		},
	};
	// as: the asking thread (a thing's home owns it).
	const run = async (args: Record<string, unknown>, as = from) => ((await (artifactTool as any).execute(args, { ...api, conversationId: as }, {})) as any).output[0].text as string;
	return { index, run };
};

test("artifact tool: list, read, update, move, delete and create accept addresses; numeric ids unchanged", async () => {
	const { index, run } = artifactHarness();
	// list by address, name and id all show the same room, with addresses.
	const list = await run({ action: "list", room: "log" });
	assert.match(list, /room 17437 "Log" \[log\]\n- room 25243 "UI" \[log\/ui\]/);
	assert.equal(await run({ action: "list", room: "17437" }), list);
	assert.equal(await run({ action: "list", room: "/main/log" }), list);
	assert.match(await run({ action: "list" }), /^the main chat \[main\]\n/);

	// read a room and an artifact by address.
	assert.match(await run({ action: "read", id: "log/ui" }), /room 25243 "UI" \[log\/ui\]/);
	assert.match(await run({ action: "read", id: "code-mode/picasso-draft-a" }), /^Picasso Draft A \(markdown\) v1 of 1/);
	assert.match(await run({ action: "read", id: "40001" }), /^Library notes \(markdown\) v1 of 1/);
	// Missing things read the same as before (no fuzzy retargeting for artifact ids).
	await assert.rejects(() => run({ action: "read", id: "nope/nothing" }), /^Error: no artifact nope\/nothing$/);
	await assert.rejects(() => run({ action: "read", id: "Picasso" }), /^Error: no artifact Picasso$/);
	await assert.rejects(() => run({ action: "read", id: "77777" }), /^Error: no artifact 77777$/);

	// update (rename) by address; the address follows.
	assert.match(await run({ action: "update", id: "library/library-notes", title: "Reading List" }, 16712), /40001 is now "Reading List"/);
	assert.equal(index.items.find((i) => i.id === 40001)!.title, "Reading List");
	assert.match(await run({ action: "read", id: "library/reading-list" }), /^Reading List/);

	// move by addresses, both ways round; non-room destinations fail clearly, numeric ones as before.
	assert.match(await run({ action: "move", id: "library/reading-list", room: "code-mode" }, 16712), /Moved artifact 40001 "Reading List" from room 16712 "Library" to room 267519 "Code Mode"/);
	assert.equal(index.items.find((i) => i.id === 40001)!.home, 267519);
	await assert.rejects(() => run({ action: "move", id: "40002", room: "code-mode/reading-list" }, 267519), /no room code-mode\/reading-list: it is artifact 40001 "Reading List" \(code-mode\/reading-list\), not a room/);
	await assert.rejects(() => run({ action: "move", id: "40002", room: "40001" }, 267519), /^Error: no room 40001$/);
	await assert.rejects(() => run({ action: "move", id: "40002", room: "nowhere" }, 267519), /no room nowhere: no thread matching "nowhere"/);

	// create and room in a room given by address.
	assert.match(await run({ action: "create", title: "Figures", type: "markdown", source: "# Figures", room: "code-mode" }), /Created artifact 90001 "Figures"/);
	assert.equal(index.items.find((i) => i.id === 90001)!.home, 267519);
	assert.match(await run({ action: "room", title: "Archive", room: "log/ui" }), /Created room 90002 "Archive" in room 25243 "UI"/);
	assert.match(await run({ action: "list", room: "log/ui/archive" }), /room 90002 "Archive" \[log\/ui\/archive\]/);

	// delete by address.
	assert.match(await run({ action: "delete", id: "code-mode/figures" }, 267519), /Deleted 90001 "Figures" from the list/);
	assert.equal(index.items.some((i) => i.id === 90001), false);
	await assert.rejects(() => run({ action: "delete", id: "code-mode/figures" }, 267519), /^Error: no artifact or room code-mode\/figures on the list$/);
});

test("submissionStatus reads Pi's status(context) method, tolerates plain records, and never guesses", async () => {
	const ctx = { tag: "ctx" };
	let seen: unknown;
	assert.equal(await submissionStatus({ status: async (c: unknown) => ((seen = c), { status: "queued" }) }, ctx), "queued");
	assert.equal(seen, ctx);
	assert.equal(await submissionStatus({ status: async () => ({ status: "placed" }) }, ctx), "placed");
	assert.equal(await submissionStatus({ status: "queued" }, ctx), "queued");
	assert.equal(await submissionStatus({ status: async () => undefined }, ctx), undefined);
	assert.equal(await submissionStatus(undefined, ctx), undefined);
	assert.equal(await submissionStatus({}, ctx), undefined);
});

test("now: true on a busy target reports queued follow-up, not placed (mock Pi Submission)", async () => {
	const { api, submits, details } = makeHarnessApi({ from: 1, callId: "call-now-busy", getIndex: () => IX, busyIds: new Set([25243]) });
	const res = await executeTell({ to: "ui", text: "check after this turn", kind: "ask", now: true }, api, {});
	assert.equal(submits.length, 1);
	assert.equal(submits[0].draft.whenBusy, "followUp");
	assert.equal(submits[0].draft.whenIdle, undefined);
	assert.equal(submits[0].draft.entry.data.how, "now");
	assert.equal(submits[0].draft.entry.data.steer, undefined);
	assert.match(res.output[0].text, /Queued follow-up for 25243 \("UI"\) \(delivery: queued followUp, no mid-turn interrupt/);
	assert.doesNotMatch(res.output[0].text, /placed|Delivered/);
	assert.deepEqual(details[0], { tell: { id: 25243, title: "UI", delivery: "queued_followUp", handling: "pending" } });

	// now + steer on a busy target: the only path that steers mid-turn.
	const two = makeHarnessApi({ from: 1, callId: "call-now-steer", getIndex: () => IX, busyIds: new Set([25243]) });
	const steered = await executeTell({ to: "ui", text: "stop", kind: "ask", now: true, steer: true }, two.api, {});
	assert.equal(two.submits[0].draft.whenBusy, "steer");
	assert.match(steered.output[0].text, /delivery: queued steer/);
	assert.deepEqual(two.details[0], { tell: { id: 25243, title: "UI", delivery: "queued_steer", handling: "pending", steer: true } });
});

// A real Pi harness whose model turn blocks until released, so "busy" and "idle" are Pi's own states and the receipt
// comes from the real Submission.status(context).
const piFixture = async (t: TestContext) => {
	const home = mkdtempSync(join(tmpdir(), "log-tell-pi-"));
	const models = createModels({});
	const model = {
		id: "tell-test", name: "tell-test", api: "anthropic-messages", provider: "mock",
		baseUrl: "https://unused.invalid", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 512,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	let calls = 0;
	const finish: (() => void)[] = [];
	Object.assign(models, {
		getModel: () => model,
		streamSimple: (_m: unknown, _c: unknown, options: { signal: AbortSignal }) => {
			calls++;
			const done = new Promise((resolve) => {
				const end = (stopReason: string) => resolve({
					role: "assistant", content: [{ type: "text", text: "ok" }],
					api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
					usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { ...model.cost, total: 0 } },
				});
				finish.push(() => end("stop"));
				if (options.signal.aborted) end("aborted");
				else options.signal.addEventListener("abort", () => end("aborted"), { once: true });
			});
			return { result: () => done, async *[Symbol.asyncIterator]() { yield { type: "done", reason: "stop", message: await done }; } };
		},
	});
	const harness = await Harness.open(await openNodeSqliteStorage(join(home, "log.sqlite")), { models, registry: createRegistry() }, BG);
	t.after(async () => {
		for (const f of finish) f();
		await harness.close(BG);
		rmSync(home, { recursive: true, force: true });
	});
	const agent = { model: { provider: model.provider, modelId: model.id } };
	const root = await harness.root(BG);
	await root.configure(agent, BG);
	const busy = await harness.createConversation({ ownership: { kind: "ownerless" }, agent }, BG);
	const idle = await harness.createConversation({ ownership: { kind: "ownerless" }, agent }, BG);
	const until = async (cond: () => boolean) => {
		for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
		assert.ok(cond(), "mock Pi turn timed out");
	};
	const index: ArtifactIndexView = {
		root: root.id,
		rooms: [{ id: root.id, title: "Main chat", home: null }, { id: busy.id, title: "Busy", home: root.id }, { id: idle.id, title: "Idle", home: root.id }],
		items: [],
	};
	const api = (callId: string) => ({
		conversationId: root.id,
		callId,
		snapshot: async (doc: unknown) => (doc === ArtifactIndex ? index : doc === Todos ? { items: [] } : undefined),
		conversation: (id: number, c: any) => harness.conversation(id as any, c),
		details: async () => {},
	});
	const release = (i: number) => finish[i]();
	return { home, harness, busy, idle, api, until, release, calls: () => calls };
};

test("regression (real Pi): now: true reports queued_followUp for a running target and placed for an idle one", async (t) => {
	const { home, busy, idle, api, until, release, calls } = await piFixture(t);
	// Start a turn on `busy` and hold it open.
	await busy.submit(userInput("long task"), BG);
	await until(() => calls() === 1);

	const onBusy = await executeTell({ to: busy.id, text: "after this turn, check X", kind: "ask", now: true }, api("call-busy"), BG, { home, aliases: {} });
	assert.match(onBusy.output[0].text, /^Queued follow-up for \d+ \("Busy"\) \(delivery: queued followUp, no mid-turn interrupt/);

	const onIdle = await executeTell({ to: idle.id, text: "wake and check Y", kind: "ask", now: true }, api("call-idle"), BG, { home, aliases: {} });
	assert.match(onIdle.output[0].text, /^Delivered to \d+ \("Idle"\) now \(delivery: placed\/wake; handling: pending\)/);
	await until(() => calls() === 2); // the idle target really was woken

	// Routine tell to the now-running target queues a follow-up (no steer); once it is idle again, routine mail lands
	// in the mailbox and starts no model turn.
	const midTurn = await executeTell({ to: idle.id, text: "fyi during turn", kind: "fyi" }, api("call-mid"), BG, { home, aliases: {} });
	assert.match(midTurn.output[0].text, /delivery: queued followUp, no mid-turn interrupt/);
	release(1); // the wake turn ends; the queued follow-up runs as turn 3
	await until(() => calls() === 3);
	release(2);
	await idle.waitForIdle(BG);
	const quiet = await executeTell({ to: idle.id, text: "fyi later", kind: "fyi" }, api("call-idle-fyi"), BG, { home, aliases: {} });
	assert.match(quiet.output[0].text, /^Mailed to \d+ \("Idle"\) \(delivery: mailbox; handling: pending next wake/);
	assert.equal(mailbox(idle.id, home).length, 1);
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(calls(), 3, "routine mail must not wake an idle target");
});

// ---- Receipt edge cases (finding #2): a receipt says exactly what Pi's record says, never more ----

// A target whose submit returns a Pi-shaped Submission with a chosen record status (e.g. a replayed requestId that
// Pi already placed, answered or withdrew), or rejects idle input like Pi.
const recordApi = (opts: { status?: string | undefined; busy: boolean; callId?: string; memo?: Map<string, unknown>; shape?: "method" | "none" }) => {
	const submits: any[] = [];
	const details: any[] = [];
	const memo = opts.memo ?? new Map<string, unknown>();
	const api = {
		conversationId: 1,
		callId: opts.callId ?? "call-rec",
		snapshot: async (doc: unknown) => (doc === ArtifactIndex ? IX : doc === Todos ? { items: [] } : undefined),
		conversation: async (id: number) => ({
			id,
			submit: async (draft: any) => {
				if (!opts.busy && draft.whenIdle === "reject") throw Object.assign(new Error(`Conversation ${id} is idle`), { name: "ConversationIdle" });
				submits.push(draft);
				if (opts.shape === "none") return { id: "sub-x" };
				return { id: "sub-x", status: async () => (opts.status === undefined ? undefined : { status: opts.status }) };
			},
		}),
		memo: async (...args: unknown[]) => {
			const name = String(args[0]);
			if (memo.has(name)) return memo.get(name);
			if (args.length >= 3 && args[1] !== undefined) {
				memo.set(name, args[1]);
				return args[1];
			}
			return undefined;
		},
		details: async (d: unknown) => void details.push(d),
	};
	return { api, submits, details, memo };
};
const text = (r: { output: { text: string }[] }) => r.output[0].text;

test("receipts: queued and placed are submitted-pending, only Pi's done is reviewed, unanswered never claims delivery", async () => {
	// now: true, replay of a submission Pi already answered: reviewed (and says so), never "placed now".
	const done = recordApi({ status: "done", busy: false });
	const r1 = await executeTell({ to: "ui", text: "x", kind: "ask", now: true }, done.api, {});
	assert.match(text(r1), /handling: reviewed/);
	assert.doesNotMatch(text(r1), /Delivered to .* now|handling: pending/);
	assert.deepEqual(done.details[0], { tell: { id: 25243, title: "UI", delivery: "placed", handling: "reviewed" } });

	// placed: in the receiver's context, not yet reviewed.
	const placed = recordApi({ status: "placed", busy: false });
	const r2 = await executeTell({ to: "ui", text: "x", kind: "ask", now: true }, placed.api, {});
	assert.match(text(r2), /delivery: placed\/wake; handling: pending/);
	assert.doesNotMatch(text(r2), /reviewed|read|incorporated/);
	assert.equal(placed.details[0].tell.handling, "pending");

	// queued: submitted but not in context yet.
	const queued = recordApi({ status: "queued", busy: true });
	const r3 = await executeTell({ to: "ui", text: "x", kind: "ask", now: true }, queued.api, {});
	assert.match(text(r3), /delivery: queued followUp/);
	assert.doesNotMatch(text(r3), /reviewed|placed|Delivered/);

	// unanswered (withdrawn/aborted while queued): never reported as delivered or reviewed.
	const un = recordApi({ status: "unanswered", busy: false });
	const r4 = await executeTell({ to: "ui", text: "x", kind: "ask", now: true }, un.api, {});
	assert.match(text(r4), /settled unanswered .*not reviewed/);
	assert.doesNotMatch(text(r4), /Delivered|handling: reviewed|handling: pending/);
	assert.deepEqual(un.details[0], { tell: { id: 25243, title: "UI", delivery: "unanswered", handling: "unanswered" } });

	// Unknown record shape: no guess of "placed".
	for (const shape of ["method", "none"] as const) {
		const unk = recordApi({ status: undefined, busy: false, shape });
		const r5 = await executeTell({ to: "ui", text: "x", kind: "ask", now: true }, unk.api, {});
		assert.match(text(r5), /delivery: submitted, placement unconfirmed; handling: pending/);
		assert.doesNotMatch(text(r5), /placed\/wake|reviewed/);
	}
});

test("receipts: a routine tell's replay reports Pi's real state (placed/done) instead of re-claiming queued; steer keeps its own wording", async () => {
	const placed = recordApi({ status: "placed", busy: true });
	const r1 = await executeTell({ to: "ui", text: "routine", kind: "report" }, placed.api, {});
	assert.equal(placed.submits[0].whenIdle, "reject");
	assert.match(text(r1), /delivery: placed\/wake; handling: pending/);
	assert.doesNotMatch(text(r1), /queued/);

	const doneSteer = recordApi({ status: "done", busy: true });
	const r2 = await executeTell({ to: "ui", text: "stop", kind: "ask", steer: true }, doneSteer.api, {});
	assert.equal(doneSteer.submits[0].whenBusy, "steer");
	assert.match(text(r2), /handling: reviewed/);
	assert.doesNotMatch(text(r2), /Steered .* mid-turn/);
	assert.equal(doneSteer.details[0].tell.steer, undefined, "steer: true is only reported for a queued steer");

	// Fresh admission on a busy target: queued steer (pending), never reviewed.
	const q = recordApi({ status: "queued", busy: true });
	const r3 = await executeTell({ to: "ui", text: "stop", kind: "ask", steer: true }, q.api, {});
	assert.match(text(r3), /delivery: queued steer; handling: pending/);
	assert.deepEqual(q.details[0], { tell: { id: 25243, title: "UI", delivery: "queued_steer", handling: "pending", steer: true } });

	// A plain status-less return from a successful whenIdle: "reject" admission still means queued (the target was busy).
	const bare = recordApi({ busy: true, shape: "none" });
	assert.match(text(await executeTell({ to: "ui", text: "routine", kind: "fyi" }, bare.api, {})), /delivery: queued followUp/);
});

test("receipts: mailbox delivery distinguishes passive fyi from deferred ask/report, and a steer never mails as a steer", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-tell-rcpt-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const fyi = recordApi({ busy: false, callId: "c-fyi" });
	const r1 = await executeTell({ to: "mesh", text: "context", kind: "fyi" }, fyi.api, {}, { home });
	assert.match(text(r1), /delivery: mailbox; handling: pending next wake — passive fyi: never wakes the target/);
	assert.deepEqual(fyi.details[0], { tell: { id: 328368, title: "Mesh", delivery: "mailbox", handling: "pending", mailbox: "passive" } });

	const ask = recordApi({ busy: false, callId: "c-ask" });
	const r2 = await executeTell({ to: "mesh", text: "question?", kind: "ask" }, ask.api, {}, { home });
	assert.match(text(r2), /delivery: mailbox; handling: pending next wake — deferred: delivered at the next wake, or by the bounded mail sweep/);
	assert.equal(ask.details[0].tell.mailbox, "deferred");

	const steer = recordApi({ busy: false, callId: "c-steer" });
	const r3 = await executeTell({ to: "mesh", text: "urgent fix", kind: "report", steer: true }, steer.api, {}, { home });
	assert.match(text(r3), /delivery: mailbox/);
	assert.doesNotMatch(text(r3), /Steered|queued steer/);
	assert.equal(steer.details[0].tell.steer, undefined);
	const letter = mailbox(328368, home).find((l) => l.id === "tell:1:c-steer");
	assert.equal(letter.data.steer, undefined);
	assert.equal(letter.data.how, "mail");
	assert.equal(letter.data.deliveryMode, "mailbox");
	for (const r of [r1, r2, r3]) assert.doesNotMatch(text(r), /reviewed|incorporated|\bread\b/);
});

test("crash/replay: a mailed routine tell never also queues a follow-up or re-posts once the target turns busy or the letter is read", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-tell-replay-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const memo = new Map<string, unknown>();
	// Attempt 1: idle target -> mailed (whenIdle: "reject" writes nothing to Pi, so no run starts).
	const idle = recordApi({ busy: false, callId: "c-replay", memo });
	const r1 = await executeTell({ to: "mesh", text: "hello", kind: "report" }, idle.api, {}, { home });
	assert.match(text(r1), /delivery: mailbox/);
	assert.equal(idle.submits.length, 0, "an idle target starts no run for a routine tell");
	assert.equal(mailbox(328368, home).length, 1);

	// Replay after a crash that lost the journaled result but kept the memo: the target is busy now. No follow-up.
	const busy = recordApi({ status: "queued", busy: true, callId: "c-replay", memo });
	const r2 = await executeTell({ to: "mesh", text: "hello", kind: "report" }, busy.api, {}, { home });
	assert.equal(busy.submits.length, 0, "replay must not also queue a follow-up");
	assert.match(text(r2), /delivery: mailbox; handling: pending next wake, already mailed/);

	// Replay where the memo was lost too (crash between post and memo): the pending letter itself answers.
	const noMemo = recordApi({ status: "queued", busy: true, callId: "c-replay" });
	await executeTell({ to: "mesh", text: "hello", kind: "report" }, noMemo.api, {}, { home });
	assert.equal(noMemo.submits.length, 0);
	assert.equal(mailbox(328368, home).length, 1);

	// The letter was delivered and removed; a replay with the memo neither re-posts nor submits.
	await flushMailbox({ cid: 328368, home, deliver: async () => {} });
	assert.equal(mailbox(328368, home).length, 0);
	const later = recordApi({ busy: false, callId: "c-replay", memo });
	await executeTell({ to: "mesh", text: "hello", kind: "report" }, later.api, {}, { home });
	assert.equal(later.submits.length, 0);
	assert.equal(mailbox(328368, home).length, 0, "a read letter is not re-posted by a replay");

	// A different call is a new tell: it mails again.
	const fresh = recordApi({ busy: false, callId: "c-new", memo: new Map() });
	await executeTell({ to: "mesh", text: "hello again", kind: "report" }, fresh.api, {}, { home });
	assert.equal(mailbox(328368, home).length, 1);
});

test("no-wake guard: every routine tell (fyi, report, ask, steer) is submitted with whenIdle: reject, so it can never start a run", async () => {
	for (const args of [{ kind: "fyi" }, { kind: "report" }, { kind: "ask" }, { kind: "ask", steer: true }]) {
		const a = recordApi({ status: "queued", busy: true });
		await executeTell({ to: "ui", text: "m", ...args }, a.api, {});
		assert.equal(a.submits.length, 1);
		assert.equal(a.submits[0].whenIdle, "reject", JSON.stringify(args));
	}
	// Only now: true omits it (an explicit wake).
	const w = recordApi({ status: "placed", busy: false });
	await executeTell({ to: "ui", text: "m", kind: "ask", now: true }, w.api, {});
	assert.equal(w.submits[0].whenIdle, undefined);
});
