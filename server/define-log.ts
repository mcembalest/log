// The typed authoring SDK for <home>/log.config.ts, and the loader that turns any declarative source into a ConfigIR.
//
//   import { defineLog } from "./live/server/define-log.ts"; // or <log checkout>/server/define-log.ts
//   export default defineLog({
//     visual: { preset: "studio", scale: 0.9 },
//     threads: { model: "NeonApi", compactAt: 300_000 },
//     constraints: [{ name: "lean-threads", assert: [{ path: "threads.lean", op: "eq", value: true }] }],
//     instance: { ui: { focusRooms: ["12"] } }, // optional; stands in for <instanceDir>/{profile,ui,schemes,mesh}.json
//   });
//
// Types come straight from SCHEMA, so groups, keys and choice options autocomplete and mistype. No dependencies: the file
// is plain TypeScript run by the same Bun/Node that runs Log. JSON sources (config.json, or `cue export --out json` /
// `nix eval --json` output) compile through the same compileConfigIR() in config-ir.ts.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { logHome } from "./home.ts";
import {
	CONFIG_IR_VERSION,
	checkConstraints,
	compileConfigIR,
	composeConfigs,
	diffOverrides,
	flattenValues,
	renderLogConfigTs,
	type CompiledConfig,
	type ConfigConstraint,
	type ConfigIR,
	type PluginDeclaration,
} from "./config-ir.ts";
import { activeConfigInstance, adoptConfigInstance, INSTANCE_SECTIONS, summarizeInstance, type ConfigInstanceInput, type InstanceSourceSummary } from "./instance-config.ts";
import { adoptAuthored, adoptedAuthored, configFile, isAuthoredSource, exportConfig, type Change, type Group, type Overrides, type Path, type SCHEMA, type Value } from "./config.ts";

export { compileConfigIR, composeConfigs, renderLogConfigTs };

type Schema = typeof SCHEMA;
// A setting's authored type: choice and list settings narrow to their option ids.
type Authored<P extends Path> = Schema[P] extends { type: "choice"; options: infer O }
	? Extract<keyof O, string>
	: Schema[P] extends { type: "list"; options: infer O }
		? Extract<keyof O, string>[]
		: Value<P>;
type GroupValues<G extends Group> = { [P in Path as P extends `${G}.${infer K}` ? K : never]?: Authored<P> | null };
export type LogConfigValues = { [G in Group]?: GroupValues<G> } & { [P in Path]?: Authored<P> | null };
export type LogConstraint = ConfigConstraint;
export type LogPluginDeclaration = Omit<PluginDeclaration, "defaults"> & { defaults?: LogConfigValues };
export type LogConfigInput = LogConfigValues & {
	plugins?: LogPluginDeclaration[];
	constraints?: LogConstraint[];
	instance?: ConfigInstanceInput; // non-secret instance section: { profile?, ui?, schemes?, mesh? }
	$schema?: string;
	$comment?: string;
};
export type LogConfigIR = ConfigIR;

// The authored config as an IR envelope (flattened, not yet validated: the loader compiles and checks it).
export const defineLog = (input: LogConfigInput): LogConfigIR => {
	const { plugins, constraints, instance, ...values } = input;
	const errors: string[] = [];
	const flat = flattenValues(values as Record<string, unknown>, errors);
	if (errors.length) throw new Error(`defineLog: ${errors.join("; ")}`);
	return {
		version: CONFIG_IR_VERSION,
		sourceKind: "ts",
		values: flat as Overrides,
		...(plugins && { plugins: plugins.map(definePlugin) }),
		...(constraints && { constraints }),
		...(instance && { instance }),
	};
};

// A reusable layer: defaults (nested or flat) under the config's own values, plus its own constraints.
export const definePlugin = (spec: LogPluginDeclaration): PluginDeclaration => {
	const errors: string[] = [];
	const defaults = spec.defaults ? (flattenValues(spec.defaults as Record<string, unknown>, errors) as Overrides) : undefined;
	if (errors.length) throw new Error(`definePlugin ${spec.name}: ${errors.join("; ")}`);
	const { defaults: _, ...rest } = spec;
	return { ...rest, ...(defaults && { defaults }) };
};

export type ConfigFileKind = "ts" | "js" | "json";
export type ResolvedConfigFile = { path: string; kind: ConfigFileKind; via: "env" | "log.config.ts" | "config.json"; exists: boolean };

// $LOG_CONFIG (for the running home), then <home>/log.config.ts, then <home>/config.json — the same order as configFile().
export const resolveConfigFile = (home = logHome()): ResolvedConfigFile => {
	const path = configFile(home);
	const via = path === join(home, "log.config.ts") ? "log.config.ts" : path === join(home, "config.json") ? "config.json" : "env";
	const kind: ConfigFileKind = /\.[cm]?ts$/.test(path) ? "ts" : /\.[cm]?js$/.test(path) ? "js" : "json";
	return { path, kind, via, exists: existsSync(path) };
};

export type LoadedConfigSource = { path: string; kind: ConfigFileKind; mtime: number; compiled: CompiledConfig };

// Evaluates the active config file and compiles it. Script sources are imported fresh whenever their bytes change
// (?t=<mtimeMs>&h=<hash>), and may export the config as default, as `config`, or as a zero-arg (async) factory.
// Undefined when no file exists; throws when the file can't be read, parsed or imported.
// Pure: it changes no running state. The compiled `instance` runs only once reconcile adopts it (instance-config.ts).
export const loadConfigSource = async (home = logHome()): Promise<LoadedConfigSource | undefined> => {
	const { path, kind, exists } = resolveConfigFile(home);
	if (!exists) return undefined;
	const mtime = statSync(path).mtimeMs;
	const bytes = readFileSync(path);
	let value: unknown;
	if (kind === "json") value = JSON.parse(bytes.toString("utf8"));
	else {
		const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
		// Bun ignores the query on a file: URL and would serve the first version forever; it honors it on a plain path.
		const specifier = process.versions.bun ? resolve(path) : pathToFileURL(path).href;
		const mod = (await import(`${specifier}?t=${Math.trunc(mtime)}&h=${hash}`)) as Record<string, unknown>;
		value = mod.default ?? mod.config;
		if (typeof value === "function" && value.length === 0) value = await (value as () => unknown)();
		if (value === undefined) throw new Error(`${path}: export the config as default (export default defineLog({ … })) or as \`config\``);
	}
	const compiled = compileConfigIR(value, { sourceKind: kind === "json" ? "json" : kind });
	return { path, kind, mtime, compiled };
};

// Where defineLog lives, for the import line of a rendered log.config.ts.
export const DEFINE_LOG_MODULE = fileURLToPath(import.meta.url);
const LIVE_DEFINE_LOG = "live/server/define-log.ts";
// A deployed Log runs from an immutable release that is pruned later, so a config directly in home imports through the
// <home>/live link instead, which every deploy moves. Anything else imports this module by its absolute path.
export const defineLogImport = (home: string, targetPath: string): string =>
	dirname(targetPath) === home && existsSync(join(home, LIVE_DEFINE_LOG)) ? `./${LIVE_DEFINE_LOG}` : DEFINE_LOG_MODULE;

export type ConfigSourceMeta = {
	version: typeof CONFIG_IR_VERSION;
	sourceKind: string;
	path: string;
	kind: ConfigFileKind;
	exists: boolean;
	twoLayer: boolean; // authored source: live edits are generations on top of it, never written back into it
	errors: string[];
	constraints: CompiledConfig["results"];
	plugins: string[];
	authoredOverrides: Overrides;
	adoptedOverrides?: Overrides;
	driftedFromAuthored: boolean;
	drift: Change[]; // authored → live (what bake would fold into the file)
	instance: InstanceSourceSummary; // per section of the adopted (running) snapshot: source, field names, live/restart, pending (names only)
};

// The side-file directory for this home: installation.ts's resolution for the running home, else <home>/instance.
const instanceDirFor = async (home: string): Promise<string> => {
	if (resolve(home) !== resolve(logHome())) return join(home, "instance");
	try {
		return (await import("./installation.ts")).instanceDir;
	} catch {
		return join(home, "instance");
	}
};
// Which instance sections the running (adopted) snapshot declares and which side-files exist, plus what is held until
// restart and which sections of a cleanly compiled source aren't adopted yet. Field names only, never values.
// mesh.json is always read from <home>/instance (mesh-stream.ts); the others from the resolved instance dir.
export const configInstanceStatus = (home: string, compiled: CompiledConfig | undefined, dir = join(home, "instance")): InstanceSourceSummary => {
	const a = activeConfigInstance(home);
	const sideFiles = Object.fromEntries(INSTANCE_SECTIONS.map((s) => [s, existsSync(join(s === "mesh" ? join(home, "instance") : dir, `${s}.json`))]));
	return summarizeInstance(a.instance, sideFiles, { pendingRestart: a.pendingRestart, ...(compiled?.ok && { file: { instance: compiled.instance, adopted: a.declared } }) });
};

// The source behind the running config: what it is, what it says, whether its constraints hold for the live config,
// and how far live edits have drifted from it. Read-only: `instance` describes the adopted snapshot, never the file's.
export const configSourceMeta = async (home = logHome()): Promise<ConfigSourceMeta> => {
	const file = resolveConfigFile(home);
	let compiled: CompiledConfig | undefined, loadError: string | undefined;
	try {
		compiled = (await loadConfigSource(home))?.compiled;
	} catch (e) {
		loadError = e instanceof Error ? e.message : String(e);
	}
	const live = exportConfig(home) as Overrides;
	const authored = compiled?.values ?? {};
	const twoLayer = file.exists ? isAuthoredSource(file.path) : file.kind !== "json";
	const drift = file.exists && compiled ? diffOverrides(authored, live) : [];
	const adopted = twoLayer ? adoptedAuthored(home, file.path) : undefined;
	return {
		version: CONFIG_IR_VERSION,
		sourceKind: compiled?.sourceKind ?? (file.kind === "json" ? "json" : file.kind),
		path: file.path,
		kind: file.kind,
		exists: file.exists,
		twoLayer,
		errors: loadError ? [loadError] : (compiled?.errors ?? []),
		constraints: checkConstraints(live, [...(compiled?.plugins ?? []).filter((p) => p.enabled !== false).flatMap((p) => p.constraints ?? []), ...(compiled?.constraints ?? [])]),
		plugins: (compiled?.plugins ?? []).map((p) => p.name),
		authoredOverrides: authored,
		...(adopted && { adoptedOverrides: adopted }),
		driftedFromAuthored: drift.length > 0,
		drift,
		instance: configInstanceStatus(home, compiled, await instanceDirFor(home)),
	};
};

export type BakeResult = {
	path: string;
	source: string;
	written: boolean;
	ok: boolean; // the rendered source compiles and its constraints hold; a bake that isn't ok writes nothing
	errors: string[];
	active: boolean; // whether the written file is the one Log reads (false when $LOG_CONFIG points elsewhere)
	changes: Change[]; // what the file gains: authored → live
	dropped: string[]; // constraints with TS `check` functions that can't be rendered back
};

// Folds the live config (authored layer + generations) into clean log.config.ts source. dryRun previews only;
// otherwise writes atomically and adopts it, so the file and the live config agree with no drift.
export const bakeLogConfig = async (home = logHome(), { dryRun = false, importFrom }: { dryRun?: boolean; importFrom?: string } = {}): Promise<BakeResult> => {
	const file = resolveConfigFile(home);
	const path = file.kind === "ts" && file.exists ? file.path : join(home, "log.config.ts");
	const blocked = (error: string): BakeResult => ({
		path, source: "", written: false, ok: false, errors: [error], active: file.path === path, changes: [], dropped: [],
	});
	let compiled: CompiledConfig | undefined;
	try {
		// Loading a factory can yield. Never replace a file edited during evaluation.
		const before = file.exists ? readFileSync(file.path) : undefined;
		compiled = (await loadConfigSource(home))?.compiled;
		if (configFile(home) !== file.path || (before && !before.equals(readFileSync(file.path))))
			return blocked("Config changed during bake. Review it and retry.");
		if (file.exists && !compiled?.ok) return blocked("Repair the invalid config source before baking.");
		const target = lstatSync(path, { throwIfNoEntry: false });
		if (target && (file.path !== path || !target.isFile())) return blocked("Refusing to replace a linked or inactive config file.");
	} catch {
		return blocked("Cannot load the config source. Repair it before baking.");
	}
	const live = exportConfig(home) as Overrides;
	const plugins = compiled?.plugins ?? [];
	const constraints = compiled?.constraints ?? [];
	const dropped = [...constraints, ...plugins.flatMap((p) => p.constraints ?? [])].filter((c) => c.check).map((c) => c.name);
	// Plugin defaults are already part of the live values; keep the declarations (and their JSON-able constraints) only.
	// The instance section isn't part of the live generations: it carries over from the source as written.
	const instance = compiled?.instance;
	const source = renderLogConfigTs(live, { importFrom: importFrom ?? defineLogImport(home, path), plugins: plugins.map(({ defaults: _, ...p }) => p), constraints, instance });
	const changes = diffOverrides(compiled?.values ?? {}, live);
	const kept = constraints.filter((c) => !c.check);
	const { errors } = compileConfigIR({ values: live, version: CONFIG_IR_VERSION, sourceKind: "ts", constraints: kept, plugins: plugins.map(({ defaults: _, ...p }) => p), ...(instance && { instance }) });
	if (dropped.length) errors.push("Bake would drop TypeScript checks: " + dropped.join(", ") + ". Fold edits into the authored file manually.");
	const ok = errors.length === 0;
	if (dryRun || !ok) return { path, source, written: false, ok, errors, active: configFile(home) === path, changes, dropped };
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, source, { mode: 0o600, flag: "wx" });
	renameSync(tmp, path);
	const active = configFile(home) === path;
	// Adopt what the written file evaluates to, so the next reconcile sees no author delta and the live layer no drift.
	const baked = active ? await loadConfigSource(home) : undefined;
	if (baked?.compiled.ok && existsSync(join(home, "log.sqlite"))) {
		adoptAuthored(home, path, baked.compiled.values, baked.mtime);
		adoptConfigInstance(home, baked.compiled.instance);
	}
	return { path, source, written: true, ok, errors, active, changes, dropped };
};
