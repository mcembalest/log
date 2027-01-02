import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landCheck, landJob } from "./jobs-worktree.ts";

const git = (cwd: string, args: string[]) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@example.com",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@example.com",
		},
	}).trim();

function withTestGitIdentity(t: test.TestContext): void {
	const keys = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const;
	const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
	process.env.GIT_AUTHOR_NAME = "Test";
	process.env.GIT_AUTHOR_EMAIL = "test@example.com";
	process.env.GIT_COMMITTER_NAME = "Test";
	process.env.GIT_COMMITTER_EMAIL = "test@example.com";
	t.after(() => {
		for (const k of keys) {
			if (prev[k] === undefined) delete process.env[k];
			else process.env[k] = prev[k];
		}
	});
}

function makeStore() {
	const recs = new Map<string, any>();
	const all = () => [...recs.values()];
	return {
		dir: "",
		read: (id: string) => recs.get(id),
		all,
		open: () => all().filter((j) => !j.closed),
		write: (rec: any) => recs.set(rec.id, rec),
	};
}

function makeTestRepo(): { dir: string; repo: string; baseSha: string } {
	const dir = mkdtempSync(join(tmpdir(), "log-land-test-"));
	const repo = join(dir, "repo");
	execFileSync("mkdir", ["-p", repo]);
	git(repo, ["init", "-b", "main"]);
	git(repo, ["config", "user.name", "Test"]);
	git(repo, ["config", "user.email", "test@example.com"]);
	writeFileSync(join(repo, "a.txt"), "1\n");
	writeFileSync(join(repo, "b.txt"), "1\n");
	// Check invariant: a + b <= 3. Each branch changing 1->2 passes alone (3 <= 3),
	// but their combined merge gives 2 + 2 = 4 > 3!
	writeFileSync(
		join(repo, "land-check.sh"),
		`#!/bin/sh\na=$(cat a.txt)\nb=$(cat b.txt)\nsum=$((a + b))\ntest "$sum" -le 3\n`,
		{ mode: 0o755 },
	);
	git(repo, ["add", "a.txt", "b.txt", "land-check.sh"]);
	git(repo, ["commit", "-m", "base"]);
	const baseSha = git(repo, ["rev-parse", "HEAD"]);
	return { dir, repo, baseSha };
}

test("Fixture 1: two independently green branches whose merge breaks fail closed post-rebase and retain branch", (t) => {
	withTestGitIdentity(t);
	const { dir, repo, baseSha } = makeTestRepo();
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	// Branch B starts from base and changes b.txt to 2 (green on base: 1 + 2 = 3 <= 3).
	const wtB = join(dir, "wt-b");
	git(repo, ["worktree", "add", "-b", "job/branch-b", wtB, baseSha]);
	writeFileSync(join(wtB, "b.txt"), "2\n");
	git(wtB, ["add", "b.txt"]);
	git(wtB, ["commit", "-m", "branch B sets b=2"]);
	const tipB = git(wtB, ["rev-parse", "HEAD"]);

	// Verify Branch B passes check in isolation against base.
	const preCheck = landCheck(repo, baseSha, { worktree: wtB });
	assert.equal(preCheck.ok, true, "Branch B is green on its own base");

	// Meanwhile Branch A lands on main, changing a.txt to 2 (also green: 2 + 1 = 3 <= 3).
	writeFileSync(join(repo, "a.txt"), "2\n");
	git(repo, ["add", "a.txt"]);
	git(repo, ["commit", "-m", "branch A sets a=2"]);
	const mainSha = git(repo, ["rev-parse", "HEAD"]);

	// Now landJob attempts to land Branch B onto main: git rebase succeeds cleanly (different files!),
	// but the EXACT combined post-rebase candidate has a=2, b=2 -> sum=4 > 3 -> MUST FAIL CLOSED!
	const store = makeStore();
	const job = { id: "job-b", repo, worktree: wtB, branch: "job/branch-b", base: baseSha };
	store.write(job);
	const res = landJob(store, job);

	assert.equal(res.ok, false, "combined post-rebase check must fail closed");
	assert.match(String(res.reason), /check failed/i);
	assert.equal(git(repo, ["rev-parse", "refs/heads/main"]), mainSha, "main must remain untouched");
	assert.equal(git(repo, ["rev-parse", "refs/heads/job/branch-b"]), tipB, "branch must be retained on failure");
});

test("Fixture 2: absent required container fails closed (never ok: true) and retains branch", (t) => {
	withTestGitIdentity(t);
	const { dir, repo, baseSha } = makeTestRepo();
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	const wt = join(dir, "wt-contained");
	git(repo, ["worktree", "add", "-b", "job/contained-absent", wt, baseSha]);
	writeFileSync(join(wt, "b.txt"), "2\n");
	git(wt, ["add", "b.txt"]);
	git(wt, ["commit", "-m", "contained change"]);
	const tip = git(wt, ["rev-parse", "HEAD"]);

	const job = {
		id: "job-contained-absent",
		repo,
		worktree: wt,
		branch: "job/contained-absent",
		base: baseSha,
		contained: { name: "nonexistent-log-container-fixture-999999" },
	};

	const chk = landCheck(repo, baseSha, job);
	assert.equal(chk.ok, false, "landCheck must fail closed when required container is absent");
	assert.match(String(chk.why), /absent/i);

	const store = makeStore();
	store.write(job);
	const res = landJob(store, job);
	assert.equal(res.ok, false, "landJob must fail closed when required container is absent");
	assert.equal(git(repo, ["rev-parse", "refs/heads/main"]), baseSha, "main must remain untouched");
	assert.equal(git(repo, ["rev-parse", "refs/heads/job/contained-absent"]), tip, "branch must be retained");
});

test("Fixture 3: stale base on contained job fails closed when main moved (cannot validate combined candidate)", (t) => {
	withTestGitIdentity(t);
	const { dir, repo, baseSha } = makeTestRepo();
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	const wt = join(dir, "wt-contained-stale");
	git(repo, ["worktree", "add", "-b", "job/contained-stale", wt, baseSha]);
	writeFileSync(join(wt, "b.txt"), "2\n");
	git(wt, ["add", "b.txt"]);
	git(wt, ["commit", "-m", "contained change on old base"]);
	const tip = git(wt, ["rev-parse", "HEAD"]);

	// Advance main so rebased !== tip.
	writeFileSync(join(repo, "a.txt"), "2\n");
	git(repo, ["add", "a.txt"]);
	git(repo, ["commit", "-m", "main moved"]);
	const mainSha = git(repo, ["rev-parse", "HEAD"]);

	const store = makeStore();
	const job = {
		id: "job-contained-stale",
		repo,
		worktree: wt,
		branch: "job/contained-stale",
		base: baseSha,
		contained: { name: "some-container" },
	};
	store.write(job);
	const res = landJob(store, job);
	assert.equal(res.ok, false, "contained job with moved base must fail closed instead of landing unvalidated rebase");
	assert.match(String(res.reason), /moved/i);
	assert.equal(git(repo, ["rev-parse", "refs/heads/main"]), mainSha, "main must remain untouched");
	assert.equal(git(repo, ["rev-parse", "refs/heads/job/contained-stale"]), tip, "branch must be retained");
});
