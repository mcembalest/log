import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSession } from "./claudecode.ts";

// A tool call between two model calls must not stop the reader.
test("readSession: every call, past a tool_use", () => {
	const at = (s) => `2026-12-11T19:30:${s}.000Z`;
	const call = (id, s, content) => JSON.stringify({ type: "assistant", timestamp: at(s), message: { id, model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 2 }, content } });
	const lines = [
		JSON.stringify({ type: "user", timestamp: at(10), message: { content: "go" } }),
		call("m1", 11, [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]),
		JSON.stringify({ type: "user", timestamp: at(12), message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } }),
		call("m2", 13, [{ type: "text", text: "done" }]),
	];
	const path = join(mkdtempSync(join(tmpdir(), "cc-")), "s.jsonl");
	writeFileSync(path, lines.join("\n") + "\n");
	assert.deepEqual([...readSession(path).calls.keys()], ["m1", "m2"]);
});
