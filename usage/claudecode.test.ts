import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCodeCalls, price, readSession } from "./claudecode.ts";

// A tool call between two model calls must not stop the reader.
test("readSession: every call, past a tool_use", () => {
	const at = (s: number) => `2026-12-11T19:30:${s}.000Z`;
	const call = (id: string, s: number, content: unknown[]) =>
		JSON.stringify({ type: "assistant", timestamp: at(s), message: { id, model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 2 }, content } });
	const lines = [
		JSON.stringify({ type: "user", timestamp: at(10), message: { content: "go" } }),
		call("m1", 11, [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]),
		JSON.stringify({ type: "user", timestamp: at(12), message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } }),
		call("m2", 13, [{ type: "text", text: "done" }]),
	];
	const path = join(mkdtempSync(join(tmpdir(), "cc-")), "s.jsonl");
	writeFileSync(path, lines.join("\n") + "\n");
	assert.deepEqual([...(readSession(path)?.calls.keys() ?? [])], ["m1", "m2"]);
});

test("price: Opus 5.6 and Sonnet 5.6 with 1h/5m cache writes", () => {
	const opus = price("claude-opus-5-6", { input: 1_000_000, cacheWrite: 1_000_000, cacheWrite1h: 500_000, cacheRead: 1_000_000, output: 1_000_000 });
	// 4 (in) + 2.5 (0.5M 5m) + 4 (0.5M 1h) + 0.2 (read) + 20 (out) = 30.7
	assert.ok(Math.abs((opus ?? 0) - 30.7) < 1e-9);
	const sonnet = price("claude-sonnet-5-6", { input: 1_000_000, cacheWrite: 0, cacheRead: 1_000_000, output: 1_000_000 });
	assert.ok(Math.abs((sonnet ?? 0) - 12.1) < 1e-9);
});

test("claudeCodeCalls: scans AP and personal roots and tags personal calls", () => {
	const base = mkdtempSync(join(tmpdir(), "cc-multi-"));
	const apProj = join(base, "ap", "proj");
	const perProj = join(base, "personal", "proj");
	mkdirSync(apProj, { recursive: true });
	mkdirSync(perProj, { recursive: true });
	const line = (id: string, model: string, ts: string) =>
		JSON.stringify({
			type: "assistant",
			timestamp: ts,
			cwd: "/tmp/work",
			message: { id, model, usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: "text", text: "ok" }] },
		});
	writeFileSync(join(apProj, "s1.jsonl"), line("ap-1", "claude-opus-5-6", "2026-12-23T10:00:00.000Z") + "\n");
	writeFileSync(join(perProj, "s2.jsonl"), line("per-1", "claude-opus-5-6", "2026-12-23T10:01:00.000Z") + "\n");
	const calls = claudeCodeCalls({
		root: [
			{ dir: join(base, "ap"), account: "ap" },
			{ dir: join(base, "personal"), account: "personal" },
		] as unknown as string,
	}) as Array<{ id: string; account?: string; cost?: number }>;
	assert.equal(calls.length, 2);
	const byId = Object.fromEntries(calls.map((c) => [c.id, c]));
	assert.equal(byId["ap-1"].account, undefined);
	assert.equal(byId["per-1"].account, "personal");
	assert.ok(Math.abs((byId["per-1"].cost ?? 0) - 0.024) < 1e-9);
});
