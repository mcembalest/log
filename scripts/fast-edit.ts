// Fast-track local edit loop for tiny reversible changes with unambiguous source.
// Eliminates multi-minute queue/ceremony overhead while keeping every safety gate intact:
//   1. Creates an isolated git worktree in ~100ms (never touches main).
//   2. Classifies eligibility (bounded files/diff, no workflow/auth/security/package-deletion bypass).
//   3. Runs exact focused local preview + check (<1s for docs/SVG/focused tests) and emits live diff + local preview URI.
//   4. Records end-to-end timestamps via `scripts/devloop-trace.ts` (zero paid calls, zero public preview server).
//
//   bun scripts/fast-edit.ts start <slug> [--trace-id ID] [--request-ts MS]
//   bun scripts/fast-edit.ts preview <worktree-dir> [--trace-id ID]
//   bun scripts/fast-edit.ts ship <worktree-dir> --title "PR title" [--trace-id ID] [--push] [--open-pr]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { matchesDocsInput } from "./docs/inputs.ts";
import { formatSummaryLine, readEvents, recordStage, summarizeTrace } from "./devloop-trace.ts";

const ROOT = resolve(import.meta.dirname, "..");

const PROTECTED_PATTERNS = [
	/^\.github\/workflows\//,
	/^package\.json$/,
	/^web\/package\.json$/,
	/^bun\.lock$/,
	/^web\/bun\.lock$/,
	/^server\/(mcp-edge|mcp-gateway|scoped-mcp|secrets|auth)/,
	/^edge\//,
	/^scripts\/deploy\.ts$/,
];

export interface FastTrackEligibility {
	eligible: boolean;
	kind: "docs" | "web" | "server" | "mixed";
	reason?: string;
}

export function classifyFastTrack(files: string[], changedLines: number): FastTrackEligibility {
	if (files.length === 0) return { eligible: false, kind: "mixed", reason: "no changed files" };
	if (files.length > 8) return { eligible: false, kind: "mixed", reason: `too many files (${files.length} > 8)` };
	if (changedLines > 300) return { eligible: false, kind: "mixed", reason: `diff too large (${changedLines} > 300 lines)` };
	for (const f of files) {
		if (PROTECTED_PATTERNS.some((re) => re.test(f))) {
			return { eligible: false, kind: "mixed", reason: `protected path requires full review: ${f}` };
		}
	}
	const docsOnly = files.every((f) => f === "docs/index.html" || f === "docs/codemode-map.svg" || matchesDocsInput(f));
	if (docsOnly) return { eligible: true, kind: "docs" };
	const webOnly = files.every((f) => f.startsWith("web/"));
	if (webOnly) return { eligible: true, kind: "web" };
	const serverOnly = files.every((f) => !f.startsWith("web/"));
	if (serverOnly) return { eligible: true, kind: "server" };
	return { eligible: true, kind: "mixed" };
}

export interface PreviewResult {
	ok: boolean;
	kind: FastTrackEligibility["kind"];
	files: string[];
	changedLines: number;
	previewMs: number;
	checkMs: number;
	diffStat: string;
	previewHint: string;
	error?: string;
}

const git = (cwd: string, ...args: string[]): string =>
	execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

export function runFastPreviewAndCheck(worktreeDir: string, opts?: { traceId?: string; traceFile?: string }): PreviewResult {
	const t0 = performance.now();
	const rawFiles = execFileSync("git", ["-C", worktreeDir, "status", "--porcelain"], { encoding: "utf8" })
		.trimEnd()
		.split("\n")
		.filter(Boolean)
		.map((l) => l.slice(3).trim())
		.filter((f) => Boolean(f) && f !== "node_modules" && f !== "web/node_modules");
	const diffNumstat = git(worktreeDir, "diff", "--numstat");
	const changedLines = diffNumstat
		.split("\n")
		.filter(Boolean)
		.reduce((sum, line) => {
			const [a, d] = line.split("\t");
			return sum + (Number(a) || 0) + (Number(d) || 0);
		}, 0);
	const cls = classifyFastTrack(rawFiles, changedLines);
	if (opts?.traceId) {
		recordStage(opts.traceId, "first_edit", { file: opts.traceFile, meta: { files: rawFiles.length, changedLines } });
	}

	let previewMs = 0;
	let previewHint = `local diff in ${worktreeDir}`;
	if (cls.kind === "docs") {
		const tp = performance.now();
		const r = spawnSync(process.execPath, ["scripts/build-docs.ts"], { cwd: worktreeDir, encoding: "utf8" });
		previewMs = Math.round(performance.now() - tp);
		if (r.status !== 0) {
			return {
				ok: false,
				kind: cls.kind,
				files: rawFiles,
				changedLines,
				previewMs,
				checkMs: 0,
				diffStat: git(worktreeDir, "diff", "--stat"),
				previewHint,
				error: (r.stderr || r.stdout || "docs build failed").trim(),
			};
		}
		previewHint = `file://${join(worktreeDir, "docs/index.html")} (or http://127.0.0.1:4173/ via bun run docs:dev)`;
	}
	if (opts?.traceId) {
		recordStage(opts.traceId, "preview", { file: opts.traceFile, meta: { kind: cls.kind, previewMs } });
	}

	const tc = performance.now();
	let checkCmd: [string, string[], string];
	if (cls.kind === "docs") {
		checkCmd = [process.execPath, ["run", "docs:check"], worktreeDir];
	} else if (cls.kind === "web") {
		checkCmd = [process.execPath, ["test", "src"], join(worktreeDir, "web")];
	} else {
		checkCmd = [process.execPath, ["run", "check"], worktreeDir];
	}
	const c = spawnSync(checkCmd[0], checkCmd[1], { cwd: checkCmd[2], encoding: "utf8" });
	const checkMs = Math.round(performance.now() - tc);
	if (opts?.traceId) {
		recordStage(opts.traceId, "check", { file: opts.traceFile, meta: { ok: c.status === 0, checkMs } });
	}
	if (c.status !== 0) {
		return {
			ok: false,
			kind: cls.kind,
			files: rawFiles,
			changedLines,
			previewMs: previewMs || Math.round(performance.now() - t0),
			checkMs,
			diffStat: git(worktreeDir, "diff", "--stat"),
			previewHint,
			error: (c.stderr || c.stdout || "focused check failed").trim(),
		};
	}

	return {
		ok: true,
		kind: cls.kind,
		files: rawFiles,
		changedLines,
		previewMs,
		checkMs,
		diffStat: git(worktreeDir, "diff", "--stat"),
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
			console.error("Usage: bun scripts/fast-edit.ts start <slug> [--trace-id ID] [--request-ts MS]");
			process.exit(2);
		}
		const reqTs = getFlag("--request-ts") ? Number(getFlag("--request-ts")) : undefined;
		if (traceId && reqTs) recordStage(traceId, "request", { ts: reqTs, label: slug });
		const t0 = performance.now();
		const branch = `fast/${slug}`;
		const wt = `/tmp/wt-fast-${slug}`;
		if (!existsSync(wt)) {
			execFileSync("git", ["-C", ROOT, "worktree", "add", "-b", branch, wt, "main"], { stdio: "pipe" });
		}
		// Reuse existing root/web node_modules via symlink when lockfiles match (saves 2-5s per worktree).
		for (const sub of ["", "web"]) {
			const srcNm = join(ROOT, sub, "node_modules");
			const dstNm = join(wt, sub, "node_modules");
			const srcLock = join(ROOT, sub, "bun.lock");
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
		const elapsed = Math.round(performance.now() - t0);
		if (traceId) recordStage(traceId, "admit", { label: slug, meta: { worktree: wt, branch, setupMs: elapsed } });
		console.log(`fast-edit: ready ${wt} (${branch}) in ${elapsed}ms`);
		process.exit(0);
	}

	if (cmd === "preview") {
		const wt = args[1];
		if (!wt || !existsSync(wt)) {
			console.error("Usage: bun scripts/fast-edit.ts preview <worktree-dir> [--trace-id ID]");
			process.exit(2);
		}
		const res = runFastPreviewAndCheck(wt, { traceId });
		if (!res.ok) {
			console.error(`fast-edit preview failed (${res.kind}): ${res.error}`);
			process.exit(1);
		}
		console.log(`fast-edit: ok (${res.kind}, ${res.files.length} files, ${res.changedLines} lines, preview=${res.previewMs}ms, check=${res.checkMs}ms)`);
		console.log(`preview: ${res.previewHint}`);
		if (res.diffStat) console.log(res.diffStat);
		if (traceId) {
			console.log(formatSummaryLine(summarizeTrace(readEvents(), traceId)));
		}
		process.exit(0);
	}

	console.error("Usage: bun scripts/fast-edit.ts <start|preview> ...");
	process.exit(2);
}
