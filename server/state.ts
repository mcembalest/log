// The state log keeps outside its conversations, in log.sqlite's
// table `log_state`, not in side files under ~/.log. Like `keys` (keys.ts) and `listeners` (listeners.ts) it is a
// plain table beside pi-durable's own, not a pi-durable document: these stores belong to the server, not to one
// conversation, several are read and written synchronously before the Session opens (heal.ts) or from other processes
// (workers/gws-guard, usage/*.mjs), and none needs a commit with entries.
//
//   log_state(store, key, value, at)   value is JSON; at is ms when written
//
// Three shapes:
//   a document  one row, key "": getDoc(store) / setDoc(store, value) replace it whole (heal, night, shares, …)
//   records     one row per key: get(store, key) / set(store, key, value) (standing: one per thread)
//   a log       one row per line, key a 12-digit sequence: append(store, value) / lines(store) (use, usage, feedback, …)
//
// The files these stores lived in are imported once by scripts/one-record.ts and renamed <name>.migrated.
import { DatabaseSync } from "node:sqlite";
import { logHome } from "./home.ts";

const dbs = new Map<string, DatabaseSync>();
export const stateDb = (home = logHome()): any => {
	let db = dbs.get(home);
	if (!db) {
		db = new DatabaseSync(`${home}/log.sqlite`, { timeout: 5000 });
		db.exec(`CREATE TABLE IF NOT EXISTS log_state (
			store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (store, key))`);
		dbs.set(home, db);
	}
	return db;
};

// A record by key ("" is a store's one document).
export const get = (store: string, key: string, fallback?: any, home?: string): any => {
	const r = stateDb(home).prepare("SELECT value FROM log_state WHERE store = ? AND key = ?").get(store, key) as { value: string } | undefined;
	return r ? JSON.parse(r.value) : fallback;
};
export const set = (store: string, key: string, value: unknown, home?: string, at = Date.now()): void =>
	void stateDb(home).prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(store, key, JSON.stringify(value), at);
const tx = (db: DatabaseSync, fn: () => void): void => {
	db.exec("BEGIN IMMEDIATE");
	try {
		fn();
		db.exec("COMMIT");
	} catch (e) {
		db.exec("ROLLBACK");
		throw e;
	}
};
export const getDoc = (store: string, fallback?: any, home?: string): any => get(store, "", fallback, home);
export const setDoc = (store: string, value: unknown, home?: string, at?: number): void => set(store, "", value, home, at);
const APPEND = `INSERT INTO log_state (store, key, value, at)
	SELECT ?1, printf('%012d', coalesce(CAST(max(key) AS INTEGER), 0) + 1), ?2, ?3 FROM log_state WHERE store = ?1`;
export const append = (store: string, value: unknown, home?: string, at = Date.now()): void =>
	void stateDb(home).prepare(APPEND).run(store, JSON.stringify(value), at);
// Compare and append in one SQLite statement, including the empty log (generation 0).
export const appendIfCurrent = (store: string, expected: number, value: unknown, home?: string): boolean =>
	stateDb(home).prepare(APPEND + " HAVING coalesce(CAST(max(key) AS INTEGER), 0) = ?4")
		.run(store, JSON.stringify(value), Date.now(), expected).changes === 1;
// Several lines in one transaction.
export const appendAll = (store: string, values: readonly unknown[], home?: string, at = Date.now()): void => {
	const db = stateDb(home);
	const st = db.prepare(APPEND);
	tx(db, () => {
		for (const v of values) st.run(store, JSON.stringify(v), at);
	});
};
// Many records, [store, key, value] each, in one transaction.
export const setMany = (rows: readonly [string, string, unknown][], home?: string, at = Date.now()): void => {
	const db = stateDb(home);
	const st = db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)");
	tx(db, () => {
		for (const [store, key, value] of rows) st.run(store, key, JSON.stringify(value), at);
	});
};
// Every record of a store, [key, value] each, by key.
export const entries = (store: string, home?: string): [string, any][] =>
	(stateDb(home).prepare("SELECT key, value FROM log_state WHERE store = ? ORDER BY key").all(store) as { key: string; value: string }[]).map((r) => [
		r.key,
		JSON.parse(r.value),
	]);
export const del = (store: string, key: string, home?: string): void =>
	void stateDb(home).prepare("DELETE FROM log_state WHERE store = ? AND key = ?").run(store, key);
// A store's records as one object, key -> value: for stores that are maps.
export const byKey = (store: string, home?: string): Record<string, any> => Object.fromEntries(entries(store, home));
export const clear = (store: string, home?: string): void => void stateDb(home).prepare("DELETE FROM log_state WHERE store = ?").run(store);

// A log's newest sequence number (its line count), 0 when empty.
export const lastKey = (store: string, home?: string): number =>
	Number((stateDb(home).prepare("SELECT max(key) AS k FROM log_state WHERE store = ?").get(store) as { k?: string | number | null } | undefined)?.k ?? 0);
// A log's lines, oldest first; `after`: only those written after that ms.
export const lines = (store: string, home?: string, { after = -1 }: { after?: number } = {}): any[] =>
	(stateDb(home).prepare("SELECT value FROM log_state WHERE store = ? AND at > ? ORDER BY key").all(store, after) as { value: string }[]).map((r) =>
		JSON.parse(r.value),
	);

// `bun state.ts get <store>` prints a document (a log: its lines); `bun state.ts set <store> '<json>'` replaces one,
// for the stores people set by hand (night, pdf). LOG_HOME picks the home.
if (import.meta.url === `file://${process.argv[1]}`) {
	const [cmd, store, json] = process.argv.slice(2);
	if (cmd === "set" && store && json) setDoc(store, JSON.parse(json));
	else if (cmd === "get" && store) {
		const doc = getDoc(store, undefined);
		console.log(JSON.stringify(doc !== undefined ? doc : lines(store), null, 1));
	} else console.log("usage: bun state.ts get <store> | set <store> '<json>'"), (process.exitCode = 2);
}
