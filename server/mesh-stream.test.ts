import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { createMeshStream, entryToMeshEvent, parseThinking, parseThirdSender, readMcpClients } from "./mesh-stream.ts";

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
});
