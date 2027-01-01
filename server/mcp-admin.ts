import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Artifact, type ArtifactDoc } from "../files/docs.ts";
import { roomCreateIn } from "../files/folders.ts";
import { createIn, updateIn } from "../files/tool.ts";
import { deleteTopic, ensureMemory, memoryDb, writeTopic } from "../memory/memtable.ts";
import { Todos, merge, type TodoInput, type TodoItem, type TodosDoc } from "../todos/todos.ts";
import { staleIds } from "../todos/tool.ts";
import { conf, latestGeneration } from "./config.ts";
import type { ConfigHandler } from "./config-api.ts";
import { allowsConfigKey, scrubSecrets } from "./mcp-observe.ts";
import type { PluginSetupContext } from "./plugins.ts";
import { ownerJobsGrant } from "./mcp-jobs.ts";

const JOB_ID_RE = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,63}$/;
const id = z.int().positive();
const idScope = z.union([z.literal("*"), z.array(id).max(200)]);

export const adminTodoPatch = z.strictObject({
	id: z.string().min(1).max(80),
	text: z.string().max(400).optional(),
	status: z.enum(["pending", "active", "done"]).optional(),
	next: z.string().max(600).nullable().optional(),
	outcome: z.string().max(600).nullable().optional(),
	owner: z.union([z.literal("main"), id]).nullable().optional(),
	due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
	someday: z.boolean().nullable().optional(),
	priority: z.boolean().nullable().optional(),
	waits: z.string().max(80).nullable().optional(),
	parent: z.string().max(80).nullable().optional(),
});

export async function adminTodoUpdate(
	c: PluginSetupContext,
	root: number,
	app: string,
	args: { set?: Array<z.output<typeof adminTodoPatch>>; archive?: string[]; base?: number },
) {
	const setPatches = args.set ?? [];
	const archiveIds = args.archive ?? [];
	if (!setPatches.length && !archiveIds.length) throw Error("todo_update requires set or archive");
	const rootConv = await c.harness.conversation(root, c.ctx);
	const out = await rootConv.commit(async (tx: any) => {
		const doc = (await tx.doc(Todos, root)) as TodosDoc;
		const oldItems: TodoItem[] = Array.isArray(doc.items) ? doc.items : [];
		const incoming: TodoInput[] = oldItems.map((it) => ({ ...it }));
		const byId = new Map(incoming.map((it) => [it.id, it]));
		for (const p of setPatches) {
			const existing = byId.get(p.id);
			if (existing) {
				for (const [k, v] of Object.entries(p)) {
					if (k === "id") continue;
					if (v === null) delete (existing as Record<string, unknown>)[k];
					else (existing as Record<string, unknown>)[k] = v;
				}
			} else {
				if (!p.text || !p.status) throw Error(`new todo ${p.id} requires text and status`);
				const created: TodoInput = { id: p.id, text: p.text, status: p.status };
				for (const [k, v] of Object.entries(p)) {
					if (k === "id" || k === "text" || k === "status" || v === null || v === undefined) continue;
					(created as Record<string, unknown>)[k] = v;
				}
				incoming.push(created);
				byId.set(p.id, created);
			}
		}
		// Soft-delete / archive only: never hard-drop items.
		for (const aid of archiveIds) {
			const existing = byId.get(aid);
			if (!existing) continue;
			existing.status = "done";
			existing.outcome = existing.outcome || `Archived by MCP app ${app}`;
			delete existing.gate;
			delete existing.choices;
		}
		const merged = merge(oldItems, incoming, Date.now());
		const stale = staleIds(doc, merged, args.base);
		if (args.base !== undefined && Number(args.base) !== (doc.rev ?? 0)) {
			throw Error(`conflict: stale base ${args.base} !== current revision ${doc.rev ?? 0}`);
		}
		if (stale.length) throw Error(`conflict: stale base ${args.base} for ${stale.join(", ")}`);
		const rev = (doc.rev ?? 0) + 1;
		doc.items = merged;
		doc.rev = rev;
		const revsMap = { ...(doc.revs ?? {}) };
		for (const cid of [...setPatches.map((p) => p.id), ...archiveIds]) revsMap[cid] = rev;
		doc.revs = revsMap;
		return { revision: rev, changed: setPatches.map((p) => p.id), archived: archiveIds };
	}, c.ctx);
	return { ...out, by: `mcp:${app}` };
}

export async function adminArtifactCreate(
	c: PluginSetupContext,
	root: number,
	app: string,
	args: { title: string; type: "react" | "html" | "markdown" | "svg" | "code"; source: string; room?: number; language?: string },
) {
	const rootConv = await c.harness.conversation(root, c.ctx);
	const created = await rootConv.commit(async (tx: any) => createIn(tx, {
		title: args.title,
		type: args.type,
		source: args.source,
		language: args.language,
		room: args.room,
		as: root,
		from: `mcp:${app}`,
		writer: { kind: "unknown", via: `mcp:${app}` },
		message: `Created by MCP app ${app}`,
	}), c.ctx);
	return { id: created.id, title: created.title, type: created.type, version: 1, by: `mcp:${app}` };
}

export async function adminArtifactUpdate(
	c: PluginSetupContext,
	root: number,
	app: string,
	args: { id: number; base: number; source?: string; edits?: Array<{ oldText: string; newText: string }>; title?: string },
) {
	if (args.source === undefined && !args.edits?.length && !args.title) {
		throw Error("artifact_update requires source, edits, or title");
	}
	const rootConv = await c.harness.conversation(root, c.ctx);
	const res = await rootConv.commit(async (tx: any) => {
		// Pre-side-effect base CAS for both in-memory and file-backed artifacts (Gate E invariant).
		const doc = (await tx.doc(Artifact, args.id)) as ArtifactDoc | undefined;
		if (!doc?.version) throw Error(`no artifact ${args.id}`);
		if (Number(args.base) !== doc.version) {
			throw Error(`conflict: base v${args.base} !== current v${doc.version}`);
		}
		return updateIn(tx, args.id, {
			base: args.base,
			source: args.source,
			edits: args.edits,
			title: args.title,
			by: `mcp:${app}`,
			writer: { kind: "unknown", via: `mcp:${app}` },
			message: `Updated by MCP app ${app}`,
		});
	}, c.ctx);
	return { id: res.id, title: res.title, version: res.version, same: !!res.same, by: `mcp:${app}` };
}

export async function adminRoomCreate(
	c: PluginSetupContext,
	root: number,
	app: string,
	args: { title: string; room?: number },
) {
	const rootConv = await c.harness.conversation(root, c.ctx);
	const created = await rootConv.commit(async (tx: any) => roomCreateIn(tx, {
		title: args.title,
		room: args.room,
		as: root,
	}), c.ctx);
	return { id: created.id, title: created.title, home: created.home, by: `mcp:${app}` };
}

export function adminMemoryWrite(
	home: string,
	app: string,
	args: { topic: string; text: string; cites: number[] },
	dbOverride?: DatabaseSync,
) {
	const db = dbOverride ?? memoryDb(home);
	try {
		ensureMemory(db);
		const res = writeTopic(db, { topic: args.topic, text: args.text, cites: args.cites, by: `mcp:${app}` });
		if (res.conflict) throw Error("conflict");
		return { topic: res.topic, version: res.version, by: `mcp:${app}` };
	} finally {
		if (!dbOverride) db.close();
	}
}

export function adminMemoryArchive(
	home: string,
	app: string,
	args: { topic: string; cites?: number[] },
	dbOverride?: DatabaseSync,
) {
	const db = dbOverride ?? memoryDb(home);
	try {
		ensureMemory(db);
		const res = deleteTopic(db, { topic: args.topic, cites: args.cites, by: `mcp:${app}` });
		if (res.conflict) throw Error("conflict");
		return { topic: res.topic, version: res.version, archived: true, reversible: true, by: `mcp:${app}` };
	} finally {
		if (!dbOverride) db.close();
	}
}

export class ConfigEffectsFailed extends Error {
	constructor(generation: number) {
		super(`Generation ${generation} saved but effects failed. Check config sync before retrying.`);
	}
}

export async function adminConfigSet(
	apply: ConfigHandler["apply"] | undefined,
	app: string,
	args: { set?: Record<string, unknown>; to?: number; why?: string; expectedGeneration?: number },
	authorize?: () => void,
) {
	if (!apply) throw Error("Unavailable");
	const by = `mcp:${app}`;
	const result = await apply({ set: args.set, to: args.to }, {
		by, why: args.why ?? `MCP app ${app}`, expectedGeneration: args.expectedGeneration, allows: allowsConfigKey, authorize,
	});
	if (!result.ok) {
		if (result.stage === "conflict") throw Error("conflict: config generation changed");
		if (result.stage === "effects") throw new ConfigEffectsFailed(result.generation);
		throw Error("Unavailable");
	}
	return { generation: result.generation, changes: scrubSecrets(result.changes), by };
}

export async function adminRoomMute(
	apply: ConfigHandler["apply"] | undefined,
	home: string,
	app: string,
	args: { room?: number; thread?: number; muted: boolean; why?: string },
	authorize?: () => void,
) {
	if ((args.room === undefined) === (args.thread === undefined)) throw Error("room_mute requires exactly one room or thread");
	const path = args.room !== undefined ? "activity.mutedRooms" : "activity.mutedThreads";
	const targetId = (args.room ?? args.thread)!;
	const expectedGeneration = latestGeneration(home);
	const current = [...(conf(path, home) as readonly number[])];
	const next = args.muted
		? [...new Set([...current, targetId])].sort((a, b) => a - b)
		: current.filter((x) => x !== targetId);
	const result = await adminConfigSet(apply, app, {
		set: { [path]: next }, expectedGeneration, why: args.why ?? `MCP app ${app} mute toggle`,
	}, authorize);
	return { path, targetId, muted: args.muted, list: next, ...result };
}

export function adminJobControl(
	app: string,
	args: { id: string; action: "stop" | "reply" | "answer" | "resume"; text?: string; attempt?: number },
	runner: (argv: string[]) => { status: number | null; stdout: string; stderr: string } = (argv) => {
		const r = spawnSync("rexcel", argv, { encoding: "utf8", timeout: 10_000, maxBuffer: 65_536 });
		return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
	},
) {
	if (!JOB_ID_RE.test(args.id)) throw Error("Invalid job id");
	const argv = args.action === "stop"
		? ["stop", args.id]
		: [args.action, args.id, `[MCP app ${app}] ${(args.text ?? "").trim()}`, ...(args.attempt === undefined ? [] : ["--attempt", String(args.attempt)])];
	if (args.action !== "stop" && !(args.text ?? "").trim()) throw Error("reply requires text");
	if (args.attempt !== undefined && (!Number.isSafeInteger(args.attempt) || args.attempt < 1)) throw Error("Invalid attempt");
	const res = runner(argv);
	if (res.status !== 0) throw Error((res.stderr || res.stdout || "rexcel failed").trim().slice(0, 500));
	return { id: args.id, action: args.action, ok: true, output: (res.stdout || "").trim().slice(0, 500), by: `mcp:${app}` };
}

export function adminGrantsList(home: string) {
	const file = join(home, "mcp-grants.json");
	const raw = JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>;
	return {
		grants: raw.map((g) => ({
			app: g.app,
			tier: g.tier ?? "scoped",
			threads: g.threads ?? [],
			send: g.send ?? [],
			usage: g.usage ?? [],
			attach: g.attach ?? [],
			observe: Boolean(g.observe),
			control: Boolean(g.control),
			archived: Boolean(g.archived),
			hasWebhooks: Boolean(g.webhooks),
			jobWorkspaces: g.tier === "principal-admin" ? Object.keys((g.jobs as { workspaces?: object } | undefined)?.workspaces ?? ownerJobsGrant().workspaces) : [],
			// sha256 digest & bearer tokens are NEVER exposed
		})),
	};
}

export const adminGrantsSetSchema = z.strictObject({
	app: z.string().regex(/^[a-z0-9_-]{1,64}$/),
	tier: z.enum(["scoped", "principal-admin"]).optional(),
	threads: idScope.optional(),
	send: idScope.optional(),
	usage: idScope.optional(),
	attach: idScope.optional(),
	observe: z.boolean().optional(),
	control: z.boolean().optional(),
	archived: z.boolean().optional(),
	revoke: z.boolean().optional(),
});

export function adminGrantsSet(home: string, callerApp: string, args: z.output<typeof adminGrantsSetSchema>) {
	const file = join(home, "mcp-grants.json");
	const raw = JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>;
	const idx = raw.findIndex((g) => g.app === args.app);
	if (idx < 0) throw Error(`unknown app ${args.app}`);
	const prev = raw[idx];
	const next: Record<string, unknown> = { ...prev };
	if (args.revoke) {
		next.tier = "scoped";
		next.threads = [];
		next.send = [];
		next.usage = [];
		next.attach = [];
		next.observe = false;
		next.control = false;
		next.archived = false;
		delete next.jobs; // or a later tier change would bring it back
	} else {
		for (const k of ["tier", "threads", "send", "usage", "attach", "observe", "control", "archived"] as const) {
			if (args[k] !== undefined) next[k] = args[k];
		}
	}
	// Preserve sha256 untouched (zero credential read/write over MCP)
	next.sha256 = prev.sha256;
	const updated = raw.map((g, i) => (i === idx ? next : g));
	const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
	writeFileSync(tmp, JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, file);
	chmodSync(file, 0o600);
	return {
		app: next.app,
		tier: next.tier ?? "scoped",
		threads: next.threads ?? [],
		send: next.send ?? [],
		usage: next.usage ?? [],
		attach: next.attach ?? [],
		observe: Boolean(next.observe),
		control: Boolean(next.control),
		archived: Boolean(next.archived),
		revoked: Boolean(args.revoke),
		by: `mcp:${callerApp}`,
	};
}
