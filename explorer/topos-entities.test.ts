// Organigram, Timeweave and Timewire must agree on every device, account, organ and thread, by name and by count.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { closeEventIndexes } from "./event-index.ts";
import { clearTimewireCache, timewire } from "./timewire.ts";
import { sourceBook, toposEntities } from "./topos-entities.ts";
import { weave } from "./weave.ts";

const T0 = Date.parse("2026-12-01T12:00:00Z");
const DAY = 86_400_000;

const within = async (work: (at: { home: string; dbPath: string; add: (thread: number, record: unknown) => void }) => Promise<void>) => {
	const home = mkdtempSync(join(tmpdir(), "log-topos-test-"));
	mkdirSync(join(home, "instance"));
	writeFileSync(
		join(home, "instance", "mesh.json"),
		JSON.stringify({
			accounts: [
				{ id: "gpt-work", clientId: "gpt", label: "GPT Work", kind: "mcp" },
				{ id: "models", label: "Models", kind: "host" },
				{ id: "claude-home", label: "Claude Home", kind: "unconnected" },
			],
			devices: [
				{
					id: "dev-host",
					label: "Mini",
					role: "server",
					links: [
						{ to: "log-web", kind: "direct" },
						{ to: "gpt-work", kind: "device" },
						{ to: "gpt", kind: "device" },
						{ to: "models", kind: "device" },
						{ to: "nobody", kind: "device" },
					],
				},
				{ id: "dev-laptop", label: "Laptop", links: [] },
				{ id: "dev-phone", label: "Phone", links: [{ to: "mesh", kind: "pwa" }] },
			],
		}),
	);
	writeFileSync(join(home, "mcp-grants.json"), JSON.stringify([{ app: "gpt", threads: "*", send: "*" }, { app: "newcomer", threads: [1], send: [1] }]));
	const dbPath = join(home, "log.sqlite");
	const db = new DatabaseSync(dbPath);
	db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, commit_seq INTEGER NOT NULL, record TEXT NOT NULL)");
	let id = 0;
	const add = (thread: number, record: unknown) => db.prepare("INSERT INTO entries VALUES (?, ?, ?, ?)").run(++id, thread, id, JSON.stringify(record));
	try {
		await work({ home, dbPath, add });
	} finally {
		closeEventIndexes();
		clearTimewireCache();
		db.close();
		rmSync(home, { recursive: true, force: true });
	}
};

test("every Topos view gets the same devices, accounts, organs and threads", () =>
	within(async ({ home, dbPath, add }) => {
		const from = (name: string | null, at: number) => ({ kind: "log.user", data: { at, text: "hi", ...(name ? { from: name } : {}) } });
		add(1, from("iPhone", T0));
		add(1, from("Someone’s MacBook Pro (2)", T0 + 1));
		add(1, from("Mac (menu bar)", T0 + DAY));
		add(1, from("mini", T0 + DAY + 1));
		add(20, from("recorder", T0 + DAY));
		add(20, from("Kitchen display", T0 + DAY));
		add(20, from(null, T0 + DAY));
		add(20, from("100.64.0.9", T0 + 2 * DAY));
		add(20, { kind: "pi.assistant", model: [{ role: "assistant", timestamp: T0 + 2 * DAY }] });
		add(30, { kind: "log.third", data: { at: T0 + DAY, by: "MCP app gpt / send", text: "x" } });
		add(30, { kind: "log.third", data: { at: T0 + DAY, by: "MCP app retired / send", text: "x" } });
		add(77, { kind: "log.third", data: { at: T0 + DAY, from: 20, text: "x" } });

		const organs = { room: 10, log: 20 };
		const input = {
			dbPath, home, organs, root: 1, now: T0 + 3 * DAY,
			rooms: [{ id: 1, title: "main chat" }, { id: 10, title: "Organs" }],
			items: [{ id: 20, title: "the design memo", home: 10 }, { id: 30, title: "Not an organ", home: 10 }, { id: 40, title: "Quiet", home: 1 }],
		};
		const list = await toposEntities(input);
		const inWeave = await weave({ ...input, todos: [] });
		const inWire = await timewire({ ...input, tz: "UTC", persist: false });

		assert.deepEqual(
			list.sources.map((s) => [s.key, s.label, s.status, s.total]),
			[
				["device:dev-host", "Mini", "active", 2],
				["device:dev-laptop", "Laptop", "active", 1],
				["device:dev-phone", "Phone", "active", 1],
				["device:kitchen-display", "Kitchen display", "active", 1],
				["device:recorder", "Voice recorder", "active", 1],
				["device:unnamed", "Unnamed device", "active", 2],
				["app:gpt", "GPT Work", "active", 1],
				["app:models", "Models", "host", 0],
				["app:claude-home", "Claude Home", "unconnected", 0],
				["app:newcomer", "newcomer", "active", 0],
				["app:retired", "retired", "past", 1],
			],
		);
		// Devices reach threads through Log web and the accounts they sign in to, as Organigram draws them.
		assert.deepEqual(
			list.sources.filter((s) => s.kind === "device").map((s) => [s.key, s.routes]),
			[
				["device:dev-host", [{ to: "web:log", kind: "web" }, { to: "app:gpt", kind: "account" }, { to: "app:models", kind: "account" }]],
				["device:dev-laptop", []],
				["device:dev-phone", [{ to: "web:log", kind: "web" }]],
				["device:kitchen-display", [{ to: "web:log", kind: "web" }]],
				["device:recorder", [{ to: "web:log", kind: "web" }]],
				["device:unnamed", [{ to: "web:log", kind: "web" }]],
			],
		);
		assert.ok(list.sources.filter((s) => s.kind === "account").every((s) => s.routes === undefined));
		const tally = (pairs: Array<[number | string, number]>) => {
			const out: Record<string, number> = {};
			for (const [who, n] of pairs) if (typeof who === "string") out[who] = (out[who] ?? 0) + n;
			return out;
		};
		const expected = Object.fromEntries(list.sources.filter((s) => s.total).map((s) => [s.key, s.total]));
		assert.deepEqual(tally(inWeave.links.map((l) => [l.from, 1])), expected);
		assert.deepEqual(tally(inWire.links.map((l) => [l.from, l.count])), expected);
		for (const s of list.sources) assert.equal(s.hours.reduce((n, v, i) => n + (i % 2 ? v : 0), 0), s.total);

		const active = list.threads.filter((t) => t.total > 0);
		const names = active.map((t) => [t.id, t.title, t.total]).sort((a, b) => Number(a[0]) - Number(b[0]));
		assert.deepEqual(names, [[1, "Main", 4], [20, "Log", 5], [30, "Not an organ", 2], [77, "#77", 1]]);
		const byId = <T extends { id: number; title: string }>(rows: T[], total: (t: T) => number) =>
			rows.map((t) => [t.id, t.title, total(t)] as const).filter((r) => r[2]).sort((a, b) => a[0] - b[0]);
		assert.deepEqual(byId(inWeave.threads, (t) => t.hours.reduce((n, v, i) => n + (i % 3 ? v : 0), 0)), names);
		assert.deepEqual(byId(inWire.threads, (t) => t.total), names);

		// The room organs share is a folder, and a thread beside them in it is not an organ.
		assert.deepEqual(list.organs, [{ role: "log", id: 20, label: "Log" }]);
		assert.deepEqual(list.threads.filter((t) => t.organ).map((t) => t.id), [20]);
		assert.deepEqual(inWire.threads.filter((t) => t.isOrgan).map((t) => t.id), [20]);
		assert.equal(list.threads.find((t) => t.id === 40)?.total, 0);
	}));

test("a new install has no configured devices or accounts, only what wrote to it", () => {
	const book = sourceBook();
	assert.equal(book.sources.length, 0);
	assert.equal(book.meet("dev:Pixel 9"), "device:phone");
	assert.equal(book.meet("dev:"), "device:unnamed");
	assert.equal(book.keyOf("app:somebody"), "app:somebody");
	assert.deepEqual(book.sources.map((s) => [s.label, s.status]), [["Phone", "active"], ["Unnamed device", "active"]]);
});
