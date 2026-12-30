// Fast-track local edit loop for tiny reversible changes with unambiguous source.
// Eliminates multi-minute queue/ceremony overhead while keeping every safety gate intact:
//   1. Creates or safely reuses a verified isolated git worktree in ~100ms (never touches main).
//   2. Inspects staged + unstaged + untracked + both sides of renames; rejects binary, ambiguous,
//      unbounded, protected, or oversized edits fail-closed BEFORE running any preview or check.
//   3. Runs exact focused local preview + check and emits honest timestamps via `scripts/devloop-trace.ts`
//      (file mtime for `first_edit`; `preview` only when an actual preview artifact is built).
//
//   bun scripts/fast-edit.ts start <slug> [--owner WORK-ID] [--trace-id ID] [--request-ts MS]
//   Reuse needs the same --owner WORK-ID. Without it, start only creates new checkouts.
//   After a crash, see the work ID in git worktree list --porcelain. Resume with the same ID.
//   Release with git worktree unlock <dir> only after confirming the owner is finished.
//   To claim a reviewed, unlocked checkout: git worktree lock --reason fast-edit:WORK-ID <dir>.
//   bun scripts/fast-edit.ts preview <worktree-dir> [--trace-id ID] [--first-edit-ts MS]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyWorktree, isProtectedPath, type ScopeResult } from "./change-scope.ts";
import { DIAGRAM_ASSETS, GENERATED_DOCS, isPublicMarkdown, matchesDocsInput, OVERVIEW_LAYOUT } from "./docs/inputs.ts";
import { formatSummaryLine, readEvents, recordStage, summarizeTrace } from "./devloop-trace.ts";

const ROOT = resolve(import.meta.dirname, "..");

export const MAX_FAST_FILES = 8;
export const MAX_FAST_LINES = 300;
export const MAX_UNTRACKED_BYTES = 256 * 1024;

export interface FastTrackEligibility {
	eligible: boolean;
	kind: "docs" | "web" | "server" | "mixed";
	reason?: string;
}

export function classifyFastTrack(files: string[], changedLines: number): FastTrackEligibility {
	if (files.length === 0) return { eligible: false, kind: "mixed", reason: "no changed files" };
	if (files.length > MAX_FAST_FILES) {
		return { eligible: false, kind: "mixed", reason: `too many files (${files.length} > ${MAX_FAST_FILES})` };
	}
	if (changedLines > MAX_FAST_LINES) {
		return { eligible: false, kind: "mixed", reason: `diff too large (${changedLines} > ${MAX_FAST_LINES} lines)` };
	}
	for (const f of files) {
		if (isProtectedPath(f)) {
			return { eligible: false, kind: "mixed", reason: `protected path requires full review: ${f}` };
		}
	}
	// Being a reference-generation input does not make production code documentation.
	// Keep the runtime check even when a source edit also changes generated docs.
	const documentation = (f: string) => GENERATED_DOCS.includes(f) || DIAGRAM_ASSETS.includes(f) ||
		isPublicMarkdown(f) || f === OVERVIEW_LAYOUT || f === "scripts/build-docs.ts" || (f.startsWith("scripts/docs/") && matchesDocsInput(f));
	const runtime = files.filter(f => !documentation(f));
	if (!runtime.length) return { eligible: true, kind: "docs" };
	const webOnly = runtime.every((f) => f.startsWith("web/"));
	if (webOnly) return { eligible: true, kind: "web" };
	const serverOnly = runtime.every((f) => !f.startsWith("web/"));
	if (serverOnly) return { eligible: true, kind: "server" };
	return { eligible: true, kind: "mixed" };
}

export interface WorktreeEntry {
	path: string;
	realPath: string;
	head?: string;
	branch?: string;
	detached?: boolean;
	bare?: boolean;
	lockReason?: string;
}

export interface WorktreeInspection {
	ok: boolean;
	files: string[];
	changedLines: number;
	earliestEditMtimeMs?: number;
	diffStat: string;
	/** What landing this diff will run (`scripts/change-scope.ts`), measured against the merge base with main. */
	scope?: ScopeResult;
	error?: string;
}

export interface CmdResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

export type RunCmdFn = (cmd: string, args: string[], cwd: string) => CmdResult;

export interface PreviewOptions {
	traceId?: string;
	traceFile?: string;
	firstEditTs?: number;
	repoRoot?: string;
	expectedBranch?: string;
	runCmd?: RunCmdFn;
}

export interface DocsPreviewReceipt {
	url: string;
	path: string;
	sha256: string;
	started: string;
	ready: string;
}

export interface PreviewResult {
	ok: boolean;
	eligible: boolean;
	kind: FastTrackEligibility["kind"];
	files: string[];
	changedLines: number;
	hasPreviewArtifact: boolean;
	previewArtifact: string | null;
	previewReceipt?: DocsPreviewReceipt | null;
	previewMs: number | null;
	checkMs: number;
	diffStat: string;
	scope?: ScopeResult;
	previewHint: string;
	error?: string;
}

const defaultRunCmd: RunCmdFn = (cmd, args, cwd) => {
	const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
	return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

const gitRaw = (cwd: string, ...args: string[]): string =>
	execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const git = (cwd: string, ...args: string[]): string => gitRaw(cwd, ...args).trim();

const safeRealpath = (p: string): string | null => {
	try {
		return realpathSync(p);
	} catch {
		return null;
	}
};

export function listRegisteredWorktrees(repoRoot: string): WorktreeEntry[] {
	const out = gitRaw(repoRoot, "worktree", "list", "--porcelain");
	const entries: WorktreeEntry[] = [];
	let cur: Partial<WorktreeEntry> | null = null;
	for (const line of out.split("\n")) {
		if (line.startsWith("worktree ")) {
			if (cur?.path) entries.push(cur as WorktreeEntry);
			const p = line.slice("worktree ".length);
			cur = { path: p, realPath: safeRealpath(p) ?? resolve(p) };
		} else if (!cur) {
			continue;
		} else if (line.startsWith("HEAD ")) {
			cur.head = line.slice("HEAD ".length).trim();
		} else if (line.startsWith("branch ")) {
			cur.branch = line.slice("branch ".length).trim();
		} else if (line === "detached") {
			cur.detached = true;
		} else if (line.startsWith("locked ")) {
			cur.lockReason = line.slice("locked ".length);
		} else if (line === "bare") {
			cur.bare = true;
		}
	}
	if (cur?.path) entries.push(cur as WorktreeEntry);
	return entries;
}

/** The main checkout behind any checkout of the repo (git lists it first), so this script works from inside a worktree. */
export const mainCheckout = (dir: string): string => listRegisteredWorktrees(dir)[0]?.path ?? dir;

const commitOf = (repo: string, ref: string): string | null => {
	try {
		return git(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
	} catch {
		return null;
	}
};

const isAncestor = (repo: string, a: string, b: string): boolean =>
	spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", a, b], { stdio: "ignore" }).status === 0;

const LOCAL_MAIN = "refs/heads/main";
const REMOTE_MAIN = "refs/remotes/origin/main";

/** Where a new edit starts: origin/main as last fetched, unless local main already contains it. */
export function defaultBase(repo: string): string {
	const local = commitOf(repo, LOCAL_MAIN);
	const remote = commitOf(repo, REMOTE_MAIN);
	return remote && !(local && isAncestor(repo, remote, local)) ? remote : (local ?? "main");
}

/** The commit a worktree's own work starts from: its newest merge base with main or origin/main, so a stale local main
 * doesn't count commits that already landed. */
export function worktreeBase(repo: string): string {
	let base: string | null = null;
	for (const ref of [REMOTE_MAIN, LOCAL_MAIN]) {
		const tip = commitOf(repo, ref);
		if (!tip) continue;
		let found: string;
		try {
			found = git(repo, "merge-base", tip, "HEAD");
		} catch {
			continue; // unrelated history
		}
		if (!base || isAncestor(repo, base, found)) base = found;
	}
	return base ?? "HEAD";
}

export function verifyIsolatedWorktree(
	worktreeDir: string,
	opts?: { repoRoot?: string; expectedBranch?: string; resumeOwner?: string },
): { ok: true; realWorktree: string; branch: string } | { ok: false; error: string } {
	let lst;
	try {
		lst = lstatSync(worktreeDir);
	} catch {
		return { ok: false, error: `worktree path does not exist: ${worktreeDir}` };
	}
	if (lst.isSymbolicLink() || !lst.isDirectory()) {
		return { ok: false, error: `worktree path must be a real directory (not a symlink or file): ${worktreeDir}` };
	}
	const realWorktree = safeRealpath(worktreeDir);
	if (!realWorktree) return { ok: false, error: `cannot resolve worktree path: ${worktreeDir}` };

	let topLevel: string;
	let gitDir: string;
	let gitCommonDir: string;
	let branchRef: string;
	try {
		topLevel = git(realWorktree, "rev-parse", "--show-toplevel");
		gitDir = git(realWorktree, "rev-parse", "--path-format=absolute", "--git-dir");
		gitCommonDir = git(realWorktree, "rev-parse", "--path-format=absolute", "--git-common-dir");
		branchRef = git(realWorktree, "symbolic-ref", "-q", "HEAD");
	} catch {
		return { ok: false, error: `not a valid git worktree with an attached branch: ${worktreeDir}` };
	}

	const realTop = safeRealpath(topLevel);
	if (!realTop || realTop !== realWorktree) {
		return { ok: false, error: `path is not the git worktree root (root is ${topLevel}): ${worktreeDir}` };
	}
	const realGitDir = safeRealpath(gitDir);
	const realCommonDir = safeRealpath(gitCommonDir);
	if (!realGitDir || !realCommonDir || realGitDir === realCommonDir) {
		return { ok: false, error: `refusing to run fast-edit on main repository checkout: ${worktreeDir}` };
	}

	if (opts?.expectedBranch) {
		const wantRef = opts.expectedBranch.startsWith("refs/heads/")
			? opts.expectedBranch
			: `refs/heads/${opts.expectedBranch}`;
		if (branchRef !== wantRef) {
			return { ok: false, error: `worktree branch mismatch: expected ${wantRef}, got ${branchRef}` };
		}
	}

	if (opts?.repoRoot) {
		if (!safeRealpath(opts.repoRoot)) return { ok: false, error: `invalid repoRoot: ${opts.repoRoot}` };
		let realRepoRoot: string | null;
		try {
			realRepoRoot = safeRealpath(mainCheckout(opts.repoRoot));
		} catch {
			realRepoRoot = null;
		}
		if (!realRepoRoot) return { ok: false, error: `repoRoot is not a valid git repository: ${opts.repoRoot}` };
		if (realWorktree === realRepoRoot) {
			return { ok: false, error: `refusing to reuse main repository root as worktree: ${worktreeDir}` };
		}
		let repoCommonDir: string;
		try {
			repoCommonDir = git(realRepoRoot, "rev-parse", "--path-format=absolute", "--git-common-dir");
		} catch {
			return { ok: false, error: `repoRoot is not a valid git repository: ${opts.repoRoot}` };
		}
		const realRepoCommon = safeRealpath(repoCommonDir);
		if (!realRepoCommon || realRepoCommon !== realCommonDir) {
			return { ok: false, error: `worktree belongs to a different git repository: ${worktreeDir}` };
		}
		const registered = listRegisteredWorktrees(realRepoRoot);
		const match = registered.find((w) => w.realPath === realWorktree);
		if (!match) {
			return { ok: false, error: `directory is not a registered git worktree of ${realRepoRoot}: ${worktreeDir}` };
		}
		if (match.detached || match.bare || match.branch !== branchRef) {
			return {
				ok: false,
				error: `registered worktree state mismatch (branch=${match.branch ?? "detached"}): ${worktreeDir}`,
			};
		}
		if (opts.resumeOwner !== undefined && (!opts.resumeOwner || match.lockReason !== `fast-edit:${opts.resumeOwner}`)) {
			return { ok: false, error: "reuse requires the original --owner and its Git lock; inspect git worktree list --porcelain before any handoff" };
		}
	}

	return { ok: true, realWorktree, branch: branchRef };
}

export function startFastWorktree(
	repoRoot: string,
	slug: string,
	opts?: { baseDir?: string; owner?: string; baseRef?: string; traceId?: string; traceFile?: string; requestTs?: number },
): { worktree: string; branch: string; reused: boolean; setupMs: number } {
	if (!slug || !/^[a-z0-9._-]+$/i.test(slug)) {
		throw new Error(`Invalid fast-edit slug: ${slug}`);
	}
	// Git records the claim at creation. Unlock explicitly after handoff; age never proves a draft is abandoned.
	const owner = opts?.owner;
	if (owner !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(owner)) throw new Error("Invalid fast-edit owner");
	const claim = owner ? ["--lock", "--reason", `fast-edit:${owner}`] : [];
	if (opts?.traceId && opts.requestTs !== undefined) {
		recordStage(opts.traceId, "request", { ts: opts.requestTs, label: slug, file: opts.traceFile });
	}
	const t0 = performance.now();
	repoRoot = mainCheckout(repoRoot);
	const branch = `fast/${slug}`;
	const expectedRef = `refs/heads/${branch}`;
	const baseDir = opts?.baseDir ?? "/tmp";
	const wt = join(baseDir, `wt-fast-${slug}`);

	let pathExists = false;
	try {
		lstatSync(wt);
		pathExists = true;
	} catch {
		pathExists = false;
	}

	let reused = false;
	if (pathExists) {
		const verified = verifyIsolatedWorktree(wt, { repoRoot, expectedBranch: expectedRef, resumeOwner: owner ?? "" });
		if (!verified.ok) {
			throw new Error(`refusing to reuse unverified path ${wt}: ${verified.error}`);
		}
		reused = true;
	} else {
		const registered = listRegisteredWorktrees(repoRoot);
		const branchInUse = registered.find((w) => w.branch === expectedRef);
		if (branchInUse) {
			throw new Error(`branch ${branch} is already checked out at ${branchInUse.path}`);
		}
		execFileSync("git", ["-C", repoRoot, "worktree", "add", ...claim, "--no-track", "-b", branch, wt, opts?.baseRef ?? defaultBase(repoRoot)], {
			stdio: "pipe",
		});
		const verified = verifyIsolatedWorktree(wt, { repoRoot, expectedBranch: expectedRef, resumeOwner: owner });
		if (!verified.ok) {
			throw new Error(`newly created worktree failed verification: ${verified.error}`);
		}
	}

	// Reuse existing root/web node_modules via symlink when lockfiles match (saves 2-5s per worktree).
	for (const sub of ["", "web"]) {
		const srcNm = join(repoRoot, sub, "node_modules");
		const dstNm = join(wt, sub, "node_modules");
		const srcLock = join(repoRoot, sub, "bun.lock");
		const dstLock = join(wt, sub, "bun.lock");
		if (
			existsSync(srcNm) &&
			!existsSync(dstNm) &&
			existsSync(srcLock) &&
			existsSync(dstLock) &&
			readFileSync(srcLock).equals(readFileSync(dstLock))
		) {
			symlinkSync(srcNm, dstNm);
		}
	}

	const setupMs = Math.round(performance.now() - t0);
	if (opts?.traceId) {
		recordStage(opts.traceId, "admit", {
			label: slug,
			file: opts.traceFile,
			meta: { worktree: wt, branch, reused, setupMs },
		});
	}
	return { worktree: wt, branch, reused, setupMs };
}

function parseNumstatZ(raw: string): { lines: number; binaryPaths: string[]; paths: string[]; error?: string } {
	const tokens = raw.split("\0");
	let i = 0;
	let lines = 0;
	const binaryPaths: string[] = [];
	const paths: string[] = [];

	while (i < tokens.length) {
		const tok = tokens[i++];
		if (!tok) continue;
		const parts = tok.split("\t");
		if (parts.length < 3) {
			return { lines, binaryPaths, paths, error: `ambiguous git numstat entry: ${tok}` };
		}
		const [addedRaw, deletedRaw, pathPart] = parts;
		let entryPaths: string[];
		if (pathPart === "") {
			// Rename/copy format under `git diff --numstat -z`: "<added>\t<deleted>\t\0<old>\0<new>\0"
			const oldPath = tokens[i++];
			const newPath = tokens[i++];
			if (!oldPath || !newPath) {
				return { lines, binaryPaths, paths, error: "ambiguous rename entry in git numstat" };
			}
			entryPaths = [oldPath, newPath];
		} else {
			entryPaths = [pathPart];
		}
		paths.push(...entryPaths);
		if (addedRaw === "-" || deletedRaw === "-") {
			binaryPaths.push(entryPaths.join(" -> "));
			continue;
		}
		const added = Number(addedRaw);
		const deleted = Number(deletedRaw);
		if (!Number.isFinite(added) || !Number.isFinite(deleted) || added < 0 || deleted < 0) {
			return { lines, binaryPaths, paths, error: `unbounded/non-numeric git numstat for ${entryPaths.join(" -> ")}` };
		}
		lines += added + deleted;
	}
	return { lines, binaryPaths, paths };
}

function countLinesInTextBuffer(buf: Buffer): number {
	if (buf.length === 0) return 0;
	let newlines = 0;
	for (let i = 0; i < buf.length; i++) {
		if (buf[i] === 0x0a) newlines++;
	}
	return buf[buf.length - 1] === 0x0a ? newlines : newlines + 1;
}

export function inspectWorktreeChanges(worktreeDir: string): WorktreeInspection {
	// Require a valid HEAD commit so diffing against HEAD is unambiguous.
	try {
		git(worktreeDir, "rev-parse", "--verify", "HEAD");
	} catch {
		return { ok: false, files: [], changedLines: 0, diffStat: "", error: "ambiguous git state: HEAD does not exist" };
	}

	const statusRaw = gitRaw(worktreeDir, "status", "--porcelain=v1", "-z", "-uall");
	const tokens = statusRaw.split("\0");
	const touched = new Set<string>();
	const untracked: string[] = [];
	const existingCandidatePaths = new Set<string>();

	let i = 0;
	while (i < tokens.length) {
		const entry = tokens[i++];
		if (!entry) continue;
		if (entry.length < 4 || entry[2] !== " ") {
			return { ok: false, files: [], changedLines: 0, diffStat: "", error: `ambiguous git status entry: ${entry}` };
		}
		const x = entry[0];
		const y = entry[1];
		const path1 = entry.slice(3);

		// Reject merge conflicts or unmerged paths.
		if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) {
			return {
				ok: false,
				files: [],
				changedLines: 0,
				diffStat: "",
				error: `ambiguous/conflicted git status (${x}${y}) on ${path1}`,
			};
		}
		// Reject typechanges (e.g. file <-> symlink).
		if (x === "T" || y === "T") {
			return {
				ok: false,
				files: [],
				changedLines: 0,
				diffStat: "",
				error: `typechange requires full review: ${path1}`,
			};
		}

		if (x === "?" && y === "?") {
			// Skip untracked symlinked node_modules if not ignored (defensive), otherwise inspect strictly.
			if (path1 === "node_modules" || path1 === "web/node_modules") {
				try {
					if (lstatSync(join(worktreeDir, path1)).isSymbolicLink()) continue;
				} catch {
					// fall through
				}
			}
			touched.add(path1);
			untracked.push(path1);
			existingCandidatePaths.add(path1);
			continue;
		}

		if (x === "R" || x === "C" || y === "R" || y === "C") {
			const origPath = tokens[i++];
			if (!origPath) {
				return {
					ok: false,
					files: [],
					changedLines: 0,
					diffStat: "",
					error: `ambiguous rename/copy status entry for ${path1}`,
				};
			}
			touched.add(origPath);
			touched.add(path1);
			existingCandidatePaths.add(path1);
			continue;
		}

		touched.add(path1);
		if (y !== "D" && !(x === "D" && y === " ")) {
			existingCandidatePaths.add(path1);
		}
	}

	// Reject submodule (160000) or symlink (120000) diffs against HEAD.
	const rawDiff = gitRaw(worktreeDir, "diff", "--raw", "-z", "HEAD");
	const rawTokens = rawDiff.split("\0");
	for (let k = 0; k < rawTokens.length; k++) {
		const meta = rawTokens[k];
		if (!meta || !meta.startsWith(":")) continue;
		const fields = meta.slice(1).split(" ");
		const oldMode = fields[0];
		const newMode = fields[1];
		const statusCode = fields[4] ?? "";
		const p1 = rawTokens[++k];
		const p2 = statusCode.startsWith("R") || statusCode.startsWith("C") ? rawTokens[++k] : undefined;
		if (p1) touched.add(p1);
		if (p2) touched.add(p2);
		if (oldMode === "160000" || newMode === "160000") {
			return {
				ok: false,
				files: [...touched].sort(),
				changedLines: 0,
				diffStat: "",
				error: `submodule change requires full review: ${p1 ?? "unknown"}`,
			};
		}
		if (oldMode === "120000" || newMode === "120000") {
			return {
				ok: false,
				files: [...touched].sort(),
				changedLines: 0,
				diffStat: "",
				error: `symlink change requires full review: ${p1 ?? "unknown"}`,
			};
		}
	}

	// Inspect staged, unstaged, combined HEAD, and any branch commits ahead of its base so no edit evades the cap.
	const baseRef = worktreeBase(worktreeDir);
	const baseNumstat = parseNumstatZ(gitRaw(worktreeDir, "diff", "--numstat", "-z", baseRef));
	const headNumstat = baseRef === "HEAD" ? baseNumstat : parseNumstatZ(gitRaw(worktreeDir, "diff", "--numstat", "-z", "HEAD"));
	const stagedNumstat = parseNumstatZ(gitRaw(worktreeDir, "diff", "--cached", "--numstat", "-z"));
	const unstagedNumstat = parseNumstatZ(gitRaw(worktreeDir, "diff", "--numstat", "-z"));

	for (const ns of [baseNumstat, headNumstat, stagedNumstat, unstagedNumstat]) {
		for (const p of ns.paths) touched.add(p);
		if (ns.error) {
			return { ok: false, files: [...touched].sort(), changedLines: 0, diffStat: "", error: ns.error };
		}
		if (ns.binaryPaths.length > 0) {
			return {
				ok: false,
				files: [...touched].sort(),
				changedLines: 0,
				diffStat: "",
				error: `binary diff requires full review: ${ns.binaryPaths.join(", ")}`,
			};
		}
	}

	// Inspect every untracked file: reject non-regular files, oversized files, and binary files; count lines.
	let untrackedLines = 0;
	for (const rel of untracked) {
		const full = join(worktreeDir, rel);
		let lst;
		try {
			lst = lstatSync(full);
		} catch {
			return {
				ok: false,
				files: [...touched].sort(),
				changedLines: 0,
				diffStat: "",
				error: `unreadable untracked file: ${rel}`,
			};
		}
		if (lst.isSymbolicLink() || !lst.isFile()) {
			return {
				ok: false,
				files: [...touched].sort(),
				changedLines: 0,
				diffStat: "",
				error: `non-regular untracked entry requires full review: ${rel}`,
			};
		}
		if (lst.size > MAX_UNTRACKED_BYTES) {
			return {
				ok: false,
				files: [...touched].sort(),
				changedLines: 0,
				diffStat: "",
				error: `untracked file too large (${lst.size} > ${MAX_UNTRACKED_BYTES} bytes): ${rel}`,
			};
		}
		const buf = readFileSync(full);
		if (buf.includes(0)) {
			return {
				ok: false,
				files: [...touched].sort(),
				changedLines: 0,
				diffStat: "",
				error: `binary untracked file requires full review: ${rel}`,
			};
		}
		untrackedLines += countLinesInTextBuffer(buf);
	}

	// Compute honest earliest edit timestamp from existing changed/untracked files on disk.
	let earliestEditMtimeMs: number | undefined;
	for (const rel of existingCandidatePaths) {
		try {
			const st = statSync(join(worktreeDir, rel));
			if (st.isFile()) {
				const mtime = Math.round(st.mtimeMs);
				if (earliestEditMtimeMs === undefined || mtime < earliestEditMtimeMs) {
					earliestEditMtimeMs = mtime;
				}
			}
		} catch {
			// Deleted or transient file: skip.
		}
	}

	const trackedLines = Math.max(baseNumstat.lines, headNumstat.lines, stagedNumstat.lines + unstagedNumstat.lines);
	const changedLines = trackedLines + untrackedLines;
	const files = [...touched].sort();
	const headStat = git(worktreeDir, "diff", "--stat", "HEAD");
	const untrackedSummary = untracked.length > 0 ? `untracked (${untracked.length}): ${untracked.join(", ")}` : "";
	const diffStat = [headStat, untrackedSummary].filter(Boolean).join("\n");

	return { ok: true, files, changedLines, earliestEditMtimeMs, diffStat, scope: classifyWorktree(worktreeDir, baseRef, untracked) };
}

export function runFastPreviewAndCheck(worktreeDir: string, opts?: PreviewOptions): PreviewResult {
	const runCmd = opts?.runCmd ?? defaultRunCmd;

	const wtCheck = verifyIsolatedWorktree(worktreeDir, {
		repoRoot: opts?.repoRoot,
		expectedBranch: opts?.expectedBranch,
	});
	if (!wtCheck.ok) {
		return {
			ok: false,
			eligible: false,
			kind: "mixed",
			files: [],
			changedLines: 0,
			hasPreviewArtifact: false,
			previewArtifact: null,
			previewMs: null,
			checkMs: 0,
			diffStat: "",
			previewHint: "",
			error: wtCheck.error,
		};
	}

	const inspected = inspectWorktreeChanges(wtCheck.realWorktree);
	if (!inspected.ok) {
		return {
			ok: false,
			eligible: false,
			kind: "mixed",
			files: inspected.files,
			changedLines: inspected.changedLines,
			hasPreviewArtifact: false,
			previewArtifact: null,
			previewMs: null,
			checkMs: 0,
			diffStat: inspected.diffStat,
			scope: inspected.scope,
			previewHint: "",
			error: inspected.error ?? "worktree inspection failed",
		};
	}

	const cls = classifyFastTrack(inspected.files, inspected.changedLines);
	// FAIL CLOSED before running any preview build or check command whenever ineligible.
	if (!cls.eligible) {
		return {
			ok: false,
			eligible: false,
			kind: cls.kind,
			files: inspected.files,
			changedLines: inspected.changedLines,
			hasPreviewArtifact: false,
			previewArtifact: null,
			previewMs: null,
			checkMs: 0,
			diffStat: inspected.diffStat,
			scope: inspected.scope,
			previewHint: "",
			error: cls.reason ?? "ineligible for fast-track",
		};
	}

	// Honest `first_edit` timestamp: use caller-provided save timestamp or actual earliest file mtime on disk.
	const editTs = opts?.firstEditTs ?? inspected.earliestEditMtimeMs;
	if (opts?.traceId && editTs !== undefined) {
		recordStage(opts.traceId, "first_edit", {
			ts: editTs,
			file: opts.traceFile,
			meta: {
				source: opts.firstEditTs !== undefined ? "explicit" : "file_mtime",
				files: inspected.files.length,
				changedLines: inspected.changedLines,
			},
		});
	}

	let hasPreviewArtifact = false;
	let previewArtifact: string | null = null;
	let previewReceipt: DocsPreviewReceipt | null = null;
	let previewMs: number | null = null;
	let previewHint = `diff-only check in ${wtCheck.realWorktree} (no preview artifact generated)`;

	if (cls.kind === "docs" || inspected.files.some(matchesDocsInput)) {
		const tp = performance.now();
		// Consume PR #110's immutable `--preview` receipt without mutating tracked `docs/index.html`.
		const r = runCmd(process.execPath, ["scripts/build-docs.ts", "--preview"], wtCheck.realWorktree);
		previewMs = Math.round(performance.now() - tp);
		if (r.status !== 0) {
			return {
				ok: false,
				eligible: true,
				kind: cls.kind,
				files: inspected.files,
				changedLines: inspected.changedLines,
				hasPreviewArtifact: false,
				previewArtifact: null,
				previewReceipt: null,
				previewMs,
				checkMs: 0,
				diffStat: inspected.diffStat,
				scope: inspected.scope,
				previewHint,
				error: (r.stderr || r.stdout || "docs preview failed").trim(),
			};
		}
		let parsed: Partial<{ url: string; sha256: string; started: string; ready: string }>;
		try {
			parsed = JSON.parse(r.stdout.trim()) as Partial<{ url: string; sha256: string; started: string; ready: string }>;
		} catch {
			return {
				ok: false,
				eligible: true,
				kind: cls.kind,
				files: inspected.files,
				changedLines: inspected.changedLines,
				hasPreviewArtifact: false,
				previewArtifact: null,
				previewReceipt: null,
				previewMs,
				checkMs: 0,
				diffStat: inspected.diffStat,
				scope: inspected.scope,
				previewHint,
				error: `invalid docs --preview JSON receipt: ${r.stdout.trim().slice(0, 120)}`,
			};
		}
		if (
			typeof parsed.url !== "string" ||
			!parsed.url.startsWith("file://") ||
			typeof parsed.sha256 !== "string" ||
			!/^[0-9a-f]{64}$/.test(parsed.sha256) ||
			typeof parsed.started !== "string" ||
			typeof parsed.ready !== "string" ||
			!Number.isFinite(Date.parse(parsed.ready))
		) {
			return {
				ok: false,
				eligible: true,
				kind: cls.kind,
				files: inspected.files,
				changedLines: inspected.changedLines,
				hasPreviewArtifact: false,
				previewArtifact: null,
				previewReceipt: null,
				previewMs,
				checkMs: 0,
				diffStat: inspected.diffStat,
				scope: inspected.scope,
				previewHint,
				error: `incomplete docs --preview receipt: ${r.stdout.trim().slice(0, 120)}`,
			};
		}
		const previewPath = fileURLToPath(parsed.url);
		const trackedHtml = join(wtCheck.realWorktree, "docs", "index.html");
		if (resolve(previewPath) === resolve(trackedHtml)) {
			return {
				ok: false,
				eligible: true,
				kind: cls.kind,
				files: inspected.files,
				changedLines: inspected.changedLines,
				hasPreviewArtifact: false,
				previewArtifact: null,
				previewReceipt: null,
				previewMs,
				checkMs: 0,
				diffStat: inspected.diffStat,
				scope: inspected.scope,
				previewHint,
				error: "docs --preview must write an immutable temporary snapshot, never tracked docs/index.html",
			};
		}
		hasPreviewArtifact = true;
		previewArtifact = parsed.url;
		previewReceipt = {
			url: parsed.url,
			path: previewPath,
			sha256: parsed.sha256,
			started: parsed.started,
			ready: parsed.ready,
		};
		previewHint = `${previewArtifact} (immutable snapshot sha256=${parsed.sha256.slice(0, 12)}; attach privately for mobile review; tracked docs/index.html untouched)`;
		if (opts?.traceId) {
			recordStage(opts.traceId, "preview", {
				ts: Date.parse(parsed.ready),
				file: opts.traceFile,
				meta: {
					kind: cls.kind,
					previewMs,
					artifact: previewArtifact,
					path: previewPath,
					sha256: parsed.sha256,
				},
			});
		}
	}

	const tc = performance.now();
	const checks: [string, string[], string][] = [];
	if (cls.kind === "docs" || hasPreviewArtifact) {
		// `--preview` covers the build invariants; also verify client syntax.
		checks.push(["node", ["--check", "scripts/docs/client.js"], wtCheck.realWorktree]);
	}
	if (cls.kind === "server" || cls.kind === "mixed") checks.push([process.execPath, ["run", "check"], wtCheck.realWorktree]);
	if (cls.kind === "web" || cls.kind === "mixed") checks.push([process.execPath, ["test", "src"], join(wtCheck.realWorktree, "web")]);
	let c: CmdResult = { status: 0, stdout: "", stderr: "" };
	for (const [cmd, args, cwd] of checks) {
		c = runCmd(cmd, args, cwd);
		if (c.status !== 0) break;
	}
	const checkMs = Math.round(performance.now() - tc);
	if (opts?.traceId) {
		recordStage(opts.traceId, "check", {
			file: opts.traceFile,
			meta: {
				ok: c.status === 0,
				scope: inspected.scope?.mode,
				scopeReason: inspected.scope?.reason,
				previewMs,
				checkMs,
				kind: cls.kind,
				hasPreviewArtifact,
			},
		});
	}
	if (c.status !== 0) {
		return {
			ok: false,
			eligible: true,
			kind: cls.kind,
			files: inspected.files,
			changedLines: inspected.changedLines,
			hasPreviewArtifact,
			previewArtifact,
			previewReceipt,
			previewMs,
			checkMs,
			diffStat: inspected.diffStat,
			scope: inspected.scope,
			previewHint,
			error: (c.stderr || c.stdout || "focused check failed").trim(),
		};
	}

	return {
		ok: true,
		eligible: true,
		kind: cls.kind,
		files: inspected.files,
		changedLines: inspected.changedLines,
		hasPreviewArtifact,
		previewArtifact,
		previewReceipt,
		previewMs,
		checkMs,
		diffStat: inspected.diffStat,
		scope: inspected.scope,
		previewHint,
	};
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const args = process.argv.slice(2);
	const cmd = args[0];
	const getFlag = (name: string): string | undefined => {
		const i = args.indexOf(name);
		return i >= 0 ? args[i + 1] : undefined;
	};
	const traceId = getFlag("--trace-id");

	if (cmd === "start") {
		const slug = args[1];
		if (!slug || !/^[a-z0-9._-]+$/i.test(slug)) {
			console.error("Usage: bun scripts/fast-edit.ts start <slug> [--owner WORK-ID] [--trace-id ID] [--request-ts MS]");
			process.exit(2);
		}
		const reqTsRaw = getFlag("--request-ts");
		const requestTs = reqTsRaw !== undefined ? Number(reqTsRaw) : undefined;
		try {
			const res = startFastWorktree(ROOT, slug, { owner: args.includes("--owner") ? getFlag("--owner") ?? "" : undefined, traceId, requestTs });
			console.log(`fast-edit: ${res.reused ? "reused" : "ready"} ${res.worktree} (${res.branch}) in ${res.setupMs}ms`);
			process.exit(0);
		} catch (err) {
			console.error(`fast-edit start failed: ${err instanceof Error ? err.message : String(err)}`);
			process.exit(1);
		}
	}

	if (cmd === "preview") {
		const wt = args[1];
		if (!wt || !existsSync(wt)) {
			console.error("Usage: bun scripts/fast-edit.ts preview <worktree-dir> [--trace-id ID] [--first-edit-ts MS]");
			process.exit(2);
		}
		const firstEditRaw = getFlag("--first-edit-ts");
		const firstEditTs = firstEditRaw !== undefined ? Number(firstEditRaw) : undefined;
		const res = runFastPreviewAndCheck(wt, { traceId, firstEditTs, repoRoot: ROOT });
		if (!res.ok) {
			console.error(`fast-edit preview failed (${res.kind}, eligible=${res.eligible}): ${res.error}`);
			process.exit(1);
		}
		const previewPart = res.hasPreviewArtifact ? `preview=${res.previewMs}ms` : "preview=none";
		console.log(
			`fast-edit: ok (${res.kind}, ${res.files.length} files, ${res.changedLines} lines, ${previewPart}, check=${res.checkMs}ms)`,
		);
		if (res.scope) console.log(`scope: ${res.scope.mode} (${res.scope.reason}); after committing, land with \`bash scripts/check-public.sh auto\``);
		console.log(`preview: ${res.previewHint}`);
		if (res.previewReceipt) console.log(`receipt: ${JSON.stringify(res.previewReceipt)}`);
		if (res.diffStat) console.log(res.diffStat);
		if (traceId) {
			console.log(formatSummaryLine(summarizeTrace(readEvents(), traceId)));
		}
		process.exit(0);
	}

	console.error("Usage: bun scripts/fast-edit.ts <start|preview> ...");
	process.exit(2);
}
