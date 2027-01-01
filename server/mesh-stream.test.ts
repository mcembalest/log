import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { change } from "./config.ts";
import { createMeshStream, entryToMeshEvent, parseThinking, parseThirdSender, readInstanceMesh, readMcpClients } from "./mesh-stream.ts";
import { adoptConfigInstance, forgetActiveConfigInstance, normalizeInstance } from "./instance-config.ts";
import {
	ROLES,
	membraneThreadsFor,
	organNamesFor,
	readMcpSendThreads,
	todoOrganThreadsFor,
} from "./organs.ts";

const makeTempHome = () => {
	const home = mkdtempSync(join(tmpdir(), "log-mesh-stream-"));
	const db = new DatabaseSync(join(home, "log.sqlite"));
	db.exec(`CREATE TABLE entries (
		id INTEGER PRIMARY KEY,
		conversation_id INTEGER NOT NULL,
		head INTEGER,
		commit_seq INTEGER NOT NULL,
		record TEXT NOT NULL
	);`);
	return { home, db, cleanup: () => { try { db.close(); } catch {} rmSync(home, { recursive: true, force: true }); } };
};

describe("mesh-stream", () => {
	it("extracts thinking headline and body cleanly", () => {
		const a = parseThinking("**Calibrating layout**\n\nChecking node positions and spacing.");
		assert.equal(a.headline, "Calibrating layout");
		assert.equal(a.text, "Checking node positions and spacing.");

		const b = parseThinking("Plain first line\nsecond line");
		assert.equal(b.headline, "Plain first line");
		assert.match(b.text, /second line/);
	});

	it("parses MCP, artifact, main chat, and worker senders", () => {
		assert.deepEqual(parseThirdSender(null, "MCP app loggpt / send", null), { from: "loggpt", kind: "mcp" });
		assert.deepEqual(parseThirdSender(17437, 'artifact 17437 "Log"', "report"), { from: "17437", kind: "report" });
		assert.deepEqual(parseThirdSender(null, "log (main chat)", "ask"), { from: "1", kind: "ask" });
		assert.deepEqual(parseThirdSender(null, "Rexcel jobs", null), { from: "rexcel", kind: "worker" });
	});

	it("redacts secrets/tokens when reading mcp-grants.json", () => {
		const { home, cleanup } = makeTempHome();
		try {
			const secretToken = "tok_super_secret_should_never_leak_99999";
			writeFileSync(
				join(home, "mcp-grants.json"),
				JSON.stringify([
					{ principal: "loggpt", threads: [328368], send: [328368], tokenHash: secretToken, secret: secretToken },
					{ principal: "duet-ap", threads: [329689], send: [], token: secretToken },
				]),
			);
			const clients = readMcpClients(home);
			assert.deepEqual(clients, [
				{ id: "loggpt", threads: [328368], send: [328368], readOnly: false },
				{ id: "duet-ap", threads: [329689], send: [], readOnly: true },
			]);
			assert.equal(JSON.stringify(clients).includes(secretToken), false);
		} finally {
			cleanup();
		}
	});

	it("builds snapshot, streams SSE events for new entries & live thinking, and cleans up on disconnect", () => {
		const { home, db, cleanup } = makeTempHome();
		const mesh = createMeshStream({ home, pollMs: 60_000 });
		try {
			const insert = db.prepare("INSERT INTO entries (id, conversation_id, commit_seq, record) VALUES (?, ?, ?, ?)");
			insert.run(
				10,
				328368,
				10,
				JSON.stringify({
					kind: "log.third",
					data: { by: "MCP app loggpt / send", text: "Loopback acceptance check", at: 1798290797838 },
				}),
			);
			insert.run(
				11,
				17437,
				11,
				JSON.stringify({
					kind: "pi.assistant",
					model: [
						{
							role: "assistant",
							timestamp: 1798291800000,
							content: [
								{ type: "thinking", thinking: "**Verifying docs**\n\nRunning build-docs check." },
								{ type: "toolCall", name: "codemode" },
							],
						},
					],
				}),
			);

			// Verify entryToMeshEvent + snapshot
			const snap = mesh.snapshot();
			assert.equal(snap.lastEntryId, 11);
			assert.equal(snap.events.length, 2);
			assert.equal(snap.events[0].type, "packet");
			assert.equal(snap.events[0].from, "loggpt");
			assert.equal(snap.events[0].kind, "mcp");
			assert.equal(snap.events[1].type, "think");
			assert.equal(snap.events[1].node, "17437");
			assert.equal(snap.events[1].headline, "Verifying docs");
			assert.equal(snap.events[1].tool, "codemode");

			// Simulate SSE client connection
			const req = new EventEmitter() as IncomingMessage;
			req.method = "GET";
			const chunks: string[] = [];
			const res = {
				writeHead: () => res,
				write: (chunk: string) => {
					chunks.push(chunk);
					return true;
				},
			} as unknown as ServerResponse;

			const handled = mesh.handle(req, res, new URL("http://localhost:4747/api/mesh/stream"), {
				json: () => {},
			});
			assert.equal(handled, true);
			assert.equal(mesh.clientCount(), 1);
			assert.equal(chunks.length, 1);
			assert.match(chunks[0], /"type":"mesh:snapshot"/);

			// Push live streaming thinking delta
			mesh.pushThinking(1, "**Live streaming**\n\nConsulting LogGPT over Mesh.", true);
			assert.equal(chunks.length, 2);
			assert.match(chunks[1], /"type":"mesh:event"/);
			assert.match(chunks[1], /"live":true/);
			assert.match(chunks[1], /"headline":"Live streaming"/);

			// Insert new entry and trigger incremental poll
			insert.run(
				12,
				17437,
				12,
				JSON.stringify({
					kind: "log.third",
					data: { from: 328368, by: 'artifact 328368 "Mesh"', kind: "ask", text: "Fold subtractive pass", at: 1798291900000 },
				}),
			);
			mesh.poll();
			assert.equal(chunks.length, 3);
			assert.match(chunks[2], /"type":"mesh:event"/);
			assert.match(chunks[2], /"from":"328368"/);
			assert.match(chunks[2], /"to":"17437"/);
			assert.match(chunks[2], /"kind":"ask"/);

			// Disconnect cleans up client count
			req.emit("close");
			assert.equal(mesh.clientCount(), 0);
			// Ignored entries return null cleanly
			assert.equal(entryToMeshEvent({ id: 99, conversation_id: 1, record: "{not json" }), null);
		} finally {
			mesh.close();
			cleanup();
		}
	});

	it("exposes dynamic organs and organ thread labels in snapshot from config (no hardcoded IDs)", () => {
		const { home, cleanup } = makeTempHome();
		const mesh = createMeshStream({ home, pollMs: 60_000 });
		try {
			change(
				{ set: { "organs.log": 101, "organs.ref": 102, "organs.mesh": 103, "organs.ui": 104, "organs.room": 105 } },
				"test",
				home,
				"configure organs for mesh snapshot test",
			);
			const snap = mesh.snapshot();
			assert.deepEqual(snap.organs, { log: 101, ref: 102, mesh: 103, ui: 104, room: 105 });
			assert.equal(snap.organNames["1"], "main");
			assert.equal(snap.organNames["101"], "Log");
			assert.equal(snap.organNames["102"], "Library");
			assert.equal(snap.organNames["103"], "Mesh");
			assert.equal(snap.organNames["104"], "UI");
			assert.equal(snap.organNames["105"], "Log room");
			assert.deepEqual(snap.labels, snap.organNames);
			assert.equal(snap.accounts, undefined);
			assert.equal(snap.devices, undefined);

			// Optional <home>/instance/mesh.json passes sanitized accounts & devices through without leaking unknown fields.
			mkdirSync(join(home, "instance"), { recursive: true });
			writeFileSync(
				join(home, "instance", "mesh.json"),
				JSON.stringify({
					accounts: [
						{ id: "acct-a", label: "Agent A", sub: "Work", clientId: "loggpt", target: "103", kind: "mcp", role: "advisor", token: "secret_never_leak" },
						{ id: "acct-b", label: "Host", kind: "host" },
					],
					devices: [
						{ id: "dev-1", label: "Phone", role: "mobile", links: [{ to: "log-web", kind: "direct" }, { to: "1", kind: "pwa" }, { to: "bad", kind: "invalid" }] },
					],
				}),
			);
			const snap2 = mesh.snapshot();
			assert.deepEqual(snap2.accounts, [
				{ id: "acct-a", label: "Agent A", sub: "Work", clientId: "loggpt", target: "103", kind: "mcp", role: "advisor" },
				{ id: "acct-b", label: "Host", kind: "host" },
			]);
			assert.deepEqual(snap2.devices, [
				{ id: "dev-1", label: "Phone", role: "mobile", links: [{ to: "log-web", kind: "direct" }, { to: "1", kind: "pwa" }] },
			]);
			assert.equal(JSON.stringify(snap2).includes("secret_never_leak"), false);
		} finally {
			mesh.close();
			cleanup();
		}
	});

	it("keeps per-subscriber watermarks separate from broadcast pollCursor so concurrent snapshot() or new SSE clients never drop or duplicate packets", () => {
		const { home, db, cleanup } = makeTempHome();
		const mesh = createMeshStream({ home, pollMs: 60_000 });
		try {
			const insert = db.prepare("INSERT INTO entries (id, conversation_id, commit_seq, record) VALUES (?, ?, ?, ?)");
			const packet = (id: number, text: string) =>
				insert.run(
					id,
					17437,
					id,
					JSON.stringify({
						kind: "log.third",
						data: { from: 328368, by: 'artifact 328368 "Mesh"', kind: "ask", text, at: 1798390000000 + id * 1000 },
					}),
				);
			const connectSse = () => {
				const req = new EventEmitter() as IncomingMessage;
				req.method = "GET";
				const frames: any[] = [];
				const res = {
					writeHead: () => res,
					write: (chunk: string) => {
						const m = /^data:\s*(.+)\n\n$/.exec(chunk);
						if (m) frames.push(JSON.parse(m[1]));
						return true;
					},
				} as unknown as ServerResponse;
				assert.equal(mesh.handle(req, res, new URL("http://localhost:4747/api/mesh/stream"), { json: () => {} }), true);
				return { req, frames };
			};

			// Seed initial entry 10 and connect Client 1.
			packet(10, "baseline-10");
			const c1 = connectSse();
			assert.equal(c1.frames.length, 1);
			assert.equal(c1.frames[0].type, "mesh:snapshot");
			assert.equal(c1.frames[0].lastEntryId, 10);

			// Entry 11 arrives BEFORE poll(), followed by an intervening GET /api/mesh/snapshot AND a new Client 2 subscribing.
			packet(11, "critical-11");
			const midSnap = mesh.snapshot();
			assert.equal(midSnap.lastEntryId, 11);

			const c2 = connectSse();
			assert.equal(c2.frames.length, 1);
			assert.equal(c2.frames[0].type, "mesh:snapshot");
			assert.equal(c2.frames[0].lastEntryId, 11);
			assert.deepEqual(
				c2.frames[0].events.map((e: any) => e.entryId),
				[10, 11],
			);

			// Poll runs: Client 1 MUST receive entry 11 (not skipped by snapshot/c2), and Client 2 MUST NOT get a duplicate entry 11.
			mesh.poll();
			const c1EventsAfter11 = c1.frames.filter((f) => f.type === "mesh:event").map((f) => f.event.entryId);
			const c2EventsAfter11 = c2.frames.filter((f) => f.type === "mesh:event").map((f) => f.event.entryId);
			assert.deepEqual(c1EventsAfter11, [11]);
			assert.deepEqual(c2EventsAfter11, []);

			// Subsequent entry 12 arrives: BOTH clients receive entry 12 exactly once.
			packet(12, "followup-12");
			mesh.poll();
			assert.deepEqual(
				c1.frames.filter((f) => f.type === "mesh:event").map((f) => f.event.entryId),
				[11, 12],
			);
			assert.deepEqual(
				c2.frames.filter((f) => f.type === "mesh:event").map((f) => f.event.entryId),
				[12],
			);

			c1.req.emit("close");
			c2.req.emit("close");
			assert.equal(mesh.clientCount(), 0);
		} finally {
			mesh.close();
			cleanup();
		}
	});

	it("preserves line breaks, grows live thinking past 240 chars, and keeps the newest tail past 3200 chars", () => {
		// Multi-line preservation & growth well past 240 chars.
		const multiLine =
			"**Checking boundary**\n\nLine 1: inspecting mesh-stream\nLine 2: " +
			"a".repeat(300) +
			"\nLine 3: trailing detail after 300 chars";
		const parsed = parseThinking(multiLine);
		assert.equal(parsed.headline, "Checking boundary");
		assert.ok(parsed.text.includes("\nLine 2: "), "preserves single line breaks");
		assert.ok(parsed.text.includes("\nLine 3: trailing detail after 300 chars"), "does not clip at 240 chars");
		assert.ok(parsed.text.length > 350);

		// Past 3200 chars: keeps newest tail with leading ellipsis rather than freezing on oldest 240 chars.
		const longThought = "**Deep stream**\n\nOLD_START_MARKER\n" + "x".repeat(3500) + "\nNEWEST_TAIL_MARKER";
		const tailed = parseThinking(longThought);
		assert.equal(tailed.headline, "Deep stream");
		assert.ok(tailed.text.startsWith("…"));
		assert.ok(tailed.text.endsWith("NEWEST_TAIL_MARKER"));
		assert.equal(tailed.text.includes("OLD_START_MARKER"), false);

		// Multi-line packets also preserve line breaks.
		const pkt = entryToMeshEvent({
			id: 50,
			conversation_id: 17437,
			record: JSON.stringify({
				kind: "log.third",
				data: { from: 328368, by: 'artifact 328368 "Mesh"', kind: "ask", text: "Point 1\nPoint 2\n\nPoint 3", at: 1798390000000 },
			}),
		});
		assert.equal(pkt?.type, "packet");
		assert.equal(pkt?.text, "Point 1\nPoint 2\n\nPoint 3");

		// Live pushThinking streams growing text past 240 chars rather than freezing.
		const { home, cleanup } = makeTempHome();
		const mesh = createMeshStream({ home, pollMs: 60_000 });
		try {
			const req = new EventEmitter() as IncomingMessage;
			req.method = "GET";
			const frames: any[] = [];
			const res = {
				writeHead: () => res,
				write: (chunk: string) => {
					const m = /^data:\s*(.+)\n\n$/.exec(chunk);
					if (m) frames.push(JSON.parse(m[1]));
					return true;
				},
			} as unknown as ServerResponse;
			mesh.handle(req, res, new URL("http://localhost:4747/api/mesh/stream"), { json: () => {} });

			const first = "**Growing**\n\n" + "p".repeat(260) + "\nSTAGE_ONE";
			const second = first + "\n" + "q".repeat(120) + "\nSTAGE_TWO";
			mesh.pushThinking(17437, first, true);
			mesh.pushThinking(17437, second, true);
			const liveEvents = frames.filter((f) => f.type === "mesh:event" && f.event.live);
			assert.equal(liveEvents.length, 2);
			assert.ok(liveEvents[0].event.text.includes("STAGE_ONE"));
			assert.ok(liveEvents[1].event.text.includes("STAGE_TWO"));
			assert.ok(liveEvents[1].event.text.length > liveEvents[0].event.text.length);
			req.emit("close");
		} finally {
			mesh.close();
			cleanup();
		}
	});

	it("keeps organs.mesh in ORGAN_THREADS/ORGAN_NAMES while excluding mesh and MCP send-allowlisted threads from todo access", () => {
		const { home, cleanup } = makeTempHome();
		try {
			writeFileSync(
				join(home, "mcp-grants.json"),
				JSON.stringify([
					{ app: "loggpt", threads: [1, 328368], send: [328368] },
					{ app: "ext-bridge", threads: [1, 555], send: [555] },
				]),
			);
			const organs = { log: 17437, todos: 16694, ui: 25243, mesh: 328368, room: 16670 };
			const organThreads = new Set(ROLES.map((r) => organs[r as keyof typeof organs]).filter((id) => id !== undefined));
			const organNames = organNamesFor(organs);
			const mcpSend = readMcpSendThreads(home);
			const membrane = membraneThreadsFor(organs, mcpSend);
			const hasTodo = todoOrganThreadsFor(organs, membrane);

			// Mesh stays a first-class organ in ORGAN_THREADS & ORGAN_NAMES.
			assert.equal(organThreads.has(328368), true);
			assert.equal(organNames[328368], "Mesh");

			// Fail-closed boundary: mesh and any MCP send-allowlisted thread are in MEMBRANE_THREADS and excluded from HAS_TODO / sharedList.
			assert.equal(membrane.has(328368), true);
			assert.equal(membrane.has(555), true);
			assert.equal(membrane.has(1), false);
			assert.equal(hasTodo.has(328368), false);
			assert.equal(hasTodo.has(555), false);
			assert.equal(hasTodo.has(17437), true);
			assert.equal(hasTodo.has(16694), true);
			assert.equal(hasTodo.has(25243), true);
			assert.equal(hasTodo.has(16670), true);
		} finally {
			cleanup();
		}
	});
});

describe("instance mesh topology", () => {
	const declare = (home: string, mesh: unknown) => {
		const errors: string[] = [];
		adoptConfigInstance(home, normalizeInstance({ mesh }, errors), { startup: true, persist: false }); // in memory only
		assert.deepEqual(errors, []);
	};
	const withHome = (fn: (home: string) => void) => {
		const home = mkdtempSync(join(tmpdir(), "log-mesh-instance-"));
		try {
			fn(home);
		} finally {
			forgetActiveConfigInstance(home);
			rmSync(home, { recursive: true, force: true });
		}
	};
	const FILE = {
		accounts: [{ id: "file-acct", label: "File account", kind: "host", secret: "tok_never" }],
		devices: [{ id: "file-dev", label: "File device", links: [{ to: "file-acct", kind: "direct" }] }],
	};

	it("reads and sanitizes mesh.json, or nothing when neither source exists", () => {
		withHome((home) => {
			assert.deepEqual(readInstanceMesh(home), {});
			mkdirSync(join(home, "instance"));
			writeFileSync(join(home, "instance", "mesh.json"), "{ not json");
			assert.deepEqual(readInstanceMesh(home), {}, "a broken side-file reads as none");
			writeFileSync(join(home, "instance", "mesh.json"), JSON.stringify(FILE));
			const m = readInstanceMesh(home);
			assert.deepEqual(m, {
				accounts: [{ id: "file-acct", label: "File account", kind: "host" }],
				devices: [{ id: "file-dev", label: "File device", links: [{ to: "file-acct", kind: "direct" }] }],
			});
			assert.ok(!JSON.stringify(m).includes("tok_never"));
		});
	});

	it("log.config.ts instance.mesh wins per list; undeclared lists fall back to mesh.json", () => {
		withHome((home) => {
			mkdirSync(join(home, "instance"));
			writeFileSync(join(home, "instance", "mesh.json"), JSON.stringify(FILE));
			declare(home, { accounts: [{ id: "cfg-acct", label: "  Config   account ", kind: "mcp", clientId: "cfg-client" }] });
			assert.deepEqual(readInstanceMesh(home), {
				accounts: [{ id: "cfg-acct", label: "Config account", clientId: "cfg-client", kind: "mcp" }],
				devices: [{ id: "file-dev", label: "File device", links: [{ to: "file-acct", kind: "direct" }] }],
			});
			// A declared empty list shows none, even with the file present.
			declare(home, { devices: [] });
			assert.deepEqual(readInstanceMesh(home), { accounts: [{ id: "file-acct", label: "File account", kind: "host" }] });
			// Declared only, no side-file.
			rmSync(join(home, "instance", "mesh.json"));
			declare(home, { devices: [{ id: "cfg-dev", label: "Config device", links: [] }] });
			assert.deepEqual(readInstanceMesh(home), { devices: [{ id: "cfg-dev", label: "Config device", links: [] }] });
			forgetActiveConfigInstance(home);
			assert.deepEqual(readInstanceMesh(home), {});
		});
	});

	it("an authored mesh is strict (malformed entries are errors, nothing adopted); mesh.json stays tolerant", () => {
		withHome((home) => {
			mkdirSync(join(home, "instance"));
			writeFileSync(join(home, "instance", "mesh.json"), JSON.stringify({ ...FILE, accounts: [...FILE.accounts, { id: "no-label" }, "junk"] }));
			declare(home, { accounts: [{ id: "cfg-acct", label: "Config account" }] });
			const before = readInstanceMesh(home);
			for (const mesh of [
				{ accounts: [{ id: "no-label" }] },
				{ accounts: [{ id: "a", label: "A", kind: "bridge" }] },
				{ accounts: ["junk"] },
				{ devices: [{ id: "d", label: "D", links: [{ to: "x", kind: "wormhole" }] }] },
				{ devices: [{ id: "d", label: "D", links: [{ kind: "pwa" }] }] },
			]) {
				const errors: string[] = [];
				const section = normalizeInstance({ mesh }, errors);
				assert.match(errors.join("; "), /^instance\.mesh: /, JSON.stringify(mesh));
				assert.equal(section, undefined, "the broken section is dropped, and the compile is not ok");
			}
			assert.deepEqual(readInstanceMesh(home), before, "nothing was adopted");
			assert.deepEqual(before.devices, [{ id: "file-dev", label: "File device", links: [{ to: "file-acct", kind: "direct" }] }], "the tolerant file still fills undeclared lists");
		});
	});

	it("the snapshot carries the declared topology", () => {
		const { home, cleanup } = makeTempHome();
		try {
			declare(home, { accounts: [{ id: "cfg-acct", label: "Config account" }] });
			const stream = createMeshStream({ home, pollMs: 60_000 });
			try {
				const snap = stream.snapshot();
				assert.deepEqual(snap.accounts, [{ id: "cfg-acct", label: "Config account" }]);
				assert.equal(snap.devices, undefined);
			} finally {
				stream.close();
			}
		} finally {
			forgetActiveConfigInstance(home);
			cleanup();
		}
	});
});
