// The pinned memory topics: rows of log.sqlite's `pins` table.
// path is the topic plus ".md" (me/preferences.md for the topic me/preferences, memtable.ts), as when topics were
// files. position orders them (the prompt takes them in order until the pin budget); `by` says who pinned;
// `scope` is NULL for global pins (every thread) or "room:<id>" (that room and all descendants via homePath).
//   pins(path PRIMARY KEY, position, at ms, by, scope)
//   bun ~/Code/log/memory/pins.ts add <topic> [--room <id>] | rm <topic> | list     (LOG_HOME picks the home)
import { logHome } from "../server/places.ts";
import { stateDb } from "../server/state.ts";

export type PinRow = { path: string; position: number; at: number; by: string; scope: string | null };

const ready = new Set<string>();
const db = (home = logHome()) => {
	const d = stateDb(home);
	if (!ready.has(home)) {
		d.exec("CREATE TABLE IF NOT EXISTS pins (path TEXT PRIMARY KEY, position INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, scope TEXT)");
		const cols = d.prepare("PRAGMA table_info(pins)").all() as { name: string }[];
		if (!cols.some((c) => c.name === "scope")) d.exec("ALTER TABLE pins ADD COLUMN scope TEXT");
		ready.add(home);
	}
	return d;
};

// All pin rows (global and scoped), in order.
export const pinRows = (home?: string): PinRow[] =>
	db(home).prepare("SELECT path, position, at, by, scope FROM pins ORDER BY position, path").all() as PinRow[];

// Global pinned paths (scope IS NULL), in order.
export const pinPaths = (home?: string): string[] =>
	(db(home)
		.prepare("SELECT path FROM pins WHERE scope IS NULL ORDER BY position, path")
		.all() as { path: string }[])
		.map((r) => r.path);

// Pinned paths in effect for a thread whose room ancestry matches `scopes` (e.g. ["room:1", "room:12"]).
export const pinPathsFor = (scopes: readonly string[], home?: string): string[] => {
	const set = new Set(scopes);
	return pinRows(home)
		.filter((r) => r.scope === null || set.has(r.scope))
		.map((r) => r.path);
};

// Pins path at the end (or updates its scope if already pinned). Returns whether the rows changed.
export const addPin = (path: string, by = "max", home?: string, at = Date.now(), scope: string | null = null) => {
	const d = db(home);
	const cur = d.prepare("SELECT scope FROM pins WHERE path = ?").get(path) as { scope: string | null } | undefined;
	if (cur) {
		if ((cur.scope ?? null) === (scope ?? null)) return false;
		return d.prepare("UPDATE pins SET scope = ?, at = ?, by = ? WHERE path = ?").run(scope ?? null, at, by, path).changes > 0;
	}
	return (
		d
			.prepare("INSERT INTO pins (path, position, at, by, scope) SELECT ?1, coalesce(max(position), 0) + 1, ?2, ?3, ?4 FROM pins")
			.run(path, at, by, scope ?? null).changes > 0
	);
};
export const removePin = (path: string, home?: string) => db(home).prepare("DELETE FROM pins WHERE path = ?").run(path).changes > 0;

if (import.meta.url === `file://${process.argv[1]}`) {
	const args = process.argv.slice(2);
	const [cmd, raw] = args;
	const roomIdx = args.indexOf("--room");
	const roomId = roomIdx >= 0 ? args[roomIdx + 1] : undefined;
	const scope = roomId && /^\d+$/.test(roomId) ? `room:${roomId}` : null;
	const { topicOf, readTopic, memoryDb } = await import("./memtable.ts");
	const topic = topicOf(raw);
	if (cmd === "list") console.log(pinRows().map((r) => (r.scope ? `${r.path}\t[${r.scope}]` : r.path)).join("\n"));
	else if ((cmd === "add" || cmd === "rm") && topic) {
		if (roomIdx >= 0 && !scope) (console.log("invalid --room id"), (process.exitCode = 2));
		else if (cmd === "add" && !readTopic(memoryDb(), topic)) (console.log(`no live topic ${topic} (tools.memory { list })`), (process.exitCode = 1));
		else {
			const changed = cmd === "add" ? addPin(`${topic}.md`, "agent", undefined, Date.now(), scope) : removePin(`${topic}.md`);
			console.log(`${cmd} ${topic}${scope ? ` (${scope})` : ""}: ${changed ? "done" : "no change"}`);
		}
	} else (console.log("usage: bun pins.ts add <topic> [--room <id>] | rm <topic> | list"), (process.exitCode = 2));
}
