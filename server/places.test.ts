import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { repos } from "./places.ts";

function fixture() {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "log-inventory-")));
	const code = join(home, "Code");
	mkdirSync(code);
	const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		env: {
			HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "test@example.invalid",
			GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "test@example.invalid",
		},
	}).trim();
	function init(path: string) {
		git(home, "init", "-q", "-b", "main", path);
		git(path, "commit", "-q", "--allow-empty", "-m", "initial");
		return path;
	}
	return { home, code, git, init };
}

test("one named backup retains linked branch and detached commits in a full bundle", () => {
	const { home, code, git, init } = fixture();
	const main = init(join(code, "log"));
	const linked = join(code, "Log task"), detached = join(code, "log-review");
	git(main, "worktree", "add", "-q", "-b", "topic", linked);
	git(main, "worktree", "add", "-q", "--detach", detached);
	git(linked, "commit", "-q", "--allow-empty", "-m", "topic");
	git(detached, "commit", "-q", "--allow-empty", "-m", "detached");
	const paths = repos(home);
	assert.deepEqual(paths, { artifacts: join(home, "Artifacts"), rexcel: main });
	const bundle = join(home, "backup.bundle"), restore = join(home, "restore");
	git(paths.rexcel, "bundle", "create", bundle, "--all");
	git(home, "init", "-q", "--bare", "-b", "main", restore);
	const refs = git(restore, "bundle", "unbundle", bundle);
	for (const path of [main, linked, detached]) {
		const tip = git(path, "rev-parse", "HEAD");
		assert.ok(refs.includes(tip), path);
		assert.equal(git(restore, "cat-file", "-t", tip), "commit");
	}
});

test("primary wins over earlier aliases and linked checkouts, distinct clones keep their own keys", () => {
	const { home, code, git, init } = fixture();
	const primary = init(join(code, "project"));
	symlinkSync(primary, join(code, "alias"));
	git(primary, "worktree", "add", "-q", "-b", "ahead", join(code, "ahead"));
	for (const name of ["project-2", "projectx"]) git(code, "clone", "-q", primary, name);
	const paths = repos(home);
	assert.equal(paths.project, primary);
	assert.equal(paths.projectx, join(code, "projectx"));
	assert.equal(paths.projectxx, join(code, "project-2"));
	assert.deepEqual(Object.values(paths).sort(), [
		join(home, "Artifacts"), join(code, "log"), primary, join(code, "project-2"), join(code, "projectx"),
	].sort());
	assert.deepEqual(repos(home), paths);
});

test("one relative link survives an outside primary, stale and malformed markers are never folded", () => {
	const { home, code, git, init } = fixture();
	const outside = init(join(home, "outside"));
	const a = join(code, "alpha"), b = join(code, "beta"), stale = join(code, "stale"), broken = join(code, "broken");
	git(outside, "worktree", "add", "-q", "-b", "alpha", a);
	git(outside, "worktree", "add", "-q", "-b", "beta", b);
	const dir = git(a, "rev-parse", "--absolute-git-dir");
	writeFileSync(join(a, ".git"), "gitdir: " + relative(a, dir) + "\n");
	writeFileSync(join(dir, "gitdir"), relative(dir, join(a, ".git")) + "\n");
	mkdirSync(stale);
	writeFileSync(join(stale, ".git"), "gitdir: " + dir + "\n");
	mkdirSync(broken);
	writeFileSync(join(broken, ".git"), "gitdir: ../missing\n");
	assert.deepEqual(repos(home), { artifacts: join(home, "Artifacts"), rexcel: join(code, "log"), alpha: a, stale, broken });
});

test("a separate gitdir stays independent of a same-named configured bundle", () => {
	const { home, code, git } = fixture();
	const path = join(code, "rexcel");
	git(home, "init", "-q", "-b", "main", "--separate-git-dir", join(home, "metadata"), path);
	symlinkSync(path, join(code, "alias"));
	assert.deepEqual(repos(home), { artifacts: join(home, "Artifacts"), rexcel: join(code, "log"), rexcelx: path });
});
