// Synthetic Log for the Organigram MCP App: a made-up tree, organs and entries, no real home or data. Shared by
// server/mcp-organigram-app.test.ts and scripts/organigram-app-probe.ts.
import { DatabaseSync } from "node:sqlite";

export const FIXTURE_ORGANS = { log: 2, workers: 3, memory: 4, todos: 5, room: 20 };
export const fixtureTree = () => ({
	root: 1,
	rooms: [{ id: 20, title: "Organs", home: 1 }, { id: 9, title: "Project <b>&\"", home: 1 }, { id: 30, title: "hidden-room", home: 1 },
		{ id: 2, title: "log", home: 20 }, { id: 3, title: "workers", home: 20 }, { id: 4, title: "memory", home: 20 }, { id: 5, title: "todos", home: 20 }],
	artifacts: [{ id: 10, title: "plan", home: 9 }, { id: 31, title: "hidden-artifact", home: 30 }],
});
/** Every entry's text is a canary: none of it may reach an Organigram result. */
export const CANARY = "SECRET-MESSAGE thought device iphone grant";
export function fixtureDb(path = ":memory:") {
	const db = new DatabaseSync(path);
	db.exec(`CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, conversation_id, commit_seq, record)`);
	const put = db.prepare("INSERT INTO entries(conversation_id, commit_seq, record) VALUES (?, 1, ?)");
	for (const cid of [1, 1, 2, 3, 4, 5, 10, 10, 10, 31, 31]) put.run(cid, JSON.stringify({ kind: "log.user", text: CANARY }));
	return db;
}
