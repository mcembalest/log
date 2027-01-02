import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../workers/jobs-store.ts";
import { ghPublish, landMcpJob, type PrRequest } from "./mcp-job-land.ts";
import { listener } from "./scoped-mcp.ts";
import { stateDb } from "./state.ts";

// Real git, real landJob; the push and the PR are a fake (the real ones need the network and a GitHub sign-in).
for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" })) process.env[k] = v;
const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const ID = "run-20261229-120000-abcdef";

function rig(t: { after: (fn: () => void) => void }, { remote = false, check = true, job = {} as Record<string, unknown> } = {}) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-job-land-")));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const repo = join(home, "repo");
	mkdirSync(repo);
	git(repo, ["init", "-q", "-b", "main"]);
	writeFileSync(join(repo, "a.txt"), "1\n");
	if (check) writeFileSync(join(repo, "land-check.sh"), "#!/bin/sh\ngrep -qv broken a.txt\n", { mode: 0o755 });
	git(repo, ["add", "."]);
	git(repo, ["commit", "-q", "-m", "base"]);
	const base = git(repo, ["rev-parse", "HEAD"]);
	if (remote) git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
	const wt = join(home, "wt");
	const branch = `job/${ID}`;
	git(repo, ["worktree", "add", "-q", "-b", branch, wt, base]);
	writeFileSync(join(wt, "a.txt"), "2\n");
	git(wt, ["commit", "-q", "-am", "the job's work"]);
	const store = openStore(home);
	store.write({ id: ID, runner: "structured", kind: "agent", name: "Fix the flaky test", via: "mcp:direct", todo: "ship", from: "2", model: "opus", account: "ap",
		outcome: "DONE", set: 1, start: 2, end: 3, closed: 3, repo, worktree: wt, branch, base, cwd: wt, events: [], runs: [], ...job });
	const prs: (PrRequest & { parent: string })[] = [];
	const followed: unknown[] = [];
	const publish = async (r: PrRequest) => {
		// The clean repo holds the head it is asked to push.
		assert.equal(git(r.dir, ["cat-file", "-t", r.head]), "commit");
		prs.push({ ...r, parent: git(r.dir, ["rev-parse", `${r.head}^`]) });
		return { url: "https://github.com/acme/widgets/pull/7", number: 7 };
	};
	const ctx = { home, app: "direct", publish, follow: async (j: unknown) => void followed.push(j) };
	const main = () => git(repo, ["rev-parse", "main"]);
	return { home, repo, wt, base, store, ctx, prs, followed, main };
}

test("check reports what a land would do and changes nothing", async (t) => {
	const r = rig(t);
	const got = await landMcpJob(r.ctx, { id: ID, mode: "check" });
	assert.equal(got.canLand, true);
	assert.equal(got.commits, 1);
	assert.deepEqual(got.files, ["a.txt"]);
	assert.deepEqual(got.conflicts, []);
	assert.deepEqual(got.check, { ran: true, ok: true, command: "#!/bin/sh" });
	assert.equal(got.mode, "check", "check is the mode asked for");
	assert.equal((await landMcpJob(r.ctx, { id: ID })).mode, "check");
	assert.equal(r.main(), r.base, "main is untouched");
	assert.equal(git(r.repo, ["rev-parse", `job/${ID}`]), git(r.wt, ["rev-parse", "HEAD"]), "the branch is untouched");
	assert.deepEqual(r.store.read(ID)!.events, [], "a check records nothing");
	assert.ok(!JSON.stringify(got).includes(r.home), "no host path");
});

test("check names a conflict with main and a failing repo check", async (t) => {
	const r = rig(t);
	writeFileSync(join(r.repo, "a.txt"), "3\n");
	git(r.repo, ["commit", "-q", "-am", "main moved"]);
	const got = await landMcpJob(r.ctx, { id: ID, mode: "check" });
	assert.equal(got.canLand, false);
	assert.deepEqual(got.conflicts, ["a.txt"]);
	assert.match(String(got.reason), /^conflict rebasing/);
	assert.ok(!String(got.reason).includes(r.home));

	const b = rig(t);
	writeFileSync(join(b.wt, "a.txt"), "broken\n");
	git(b.wt, ["commit", "-q", "-am", "break it"]);
	const bad = await landMcpJob(b.ctx, { id: ID, mode: "check" });
	assert.equal(bad.canLand, false);
	assert.equal((bad.check as { ok: boolean }).ok, false);
	assert.match(String((bad.check as { why: string }).why), /the check failed/);
});

test("pr pushes the rebased branch once, opens one PR that tells nothing private, never touches main", async (t) => {
	const r = rig(t, { remote: true });
	writeFileSync(join(r.repo, "b.txt"), "x\n");
	git(r.repo, ["add", "b.txt"]);
	git(r.repo, ["commit", "-q", "-m", "main moved, no conflict"]);
	const before = r.main();
	assert.equal((await landMcpJob(r.ctx, { id: ID })).mode, "check", "publishing is never the default");
	assert.equal(r.prs.length, 0);
	const [one, two] = await Promise.all([landMcpJob(r.ctx, { id: ID, mode: "pr" }), landMcpJob(r.ctx, { id: ID, mode: "pr" })]);
	assert.equal(one.mode, "pr");
	assert.deepEqual(one.pr, { url: "https://github.com/acme/widgets/pull/7", number: 7, repo: "acme/widgets", head: r.prs[0].head, branch: `job/${ID}` });
	assert.equal(one.replayed, false);
	assert.equal(two.replayed, true, "a second call returns the same PR");
	assert.deepEqual(two.pr, one.pr);
	assert.equal((await landMcpJob(r.ctx, { id: ID, mode: "pr" })).replayed, true);
	assert.equal(r.prs.length, 1, "pushed and opened once");
	const [p] = r.prs;
	assert.equal(p.base, "main");
	assert.equal(p.parent, before, "the PR's head is rebased onto main");
	assert.throws(() => git(r.repo, ["cat-file", "-t", p.head]), "the rebased commit never enters the repo");
	assert.equal(p.title, "the job's work", "the commit's own subject");
	assert.match(p.body, /\nJob: run-20261229-120000-abcdef$/);
	assert.doesNotMatch(p.title + p.body, /flaky|direct|ship|opus|\bap\b|thread|todo/i, "no job name, app, todo, thread or payer");
	assert.equal(r.main(), before, "main is untouched");
	assert.equal(r.store.read(ID)!.pr?.url, "https://github.com/acme/widgets/pull/7");
	assert.equal(r.store.read(ID)!.events.at(-1)?.kind, "pr");
	assert.equal(r.followed.length, 1, "the PR reconciler hears of it once");
	assert.match(JSON.stringify(r.followed[0]), /pull\/7 head [0-9a-f]{40}/);
	assert.ok(!JSON.stringify(one).includes(r.home) && !JSON.stringify(one).includes("widgets.git"), "no host path or remote URL");
});

test("pr refuses a conflict and a repo without a GitHub remote; land refuses a repo with any remote", async (t) => {
	const r = rig(t, { remote: true });
	writeFileSync(join(r.repo, "a.txt"), "3\n");
	git(r.repo, ["commit", "-q", "-am", "main moved"]);
	await assert.rejects(landMcpJob(r.ctx, { id: ID, mode: "pr" }), { message: "denied: conflicts_with_main" });
	await assert.rejects(landMcpJob(r.ctx, { id: ID, mode: "land" }), { message: "denied: repo_has_a_remote" });
	assert.equal(r.prs.length, 0);
	const n = rig(t);
	await assert.rejects(landMcpJob(n.ctx, { id: ID, mode: "pr" }), { message: "denied: no_github_remote" });
});

test("pr needs a passing repo check or unverified, a grant that still stands, and never leaks a git error", async (t) => {
	const r = rig(t, { remote: true });
	writeFileSync(join(r.wt, "a.txt"), "broken\n");
	git(r.wt, ["commit", "-q", "-am", "break it"]);
	await assert.rejects(landMcpJob(r.ctx, { id: ID, mode: "pr" }), /^Error: denied: repo_check_failed/);
	const gone = { ...r.ctx, authorize: () => { throw Error("Unauthorized"); } };
	await assert.rejects(landMcpJob(gone, { id: ID, mode: "pr", unverified: true }), { message: "Unauthorized" });
	assert.equal(r.prs.length, 0);
	const leaky = { ...r.ctx, publish: async () => { throw Error("fatal: https://user:hunter2@github.com/acme/widgets.git"); } };
	const log = console.log;
	const lines: string[] = [];
	console.log = (...a: unknown[]) => void lines.push(a.join(" "));
	try {
		await assert.rejects(landMcpJob(leaky, { id: ID, mode: "pr", unverified: true }), { message: "denied: publish_failed" });
	} finally {
		console.log = log;
	}
	assert.doesNotMatch(lines.join(), /hunter2/);
	await landMcpJob(r.ctx, { id: ID, mode: "pr", unverified: true });
	assert.match(r.prs[0].body, /unverified until CI/);
	assert.match(r.prs[0].body, /- the job's work\n- break it/);
});

test("ghPublish creates or matches the exact branch and PR, never overwrites one", async () => {
	const req: PrRequest = { repo: "acme/widgets", remote: "REMOTE", dir: "/d", head: "a".repeat(40), branch: `job/${ID}`, base: "main", title: "t", body: "b" };
	const other = "b".repeat(40);
	const rigged = (prs: object[], at = "", made = req.head) => {
		const calls: string[][] = [];
		return { calls, run: async (cmd: string, args: string[]) => {
			calls.push([cmd, ...args]);
			if (args[1] === "list") return JSON.stringify(prs);
			if (args.includes("ls-remote")) return at && `${at}\trefs/heads/${req.branch}\n`;
			if (args[1] === "view") return JSON.stringify({ headRefOid: made, baseRefName: "main" });
			return args[1] === "create" ? "https://github.com/acme/widgets/pull/9\n" : "";
		} };
	};
	const pushed = (c: string[][]) => c.find((x) => x.includes("push"));
	const fresh = rigged([]);
	assert.deepEqual(await ghPublish(req, fresh.run), { url: "https://github.com/acme/widgets/pull/9", number: 9 });
	assert.ok(pushed(fresh.calls)!.includes(`--force-with-lease=refs/heads/${req.branch}:`), "only if the branch does not exist");
	assert.ok(!pushed(fresh.calls)!.some((x) => x.startsWith("+") || x === "--force"));
	const half = rigged([], req.head); // pushed before, PR never opened
	assert.equal((await ghPublish(req, half.run)).number, 9);
	assert.equal(pushed(half.calls), undefined);
	await assert.rejects(ghPublish(req, rigged([], "", other).run), { message: "denied: remote_pr_differs" }, "the branch moved while the PR was opened");
	const pr = { url: "https://github.com/acme/widgets/pull/4", number: 4, headRefOid: req.head, baseRefName: "main" };
	assert.equal((await ghPublish(req, rigged([pr]).run)).number, 4);
	for (const [prs, at, code] of [[[{ ...pr, headRefOid: other }], "", "remote_pr_differs"], [[{ ...pr, baseRefName: "dev" }], "", "remote_pr_differs"], [[], other, "remote_branch_differs"]] as const) {
		const x = rigged([...prs], at);
		await assert.rejects(ghPublish(req, x.run), { message: `denied: ${code}` });
		assert.equal(pushed(x.calls), undefined);
	}
});

test("land is landJob for a repo with no remote, and says so again on a retry", async (t) => {
	const r = rig(t);
	const got = await landMcpJob(r.ctx, { id: ID, mode: "land" });
	assert.equal((got.landed as { commits: number }).commits, 1);
	assert.equal(r.main(), (got.landed as { commit: string }).commit);
	assert.equal(git(r.repo, ["show", "main:a.txt"]), "2");
	const again = await landMcpJob(r.ctx, { id: ID, mode: "land" });
	assert.equal(again.replayed, true);
	assert.deepEqual(again.landed, got.landed);
});

test("only a direct MCP agent job that ended DONE", async (t) => {
	for (const [job, err] of [
		[{ via: undefined }, "denied: unknown_job"],
		[{ via: "rexcel" }, "denied: unknown_job"],
		[{ kind: "shell" }, "denied: unknown_job"],
		[{ outcome: "FAILED" }, "denied: job_not_done"],
		[{ outcome: "running", end: undefined }, "denied: job_not_done"],
	] as const) {
		const r = rig(t, { job });
		await assert.rejects(landMcpJob(r.ctx, { id: ID, mode: "check" }), { message: err }, JSON.stringify(job));
	}
	const r = rig(t);
	await assert.rejects(landMcpJob(r.ctx, { id: "run-20261229-120000-000000", mode: "check" }), { message: "denied: unknown_job" });
});

test("job_land is an owner-tier tool, as job_submit is", async (t) => {
	const r = rig(t, { remote: true, check: false });
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const [admin, scoped] = [0, 1].map(() => randomBytes(24).toString("hex"));
	writeFileSync(join(r.home, "mcp-grants.json"), JSON.stringify([
		{ app: "direct", sha256: sha(admin), tier: "principal-admin" },
		{ app: "scoped", sha256: sha(scoped), threads: "*" },
	]), { mode: 0o600 });
	stateDb(r.home).exec("CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, commit_seq INTEGER, record TEXT)");
	const db = new DatabaseSync(join(r.home, "log.sqlite"), { readOnly: true });
	const srv = listener({ home: r.home, harness: {}, mcpJobLand: { publish: r.ctx.publish, follow: r.ctx.follow } } as never, () => ({ root: 1, rooms: [], artifacts: [] }), db);
	srv.listen(0, "127.0.0.1");
	await once(srv, "listening");
	t.after(() => (srv.close(), db.close()));
	const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;
	const rpc = async (tok: string, method: string, params: object) => {
		const res = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
		const raw = await res.text();
		return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? raw);
	};
	const tools = async (tok: string) => (await rpc(tok, "tools/list", {})).result.tools.map((x: { name: string }) => x.name) as string[];
	assert.ok((await tools(admin)).includes("job_land"));
	assert.ok(!(await tools(scoped)).includes("job_land"));
	const call = async (tok: string, args: object) => (await rpc(tok, "tools/call", { name: "job_land", arguments: args })).result;
	const refused = await rpc(scoped, "tools/call", { name: "job_land", arguments: { id: ID } });
	assert.ok(refused.error || refused.result?.isError, "a scoped app cannot call it");
	assert.equal(r.prs.length, 0);
	const original = r.store.read(ID)!;
	const native = {
		...original, via: "thread:2", workspace: "log",
		contained: { name: "log-" + ID, image: "log-worker" },
		requestKey: "thread.2." + "1".repeat(32), requestDigest: "2".repeat(64),
		gitDir: join(r.home, "contained", ID, "git"),
	};
	r.store.write(native);
	const receipt = (tok: string, args: object) => rpc(tok, "tools/call", { name: "job_receipt", arguments: args });
	const denied = await receipt(scoped, { id: ID });
	assert.ok(denied.error || denied.result?.isError);
	const read = (await receipt(admin, { id: ID })).result.structuredContent;
	assert.equal(read.by, "thread:2");
	assert.equal(read.thread, 2);
	assert.equal(read.contained, true);
	assert.equal((await receipt(admin, { nonce: "unrelated" })).result.content[0].text, "denied: unknown_job");
	for (const change of [{ via: "thread:02" }, { via: "mcp:direct" }, { from: "3" }, { requestKey: "thread.3." + "1".repeat(32) },
		{ requestDigest: undefined }, { contained: undefined }, { kind: "shell" }, { workspace: "other" }, { todo: undefined }]) {
		r.store.write({ ...native, ...change });
		assert.equal((await receipt(admin, { id: ID })).result.content[0].text, "denied: unknown_job");
		assert.equal((await call(admin, { id: ID })).content[0].text, "denied: unknown_job");
	}
	// Exercise the contained read path using a local bare copy with no configured check or container.
	git(r.home, ["clone", "--bare", "--no-hardlinks", r.repo, native.gitDir]);
	r.store.write({ ...native, gitDir: undefined });
	assert.equal((await call(admin, { id: ID })).content[0].text, "denied: unknown_job");
	r.store.write(native);
	const checked = (await call(admin, { id: ID })).structuredContent;
	assert.equal(checked.mode, "check");
	assert.equal(checked.canLand, true);
	assert.deepEqual(checked.files, ["a.txt"]);
	for (const mode of ["pr", "land"]) assert.equal((await call(admin, { id: ID, mode })).content[0].text, "denied: native_check_only");
	assert.equal(r.prs.length, 0);
	assert.equal(r.main(), r.base);
	r.store.write(original);
	const ok = await call(admin, { id: ID, mode: "pr" });
	assert.equal(ok.structuredContent.pr.number, 7);
	assert.equal((await call(admin, { id: ID, mode: "land" })).structuredContent.replayed, true, "a PR'd job is not landed again");
	const bad = await call(admin, { id: "run-20261229-120000-000000" });
	assert.equal(bad.content[0].text, "denied: unknown_job");
});
