// Measure how long the dev loop's phases actually take on this machine, instead of inferring it. Read-only: each phase
// runs as a child with LOG_HOME in a fresh temp folder (never the live data dir) and GIT_OPTIONAL_LOCKS=0 (so git
// status doesn't refresh the index), and the run compares HEAD, the worktree status and the generated docs before and
// after. Any change is reported and fails the run. Nothing is appended to a ledger; pipe --json wherever you like.
//
//   node --experimental-strip-types scripts/timeit-loop.ts [--runs N] [--phase NAME]... [--json] [--list]
//
// A phase whose tool isn't installed (bun, web/node_modules) is reported as skipped, with the reason.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GENERATED_DOCS } from "./docs/inputs.ts";

export interface Phase {
	name: string;
	/** Commands run in order; the phase stops at the first failure. */
	steps: string[][];
	/** Why it can't run here, or undefined. */
	missing?: string;
}

export interface PhaseResult {
	name: string;
	status: "ok" | "failed" | "skipped";
	/** Wall time of each run in milliseconds, child startup included. */
	runsMs: number[];
	minMs?: number;
	medianMs?: number;
	maxMs?: number;
	exitCode?: number | null;
	reason?: string;
	commands: string[];
}

export interface LoopReport {
	root: string;
	head: string;
	base: string;
	runtime: string;
	runs: number;
	readOnly: boolean;
	changed: string[];
	phases: PhaseResult[];
}

export const PHASE_NAMES = ["change-scope", "docs:check", "scripts/docs/data.test.ts", "scripts/change-scope.test.ts"] as const;

const ROOT = resolve(import.meta.dirname, "..");
const READ_ENV = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

const has = (cmd: string): boolean => spawnSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }).status === 0;

function git(root: string, ...args: string[]): string | undefined {
	try {
		return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env: { ...process.env, ...READ_ENV }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 }).trim();
	} catch {
		return undefined;
	}
}

/** The commit change-scope diffs from: the merge base with main, else HEAD's parent, else HEAD (an empty diff). */
export function baseCommit(root: string, head: string): string {
	for (const ref of ["main", "origin/main"]) {
		const base = git(root, "merge-base", ref, head);
		if (base && base !== head) return base;
	}
	return git(root, "rev-parse", "--verify", "-q", head + "^") ?? head;
}

/** The Node to run Node-only commands with: this process's own, or the one on PATH under Bun, whose execPath is bun itself. */
export function nodeBinary(versions: Readonly<Record<string, string | undefined>> = process.versions, execPath = process.execPath, onPath: (cmd: string) => boolean = has): string | undefined {
	if (!("bun" in versions)) return execPath;
	return onPath("node") ? "node" : undefined;
}

/** Runs TypeScript the way the repo does: bun where installed, else Node's type stripping. */
export function tsRunner(bun = has("bun"), node = nodeBinary() ?? "node"): string[] {
	return bun ? ["bun"] : [node, "--experimental-strip-types", "--no-warnings"];
}

export function phases(opts: { root: string; base: string; head: string; bun: boolean; node: string | undefined; webModules: boolean }): Phase[] {
	const node = opts.node ?? "node";
	const noNode = opts.node ? undefined : "node is not installed";
	const nodeTest = (file: string): Phase => ({ name: file, steps: [[node, "--experimental-strip-types", "--no-warnings", "--test", file]], missing: noNode });
	return [
		{ name: "change-scope", steps: [[...tsRunner(opts.bun, node), "scripts/change-scope.ts", "--base", opts.base, "--head", opts.head, "--json"]] },
		{
			// package.json's docs:check, step by step. --check writes nothing: it compares the render with the checkout.
			name: "docs:check",
			steps: [["bun", "scripts/build-docs.ts", "--check"], [node, "--check", "scripts/docs/client.js"], [node, "--check", "scripts/docs/dev.mjs"]],
			missing: !opts.bun ? "bun is not installed" : !opts.webModules ? "web/node_modules is not installed" : noNode,
		},
		// The test inventory runs scripts/ suites under node.
		nodeTest("scripts/docs/data.test.ts"),
		nodeTest("scripts/change-scope.test.ts"),
	];
}

export function stats(runsMs: readonly number[]): { minMs: number; medianMs: number; maxMs: number } | undefined {
	if (!runsMs.length) return;
	const sorted = [...runsMs].sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	const medianMs = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
	return { minMs: sorted[0], medianMs, maxMs: sorted.at(-1)! };
}

/** What a phase could have changed: HEAD, the worktree (tracked and untracked) and each generated docs file. */
export function snapshot(root: string): Map<string, string> {
	const out = new Map<string, string>();
	out.set("HEAD", git(root, "rev-parse", "HEAD") ?? "?");
	out.set("git status", createHash("sha256").update(git(root, "status", "--porcelain=v1", "-z", "-uall") ?? "?").digest("hex"));
	for (const file of GENERATED_DOCS) {
		const path = join(root, file);
		out.set(file, existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent");
	}
	return out;
}

export const changedKeys = (before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] =>
	[...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k));

const elapsed = (start: number) => Math.round((performance.now() - start) * 10) / 10;

/** A short reason: the failing node:test cases when there are any, else the output's last lines. */
export function failure(output: string): string {
	const lines = output.split("\n").map((l) => l.trim()).filter(Boolean);
	const failed = lines.filter((l) => /^not ok \d+ - /.test(l));
	return (failed.length ? failed.slice(0, 3) : lines.slice(-3)).join(" | ").slice(0, 400);
}

function runPhase(phase: Phase, root: string, runs: number, env: NodeJS.ProcessEnv): PhaseResult {
	const commands = phase.steps.map((s) => s.join(" "));
	if (phase.missing) return { name: phase.name, status: "skipped", runsMs: [], reason: phase.missing, commands };
	const runsMs: number[] = [];
	for (let i = 0; i < runs; i++) {
		const start = performance.now();
		for (const [cmd, ...args] of phase.steps) {
			const r = spawnSync(cmd, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
			if (r.status !== 0) {
				return { name: phase.name, status: "failed", runsMs: [...runsMs, elapsed(start)], exitCode: r.status, reason: failure(r.error?.message ?? r.stdout.toString("utf8") + "\n" + r.stderr.toString("utf8")), commands };
			}
		}
		runsMs.push(elapsed(start));
	}
	return { name: phase.name, status: "ok", runsMs, ...stats(runsMs), exitCode: 0, commands };
}

export function timeLoop(opts: { root?: string; runs?: number; only?: readonly string[] } = {}): LoopReport {
	const root = opts.root ?? ROOT;
	const runs = opts.runs ?? 1;
	const head = git(root, "rev-parse", "HEAD") ?? "";
	const base = head ? baseCommit(root, head) : "";
	const bun = has("bun");
	const all = phases({ root, base, head, bun, node: nodeBinary(), webModules: existsSync(join(root, "web/node_modules/typescript/lib/typescript.js")) });
	const chosen = opts.only?.length ? all.filter((p) => opts.only!.includes(p.name)) : all;
	const home = mkdtempSync(join(tmpdir(), "timeit-loop-"));
	const env = { ...process.env, ...READ_ENV, LOG_HOME: home, REXCEL_HOME: home, LOG_INSTANCE: join(home, "instance") };
	const before = snapshot(root);
	try {
		const results = chosen.map((p) => runPhase(p, root, runs, env));
		const changed = changedKeys(before, snapshot(root));
		return { root, head, base, runtime: tsRunner(bun)[0] === "bun" ? "bun" : `node ${process.version}`, runs, readOnly: !changed.length, changed, phases: results };
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

const seconds = (ms?: number) => (ms === undefined ? "-" : (ms / 1000).toFixed(2) + "s");

export function formatReport(report: LoopReport): string {
	const width = Math.max(...report.phases.map((p) => p.name.length), 5);
	const lines = [`timeit-loop: ${report.runs} run(s), ${report.runtime}, base ${report.base.slice(0, 12)} head ${report.head.slice(0, 12)}`];
	lines.push(`  ${"phase".padEnd(width)}  status   median     min     max`);
	for (const p of report.phases) {
		const row = `  ${p.name.padEnd(width)}  ${p.status.padEnd(7)} ${seconds(p.medianMs ?? p.runsMs.at(-1)).padStart(7)} ${seconds(p.minMs).padStart(7)} ${seconds(p.maxMs).padStart(7)}`;
		lines.push(p.reason ? `${row}  (${p.reason})` : row);
	}
	lines.push(report.readOnly ? "  read-only: no change to HEAD, the worktree or the generated docs" : `  NOT read-only: changed ${report.changed.join(", ")}`);
	return lines.join("\n");
}

export function parseArgs(argv: readonly string[]): { runs: number; only: string[]; json: boolean; list: boolean } | string {
	const out = { runs: 1, only: [] as string[], json: false, list: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--json") out.json = true;
		else if (arg === "--list") out.list = true;
		else if (arg === "--runs") {
			const n = Number(argv[++i]);
			if (!Number.isInteger(n) || n < 1 || n > 50) return "--runs needs an integer from 1 to 50";
			out.runs = n;
		} else if (arg === "--phase") {
			const name = argv[++i] ?? "";
			if (!(PHASE_NAMES as readonly string[]).includes(name)) return `unknown phase ${JSON.stringify(name)}; one of ${PHASE_NAMES.join(", ")}`;
			out.only.push(name);
		} else return `unknown argument ${JSON.stringify(arg)}`;
	}
	return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const args = parseArgs(process.argv.slice(2));
	if (typeof args === "string") {
		console.error(`timeit-loop: ${args}\nUsage: node --experimental-strip-types scripts/timeit-loop.ts [--runs N] [--phase NAME]... [--json] [--list]`);
		process.exit(2);
	}
	if (args.list) {
		const head = git(ROOT, "rev-parse", "HEAD") ?? "";
		const list = phases({ root: ROOT, base: head ? baseCommit(ROOT, head) : "", head, bun: has("bun"), node: nodeBinary(), webModules: existsSync(join(ROOT, "web/node_modules/typescript/lib/typescript.js")) })
			.filter((p) => !args.only.length || args.only.includes(p.name))
			.map((p) => ({ name: p.name, commands: p.steps.map((s) => s.join(" ")), ...(p.missing ? { skipped: p.missing } : {}) }));
		console.log(args.json ? JSON.stringify(list) : list.map((p) => `${p.name}${p.skipped ? ` (skipped: ${p.skipped})` : ""}\n  ${p.commands.join("\n  ")}`).join("\n"));
	} else {
		const report = timeLoop({ runs: args.runs, only: args.only });
		console.log(args.json ? JSON.stringify(report) : formatReport(report));
		if (!report.readOnly || report.phases.some((p) => p.status === "failed")) process.exitCode = 1;
	}
}
