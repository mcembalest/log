// Which checks a diff needs. CI (`.github/workflows/public.yml`), `scripts/check-public.sh auto` and
// `scripts/fast-edit.ts` all ask here, so there is one allowlist. Four scopes:
//   docs-prose          only public markdown, validated overview dimensions and generated files in docs/
//   docs-data           the same plus edits to the docs data modules (DOCS_DATA), which only the docs import; each
//                       must parse as data only (docsDataProblem), and the docs check type-checks it
//   docs-diagram-asset  docs-prose plus the headline SVG, which the web app imports, so the web build runs too
//   full                everything else, including docs data together with the headline SVG
// Fails closed: a path, status, file mode or git answer it doesn't recognize is `full`, with the reason.
//
//   bun scripts/change-scope.ts --base <sha> --head <sha> [--linear] [--clean] [--github-output] [--json]
//
// The diff runs from the merge base to head, as a pull request shows it. `--linear` also requires base to be an
// ancestor of head: after a force push to main, the merge base would hide the commits the push dropped.
// `--clean` also requires the checkout to be exactly head, for a caller about to test the files on disk.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DIAGRAM_ASSETS, DOCS_DATA, docsDataProblem, GENERATED_DOCS, isPublicMarkdown, matchesDocsInput, OVERVIEW_LAYOUT, overviewLayout } from "./docs/inputs.ts";

export const CHANGE_SCOPES = ["docs-prose", "docs-data", "docs-diagram-asset", "full"] as const;
export type ChangeScope = (typeof CHANGE_SCOPES)[number];

/** Paths that always need full review; `scripts/fast-edit.ts` refuses them outright. */
export const PROTECTED_PATTERNS: readonly RegExp[] = [
	/^\.github\/workflows\//,
	/^package\.json$/,
	/^web\/package\.json$/,
	/^bun\.lock$/,
	/^web\/bun\.lock$/,
	/^server\/(mcp-edge|mcp-gateway|scoped-mcp|secrets|auth)/,
	/^edge\//,
	/^scripts\/deploy\.ts$/,
];

export const isProtectedPath = (path: string): boolean => PROTECTED_PATTERNS.some((re) => re.test(path));

export interface ChangeEntry {
	/** Git's status letter, with its score for R and C. */
	status: string;
	path: string;
	/** The source of a rename or copy. */
	oldPath?: string;
	oldMode: string;
	newMode: string;
	/** Not plain text, or an SVG with active content. */
	unsafeContent?: string;
	/** Raw candidate text, never the settings imported from the classifier's checkout. */
	layoutText?: string;
	/** Raw candidate text of a docs data module, checked as data and never imported here. */
	dataText?: string;
}

export interface ScopeResult {
	mode: ChangeScope;
	reason: string;
	files: string[];
}

const full = (reason: string, files: string[] = []): ScopeResult => ({ mode: "full", reason, files });
/** One printable ASCII line, so a hostile file name can't add a line to $GITHUB_OUTPUT or a command to the CI log. */
const quote = (path: string): string => JSON.stringify(path).replace(/[^\x20-\x7e]/g, "?");
const ascii = (text: string): string => text.replace(/[^\x20-\x7e]/g, "?").slice(0, 160);

function badPath(path: string): string | undefined {
	if (!path) return "empty path";
	if (/[\x00-\x1f\x7f]/.test(path)) return `control character in path ${quote(path)}`;
	if (path.startsWith("/")) return `absolute path ${quote(path)}`;
	if (path.includes("\\") || path.split("/").some((part) => part === ".." || part === "." || part === ""))
		return `path traversal or malformed path ${quote(path)}`;
}

const STATUS_NAMES: Record<string, string> = { R: "rename", C: "copy", D: "deletion", T: "typechange", U: "unmerged path" };

function pathScope(path: string): { mode: ChangeScope; why?: string } {
	if (isProtectedPath(path)) return { mode: "full", why: "protected path" };
	if (DIAGRAM_ASSETS.includes(path)) return { mode: "docs-diagram-asset" };
	if (path === OVERVIEW_LAYOUT || isPublicMarkdown(path) || (path.startsWith("docs/") && GENERATED_DOCS.includes(path))) return { mode: "docs-prose" };
	if (DOCS_DATA.has(path)) return { mode: "docs-data" };
	if (path === "scripts/build-docs.ts" || path.startsWith("scripts/docs/")) return { mode: "full", why: "docs generator code" };
	if (/^(?:\.github|scripts)\//.test(path)) return { mode: "full", why: "CI or tooling" };
	if (matchesDocsInput(path)) return { mode: "full", why: "code the docs are generated from" };
	return { mode: "full", why: "outside the docs allowlist" };
}

/** The whole policy, with no git or disk. */
export function classifyChanges(entries: readonly ChangeEntry[]): ScopeResult {
	const files = [...new Set(entries.flatMap((e) => (e.oldPath === undefined ? [e.path] : [e.oldPath, e.path])))].sort();
	if (!entries.length) return full("empty diff");
	let data = false;
	let diagram = false;
	let blocked: string | undefined;
	let docs = 0;
	for (const e of entries) {
		const bad = badPath(e.path) ?? (e.oldPath === undefined ? undefined : badPath(e.oldPath));
		if (bad) return full(bad, files);
		if (e.status !== "M" && e.status !== "A") return full(`${STATUS_NAMES[e.status[0]] ?? `unknown status ${quote(e.status)}`}: ${quote(e.path)}`, files);
		if (e.oldMode === "160000" || e.newMode === "160000") return full(`submodule: ${quote(e.path)}`, files);
		if (e.newMode !== "100644" || e.oldMode !== (e.status === "A" ? "000000" : "100644"))
			return full(`file mode ${quote(`${e.oldMode} to ${e.newMode}`)}: ${quote(e.path)}`, files);
		if (e.unsafeContent) return full(`${e.unsafeContent}: ${quote(e.path)}`, files);
		if (e.path === OVERVIEW_LAYOUT && !overviewLayout(e.layoutText ?? "")) return full("invalid or missing overview layout", files);
		if (DOCS_DATA.has(e.path)) {
			const bad = docsDataProblem(e.path, e.dataText ?? "");
			if (bad) return full(`invalid docs data (${ascii(bad)}): ${quote(e.path)}`, files);
		}
		const scope = pathScope(e.path);
		if (scope.mode === "full") blocked ??= `${scope.why}: ${quote(e.path)}`;
		else {
			docs++;
			// The generated files and both diagram files already exist; only a new markdown page is an ordinary addition.
			if (e.status === "A" && !isPublicMarkdown(e.path)) return full(`unexpected new file: ${quote(e.path)}`, files);
			if (scope.mode === "docs-diagram-asset") diagram = true;
			if (scope.mode === "docs-data") data = true;
		}
	}
	if (blocked) return full(docs ? `mixed diff, ${blocked}` : blocked, files);
	// Neither fast path runs the other's checks.
	if (data && diagram) return full("docs data and the headline diagram together", files);
	if (diagram) return { mode: "docs-diagram-asset", reason: "only public docs and the headline diagram", files };
	if (data) return { mode: "docs-data", reason: "only public docs and docs data", files };
	return { mode: "docs-prose", reason: "only public docs", files };
}

const git = (repo: string, ...args: string[]): Buffer =>
	execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });

const fields = (raw: Buffer): string[] => {
	const parts = raw.toString("utf8").split("\0");
	if (parts.pop() !== "") throw new Error("git output is not NUL-terminated");
	return parts;
};

export function parseRawDiff(raw: Buffer): ChangeEntry[] {
	const parts = fields(raw);
	const out: ChangeEntry[] = [];
	for (let i = 0; i < parts.length; ) {
		const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z]\d*)$/.exec(parts[i++]);
		if (!m) throw new Error("unrecognized git diff --raw entry");
		const [, oldMode, newMode, status] = m;
		const oldPath = /^[RC]/.test(status) ? parts[i++] : undefined;
		const path = parts[i++];
		if (path === undefined) throw new Error("truncated git diff --raw entry");
		out.push({ status, path, oldPath, oldMode, newMode });
	}
	return out;
}

/** `--name-status -z`, in the shape used to check it against the raw diff. */
export function parseNameStatus(raw: Buffer): string[] {
	const parts = fields(raw);
	const out: string[] = [];
	for (let i = 0; i < parts.length; ) {
		const status = parts[i++];
		const names = parts.slice(i, (i += /^[RC]/.test(status) ? 2 : 1));
		out.push([status, ...names].join("\0"));
	}
	return out;
}

function contentProblem(path: string, content: Buffer): string | undefined {
	if (content.includes(0)) return "binary content";
	const text = content.toString("utf8");
	if (!Buffer.from(text, "utf8").equals(content)) return "content is not UTF-8";
	if (path.endsWith(".svg")) {
		if (!text.includes("<svg")) return "not an SVG";
		if (/<script\b|<foreignObject\b|\son\w+\s*=|javascript:/i.test(text)) return "active content in SVG";
	}
}

function diffEntries(repo: string, range: string[], read: (path: string) => Buffer): ChangeEntry[] {
	// Explicit options, so a user's git config can't change what the parser sees.
	const diff = (format: string) =>
		git(repo, "diff", format, "-z", "--no-abbrev", "--find-renames", "--find-copies", "--no-ext-diff", "--no-textconv", "--no-relative", "--ignore-submodules=none", ...range, "--");
	const entries = parseRawDiff(diff("--raw"));
	const seen = entries.map((e) => [e.status, ...(e.oldPath === undefined ? [] : [e.oldPath]), e.path].join("\0"));
	if (seen.join("\0\0") !== parseNameStatus(diff("--name-status")).join("\0\0")) throw new Error("git diff --raw and --name-status disagree");
	const binary = new Set(fields(diff("--numstat")).filter((l) => l.startsWith("-\t-\t")).map((l) => l.slice(4)));
	for (const e of entries) {
		if (binary.has(e.path)) e.unsafeContent = "binary content";
		// Only a file that could be allowed is worth reading.
		else if (e.newMode === "100644" && !badPath(e.path) && pathScope(e.path).mode !== "full") {
			const content = read(e.path);
			e.unsafeContent = contentProblem(e.path, content);
			if (e.path === OVERVIEW_LAYOUT && content.length <= 256) e.layoutText = content.toString("utf8");
			if (DOCS_DATA.has(e.path)) e.dataText = content.toString("utf8");
		}
	}
	return entries;
}

const why = (err: unknown): string => {
	const stderr = (err as { stderr?: Buffer }).stderr?.toString("utf8").trim();
	return quote((stderr || (err instanceof Error ? err.message : String(err))).split("\n")[0].slice(0, 160));
};

const SHA = /^[0-9a-f]{40}$/;

/** Classify the committed diff between two exact commits. Never throws: any error is `full`. */
export function classifyRange(repo: string, base: string, head: string, opts?: { linear?: boolean; clean?: boolean }): ScopeResult {
	for (const [name, sha] of [["base", base], ["head", head]]) {
		if (!SHA.test(sha ?? "")) return full(`${name} is not a full commit SHA`);
		if (/^0+$/.test(sha)) return full(`${name} SHA is zero (new or deleted branch)`);
	}
	try {
		if (git(repo, "rev-parse", "--is-shallow-repository").toString().trim() !== "false") return full("shallow history: the merge base can't be trusted");
		for (const sha of [base, head]) git(repo, "cat-file", "-e", `${sha}^{commit}`);
		// Exit 1 with no output means unrelated histories, which lands in the catch below.
		const bases = git(repo, "merge-base", "--all", base, head).toString().trim().split("\n");
		if (bases.length !== 1 || !SHA.test(bases[0])) return full("no single merge base");
		if (opts?.linear && bases[0] !== base) return full("base is not an ancestor of head (force push)");
		if (opts?.clean) {
			if (git(repo, "rev-parse", "HEAD").toString().trim() !== head) return full("head is not the commit checked out");
			if (git(repo, "status", "--porcelain", "-z", "-uall").length) return full("uncommitted changes in the checkout");
		}
		return classifyChanges(diffEntries(repo, [bases[0], head], (path) => git(repo, "cat-file", "blob", `${head}:${path}`)));
	} catch (err) {
		return full(`git error: ${why(err)}`);
	}
}

/** Classify what a worktree holds now against `base`: commits, staged and unstaged edits, and untracked files. */
export function classifyWorktree(repo: string, base: string, untracked: readonly string[] = []): ScopeResult {
	try {
		const read = (path: string) => readFileSync(join(repo, path));
		const added = untracked.map((path): ChangeEntry => ({
			status: "A",
			path,
			oldMode: "000000",
			newMode: "100644",
			unsafeContent: contentProblem(path, read(path)),
		}));
		return classifyChanges([...diffEntries(repo, [base], read), ...added]);
	} catch (err) {
		return full(`git error: ${why(err)}`);
	}
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const args = process.argv.slice(2);
	const FLAGS = ["--linear", "--clean", "--github-output", "--json"];
	const values: Record<string, string> = { "--base": "", "--head": "" };
	const on = new Set<string>();
	for (let i = 0; i < args.length; i++) {
		if (args[i] in values) values[args[i]] = args[++i] ?? "";
		else if (FLAGS.includes(args[i])) on.add(args[i]);
		else {
			console.error("Usage: bun scripts/change-scope.ts --base <sha> --head <sha> [--linear] [--clean] [--github-output] [--json]");
			process.exit(2);
		}
	}
	const { "--base": base, "--head": head } = values;
	const result = classifyRange(resolve(import.meta.dirname, ".."), base, head, { linear: on.has("--linear"), clean: on.has("--clean") });
	if (on.has("--github-output")) {
		const out = process.env.GITHUB_OUTPUT;
		if (!out) {
			console.error("change-scope: --github-output needs $GITHUB_OUTPUT");
			process.exit(2);
		}
		appendFileSync(out, `mode=${result.mode}\nreason=${result.reason}\nfiles=${result.files.length}\n`);
	}
	console.log(
		on.has("--json")
			? JSON.stringify({ ...result, base, head })
			: `change-scope: ${result.mode} (${result.reason}; ${result.files.length} files)`,
	);
}
