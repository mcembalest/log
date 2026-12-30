// Measure how long the dev loop's phases actually take on this machine, instead of inferring it. Read-only: each phase
// runs as a child with LOG_HOME in a fresh temp folder (never the live data dir) and GIT_OPTIONAL_LOCKS=0 (so git
// status doesn't refresh the index), and the run compares HEAD, the worktree status and the generated docs before and
// after (and the fast/* branches, since fast-edit makes a worktree on one). Any change is reported and fails the run. Nothing
// is appended to a ledger; pipe --json wherever you like.
//
//   node --experimental-strip-types scripts/timeit-loop.ts [--runs N] [--profile NAME] [--phases A,B] [--phase NAME]... [--json] [--list]
//
// --profile, --phases and --phase each add phases; with none, every phase runs. The table and the JSON give each
// phase's median, each step's median, the phase's share of the total (pct) and the bottleneck. A phase whose tool
// isn't installed (bun, web/node_modules) is reported as skipped, with the reason.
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
	/** The exit code each step must give: 0 unless the step is a deliberate usage error. */
	expectExit?: number;
	/** Why it can't run here, or undefined. */
	missing?: string;
}

export interface StepResult {
	command: string;
	/** Wall time of this step in each completed run. */
	runsMs: number[];
	medianMs?: number;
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
	/** Per-step breakdown, in the order the steps run. */
	steps: StepResult[];
	/** This phase's share of totalMs, in percent; absent when skipped. */
	pct?: number;
}

export interface LoopReport {
	/** Bumped when a field changes meaning or goes away. */
	schema: 2;
	root: string;
	head: string;
	base: string;
	runtime: string;
	runs: number;
	readOnly: boolean;
	changed: string[];
	/** The profile asked for, if any, and the phases chosen in run order. */
	profile?: ProfileName;
	selected: string[];
	/** The sum of the phases' medians (or the time to failure): one pass of the loop. */
	totalMs: number;
	/** Wall time of the whole measurement, every run and the read-only checks included. */
	wallMs: number;
	/** The phase with the largest share, if any ran. */
	bottleneck?: { name: string; pct: number };
	phases: PhaseResult[];
}

export const PHASE_NAMES = ["change-scope", "docs:check", "scripts/docs/data.test.ts", "scripts/change-scope.test.ts", "fast-edit:usage"] as const;
export type PhaseName = (typeof PHASE_NAMES)[number];

/** Named sets of phases, for the loop you are about to run. */
export const PROFILES = {
	// What every edit pays before a commit: classify the diff, check the docs, start the edit tool.
	quick: ["change-scope", "docs:check", "fast-edit:usage"],
	// What a docs or docs-data landing runs locally.
	docs: ["change-scope", "docs:check", "scripts/docs/data.test.ts"],
	// The two scripts/ suites the fast path leans on.
	tests: ["scripts/docs/data.test.ts", "scripts/change-scope.test.ts"],
	all: PHASE_NAMES,
} as const satisfies Record<string, readonly PhaseName[]>;
export type ProfileName = keyof typeof PROFILES;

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
		// Loading fast-edit and its imports, then the usage error: the fixed cost of every fast-edit call. Without a
		// subcommand it creates no worktree and runs no check.
		{ name: "fast-edit:usage", steps: [[...tsRunner(opts.bun, node), "scripts/fast-edit.ts"]], expectExit: 2 },
	];
}

export function stats(runsMs: readonly number[]): { minMs: number; medianMs: number; maxMs: number } | undefined {
	if (!runsMs.length) return;
	const sorted = [...runsMs].sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	const medianMs = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
	return { minMs: sorted[0], medianMs, maxMs: sorted.at(-1)! };
}

/** What a phase could have changed: HEAD, the worktree (tracked and untracked), fast-edit's branches and each generated docs
 * file. Only fast/* branches count, since other sessions add and remove worktrees and branches of their own meanwhile. */
export function snapshot(root: string): Map<string, string> {
	const out = new Map<string, string>();
	const hash = (text: string | undefined) => createHash("sha256").update(text ?? "?").digest("hex");
	out.set("HEAD", git(root, "rev-parse", "HEAD") ?? "?");
	out.set("git status", hash(git(root, "status", "--porcelain=v1", "-z", "-uall")));
	out.set("fast/* branches", hash(git(root, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/fast/")));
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
	const steps: StepResult[] = commands.map((command) => ({ command, runsMs: [] }));
	const withMedians = () => steps.map((s) => ({ ...s, medianMs: stats(s.runsMs)?.medianMs }));
	if (phase.missing) return { name: phase.name, status: "skipped", runsMs: [], reason: phase.missing, commands, steps };
	const expect = phase.expectExit ?? 0;
	const runsMs: number[] = [];
	for (let i = 0; i < runs; i++) {
		const start = performance.now();
		for (const [n, [cmd, ...args]] of phase.steps.entries()) {
			const stepStart = performance.now();
			const r = spawnSync(cmd, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
			steps[n].runsMs.push(elapsed(stepStart));
			if (r.status !== expect) {
				return { name: phase.name, status: "failed", runsMs: [...runsMs, elapsed(start)], exitCode: r.status, reason: failure(r.error?.message ?? r.stdout.toString("utf8") + "\n" + r.stderr.toString("utf8")), commands, steps: withMedians() };
			}
		}
		runsMs.push(elapsed(start));
	}
	return { name: phase.name, status: "ok", runsMs, ...stats(runsMs), exitCode: expect, commands, steps: withMedians() };
}

/** One pass of the loop: each phase's median, or its time to failure. */
const phaseMs = (p: PhaseResult): number | undefined => p.medianMs ?? p.runsMs.at(-1);

/** Fills in each phase's pct and the report's total and bottleneck. Skipped phases take no share. */
export function summarize(results: PhaseResult[]): { phases: PhaseResult[]; totalMs: number; bottleneck?: { name: string; pct: number } } {
	const sum = results.reduce((total, p) => total + (phaseMs(p) ?? 0), 0);
	const phases = results.map((p) => {
		const ms = phaseMs(p);
		return ms === undefined ? p : { ...p, pct: sum > 0 ? Math.round((ms / sum) * 1000) / 10 : 0 };
	});
	const totalMs = Math.round(sum * 10) / 10;
	const top = phases.filter((p) => p.pct !== undefined).sort((a, b) => b.pct! - a.pct!)[0];
	return { phases, totalMs, ...(top ? { bottleneck: { name: top.name, pct: top.pct! } } : {}) };
}

/** The chosen phases in run order: every one named by --profile, --phases or --phase, or all of them. */
export function selectPhases(only: readonly string[] = [], profile?: ProfileName): PhaseName[] {
	const wanted = new Set<string>([...only, ...(profile ? PROFILES[profile] : [])]);
	return PHASE_NAMES.filter((name) => !wanted.size || wanted.has(name));
}

export function timeLoop(opts: { root?: string; runs?: number; only?: readonly string[]; profile?: ProfileName } = {}): LoopReport {
	const started = performance.now();
	const root = opts.root ?? ROOT;
	const runs = opts.runs ?? 1;
	const head = git(root, "rev-parse", "HEAD") ?? "";
	const base = head ? baseCommit(root, head) : "";
	const bun = has("bun");
	const all = phases({ root, base, head, bun, node: nodeBinary(), webModules: existsSync(join(root, "web/node_modules/typescript/lib/typescript.js")) });
	const selected = selectPhases(opts.only, opts.profile);
	const chosen = all.filter((p) => (selected as string[]).includes(p.name));
	const home = mkdtempSync(join(tmpdir(), "timeit-loop-"));
	const env = { ...process.env, ...READ_ENV, LOG_HOME: home, REXCEL_HOME: home, LOG_INSTANCE: join(home, "instance") };
	const before = snapshot(root);
	try {
		const results = chosen.map((p) => runPhase(p, root, runs, env));
		const changed = changedKeys(before, snapshot(root));
		const summary = summarize(results);
		return {
			schema: 2,
			root,
			head,
			base,
			runtime: tsRunner(bun)[0] === "bun" ? "bun" : `node ${process.version}`,
			runs,
			readOnly: !changed.length,
			changed,
			...(opts.profile ? { profile: opts.profile } : {}),
			selected,
			totalMs: summary.totalMs,
			wallMs: elapsed(started),
			...(summary.bottleneck ? { bottleneck: summary.bottleneck } : {}),
			phases: summary.phases,
		};
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

const seconds = (ms?: number) => (ms === undefined ? "-" : (ms / 1000).toFixed(2) + "s");

const share = (pct?: number) => (pct === undefined ? "-" : pct.toFixed(1) + "%");

export function formatReport(report: LoopReport): string {
	const width = Math.max(...report.phases.map((p) => p.name.length), 5);
	const profile = report.profile ? `, profile ${report.profile}` : "";
	const lines = [`timeit-loop: ${report.runs} run(s), ${report.runtime}${profile}, base ${report.base.slice(0, 12)} head ${report.head.slice(0, 12)}`];
	lines.push(`  ${"phase".padEnd(width)}  status   median     min     max   share`);
	for (const p of report.phases) {
		const row = `  ${p.name.padEnd(width)}  ${p.status.padEnd(7)} ${seconds(phaseMs(p)).padStart(7)} ${seconds(p.minMs).padStart(7)} ${seconds(p.maxMs).padStart(7)} ${share(p.pct).padStart(7)}`;
		lines.push(p.reason ? `${row}  (${p.reason})` : row);
		// A phase of several commands shows where its time goes.
		if (p.steps.length > 1) for (const s of p.steps) if (s.medianMs !== undefined) lines.push(`    ${seconds(s.medianMs).padStart(7)}  ${s.command}`);
	}
	const top = report.bottleneck ? `; bottleneck ${report.bottleneck.name} (${share(report.bottleneck.pct)})` : "";
	lines.push(`  total ${seconds(report.totalMs)} per pass, wall ${seconds(report.wallMs)}${top}`);
	lines.push(report.readOnly ? "  read-only: no change to HEAD, the worktree, fast/* branches or the generated docs" : `  NOT read-only: changed ${report.changed.join(", ")}`);
	return lines.join("\n");
}

export interface LoopArgs {
	runs: number;
	only: string[];
	profile?: ProfileName;
	json: boolean;
	list: boolean;
}

export function parseArgs(argv: readonly string[]): LoopArgs | string {
	const out: LoopArgs = { runs: 1, only: [], json: false, list: false };
	const addPhase = (name: string): string | undefined => {
		if (!(PHASE_NAMES as readonly string[]).includes(name)) return `unknown phase ${JSON.stringify(name)}; one of ${PHASE_NAMES.join(", ")}`;
		if (!out.only.includes(name)) out.only.push(name);
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--json") out.json = true;
		else if (arg === "--list") out.list = true;
		else if (arg === "--runs") {
			const n = Number(argv[++i]);
			if (!Number.isInteger(n) || n < 1 || n > 50) return "--runs needs an integer from 1 to 50";
			out.runs = n;
		} else if (arg === "--phase") {
			const bad = addPhase(argv[++i] ?? "");
			if (bad) return bad;
		} else if (arg === "--phases") {
			const names = (argv[++i] ?? "").split(",").map((n) => n.trim());
			if (names.some((n) => !n)) return "--phases needs a comma-separated list of phase names";
			for (const name of names) {
				const bad = addPhase(name);
				if (bad) return bad;
			}
		} else if (arg === "--profile") {
			const name = argv[++i] ?? "";
			if (!Object.hasOwn(PROFILES, name)) return `unknown profile ${JSON.stringify(name)}; one of ${Object.keys(PROFILES).join(", ")}`;
			if (out.profile && out.profile !== name) return "--profile may be given once";
			out.profile = name as ProfileName;
		} else return `unknown argument ${JSON.stringify(arg)}`;
	}
	return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const args = parseArgs(process.argv.slice(2));
	if (typeof args === "string") {
		console.error(`timeit-loop: ${args}\nUsage: node --experimental-strip-types scripts/timeit-loop.ts [--runs N] [--profile ${Object.keys(PROFILES).join("|")}] [--phases A,B] [--phase NAME]... [--json] [--list]`);
		process.exit(2);
	}
	if (args.list) {
		const head = git(ROOT, "rev-parse", "HEAD") ?? "";
		const list = phases({ root: ROOT, base: head ? baseCommit(ROOT, head) : "", head, bun: has("bun"), node: nodeBinary(), webModules: existsSync(join(ROOT, "web/node_modules/typescript/lib/typescript.js")) })
			.filter((p) => (selectPhases(args.only, args.profile) as string[]).includes(p.name))
			.map((p) => ({ name: p.name, commands: p.steps.map((s) => s.join(" ")), ...(p.missing ? { skipped: p.missing } : {}) }));
		console.log(args.json ? JSON.stringify(list) : list.map((p) => `${p.name}${p.skipped ? ` (skipped: ${p.skipped})` : ""}\n  ${p.commands.join("\n  ")}`).join("\n"));
	} else {
		const report = timeLoop({ runs: args.runs, only: args.only, profile: args.profile });
		console.log(args.json ? JSON.stringify(report) : formatReport(report));
		if (!report.readOnly || report.phases.some((p) => p.status === "failed")) process.exitCode = 1;
	}
}
