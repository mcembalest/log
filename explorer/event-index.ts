// The shared message index: one narrow row per message (thread, time, kind), kept in <home>/event-index.sqlite beside
// log.sqlite. Reading times out of whole entry records costs about a second a week of history; this costs milliseconds.
// It is derived data: deleting the file, or restoring log.sqlite under it, only means it is built again.
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = 2;
/** Entry ids read per transaction; Log answers other requests between pages. */
const PAGE_IDS = 2_000;
/** 2000-01-01: ignores corrupt and epoch-0 timestamps. */
export const MIN_VALID_MS = 946_684_800_000;
export const HOUR_MS = 3_600_000;
export const ASSISTANT = 2;
/** Prefix of a sender that is one of the user's devices: the name it sent, as recorded. */
export const DEVICE_REF = "dev:";
const KINDS = ["log.user", "pi.user", "pi.assistant", "log.third", "log.event"];

const ART_BY_RE = /^(?:artifact|room)\s+(\d+)/;
const MCP_BY_RE = /^MCP app\s+([^\s/]+)/i;
const MAIL_HEADER_RE = /third person: from (?:(?:artifact|room) (\d+)|(log \(main chat\))|MCP app ([^\s/,\]]+))/g;

/** Who wrote a delivered message: a thread id, or the grant id of an MCP app. */
export type Writer = { thread: number } | { app: string };

/** The writer named by a record's `by`, or null when it is neither a thread nor an app. */
export const writerOf = (by: string, root: number): Writer | null => {
	const art = ART_BY_RE.exec(by);
	if (art) return Number(art[1]) > 0 ? { thread: Number(art[1]) } : null;
	if (by.startsWith("log (main chat)")) return { thread: root };
	const app = MCP_BY_RE.exec(by);
	return app ? { app: app[1] } : null;
};

/** Every writer of a log.third record. Bundled mail names one per message, in the headers of its text. */
export const writersOf = (from: unknown, by: unknown, mailText: unknown, root: number): Writer[] => {
	if (typeof from === "number" && Number.isInteger(from) && from > 0) return [{ thread: from }];
	if (typeof by !== "string" || !by) return [];
	if (by !== "mail" || typeof mailText !== "string") {
		const one = writerOf(by, root);
		return one ? [one] : [];
	}
	return [...mailText.matchAll(MAIL_HEADER_RE)].flatMap((m): Writer[] =>
		m[1] ? (Number(m[1]) > 0 ? [{ thread: Number(m[1]) }] : []) : m[2] ? [{ thread: root }] : [{ app: m[3] }],
	);
};

export const cleanPreview = (raw: unknown): string => {
	const s = String(raw ?? "")
		.slice(0, 600)
		.replace(/^\[[^\]]*third person[^\]]*\]\s*/i, "")
		.replace(/^\((?:ask|report|fyi)\)\s*/i, "")
		.replace(/\s+/g, " ")
		.trim();
	return s.length > 96 ? `${s.slice(0, 95)}…` : s;
};

type EntryRow = {
	id: number;
	thread: number;
	seq: number;
	kind: string;
	at: unknown;
	from_id: unknown;
	by_str: string | null;
	data_kind: string | null;
	letters: string | null;
	txt: string | null;
};
type Letter = { from?: unknown; by?: unknown; kind?: unknown; at?: unknown; text?: unknown; bbId?: unknown };
type LinkRow = { at: number; from: string; kind: string; preview: string; bb: number | null };

const lettersOf = (raw: string | null): Letter[] => {
	if (!raw) return [];
	try {
		const list: unknown = JSON.parse(raw);
		return Array.isArray(list) ? list.filter((l): l is Letter => !!l && typeof l === "object") : [];
	} catch {
		return [];
	}
};

const linksOf = (r: EntryRow, at: number, root: number): LinkRow[] => {
	if (r.kind === "log.user") return [{ at, from: `${DEVICE_REF}${typeof r.from_id === "string" ? r.from_id : ""}`, kind: "direct", preview: cleanPreview(r.txt), bb: null }];
	if (r.kind !== "log.third") return [];
	const row = (w: Writer, kind: unknown, text: unknown, bb: unknown): LinkRow[] =>
		"thread" in w && w.thread === r.thread
			? []
			: [{ at, from: "app" in w ? `app:${w.app}` : String(w.thread), kind: String(kind ?? "tell"), preview: cleanPreview(text), bb: typeof bb === "number" ? bb : null }];
	const letters = lettersOf(r.letters);
	if (letters.length) return letters.flatMap((l) => writersOf(l.from, l.by, null, root).flatMap((w) => row(w, l.kind ?? r.data_kind, l.text, l.bbId)));
	const writers = writersOf(r.from_id, r.by_str, r.txt, root);
	return writers.flatMap((w) => row(w, r.data_kind, writers.length === 1 ? r.txt : "", null));
};

const READ_PAGE = `SELECT id, conversation_id AS thread, commit_seq AS seq,
		json_extract(record, '$.kind') AS kind,
		coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.at'), json_extract(record, '$.model[0].timestamp')) AS at,
		json_extract(record, '$.data.from') AS from_id,
		json_extract(record, '$.data.by') AS by_str,
		json_extract(record, '$.data.kind') AS data_kind,
		CASE WHEN json_extract(record, '$.kind') = 'log.third' THEN json_extract(record, '$.data.letters') END AS letters,
		CASE WHEN json_extract(record, '$.kind') IN ('log.third', 'log.user') THEN json_extract(record, '$.data.text') END AS txt
	FROM entries
	WHERE id > ? AND id <= ? AND json_extract(record, '$.kind') IN (${KINDS.map((k) => `'${k}'`).join(",")})
	ORDER BY id`;

const TABLES = `
	CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
	CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL, thread INTEGER NOT NULL, at INTEGER NOT NULL, kind INTEGER NOT NULL);
	CREATE INDEX IF NOT EXISTS events_by_time ON events (at, thread, kind);
	CREATE TABLE IF NOT EXISTS hours (thread INTEGER NOT NULL, hour INTEGER NOT NULL, received INTEGER NOT NULL, written INTEGER NOT NULL, PRIMARY KEY (thread, hour)) WITHOUT ROWID;
	CREATE TABLE IF NOT EXISTS written (thread INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS links (entry INTEGER NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, from_ref TEXT NOT NULL, to_thread INTEGER NOT NULL, kind TEXT NOT NULL, preview TEXT NOT NULL, seq INTEGER NOT NULL, bb INTEGER, PRIMARY KEY (entry, n)) WITHOUT ROWID;
	CREATE INDEX IF NOT EXISTS links_by_time ON links (at);`;
const WIPE = ["events", "hours", "written", "links", "meta"].map((t) => `DROP TABLE IF EXISTS ${t};`).join("");

const breathe = () => new Promise<void>((done) => setImmediate(done));

export class EventIndex {
	readonly db: DatabaseSync;
	private readonly source: string;
	private readonly root: number;
	private running: Promise<void> | undefined;

	constructor(source: string, file: string, root = 1) {
		this.source = source;
		this.root = root;
		this.db = openStore(file);
	}

	/** Catch up with log.sqlite. Calls while one is running share it. */
	follow(): Promise<void> {
		return (this.running ??= this.catchUp().finally(() => (this.running = undefined)));
	}

	close(): void {
		this.db.close();
	}

	private meta(k: string): string | undefined {
		return (this.db.prepare("SELECT v FROM meta WHERE k = ?").get(k) as { v: string } | undefined)?.v;
	}

	private transact(work: () => void): void {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			work();
			this.db.exec("COMMIT");
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
	}

	private async catchUp(): Promise<void> {
		const src = new DatabaseSync(this.source, { readOnly: true, timeout: 5000 });
		try {
			const anchorAt = src.prepare("SELECT conversation_id || ':' || commit_seq AS a FROM entries WHERE id = ?");
			const anchorOf = (id: number) => (anchorAt.get(id) as { a: string } | undefined)?.a;
			const { lo, hi } = src.prepare("SELECT (SELECT min(id) FROM entries) AS lo, (SELECT max(id) FROM entries) AS hi").get() as { lo: number | null; hi: number | null };
			const last = Number(this.meta("last") ?? 0);
			// A restored or replaced log.sqlite no longer holds the entry this index ended on.
			if (last > 0 && anchorOf(last) !== this.meta("anchor")) this.transact(() => this.db.exec(WIPE + TABLES + stamp));
			if (lo === null || hi === null) return;

			const read = src.prepare(READ_PAGE);
			const add = this.db.prepare("INSERT OR IGNORE INTO events (id, seq, thread, at, kind) VALUES (?, ?, ?, ?, ?)");
			const hour = this.db.prepare(
				"INSERT INTO hours VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET received = received + excluded.received, written = written + excluded.written",
			);
			const wrote = this.db.prepare("INSERT INTO written VALUES (?, ?) ON CONFLICT DO UPDATE SET seq = max(seq, excluded.seq)");
			const link = this.db.prepare("INSERT OR IGNORE INTO links VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
			const setMeta = this.db.prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)");
			const endOf = src.prepare("SELECT max(id) AS id FROM entries WHERE id > ? AND id <= ?");

			for (let from = Math.max(lo - 1, Number(this.meta("last") ?? 0)); from < hi; from += PAGE_IDS) {
				const to = Math.min(hi, from + PAGE_IDS);
				const rows = read.all(from, to) as EntryRow[];
				const end = (endOf.get(from, to) as { id: number | null }).id;
				if (end === null) continue;
				this.transact(() => {
					for (const r of rows) {
						if (typeof r.at !== "number" || !Number.isFinite(r.at) || r.at < MIN_VALID_MS) continue;
						const at = Math.floor(r.at);
						const kind = KINDS.indexOf(r.kind);
						// Only a new message is counted, so reading a page twice changes nothing.
						if (!add.run(r.id, r.seq, r.thread, at, kind).changes) continue;
						const out = kind === ASSISTANT ? 1 : 0;
						hour.run(r.thread, Math.floor(at / HOUR_MS), 1 - out, out);
						if (out) wrote.run(r.thread, r.seq);
						linksOf(r, at, this.root).forEach((l, n) => link.run(r.id, n, l.at, l.from, r.thread, l.kind, l.preview, r.seq, l.bb));
					}
					// Another process may already be further along.
					if (end > Number(this.meta("last") ?? 0)) {
						setMeta.run("last", String(end));
						setMeta.run("anchor", anchorOf(end) ?? "");
					}
				});
				if (to < hi) await breathe();
			}
		} finally {
			src.close();
		}
	}
}

const stamp = `INSERT OR REPLACE INTO meta VALUES ('schema', '${SCHEMA}');`;

const openStore = (file: string): DatabaseSync => {
	const open = (path: string) => {
		const db = new DatabaseSync(path, { timeout: 5000 });
		try {
			db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;" + TABLES);
			const schema = (db.prepare("SELECT v FROM meta WHERE k = 'schema'").get() as { v: string } | undefined)?.v;
			if (schema !== String(SCHEMA)) db.exec(`BEGIN IMMEDIATE; ${WIPE}${TABLES}${stamp} COMMIT;`);
			return db;
		} catch (e) {
			db.close();
			throw e;
		}
	};
	try {
		return open(file);
	} catch {
		// Read-only or damaged: this process keeps its own copy in memory.
		return open(":memory:");
	}
};

const indexes = new Map<string, EventIndex>();

export const eventIndexFor = (dbPath: string, root = 1, file = join(dirname(dbPath), "event-index.sqlite")): EventIndex => {
	const key = `${dbPath}\0${file}`;
	let index = indexes.get(key);
	if (!index) indexes.set(key, (index = new EventIndex(dbPath, file, root)));
	return index;
};

export const closeEventIndexes = (): void => {
	for (const index of indexes.values()) index.close();
	indexes.clear();
};
