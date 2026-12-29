// Memory as rows: log's long-term memory is the table `memory` in log.sqlite, append-only
// like `keys` (keys.ts). There are no Memory files: the import carried every version of every
// file from the old git repo in.
//
//   memory(id, topic, text, cites, at, by, commit, deleted)
//     topic    the old path without .md ("me/preferences"), so a pin (pins.ts, "me/preferences.md") maps 1:1
//     text     the version's text (a BLOB only for an imported version whose bytes aren't UTF-8)
//     cites    JSON array of log.sqlite entry ids the version rests on ([] for imported history)
//     at       ms; an imported version's git author date
//     by       a thread id, "max" (his edits in the Memory window) or "import"
//     commit   the git sha an imported version came from; null otherwise
//     deleted  1: the topic was deleted at this version
// The live text of a topic is its newest version, unless that one is deleted. Every version is kept.
//
// Threads read and write it with `await tools.memory({...})` (script-only, like keys and standing): { list },
// { read: topic }, { search: text }, { write: { topic, text, cites } }, { delete: topic, cites? }, { history: topic }.
// A write needs cites (entry ids) unless by is "max".
import { DatabaseSync } from "node:sqlite";
import { defineTool, type JsonObject } from "@earendil-works/pi-durable";
import { logHome } from "../server/places.ts";

export const MAX_TEXT = 256 << 10;

type RawMemoryRow = {
	id: number;
	topic: string;
	text: string | Uint8Array;
	cites: string | null;
	at: number;
	by: string;
	commit: string | null;
	deleted: number;
};

export type MemoryRow = {
	id: number;
	topic: string;
	text: string | Uint8Array;
	cites: number[];
	at: number;
	by: string;
	commit: string | null;
	deleted: boolean;
};

export type RecentMemoryRow = {
	id: number;
	topic: string;
	at: number;
	by: string;
	deleted: boolean;
};

export type WriteTopicArgs = {
	topic: unknown;
	text?: string | Uint8Array;
	cites?: unknown;
	by: string | number;
	base?: number | null;
	at?: number;
	commit?: string | null;
	deleted?: boolean;
};

export type WriteTopicResult = { version: number; topic: string; conflict?: false } | { conflict: true; version: number | null; topic?: undefined };

export type MemoryToolArgs = {
	list?: boolean;
	read?: string;
	search?: string;
	write?: { topic: string; text: string; cites?: unknown };
	delete?: string;
	cites?: unknown;
	history?: string;
};

export const ensureMemory = (db: DatabaseSync): void =>
	db.exec(`CREATE TABLE IF NOT EXISTS memory (
		id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, text NOT NULL, cites TEXT NOT NULL DEFAULT '[]',
		at INTEGER NOT NULL, by TEXT NOT NULL, "commit" TEXT, deleted INTEGER NOT NULL DEFAULT 0);
	CREATE INDEX IF NOT EXISTS memory_by_topic ON memory (topic, id);`);

const dbs = new Map<string, DatabaseSync>();
// The memory table of <home>/log.sqlite (LOG_HOME picks the home), opened once per home.
export const memoryDb = (home = logHome()): DatabaseSync => {
	let db = dbs.get(home);
	if (!db) {
		db = new DatabaseSync(`${home}/log.sqlite`, { timeout: 5000 });
		ensureMemory(db);
		dbs.set(home, db);
	}
	return db;
};
export const openMemory = (dbPath: string): DatabaseSync => {
	const db = new DatabaseSync(dbPath, { timeout: 5000 });
	ensureMemory(db);
	return db;
};

// A topic name: "me/x", "memory:me/x", "me/x.md" → "me/x"; null when it isn't one (empty, absolute, "..", a dot part).
export const topicOf = (raw: unknown): string | null => {
	const t = String(raw ?? "")
		.trim()
		.replace(/^memory:/, "")
		.replace(/\.md$/, "");
	if (!t || t.length > 200 || !/^[\w.-]+(\/[\w.-]+)*$/.test(t)) return null;
	if (t.split("/").some((s) => s.startsWith("."))) return null;
	return t;
};
export const stringOf = (text: unknown): string => (typeof text === "string" ? text : text instanceof Uint8Array ? Buffer.from(text).toString("utf8") : String(text ?? ""));

const row = (r: RawMemoryRow | undefined): MemoryRow | undefined =>
	r ? { ...r, cites: JSON.parse(r.cites || "[]") as number[], deleted: Boolean(r.deleted) } : undefined;

// The newest version of topic (deleted or not), or undefined.
export const newest = (db: DatabaseSync, topic: string): MemoryRow | undefined =>
	row(db.prepare(`SELECT id, topic, text, cites, at, by, "commit", deleted FROM memory WHERE topic = ? ORDER BY id DESC LIMIT 1`).get(topic) as unknown as RawMemoryRow | undefined);
// The live version of topic, or null.
export const readTopic = (db: DatabaseSync, topic: string): MemoryRow | null => {
	const r = newest(db, topic);
	return r && !r.deleted ? r : null;
};
// Every live topic, by name: { id, topic, text, cites, at, by, commit }.
export const liveTopics = (db: DatabaseSync): MemoryRow[] =>
	(db
		.prepare(
			`SELECT m.id, m.topic, m.text, m.cites, m.at, m.by, m."commit", m.deleted FROM memory m
			 WHERE m.id = (SELECT max(n.id) FROM memory n WHERE n.topic = m.topic) AND m.deleted = 0 ORDER BY m.topic`,
		)
		.all() as unknown as RawMemoryRow[])
		.map((r) => row(r)!);
// Every version of topic, oldest first.
export const topicHistory = (db: DatabaseSync, topic: string): MemoryRow[] =>
	(db.prepare(`SELECT id, topic, text, cites, at, by, "commit", deleted FROM memory WHERE topic = ? ORDER BY id`).all(topic) as unknown as RawMemoryRow[]).map((r) => row(r)!);
// The newest rows, newest first (the Memory window's recent changes).
export const recent = (db: DatabaseSync, n = 5): RecentMemoryRow[] =>
	(db.prepare(`SELECT id, topic, at, by, deleted FROM memory ORDER BY id DESC LIMIT ?`).all(n) as unknown as Array<{ id: number; topic: string; at: number; by: string; deleted: number }>).map(
		(r) => ({ ...r, deleted: Boolean(r.deleted) }),
	);
export const hasRows = (db: DatabaseSync): boolean => Boolean(db.prepare("SELECT 1 AS x FROM memory LIMIT 1").get());

// cites as entry ids: numbers or "e123"/"123" strings; each must be an entry of log.sqlite. Throws otherwise.
const citesOf = (db: DatabaseSync, cites: unknown): number[] => {
	if (cites === undefined || cites === null) return [];
	if (!Array.isArray(cites)) throw new Error("memory: cites is a list of entry ids");
	const ids = cites.map((c) => {
		const n = typeof c === "number" ? c : Number(/^e?(\d+)$/.exec(String(c).trim())?.[1]);
		if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`memory: ${JSON.stringify(c)} is not an entry id`);
		return n;
	});
	const has = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'entries'").get();
	if (has) for (const id of ids) if (!db.prepare("SELECT 1 AS x FROM entries WHERE id = ?").get(id)) throw new Error(`memory: no entry ${id} in log.sqlite`);
	return [...new Set(ids)];
};

const writeListeners = new Set<(topic: string, version: number) => void>();
export const onTopicWrite = (fn: (topic: string, version: number) => void): (() => void) => {
	writeListeners.add(fn);
	return () => {
		writeListeners.delete(fn);
	};
};

// Append a version. by: a thread id, "max" or "import". A write with no cites is refused unless by is "max" or
// "import" (a delete may go without: its history stays). base (optional): the version id the writer read (null for a new topic); a different live version is a
// conflict ({ conflict, version }). Returns { version, topic } or { conflict: true, version }.
export const writeTopic = (
	db: DatabaseSync,
	{ topic: raw, text, cites, by, base, at = Date.now(), commit = null, deleted = false }: WriteTopicArgs,
): WriteTopicResult => {
	const topic = topicOf(raw);
	if (!topic) throw new Error(`memory: ${JSON.stringify(raw)} is not a topic (like me/preferences)`);
	if (!by) throw new Error("memory: by is required");
	const ids = citesOf(db, cites);
	if (!ids.length && !deleted && by !== "max" && by !== "import") throw new Error("memory: a write needs cites, the entry ids it rests on (the user's message, usually)");
	if (!deleted) {
		if (typeof text !== "string" && !(text instanceof Uint8Array)) throw new Error("memory: text is a string");
		if (typeof text === "string" && text.length > MAX_TEXT) throw new Error(`memory: ${topic} is ${text.length} characters; the limit is ${MAX_TEXT}`);
	}
	const live = readTopic(db, topic);
	if (base !== undefined && (live?.id ?? null) !== (base ?? null)) return { conflict: true, version: live?.id ?? null };
	if (deleted && !live && by !== "import") throw new Error(`memory: no live topic ${topic} to delete`);
	const r = db
		.prepare(`INSERT INTO memory (topic, text, cites, at, by, "commit", deleted) VALUES (?, ?, ?, ?, ?, ?, ?)`)
		.run(topic, deleted ? "" : (text ?? ""), JSON.stringify(ids), at, String(by), commit, deleted ? 1 : 0);
	const version = Number(r.lastInsertRowid);
	for (const fn of writeListeners) {
		try {
			fn(topic, version);
		} catch {}
	}
	return { version, topic };
};
export const deleteTopic = (db: DatabaseSync, { topic, cites, by, at }: { topic: unknown; cites?: unknown; by: string | number; at?: number }): WriteTopicResult =>
	writeTopic(db, { topic, cites, by, at, deleted: true });

// Live topics whose name or text holds q (case-insensitive): [{ topic, lines: matching lines (at most 5) }].
export const searchTopics = (db: DatabaseSync, q: unknown): Array<{ topic: string; lines: string[] }> => {
	const needle = String(q ?? "").toLowerCase();
	if (!needle) return [];
	const out: Array<{ topic: string; lines: string[] }> = [];
	for (const t of liveTopics(db)) {
		const text = stringOf(t.text);
		const lines = text.split("\n").filter((l) => l.toLowerCase().includes(needle));
		if (lines.length || t.topic.toLowerCase().includes(needle)) out.push({ topic: t.topic, lines: lines.slice(0, 5).map((l) => l.slice(0, 300)) });
	}
	return out;
};

const tokens = (s: string): number => Math.ceil(s.length / 4);
const when = (at: number): string => new Date(at).toISOString().slice(0, 16).replace("T", " ");

// tools.memory: script-only (callers: ["tools"]), in every thread; by is the calling thread's id.
export const memoryTool = ({ db }: { db: DatabaseSync }) =>
	defineTool({
		name: "memory",
		callers: ["tools"],
		subject: (rawArgs: unknown, outcome?: { structuredOutput?: unknown }): Record<string, string | number> => {
			const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as MemoryToolArgs;
			const out = outcome?.structuredOutput as { version?: unknown } | undefined;
			const ver = typeof out?.version === "number" ? out.version : undefined;
			if (args.write?.topic) return { action: "write", topic: String(args.write.topic), ...(ver !== undefined ? { version: ver } : {}) };
			if (args.read) return { action: "read", topic: String(args.read), ...(ver !== undefined ? { version: ver } : {}) };
			if (args.search) return { action: "search", query: String(args.search).slice(0, 80) };
			if (args.delete) return { action: "delete", topic: String(args.delete), ...(ver !== undefined ? { version: ver } : {}) };
			if (args.history) return { action: "history", topic: String(args.history) };
			return { action: "list" };
		},
		description:
			"Long-term memory: the `memory` table in log.sqlite, one row per version of a topic (like me/preferences), every version kept. " +
			"One action per call: { list } the live topics; { read: topic } its text; { search: text } live topics holding it; " +
			"{ write: { topic, text, cites } } a new version (text whole; cites: the entry ids it rests on, required); " +
			"{ delete: topic, cites? }; { history: topic } every version, newest first.",
		parameters: {
			type: "object",
			properties: {
				list: { type: "boolean" },
				read: { type: "string" },
				search: { type: "string" },
				write: {
					type: "object",
					properties: { topic: { type: "string" }, text: { type: "string" }, cites: { type: "array", items: { type: "integer" }, description: "log.sqlite entry ids" } },
					required: ["topic", "text", "cites"],
					additionalProperties: false,
				},
				delete: { type: "string" },
				cites: { type: "array", items: { type: "integer" } },
				history: { type: "string" },
			},
			additionalProperties: false,
		},
		structuredOutputSchema: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["list", "read", "search", "write", "delete", "history"] },
				topic: { type: "string" },
				version: { type: "integer" },
				found: { type: "boolean" },
				text: { type: "string" },
				cites: { type: "array", items: { type: "integer" } },
				by: { type: "string" },
				at: { type: "number" },
				topics: { type: "array", items: { type: "object" } },
				hits: { type: "array", items: { type: "object" } },
				versions: { type: "array", items: { type: "object" } },
			},
			required: ["action"],
			additionalProperties: false,
		},
		execute: async (rawArgs, api) => {
			const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as MemoryToolArgs;
			const r = runMemoryStructured(db, args, String(api.conversationId));
			return { output: [{ type: "text" as const, text: r.text }], structuredOutput: r.structured };
		},
	});

export const runMemoryStructured = (db: DatabaseSync, args: MemoryToolArgs = {}, by: string | number = ""): { text: string; structured: JsonObject } => {
	const need = (raw: unknown): string => {
		const t = topicOf(raw);
		if (!t) throw new Error(`memory: ${JSON.stringify(raw)} is not a topic (like me/preferences)`);
		return t;
	};
	if (args.write) {
		const { topic, text, cites } = args.write;
		const r = writeTopic(db, { topic, text, cites, by, base: undefined });
		if (r.conflict) throw new Error(`memory: conflict writing ${topic}`);
		return { text: `wrote ${r.topic} (version ${r.version})`, structured: { action: "write", topic: r.topic, version: r.version } };
	}
	if (args.delete !== undefined) {
		const r = deleteTopic(db, { topic: need(args.delete), cites: args.cites, by, at: undefined });
		if (r.conflict) throw new Error("memory: conflict deleting topic");
		return { text: `deleted ${r.topic} (version ${r.version}; its history is kept)`, structured: { action: "delete", topic: r.topic, version: r.version } };
	}
	if (args.read !== undefined) {
		const topic = need(args.read);
		const t = readTopic(db, topic);
		if (!t) return { text: `no live topic ${topic} (try { list } or { search })`, structured: { action: "read", topic, found: false } };
		const body = stringOf(t.text);
		return {
			text: `${t.topic} (version ${t.id}, ${when(t.at)} by ${t.by}${t.cites.length ? `, cites ${t.cites.map((c) => `e${c}`).join(" ")}` : ""}):\n${body}`,
			structured: { action: "read", topic: t.topic, found: true, version: t.id, text: body, cites: t.cites, by: String(t.by), at: t.at },
		};
	}
	if (args.history !== undefined) {
		const topic = need(args.history);
		const vs = topicHistory(db, topic).reverse();
		if (!vs.length) return { text: `no topic ${topic}`, structured: { action: "history", topic, versions: [] } };
		let budget = 20_000;
		const text = vs
			.map((v) => {
				const head = `--- version ${v.id}, ${when(v.at)} by ${v.by}${v.commit ? ` (git ${v.commit.slice(0, 8)})` : ""}${v.cites.length ? `, cites ${v.cites.map((c) => `e${c}`).join(" ")}` : ""}${v.deleted ? ": deleted" : ""}`;
				if (v.deleted) return head;
				const s = stringOf(v.text);
				if (budget < s.length) return `${head} (${s.length} characters, not shown)`;
				budget -= s.length;
				return `${head}\n${s}`;
			})
			.join("\n");
		return {
			text,
			structured: { action: "history", topic, versions: vs.map((v) => ({ version: v.id, at: v.at, by: String(v.by), deleted: v.deleted, cites: v.cites })) },
		};
	}
	if (args.search !== undefined) {
		const hits = searchTopics(db, args.search);
		return {
			text: hits.length ? hits.map((h) => `${h.topic}${h.lines.length ? `\n  ${h.lines.join("\n  ")}` : ""}`).join("\n") : `nothing holds ${JSON.stringify(args.search)}`,
			structured: { action: "search", hits: hits.map((h) => ({ topic: h.topic, lines: h.lines })) },
		};
	}
	if (args.list) {
		const ts = liveTopics(db);
		return {
			text: ts.length ? ts.map((t) => `${t.topic}  ~${tokens(stringOf(t.text))} tokens, ${when(t.at)} by ${t.by}`).join("\n") : "(no topics)",
			structured: { action: "list", topics: ts.map((t) => ({ topic: t.topic, tokens: tokens(stringOf(t.text)), at: t.at, by: String(t.by) })) },
		};
	}
	throw new Error("memory: one of list, read, search, write, delete, history");
};
