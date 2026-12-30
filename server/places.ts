// Places: the one list of where things live on the mini. files.ts ROOTS and backup.ts REPOS
// read it. Today it holds the CURRENT paths; an old path becomes
// an alias here rather than a symlink on disk. Paths are relative to $HOME.
//   key      one per place
//   path     where it is now, relative to $HOME
//   aliases  old paths (relative to $HOME) that still name it
//   root     the file viewer may open files under it (files.ts)
//   backup   the key of its bundle in backup.ts when it is a git repo it bundles (the key stays [a-z]+: prune groups by it)
import { installation } from "./installation.ts";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { bootstrapConfig, conf } from "./config.ts";
import { logHome } from "./home.ts";

export { logHome };

export type PlaceDef = {
	path: string;
	aliases: string[];
	root?: boolean;
	backup?: string;
};

export type PlaceKey = "state" | "library" | "ref" | "shopping" | "artifacts" | "log" | "code" | "workers" | "fkit";

// Resolve the active Library folder relative to $HOME:
// 1. Explicit non-default places.library wins.
// 2. Explicit legacy places.ref override wins when places.library is at its default.
// 3. Prefer <state>/library (default .log-server/library) once present on disk.
// 4. Safe pre-migration fallback to ~/Ref if it exists on disk before migration.
// 5. Fresh installs default cleanly inside Log's own dir (.log-server/library), never colliding with macOS ~/Library.
export const resolveLibraryRel = (opts: {
	home?: string;
	stateRel?: string;
	libraryConfig?: string;
	refConfig?: string;
	exists?: (p: string) => boolean;
} = {}): string => {
	const home = opts.home ?? homedir();
	const stateRel = (opts.stateRel || ".log-server").replace(/\/+$/, "");
	const defaultRel = `${stateRel}/library`;
	const exists = opts.exists ?? existsSync;
	const libCfg = (opts.libraryConfig ?? "").trim().replace(/\/+$/, "");
	const refCfg = (opts.refConfig ?? "").trim().replace(/\/+$/, "");
	if (libCfg && libCfg !== ".log-server/library" && libCfg !== defaultRel) return libCfg;
	if (refCfg) return refCfg;
	if (exists(join(home, defaultRel))) return defaultRel;
	if (exists(join(home, "Ref"))) return "Ref";
	return defaultRel;
};

// The design's places; an instance configures any of them via server/config.ts (places.*).
const DEFAULTS: Record<PlaceKey, PlaceDef> = {
	state: { path: ".log-server", aliases: [".log", ".rexcel"], root: true },
	library: { path: ".log-server/library", aliases: ["Ref", "Reference"], root: true },
	// Legacy alias key kept in sync with `library` so older callers & placed() rewrites stay intact.
	ref: { path: "Ref", aliases: ["Reference", ".log-server/library"], root: true },
	shopping: { path: "Artifacts/Shopping", aliases: ["Shopping"] },
	artifacts: { path: "Artifacts", aliases: [], root: true, backup: "artifacts" },
	log: { path: "Code/log", aliases: ["Code/log-server"], backup: "rexcel" },
	code: { path: "Code", aliases: [], root: true },
	workers: { path: "Workers", aliases: [] },
	fkit: { path: "Code/fkit", aliases: [] },
};

bootstrapConfig();
const resolvedStateRel = conf("places.state") || DEFAULTS.state.path;
const resolvedLibraryRel = resolveLibraryRel({
	stateRel: resolvedStateRel,
	libraryConfig: conf("places.library"),
	refConfig: conf("places.ref"),
});
const libraryAliasesFor = (rel: string): string[] =>
	[...new Set(["Ref", "Reference", `${resolvedStateRel}/library`, ".log-server/library"])].filter((a) => a !== rel);
const libraryAliases = libraryAliasesFor(resolvedLibraryRel);
const libraryRelFor = (home: string): string =>
	home === homedir()
		? resolvedLibraryRel
		: resolveLibraryRel({
				home,
				stateRel: resolvedStateRel,
				libraryConfig: conf("places.library"),
				refConfig: conf("places.ref"),
			});
export const PLACES: Record<PlaceKey, PlaceDef> = Object.fromEntries(
	(Object.entries(DEFAULTS) as [PlaceKey, PlaceDef][]).map(([k, p]) => {
		if (k === "library" || k === "ref") return [k, { ...p, path: resolvedLibraryRel, aliases: libraryAliases }];
		return [k, { ...p, path: conf(`places.${k}` as const) || p.path }];
	}),
) as Record<PlaceKey, PlaceDef>;

// A place as ~/…, and text (prompts, listener notes) with the design's default places rewritten to this instance's.
export const tilde = (key: PlaceKey | string): string => `~/${PLACES[key as PlaceKey].path}`;
export const placed = (text: string): string =>
	(["log", "artifacts", "library", "ref", "workers", "fkit"] as const).reduce(
		(t, k) => (DEFAULTS[k].path === PLACES[k].path ? t : t.replace(new RegExp(`~/${DEFAULTS[k].path}(?=[/\\s\`'".,;:)]|$)`, "g"), tilde(k))),
		text,
	);

// If an absolute path targets a migrated place alias (e.g. legacy ~/Ref/... after moving to ~/.log-server/library/...),
// map it onto the place's current disk path.
export const resolvePlaceAlias = (absPath: string, home = homedir()): string | undefined => {
	const libRel = libraryRelFor(home);
	for (const [k, p] of Object.entries(PLACES) as [PlaceKey, PlaceDef][]) {
		if (!p.root) continue;
		const isLib = k === "library" || k === "ref";
		const pathRel = isLib ? libRel : p.path;
		const aliases = isLib ? libraryAliasesFor(libRel) : p.aliases;
		if (!aliases.length) continue;
		for (const alias of aliases) {
			const oldRoot = join(home, alias);
			if (absPath === oldRoot || absPath.startsWith(oldRoot + sep)) {
				return join(home, pathRel) + absPath.slice(oldRoot.length);
			}
		}
	}
	return undefined;
};

const abs = (p: string, home: string): string => join(home, p);
export const placePath = (key: PlaceKey | string, home = homedir()): string =>
	abs(key === "library" || key === "ref" ? libraryRelFor(home) : PLACES[key as PlaceKey].path, home);

// Optional fkit checkout root (requires an `fk` entry point); undefined when absent so Log has zero hard dependency on fkit.
export const fkitRoot = (home = homedir(), exists: (p: string) => boolean = existsSync): string | undefined => {
	const dir = placePath("fkit", home);
	return exists(join(dir, "fk")) ? dir : undefined;
};

// Exists-gated PATH entries for fkit (`<fkit>/bin`, `<fkit>`), or [] when fkit is absent.
export const fkitPathEntries = (home = homedir(), exists: (p: string) => boolean = existsSync): string[] => {
	const root = fkitRoot(home, exists);
	if (!root) return [];
	const bin = join(root, "bin");
	return [...(exists(bin) ? [bin] : []), root];
};
export const roots = (home = homedir()): string[] => [
	...new Set(
		(Object.entries(PLACES) as [PlaceKey, PlaceDef][])
			.filter(([, p]) => p.root)
			.map(([k, p]) => abs(k === "library" || k === "ref" ? libraryRelFor(home) : p.path, home)),
	),
];

// Read only short, regular Git pointer files. Inventory must not run Git in an arbitrary checkout.
function pointer(file: string): string {
	const st = lstatSync(file);
	if (!st.isFile() || st.size > 8192) throw new Error("invalid Git pointer");
	const line = readFileSync(file, "utf8").replace(/\r?\n$/, "");
	if (!line || /[\r\n]/.test(line)) throw new Error("invalid Git pointer");
	return line;
}

// Only group a linked checkout if its registered gitdir points back to this exact marker.
// Missing, stale or ambiguous metadata costs an extra backup, never a lost one.
function backupIdentity(path: string) {
	try {
		const marker = join(realpathSync(path), ".git");
		let common = marker, rank = lstatSync(path).isSymbolicLink() ? 1 : 2;
		if (!lstatSync(marker).isDirectory()) {
			const target = /^gitdir: (.+)$/.exec(pointer(marker))?.[1];
			if (!target) return;
			const dir = realpathSync(resolve(dirname(marker), target));
			if (existsSync(join(dir, "commondir"))) {
				common = realpathSync(resolve(dir, pointer(join(dir, "commondir"))));
				if (dirname(dir) !== join(common, "worktrees") ||
					realpathSync(resolve(dir, pointer(join(dir, "gitdir")))) !== marker) return;
				rank = 0;
			} else common = dir; // separate gitdir or submodule
		}
		if (!lstatSync(join(common, "objects")).isDirectory() || !lstatSync(join(common, "HEAD")).isFile()) return;
		return { common, rank };
	} catch {}
}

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
	const fixed = new Set([...named].map((p) => backupIdentity(p)?.common).filter(Boolean));
	const picked = new Map<string, { path: string; key: string; rank: number }>();
	for (const d of dirs.sort()) {
		const path = join(code, d), key = d.toLowerCase().replace(/[^a-z]/g, "");
		if (!key || named.has(path) || !existsSync(join(path, ".git"))) continue;
		const info = backupIdentity(path);
		if (info && fixed.has(info.common)) continue;
		const id = info?.common ?? `unknown:${path}`, rank = info?.rank ?? 0;
		if (rank > (picked.get(id)?.rank ?? -1)) picked.set(id, { path, key, rank });
	}
	// Preserve existing letter-only bundle names. A normalized key collision isn't a shared repo.
	const winners = [...picked.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
	const reserved = new Set(winners.map((p) => p.key));
	for (const { path, key } of winners) {
		let name = key;
		while (name in out || (name !== key && reserved.has(name))) name += "x";
		out[name] = path;
	}
	return out;
};

// The launchd jobs: the new label first, the label it had before the move (step 5) second. Callers ask which one is
// loaded, so the same code runs before, during and after the move.
export const LABELS = {
	server: [installation.launchPrefix + "log.server", installation.launchPrefix + "rexcel.log"],
} as const;
export type LabelKind = keyof typeof LABELS;
export const loadedLabel = (kind: LabelKind, uid = process.getuid?.() ?? 0): string | undefined =>
	LABELS[kind].find((l) => spawnSync("launchctl", ["print", `gui/${uid}/${l}`], { stdio: "ignore" }).status === 0);

// Where a cel opens when nothing says otherwise.
export const celCwd = (home = homedir()): string => join(home, "Workers");

// Where a contained job's git worktree goes (<root>/<repo>-<job id>): REXCEL_WORKTREES, else
// <logHome>/worktrees (~/.log-server/worktrees on fresh installs). The one place it is named.
export const worktreeRoot = (env: NodeJS.ProcessEnv = process.env): string => env.REXCEL_WORKTREES || join(logHome(env), "worktrees");
