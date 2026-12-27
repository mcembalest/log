import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountOfEmail, interactiveAccount } from "../harness/claude-account.ts";
import { attribute, attributeWithProvenance, claudeCodeCalls, jobSessionAccounts, machineRoots, price, readSession } from "./claudecode.ts";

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

// A machine fixture: ~/.claude/projects (interactive + an AP job), ~/.claude-personal/projects, ~/.claude.json and
// $LOG_HOME/jobs, with the work domain injected so no real address is involved.
const WORK = "work.test";
const machine = (signedInAs: string) => {
	const base = mkdtempSync(join(tmpdir(), "cc-attr-"));
	const root = join(base, "claude", "projects");
	const personalRoot = join(base, "claude-personal", "projects");
	const home = join(base, "log-home");
	const claudeJson = join(base, ".claude.json");
	for (const d of [join(root, "proj"), join(personalRoot, "proj"), join(home, "jobs")]) mkdirSync(d, { recursive: true });
	writeFileSync(claudeJson, JSON.stringify({ oauthAccount: { emailAddress: signedInAs, organizationUuid: "org-fixture" } }));
	const line = (id: string, ts: string) =>
		JSON.stringify({ type: "assistant", timestamp: ts, cwd: "/tmp/w", message: { id, model: "claude-opus-5-6", usage: { input_tokens: 10, output_tokens: 10 }, content: [] } }) + "\n";
	writeFileSync(join(root, "proj", "sess-interactive.jsonl"), line("int-1", "2026-12-23T10:00:00.000Z"));
	writeFileSync(join(root, "proj", "sess-apjob.jsonl"), line("apjob-1", "2026-12-23T10:01:00.000Z"));
	writeFileSync(join(root, "proj", "sess-pjob.jsonl"), line("pjob-1", "2026-12-23T10:02:00.000Z"));
	writeFileSync(join(personalRoot, "proj", "sess-personal.jsonl"), line("per-1", "2026-12-23T10:03:00.000Z"));
	writeFileSync(join(home, "jobs", "run-1-a.json"), JSON.stringify({ id: "run-1-a", account: "ap", end: 1, progress: { sessionId: "sess-apjob" } }));
	writeFileSync(join(home, "jobs", "run-1-b.json"), JSON.stringify({ id: "run-1-b", account: "personal", end: 1, progress: { sessionId: "sess-pjob" } }));
	const calls = claudeCodeCalls({ root: machineRoots({ root, personalRoot, claudeJson, workDomain: WORK }) as unknown as string, index: home } as any) as Array<{ id: string; account?: string; accountSource?: string }>;
	rmSync(base, { recursive: true, force: true });
	return {
		accounts: Object.fromEntries(calls.map((c) => [c.id, c.account ?? "ap"])),
		sources: Object.fromEntries(calls.map((c) => [c.id, c.accountSource])),
	};
};

test("claudeCodeCalls: ~/.claude signed in to Personal — AP job stays AP (job_record), interactive session is Personal (inferred_signin)", () => {
	const r = machine("someone@personal.test");
	assert.deepEqual(r.accounts, { "int-1": "personal", "apjob-1": "ap", "pjob-1": "personal", "per-1": "personal" });
	assert.deepEqual(r.sources, { "int-1": "inferred_signin", "apjob-1": "job_record", "pjob-1": "job_record", "per-1": "pinned_dir" });
});

test("claudeCodeCalls: ~/.claude signed in to AP — interactive is inferred_signin (not job_record), AP job is job_record", () => {
	const r = machine("someone@work.test");
	assert.deepEqual(r.accounts, { "int-1": "ap", "apjob-1": "ap", "pjob-1": "personal", "per-1": "personal" });
	assert.deepEqual(r.sources, { "int-1": "inferred_signin", "apjob-1": "job_record", "pjob-1": "job_record", "per-1": "pinned_dir" });
});

test("accountOfEmail / interactiveAccount: work domain is AP, other email Personal, missing stays undefined (unknown)", () => {
	assert.equal(accountOfEmail("A@Work.Test", WORK), "ap");
	assert.equal(accountOfEmail("a@notwork.test", WORK), "personal");
	assert.equal(accountOfEmail("a@evil-work.test", WORK), "personal");
	assert.equal(accountOfEmail(undefined, WORK), undefined);
	const dir = mkdtempSync(join(tmpdir(), "cc-ia-"));
	try {
		assert.equal(interactiveAccount(join(dir, "missing.json"), WORK), undefined);
		const p = join(dir, ".claude.json");
		writeFileSync(p, "{not json");
		assert.equal(interactiveAccount(p, WORK), undefined);
		writeFileSync(p, JSON.stringify({ oauthAccount: { emailAddress: "x@other.test" } }));
		assert.equal(interactiveAccount(p, WORK), "personal");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("attribute / attributeWithProvenance: pinned_dir > job_record > inferred_signin > unknown", () => {
	assert.deepEqual(attributeWithProvenance({ account: "personal", pinned: true }, "ap"), { account: "personal", source: "pinned_dir" });
	assert.deepEqual(attributeWithProvenance({ account: "personal" }, "ap"), { account: "ap", source: "job_record" });
	assert.deepEqual(attributeWithProvenance({ account: "ap" }, "personal"), { account: "personal", source: "job_record" });
	assert.deepEqual(attributeWithProvenance({ account: "personal" }, undefined), { account: "personal", source: "inferred_signin" });
	assert.deepEqual(attributeWithProvenance({}, undefined), { account: undefined, source: "unknown" });
	assert.equal(attribute({ account: "personal", pinned: true }, "ap"), "personal");
	assert.equal(attribute({ account: "personal" }, "ap"), "ap");
	assert.equal(attribute({}, undefined), undefined);
});

test("jobSessionAccounts: maps both AP and Personal job sessions; skips sessionless and unknown accounts", () => {
	const home = mkdtempSync(join(tmpdir(), "cc-jobs-"));
	try {
		mkdirSync(join(home, "jobs"));
		writeFileSync(join(home, "jobs", "run-x-1.json"), JSON.stringify({ account: "ap", progress: { sessionId: "s-ap" } }));
		writeFileSync(join(home, "jobs", "run-x-2.json"), JSON.stringify({ account: "personal", progress: { sessionId: "s-p" } }));
		writeFileSync(join(home, "jobs", "run-x-3.json"), JSON.stringify({ account: "ap" }));
		writeFileSync(join(home, "jobs", "run-x-4.json"), JSON.stringify({ account: "other", progress: { sessionId: "s-o" } }));
		writeFileSync(join(home, "jobs", "run-x-5.json"), "{broken");
		writeFileSync(join(home, "jobs", "notes.json"), JSON.stringify({ account: "ap", progress: { sessionId: "s-n" } }));
		assert.deepEqual(Object.fromEntries(jobSessionAccounts(home)), { "s-ap": "ap", "s-p": "personal" });
		assert.equal(jobSessionAccounts(join(home, "missing")).size, 0);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
