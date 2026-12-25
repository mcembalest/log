import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { digestOf, gitRepoOf, webBuildDirFor } from "./night.ts";
import { PLACES } from "./places.ts";

test("gitRepoOf keeps a real git checkout and falls back to placePath('log') for an isolated release snapshot", () => {
	const root = mkdtempSync(join(tmpdir(), "log-night-gitrepo-"));
	try {
		const fakeHome = join(root, "home");
		const logRepo = join(fakeHome, PLACES.log.path);
		const releaseDir = join(root, "release-20261225");
		const checkoutDir = join(root, "checkout");
		mkdirSync(logRepo, { recursive: true });
		mkdirSync(releaseDir, { recursive: true });
		mkdirSync(join(checkoutDir, ".git"), { recursive: true });

		assert.equal(gitRepoOf(checkoutDir, fakeHome), checkoutDir);
		assert.equal(gitRepoOf(releaseDir, fakeHome), logRepo);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("digestOf reads commits from placePath('log') when invoked from a non-git release directory", () => {
	const root = mkdtempSync(join(tmpdir(), "log-night-digest-"));
	try {
		const fakeHome = join(root, "home");
		const logRepo = join(fakeHome, PLACES.log.path);
		const releaseDir = join(root, "release-no-git");
		const memHome = join(root, "mem-home");
		mkdirSync(logRepo, { recursive: true });
		mkdirSync(releaseDir, { recursive: true });
		mkdirSync(memHome, { recursive: true });

		execFileSync("git", ["init", "-b", "main"], { cwd: logRepo, stdio: "ignore" });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: logRepo, stdio: "ignore" });
		execFileSync("git", ["config", "user.name", "Test"], { cwd: logRepo, stdio: "ignore" });
		writeFileSync(join(logRepo, "hello.txt"), "hi\n");
		execFileSync("git", ["add", "hello.txt"], { cwd: logRepo, stdio: "ignore" });
		execFileSync("git", ["commit", "-m", "Fix nightly digest from release dir"], { cwd: logRepo, stdio: "ignore" });

		const d = digestOf({ repo: releaseDir, night: "2026-12-25", since: Date.now() - 3_600_000, home: fakeHome, mem: memHome });
		assert.match(d.text, new RegExp(`^### Commits to ~/${PLACES.log.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} since `));
		assert.match(d.text, /Fix nightly digest from release dir/);
		assert.doesNotMatch(d.text, /not a git repository/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("webBuildDirFor matches configured log repo (absolute or tilde) and skips unrelated repos", () => {
	const root = mkdtempSync(join(tmpdir(), "log-night-webbuild-"));
	try {
		const fakeHome = join(root, "home");
		const logRepo = join(fakeHome, PLACES.log.path);
		const webDir = join(logRepo, "web");
		mkdirSync(webDir, { recursive: true });
		writeFileSync(join(webDir, "package.json"), JSON.stringify({ name: "web" }));

		assert.equal(webBuildDirFor({ repo: logRepo }, fakeHome), webDir);
		assert.equal(webBuildDirFor({ cwd: `~/${PLACES.log.path}` }, fakeHome), webDir);
		assert.equal(webBuildDirFor({ cwd: join(fakeHome, "Artifacts/Log") }, fakeHome), undefined);
		assert.equal(webBuildDirFor({ repo: join(fakeHome, "Code/other-repo") }, fakeHome), undefined);
		assert.equal(webBuildDirFor(undefined, fakeHome), undefined);

		rmSync(join(webDir, "package.json"));
		assert.equal(webBuildDirFor({ repo: logRepo }, fakeHome), undefined);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
