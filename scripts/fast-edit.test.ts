import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { formatSummaryLine, readEvents, summarizeTrace } from "./devloop-trace.ts";
import {
	classifyFastTrack,
	inspectWorktreeChanges,
	MAX_UNTRACKED_BYTES,
	runFastPreviewAndCheck,
	startFastWorktree,
	type RunCmdFn,
} from "./fast-edit.ts";

const git = (cwd: string, ...args: string[]): string =>
	execFileSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@example.com",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@example.com",
		},
	}).trim();

function makeTempRepoWithWorktree(slug = "sample"): { dir: string; repo: string; wt: string } {
	const dir = mkdtempSync(join(tmpdir(), "fast-edit-test-"));
	const repo = join(dir, "repo");
	mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
	mkdirSync(join(repo, "server"), { recursive: true });
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(join(repo, "web", "src", "components"), { recursive: true });
	git(repo, "init", "-b", "main");
	git(repo, "config", "user.name", "Test");
	git(repo, "config", "user.email", "test@example.com");
	writeFileSync(join(repo, "README.md"), "# Log\n");
	writeFileSync(join(repo, ".github", "workflows", "public.yml"), "name: CI\n");
	writeFileSync(join(repo, "server", "mcp-edge.ts"), "export const edge = 1;\n");
	writeFileSync(join(repo, "scripts", "helper.ts"), "export const x = 1;\n");
	writeFileSync(join(repo, "web", "src", "components", "App.tsx"), "export const App = () => null;\n");
	git(repo, "add", ".");
	git(repo, "commit", "-m", "base");

	const started = startFastWorktree(repo, slug, { baseDir: dir, owner: "job-a" });
	return { dir, repo, wt: started.worktree };
}

describe("scripts/fast-edit.ts eligibility guard", () => {
	test("fast-tracks tiny reversible docs/SVG/README edits", () => {
		const r = classifyFastTrack(["web/src/components/teach/thread-map.template.svg", "web/src/components/teach/thread-map.svg", "docs/index.html"], 18);
		assert.equal(r.eligible, true);
		assert.equal(r.kind, "docs");
		assert.equal(classifyFastTrack(["docs/thread-overview.layout.json", "docs/thread-overview.svg", "docs/index.html"], 12).kind, "docs");
		assert.equal(classifyFastTrack(["docs/other.json"], 1).kind, "server");
		assert.equal(classifyFastTrack(["README.md", "docs/index.html", "docs/llms.txt"], 6).kind, "docs");
	});

	test("fast-tracks tiny reversible web UI edits", () => {
		const r = classifyFastTrack(["web/src/components/ToposShell.tsx"], 24);
		assert.equal(r.eligible, true);
		assert.equal(r.kind, "web"); // grounded docs input still needs runtime checks
		const r2 = classifyFastTrack(["web/src/components/App.tsx"], 24);
		assert.equal(r2.eligible, true);
		assert.equal(r2.kind, "web");
		assert.equal(classifyFastTrack(["web/src/components/App.tsx", "docs/index.html"], 24).kind, "web");
		assert.equal(classifyFastTrack(["server/listeners.ts", "docs/index.html"], 24).kind, "server");
		assert.equal(classifyFastTrack(["web/src/components/App.tsx", "server/listeners.ts"], 24).kind, "mixed");
	});

	test("refuses fast-track for protected CI, auth, edge, lockfile, or oversized changes", () => {
		assert.equal(classifyFastTrack([".github/workflows/public.yml"], 10).eligible, false);
		assert.equal(classifyFastTrack(["server/mcp-edge.ts"], 5).eligible, false);
		assert.equal(classifyFastTrack(["package.json"], 2).eligible, false);
		assert.equal(classifyFastTrack(["scripts/deploy.ts"], 12).eligible, false);
		assert.equal(classifyFastTrack(["README.md"], 400).eligible, false);
		assert.equal(
			classifyFastTrack(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts", "i.ts"], 9).eligible,
			false,
		);
	});
});

describe("scripts/fast-edit.ts runner regression tests (runFastPreviewAndCheck + startFastWorktree)", () => {
	test("fail-closed: runFastPreviewAndCheck rejects protected edit BEFORE running preview or check", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("protected");
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		writeFileSync(join(wt, ".github", "workflows", "public.yml"), "name: CI\n# edit\n");
		let ranCmd = false;
		const runCmd: RunCmdFn = () => {
			ranCmd = true;
			return { status: 0, stdout: "", stderr: "" };
		};
		const traceFile = join(dir, "trace.jsonl");
		const res = runFastPreviewAndCheck(wt, { repoRoot: repo, traceId: "t-prot", traceFile, runCmd });
		assert.equal(res.ok, false);
		assert.equal(res.eligible, false);
		assert.match(res.error ?? "", /protected path/i);
		assert.equal(ranCmd, false, "must fail closed before invoking any preview or check command");
		assert.equal(readEvents(traceFile).length, 0, "ineligible edit must not emit trace stages");
	});

	test("diff-cap evasion: staged-only edit > 300 lines fails closed", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("staged-big");
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		const big = Array.from({ length: 320 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
		writeFileSync(join(wt, "scripts", "helper.ts"), big);
		git(wt, "add", "scripts/helper.ts"); // staged only — unstaged `git diff` is empty!

		let ranCmd = false;
		const res = runFastPreviewAndCheck(wt, {
			repoRoot: repo,
			runCmd: () => {
				ranCmd = true;
				return { status: 0, stdout: "", stderr: "" };
			},
		});
		assert.equal(res.ok, false);
		assert.equal(res.eligible, false);
		assert.ok(res.changedLines > 300, `expected > 300 changed lines, got ${res.changedLines}`);
		assert.match(res.error ?? "", /diff too large/i);
		assert.equal(ranCmd, false);
	});

	test("diff-cap evasion: untracked text > 300 lines, binary, and oversized untracked files fail closed", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("untracked");
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		// 1. Untracked > 300 lines
		const big = Array.from({ length: 310 }, (_, i) => `line ${i}`).join("\n") + "\n";
		writeFileSync(join(wt, "scripts", "new-big.ts"), big);
		const rBig = runFastPreviewAndCheck(wt, { repoRoot: repo });
		assert.equal(rBig.ok, false);
		assert.equal(rBig.eligible, false);
		assert.match(rBig.error ?? "", /diff too large/i);
		rmSync(join(wt, "scripts", "new-big.ts"));

		// 2. Untracked binary file (NUL byte)
		writeFileSync(join(wt, "scripts", "blob.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
		const rBin = runFastPreviewAndCheck(wt, { repoRoot: repo });
		assert.equal(rBin.ok, false);
		assert.equal(rBin.eligible, false);
		assert.match(rBin.error ?? "", /binary/i);
		rmSync(join(wt, "scripts", "blob.bin"));

		// 3. Oversized untracked file (> MAX_UNTRACKED_BYTES)
		writeFileSync(join(wt, "scripts", "huge.txt"), "a".repeat(MAX_UNTRACKED_BYTES + 16));
		const rHuge = runFastPreviewAndCheck(wt, { repoRoot: repo });
		assert.equal(rHuge.ok, false);
		assert.equal(rHuge.eligible, false);
		assert.match(rHuge.error ?? "", /too large/i);
	});

	test("diff-cap evasion: tracked binary diff (staged or unstaged) fails closed", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("tracked-bin");
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		writeFileSync(join(wt, "scripts", "helper.ts"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
		git(wt, "add", "scripts/helper.ts");
		const res = runFastPreviewAndCheck(wt, { repoRoot: repo });
		assert.equal(res.ok, false);
		assert.equal(res.eligible, false);
		assert.match(res.error ?? "", /binary/i);
	});

	test("rename protection: renaming FROM or TO a protected path inspects both sides and fails closed", (t) => {
		// Case A: rename FROM protected path -> harmless path
		const a = makeTempRepoWithWorktree("rename-from");
		t.after(() => rmSync(a.dir, { recursive: true, force: true }));
		git(a.wt, "mv", "server/mcp-edge.ts", "scripts/moved-edge.ts");
		const resFrom = runFastPreviewAndCheck(a.wt, { repoRoot: a.repo });
		assert.equal(resFrom.ok, false);
		assert.equal(resFrom.eligible, false);
		assert.ok(resFrom.files.includes("server/mcp-edge.ts"));
		assert.ok(resFrom.files.includes("scripts/moved-edge.ts"));
		assert.match(resFrom.error ?? "", /protected path/i);

		// Case B: rename FROM harmless path -> protected path
		const b = makeTempRepoWithWorktree("rename-to");
		t.after(() => rmSync(b.dir, { recursive: true, force: true }));
		git(b.wt, "mv", "scripts/helper.ts", "server/auth-bypass.ts");
		const resTo = runFastPreviewAndCheck(b.wt, { repoRoot: b.repo });
		assert.equal(resTo.ok, false);
		assert.equal(resTo.eligible, false);
		assert.ok(resTo.files.includes("server/auth-bypass.ts"));
		assert.match(resTo.error ?? "", /protected path/i);
	});

	test("only the recorded owner can resume a dirty worktree", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("owned");
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		writeFileSync(join(wt, "draft"), "unfinished");
		const resume = (owner?: string) => startFastWorktree(repo, "owned", { baseDir: dir, owner });
		assert.throws(() => resume("job-b"), /owner/);
		assert.throws(() => resume(), /owner/);
		assert.equal(resume("job-a").reused, true);
		git(repo, "worktree", "unlock", wt);
		assert.throws(() => resume("job-a"), /owner/);
		git(repo, "worktree", "lock", "--reason", "manual hold", wt);
		assert.throws(() => resume("job-a"), /owner/);
		assert.equal(readFileSync(join(wt, "draft"), "utf8"), "unfinished");
	});

	test("a killed owner can resume, then explicitly hand off without losing drafts or commits", (t) => {
		const { dir, repo } = makeTempRepoWithWorktree("crash-seed");
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const script = new URL("./fast-edit.ts", import.meta.url).href;
		const child = spawnSync("bun", ["-e", `
			import { startFastWorktree } from ${JSON.stringify(script)};
			import { writeFileSync } from "node:fs";
			import { execFileSync } from "node:child_process";
			const { worktree } = startFastWorktree(process.cwd(), "crash", { baseDir: "..", owner: "first" });
			execFileSync("git", ["-C", worktree, "commit", "--allow-empty", "-m", "checkpoint"]);
			writeFileSync(worktree + "/draft", "unfinished");
			process.kill(process.pid, "SIGKILL");
		`], { cwd: repo, encoding: "utf8" });
		assert.equal(child.signal, "SIGKILL", child.stderr);
		const wt = join(dir, "wt-fast-crash");
		const tip = git(wt, "rev-parse", "HEAD");
		const lock = join(git(wt, "rev-parse", "--absolute-git-dir"), "locked");
		utimesSync(lock, 1, 1);
		const resume = (owner: string) => startFastWorktree(repo, "crash", { baseDir: dir, owner });
		assert.throws(() => resume("next"), /owner/);
		assert.equal(resume("first").reused, true);
		git(repo, "worktree", "unlock", wt);
		assert.throws(() => resume("next"), /owner/);
		git(repo, "worktree", "lock", "--reason", "fast-edit:next", wt);
		assert.throws(() => resume("first"), /owner/);
		assert.equal(resume("next").reused, true);
		assert.equal(git(repo, "rev-parse", "refs/heads/fast/crash"), tip);
		assert.equal(readFileSync(join(wt, "draft"), "utf8"), "unfinished");
	});

	test("two processes racing for the same slug admit only one owner", async (t) => {
		const { dir, repo } = makeTempRepoWithWorktree("seed");
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const script = new URL("./fast-edit.ts", import.meta.url).href;
		const start = (owner: string) => promisify(execFile)("bun", ["-e", `
			import { startFastWorktree } from ${JSON.stringify(script)};
			startFastWorktree(process.cwd(), "race", { baseDir: "..", owner: "${owner}" });
		`], { cwd: repo });
		const results = await Promise.allSettled([start("first"), start("second")]);
		assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
		const winner = results[0].status === "fulfilled" ? "first" : "second";
		await start(winner);
		await assert.rejects(start(winner === "first" ? "second" : "first"), /owner/);
	});

	test("worktree verification: refuses arbitrary directory, symlink, wrong branch, main checkout, or subdirectory", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("verified");
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		// 1. Pre-existing arbitrary directory at wt-fast-bogus
		const bogus = join(dir, "wt-fast-bogus");
		mkdirSync(bogus, { recursive: true });
		assert.throws(
			() => startFastWorktree(repo, "bogus", { baseDir: dir }),
			/refusing to reuse unverified path/i,
		);

		// 2. Pre-existing symlink at wt-fast-link
		const link = join(dir, "wt-fast-link");
		symlinkSync(wt, link);
		assert.throws(
			() => startFastWorktree(repo, "link", { baseDir: dir }),
			/refusing to reuse unverified path/i,
		);

		// 3. Registered worktree on WRONG branch
		const wrongWt = join(dir, "wt-fast-wrongbranch");
		git(repo, "worktree", "add", "-b", "other/branch", wrongWt, "main");
		assert.throws(
			() => startFastWorktree(repo, "wrongbranch", { baseDir: dir }),
			/branch mismatch/i,
		);

		// 4. Valid registered worktree on fast/verified reuses cleanly
		const reused = startFastWorktree(repo, "verified", { baseDir: dir, owner: "job-a" });
		assert.equal(reused.reused, true);

		// 5. runFastPreviewAndCheck refuses main checkout and worktree subdirectory
		writeFileSync(join(repo, "scripts", "helper.ts"), "export const x = 2;\n");
		const rMain = runFastPreviewAndCheck(repo, { repoRoot: repo });
		assert.equal(rMain.ok, false);
		assert.match(rMain.error ?? "", /main repository/i);

		const rSub = runFastPreviewAndCheck(join(wt, "scripts"), { repoRoot: repo });
		assert.equal(rSub.ok, false);
		assert.match(rSub.error ?? "", /not the git worktree root/i);
	});

	test("honest timestamps: server/web diff-only run records file mtime for first_edit and emits NO preview stage", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("honest-server");
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		const target = join(wt, "scripts", "helper.ts");
		writeFileSync(target, "export const x = 2;\n");
		// Set file mtime to 5 minutes in the past to verify first_edit uses actual file mtime, not preview invocation time.
		const pastMs = Math.floor((Date.now() - 300_000) / 1000) * 1000;
		utimesSync(target, pastMs / 1000, pastMs / 1000);

		const cmds: string[][] = [];
		const runCmd: RunCmdFn = (cmd, args) => {
			cmds.push([cmd, ...args]);
			return { status: 0, stdout: "ok", stderr: "" };
		};
		const traceFile = join(dir, "trace.jsonl");
		const res = runFastPreviewAndCheck(wt, { repoRoot: repo, traceId: "t-srv", traceFile, runCmd });
		assert.equal(res.ok, true);
		assert.equal(res.eligible, true);
		assert.equal(res.kind, "server");
		assert.equal(res.hasPreviewArtifact, false);
		assert.equal(res.previewArtifact, null);
		assert.equal(res.previewMs, null);
		assert.equal(cmds.length, 1, "only focused check should run for server diff-only edit");

		const events = readEvents(traceFile);
		const firstEdit = events.find((e) => e.stage === "first_edit");
		const preview = events.find((e) => e.stage === "preview");
		const check = events.find((e) => e.stage === "check");
		assert.ok(firstEdit, "first_edit should be recorded from actual file mtime");
		assert.equal(firstEdit.ts, pastMs, "first_edit must record actual file mtime, not preview call time");
		assert.equal(preview, undefined, "diff-only server/web run must NOT emit a fake preview timestamp");
		assert.ok(check, "check stage should be recorded");
		assert.equal(check.meta?.hasPreviewArtifact, false);
	});

	test("honest timestamps: docs run consumes --preview immutable receipt without touching tracked docs/index.html", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("honest-docs");
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		const target = join(wt, "README.md");
		writeFileSync(target, "# Log\nUpdated line.\n");
		const pastMs = Math.floor((Date.now() - 120_000) / 1000) * 1000;
		utimesSync(target, pastMs / 1000, pastMs / 1000);

		const snapDir = join(dir, "log-docs-snap");
		mkdirSync(snapDir, { recursive: true });
		const snapPath = join(snapDir, "index.html");
		writeFileSync(snapPath, "<!doctype html><title>snap</title>");
		const startedIso = new Date(pastMs + 5000).toISOString();
		const readyIso = new Date(pastMs + 5086).toISOString();
		const sha256 = "a".repeat(64);
		const snapUrl = `file://${snapPath}`;

		const cmds: string[][] = [];
		const runCmd: RunCmdFn = (cmd, args) => {
			cmds.push([cmd, ...args]);
			if (args.includes("--preview")) {
				return {
					status: 0,
					stdout: JSON.stringify({ started: startedIso, ready: readyIso, url: snapUrl, sha256 }) + "\n",
					stderr: "",
				};
			}
			return { status: 0, stdout: "ok", stderr: "" };
		};
		const traceFile = join(dir, "trace.jsonl");
		const res = runFastPreviewAndCheck(wt, { repoRoot: repo, traceId: "t-docs", traceFile, runCmd });
		assert.equal(res.ok, true);
		assert.equal(res.kind, "docs");
		assert.equal(res.hasPreviewArtifact, true);
		assert.equal(res.previewArtifact, snapUrl);
		assert.equal(res.previewReceipt?.sha256, sha256);
		assert.equal(res.previewReceipt?.path, snapPath);
		assert.equal(typeof res.previewMs, "number");
		assert.equal(cmds.length, 2, "docs run calls build-docs --preview and JS syntax check");
		assert.ok(cmds[0].includes("--preview"), "must invoke build-docs.ts --preview");

		const events = readEvents(traceFile);
		const firstEdit = events.find((e) => e.stage === "first_edit");
		const preview = events.find((e) => e.stage === "preview");
		const check = events.find((e) => e.stage === "check");
		assert.ok(firstEdit && firstEdit.ts === pastMs);
		assert.ok(preview && preview.ts === Date.parse(readyIso), "preview stage must use receipt ready timestamp");
		assert.ok(check && check.meta?.hasPreviewArtifact === true);
		// The exact landing scope and both measured durations are in the ledger.
		assert.equal(res.scope?.mode, "docs-prose");
		assert.equal(check.meta?.scope, "docs-prose");
		assert.equal(check.meta?.previewMs, res.previewMs);
		assert.equal(check.meta?.checkMs, res.checkMs);
		assert.match(formatSummaryLine(summarizeTrace(events, "t-docs")), /scope=docs-prose preview-run=\S+ check-run=\S+$/);

		// Invalid --preview receipt fails closed
		const badRes = runFastPreviewAndCheck(wt, {
			repoRoot: repo,
			runCmd: () => ({ status: 0, stdout: "not-json\n", stderr: "" }),
		});
		assert.equal(badRes.ok, false);
		assert.match(badRes.error ?? "", /invalid docs --preview JSON receipt/i);

		// Sanity check inspectWorktreeChanges directly on staged+unstaged combo
		const ins = inspectWorktreeChanges(wt);
		assert.equal(ins.ok, true);
		assert.deepEqual(ins.files, ["README.md"]);
		assert.equal(ins.changedLines, 1);
	});

	// main is one commit behind origin/main, as in a checkout that fetched but never pulled.
	function staleMain(slug: string) {
		const t = makeTempRepoWithWorktree(slug);
		const old = git(t.repo, "rev-parse", "main");
		for (let i = 0; i < 12; i++) writeFileSync(join(t.repo, "scripts", `landed-${i}.ts`), `export const n = ${i};\n`);
		git(t.repo, "add", ".");
		git(t.repo, "commit", "-m", "landed");
		const landed = git(t.repo, "rev-parse", "HEAD");
		git(t.repo, "update-ref", "refs/remotes/origin/main", landed);
		git(t.repo, "reset", "--hard", old);
		return { ...t, old, landed };
	}

	test("start uses origin/main when it is newer, and local main when that is ahead", (t) => {
		const { dir, repo, old, landed } = staleMain("stale-start");
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const { worktree } = startFastWorktree(repo, "fresh", { baseDir: dir });
		assert.equal(git(worktree, "rev-parse", "HEAD"), landed);
		assert.throws(() => git(worktree, "rev-parse", "--abbrev-ref", "@{upstream}"), "must not track main");

		git(repo, "update-ref", "refs/remotes/origin/main", old);
		git(repo, "commit", "--allow-empty", "-m", "local only");
		const ahead = startFastWorktree(repo, "ahead", { baseDir: dir });
		assert.equal(git(ahead.worktree, "rev-parse", "HEAD"), git(repo, "rev-parse", "main"));
	});

	test("preview counts only the worktree's own changes when local main is stale and node_modules is linked", (t) => {
		const { dir, repo } = staleMain("stale-preview");
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const { worktree } = startFastWorktree(repo, "count", { baseDir: dir });
		for (const sub of ["", "web"]) {
			mkdirSync(join(repo, sub, "node_modules"), { recursive: true });
			symlinkSync(join(repo, sub, "node_modules"), join(worktree, sub, "node_modules"));
		}
		assert.deepEqual(inspectWorktreeChanges(worktree).files, []);
		writeFileSync(join(worktree, "README.md"), "# Log\nOne line.\n");
		assert.deepEqual(inspectWorktreeChanges(worktree).files, ["README.md"]);
		// Committing must not hide the edit from the cap or the scope.
		git(worktree, "commit", "-am", "edit");
		const committed = inspectWorktreeChanges(worktree);
		assert.deepEqual(committed.files, ["README.md"]);
		assert.equal(committed.scope?.mode, "docs-prose");
	});

	test("start and preview work from inside a worktree, and still refuse the main checkout", (t) => {
		const { dir, repo, wt } = makeTempRepoWithWorktree("inside");
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		assert.equal(startFastWorktree(wt, "inside", { baseDir: dir, owner: "job-a" }).reused, true);
		assert.equal(startFastWorktree(wt, "sibling", { baseDir: dir }).reused, false);
		writeFileSync(join(wt, "scripts", "helper.ts"), "export const x = 2;\n");
		const runCmd: RunCmdFn = () => ({ status: 0, stdout: "", stderr: "" });
		assert.equal(runFastPreviewAndCheck(wt, { repoRoot: wt, runCmd }).ok, true);
		assert.match(runFastPreviewAndCheck(repo, { repoRoot: wt, runCmd }).error ?? "", /main repository/i);
	});

	test("the CLI checks ownership on start and previews its own worktree from any cwd", (t) => {
		const { dir, repo } = makeTempRepoWithWorktree("cli");
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		// The script run is the worktree's own copy, so its root is the worktree. A failing check proves it got that far.
		const src = resolve(import.meta.dirname);
		for (const f of ["fast-edit.ts", "change-scope.ts", "devloop-trace.ts", "docs/inputs.ts"]) cpSync(join(src, f), join(repo, "scripts", f));
		cpSync(join(src, "../server/home.ts"), join(repo, "server/home.ts"));
		mkdirSync(join(repo, "web/src/lib"), { recursive: true });
		cpSync(join(src, "../web/src/lib/vocabulary.ts"), join(repo, "web/src/lib/vocabulary.ts"));
		writeFileSync(join(repo, "package.json"), '{"scripts":{"check":"echo focused-check-ran >&2; exit 1"}}\n');
		git(repo, "add", ".");
		git(repo, "commit", "-m", "tools");
		const slug = "test-" + randomUUID();
		const start = (owner: string) => spawnSync("bun", [join(repo, "scripts/fast-edit.ts"), "start", slug, "--owner", owner],
			{ cwd: dir, encoding: "utf8", env: { ...process.env, LOG_HOME: join(dir, "home") } });
		const created = start("job-a");
		assert.equal(created.status, 0, created.stderr);
		const claimed = join("/tmp", "wt-fast-" + slug);
		try {
			assert.match(start("job-b").stderr, /owner/);
			assert.match(start("job-a").stdout, /reused/);
		} finally {
			git(repo, "worktree", "unlock", claimed);
			git(repo, "worktree", "remove", claimed);
		}
		const { worktree } = startFastWorktree(repo, "cli-run", { baseDir: dir });
		writeFileSync(join(worktree, "scripts", "helper.ts"), "export const x = 2;\n");
		for (const [cwd, arg] of [[worktree, "."], [join(worktree, "scripts"), ".."], [realpathSync(tmpdir()), worktree]]) {
			const run = spawnSync("bun", [join(worktree, "scripts/fast-edit.ts"), "preview", arg], { cwd, encoding: "utf8", env: { ...process.env, LOG_HOME: join(dir, "home") } });
			assert.match(run.stderr, /eligible=true\).*focused-check-ran/s, `from ${cwd}`);
		}
	});
});
