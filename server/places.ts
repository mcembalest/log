// Places: the one list of where things live on the mini. files.ts ROOTS and backup.ts REPOS
// read it. Today it holds the CURRENT paths; an old path becomes
// an alias here rather than a symlink on disk. Paths are relative to $HOME.
//   key      one per place
//   path     where it is now, relative to $HOME
//   aliases  old paths (relative to $HOME) that still name it
//   root     the file viewer may open files under it (files.ts)
//   backup   the key of its bundle in backup.ts when it is a git repo it bundles (the key stays [a-z]+: prune groups by it)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type PlaceDef = {
	path: string;
	aliases: string[];
	root?: boolean;
	backup?: string;
};

export type PlaceKey = "state" | "ref" | "shopping" | "artifacts" | "log" | "code" | "workers";

// The design's places; an instance may move any of them with <log home>/places.json, e.g. {"ref": "Library"}.
const DEFAULTS: Record<PlaceKey, PlaceDef> = {
	state: { path: ".log", aliases: [".rexcel"], root: true },
	ref: { path: "Ref", aliases: ["Reference"], root: true },
	shopping: { path: "Artifacts/Shopping", aliases: ["Shopping"] },
	artifacts: { path: "Artifacts", aliases: [], root: true, backup: "artifacts" },
	log: { path: "Code/log", aliases: [], backup: "rexcel" },
	code: { path: "Code", aliases: [], root: true },
	workers: { path: "Workers", aliases: [] },
};

// Log's runtime folder: LOG_HOME, else the older REXCEL_HOME, else ~/.rexcel (step 5 of the move sets LOG_HOME=~/.log).
export const logHome = (env: NodeJS.ProcessEnv = process.env): string => env.LOG_HOME || env.REXCEL_HOME || join(env.HOME || homedir(), ".rexcel");

const moved: Record<string, unknown> = (() => {
	try {
		return JSON.parse(readFileSync(join(logHome(), "places.json"), "utf8")) as Record<string, unknown>;
	} catch {
		return {};
	}
})();
export const PLACES: Record<PlaceKey, PlaceDef> = Object.fromEntries(
	(Object.entries(DEFAULTS) as [PlaceKey, PlaceDef][]).map(([k, p]) => [k, typeof moved[k] === "string" ? { ...p, path: moved[k] as string } : p]),
) as Record<PlaceKey, PlaceDef>;

// A place as ~/…, and text (prompts, listener notes) with the design's default places rewritten to this instance's.
export const tilde = (key: PlaceKey | string): string => `~/${PLACES[key as PlaceKey].path}`;
export const placed = (text: string): string =>
	(["log", "artifacts", "ref", "workers"] as const).reduce(
		(t, k) => (DEFAULTS[k].path === PLACES[k].path ? t : t.replace(new RegExp(`~/${DEFAULTS[k].path}(?=[/\\s\`'".,;:)]|$)`, "g"), tilde(k))),
		text,
	);

const abs = (p: string, home: string): string => join(home, p);
export const placePath = (key: PlaceKey | string, home = homedir()): string => abs(PLACES[key as PlaceKey].path, home);
export const roots = (home = homedir()): string[] => Object.values(PLACES).filter((p) => p.root).map((p) => abs(p.path, home));
// The git repos backup.ts bundles: the places marked backup, and every other repo directly under the code place, keyed
// by its folder name's letters.
export const repos = (home = homedir()): Record<string, string> => {
	const out: Record<string, string> = Object.fromEntries(
		Object.values(PLACES)
			.filter((p): p is PlaceDef & { backup: string } => Boolean(p.backup))
			.map((p) => [p.backup, abs(p.path, home)]),
	);
	const code = abs(PLACES.code.path, home), named = new Set(Object.values(out));
	let dirs: string[] = [];
	try { dirs = readdirSync(code); } catch {}
	for (const d of dirs) {
		const p = join(code, d), key = d.toLowerCase().replace(/[^a-z]/g, "");
		if (key && !named.has(p) && !(key in out) && existsSync(join(p, ".git"))) out[key] = p;
	}
	return out;
};
// An old path (absolute or ~/…) → where it is now, or undefined when it is no alias.
export const resolveAlias = (path: string, home = homedir()): string | undefined => {
	const rel = path.startsWith("~/") ? path.slice(2) : path.startsWith(home + "/") ? path.slice(home.length + 1) : undefined;
	if (!rel) return undefined;
	for (const p of Object.values(PLACES))
		for (const a of p.aliases) if (rel === a || rel.startsWith(a + "/")) return abs(p.path + rel.slice(a.length), home);
};

// The launchd jobs: the new label first, the label it had before the move (step 5) second. Callers ask which one is
// loaded, so the same code runs before, during and after the move.
export const LABELS = {
	server: ["local.log.log.server", "local.log.rexcel.log"],
	engine: ["local.log.log.engine", "local.log.rexcel.engine"],
} as const;
export type LabelKind = keyof typeof LABELS;
export const loadedLabel = (kind: LabelKind, uid = process.getuid?.() ?? 0): string | undefined =>
	LABELS[kind].find((l) => spawnSync("launchctl", ["print", `gui/${uid}/${l}`], { stdio: "ignore" }).status === 0);

// Where a cel opens when nothing says otherwise.
export const celCwd = (home = homedir()): string => join(home, "Workers");

// Where `rexcel set --worktree` puts a job's git worktree (<root>/<repo>-<job id>): REXCEL_WORKTREES, else
// ~/.rexcel/worktrees. The one place it is named.
export const worktreeRoot = (env: NodeJS.ProcessEnv = process.env): string => env.REXCEL_WORKTREES || join(env.HOME || homedir(), ".rexcel", "worktrees");
