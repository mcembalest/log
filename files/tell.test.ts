import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Artifact, ArtifactIndex, type ArtifactDoc, type ArtifactIndexDoc } from "./docs.ts";
import { resolveTarget, resolveTargetInfo, Room, type ArtifactIndexView } from "./folders.ts";
import { artifactExtension, artifactTool, executeTell, tellStep, tellTool } from "./tool.ts";
import { harnessText } from "../harness/prompt.ts";
import { mailbox } from "../harness/mail.ts";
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
				return { id: `sub-${submits.length}`, status: busy ? "queued" : "placed" };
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
