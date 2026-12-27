import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { cleanupJob } from "./jobs-lifecycle.ts";
import { openStore } from "./jobs-store.ts";
import { landJob, makeWorktree } from "./jobs-worktree.ts";

const tmps: string[] = [];
const mkTmp = (prefix: string) => {
	const d = mkdtempSync(join(tmpdir(), prefix));
	tmps.push(d);
	return d;
};

const runGit = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@example.com",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@example.com",
			...env,
		},
	}).trim();

const makeRepo = () => {
	const dir = mkTmp("log-lifecycle-repo-");
	runGit(dir, ["init", "-b", "main"]);
	writeFileSync(join(dir, "README.md"), "hello\n");
	runGit(dir, ["add", "README.md"]);
	runGit(dir, ["commit", "-m", "initial"]);
	return dir;
};

const makeContainedJob = (id: string, repo: string, home: string, wtRoot: string) => {
	const store = openStore(home);
	const job: any = {
		id,
		kind: "agent",
		name: `test-${id}`,
		cwd: repo,
		formula: "> audit only",
		contained: { name: `log-${id}`, image: "log-worker" },
		outcome: "DONE",
		closed: Date.now(),
		closedBy: "DONE",
		events: [],
		runs: [],
	};
	const made: any = makeWorktree(job, wtRoot, { contained: true, home, store } as any);
	assert.equal(made.error, undefined);
	Object.assign(job, { repo: made.repo, worktree: made.worktree, branch: made.branch, base: made.base, gitDir: made.gitDir, cwd: made.worktree });
	store.write(job);
	return { store, job };
};

afterEach(() => {
	while (tmps.length) {
		try {
			rmSync(tmps.pop()!, { recursive: true, force: true });
		} catch {}
	}
});

describe("cleanupJob for DONE contained jobs", () => {
	test("reclaims worktree, git dir, and scratch when DONE job made 0 commits and left a clean tree", () => {
		const repo = makeRepo();
		const home = mkTmp("log-lifecycle-home-");
		const wtRoot = join(home, "worktrees");
		const { store, job } = makeContainedJob("run-20261227-070000-aaaa11", repo, home, wtRoot);

		assert.equal(existsSync(job.worktree), true);
		assert.equal(existsSync(job.gitDir), true);
		const scratch = join(home, "contained", job.id);
		assert.equal(existsSync(scratch), true);

		cleanupJob(store, job, { home });

		const after: any = store.read(job.id);
		assert.equal(existsSync(job.worktree), false);
		assert.equal(existsSync(job.gitDir), false);
		assert.equal(existsSync(scratch), false);
		assert.equal(after.cleaned?.worktreeGone, true);
		assert.equal(after.cleaned?.noChanges, true);

		const landed: any = landJob(store, after);
		assert.equal(landed.ok, true);
		assert.equal(landed.count, 0);
		assert.equal(landed.already, true);
	});

	test("keeps worktree and git dir when DONE job made a commit", () => {
		const repo = makeRepo();
		const home = mkTmp("log-lifecycle-home-");
		const wtRoot = join(home, "worktrees");
		const { store, job } = makeContainedJob("run-20261227-070000-bbbb22", repo, home, wtRoot);

		writeFileSync(join(job.worktree, "note.txt"), "real change\n");
		runGit(job.worktree, ["add", "note.txt"]);
		runGit(job.worktree, ["commit", "-m", "add note"]);

		cleanupJob(store, job, { home });

		const after: any = store.read(job.id);
		assert.equal(existsSync(job.worktree), true);
		assert.equal(existsSync(job.gitDir), true);
		assert.equal(after.cleaned?.noChanges, undefined);
		assert.equal(after.cleaned?.worktreeGone, undefined);
	});

	test("keeps worktree and git dir when DONE job has 0 commits but uncommitted edits", () => {
		const repo = makeRepo();
		const home = mkTmp("log-lifecycle-home-");
		const wtRoot = join(home, "worktrees");
		const { store, job } = makeContainedJob("run-20261227-070000-cccc33", repo, home, wtRoot);

		writeFileSync(join(job.worktree, "draft.txt"), "uncommitted\n");

		cleanupJob(store, job, { home });

		const after: any = store.read(job.id);
		assert.equal(existsSync(job.worktree), true);
		assert.equal(existsSync(job.gitDir), true);
		assert.equal(after.cleaned?.noChanges, undefined);
		assert.equal(after.cleaned?.worktreeGone, undefined);
	});
});
