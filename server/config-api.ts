// The config over HTTP, for the contact card (web/src/components/settings) and anyone with the local token:
//   GET  /api/config       observational view: groups, settings, newest generations, desired vs applied sync state, activity tree,
//                          and `ir`: the source behind it (log.config.ts or config.json), its constraints and drift
//   GET  /api/config/file  observational active declarative JSON config (?all=1 includes defaults), with the same metadata
//                          under `$ir` (ignored by replace/apply; ?ir=0 leaves it out) — never mutates state
//   POST /api/config/file  explicitly reconcile the config file (log.config.ts or config.json) through the unified
//   POST /api/config/reconcile   validation and effects path; {reset: true} replaces with an authored source whole
//   POST /api/config/bake  {dryRun?} fold live edits into clean <home>/log.config.ts source (preview, or write atomically)
//   GET  /api/activity     hierarchical room/thread activity tree, 7d wakes, plugins and nightly routine
//   POST /api/config       {set: {path: value}} (null: back to default), {replace: {...}}, {to: n} (rollback), or {reconcile: true}
//   POST /api/watchers     {id, on}  pauses or resumes one thread's watcher (listeners.ts), which is that thread's, not config
// Reads stay strictly observational. Every mutation — UI edit, declarative replace, file import, startup and rollback —
// runs through one validation (`refuse`) and effects path and tracks desired vs applied generations.
import type { IncomingMessage, ServerResponse } from "node:http";
import { configHttp } from "./config-http.ts";
import { basename } from "node:path";
import { planChanged } from "../harness/agy.ts";
import { set as setState } from "./state.ts";
import { buildActivitySnapshot, type ActivitySnapshot, type WorkspaceTree } from "./activity.ts";
import { resolveUiPrefs, resolveVisualSchemes } from "./installation.ts";
import {
	mergeVisualSchemes,
	parseVisualSchemes,
	renderVisualCss,
	resolveVisualIdentity,
	type VisualScheme,
} from "../web/src/lib/visual-tokens.ts";
import {
	isDefaultSidebar,
	normalizeSidebarItems,
	parseSidebarConfig,
	type SidebarItem,
} from "../web/src/lib/sidebar-config.ts";
import { runSidebarAi, type SidebarAiComplete } from "./sidebar-ai.ts";
import type { PluginManifest, PluginStatus } from "./plugins.ts";
import { bakeLogConfig, configSourceMeta, type ConfigSourceMeta } from "./define-log.ts";
import {
	buildConfigEvidence,
	buildPolicySummary,
	recordViewportSample,
	type PolicyReadModel,
	type EvidenceStallsInput,
	type EvidenceUsageInput,
} from "./config-evidence.ts";
import {
	applyConfig,
	type ApplyMeta,
	type ApplyOutcome,
	type Ask,
	type Change,
	changesBetween,
	changesOf,
	conf,
	config,
	configFile,
	exportConfig,
	type FileStatus,
	GROUPS,
	generations,
	inspectFile,
	inspectFileAsync,
	latestGeneration,
	type Overrides,
	type Path,
	pluginOfSetting,
	reconcileFile,
	type Refuser,
	settingDef,
	settingPaths,
	type SettingDef,
} from "./config.ts";

type Watcher = { id: number; thread: number; name: string; source: string; every: number; cap: number; paused: number; last_run: number | null };
type Options = {
	home: string;
	json: (req: IncomingMessage, res: ServerResponse, value: unknown) => void;
	body: (req: IncomingMessage) => Promise<string>;
	sender: (req: IncomingMessage) => Promise<string | undefined>;
	refuse: Refuser; // why these can't be used yet
	effects: (paths: string[]) => Promise<void>; // the settings that changed, and the ones asked for
	picks: () => Promise<unknown>; // the models threads, workers and the night can run on (harness/drivers.ts)
	watchers: { all: () => Watcher[]; setPaused: (id: number, p: number) => unknown };
	threadTitle: (id: number) => string | undefined;
	tree?: () => WorkspaceTree;
	currentModel?: () => string | undefined;
	// Private schemes: log.config.ts `instance.schemes`, else <instanceDir>/schemes.json (installation.ts); injectable for tests.
	instanceSchemes?: readonly VisualScheme[];
	instanceDefaultScheme?: string;
	// Public metadata of the registered plugins (plugins.ts manifests()), shown as ConfigRead.plugins when given.
	plugins?: () => readonly PluginManifest[];
	// Each registered plugin's declared settings (plugins.ts configSchemas()), shown as ConfigRead.pluginSchemas.
	pluginSchemas?: () => Record<string, Record<string, SettingDef>>;
	// Live setup outcome of each plugin (plugins.ts status()), shown as ConfigRead.pluginStatuses.
	pluginStatuses?: () => readonly PluginStatus[];
	// Optional fast LLM completion callback for POST /api/sidebar/ai.
	sidebarAiComplete?: SidebarAiComplete;
	// Optional live evidence hooks for GET /api/config/evidence.
	evidence?: {
		usage?: (days: number) => EvidenceUsageInput | undefined;
		stalls?: () => EvidenceStallsInput | undefined;
	};
};
export type SyncStatus = {
	desired: number;
	applied: number;
	inSync: boolean;
	appliedAt?: number;
	error?: string;
	pendingRestart: Path[];
	file: FileStatus;
};
export type ConfigHandler = ((req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>) & {
	apply: (ask: Ask, meta: ApplyMeta) => Promise<ApplyOutcome>;
	reconcileFile: (meta?: { by?: string; why?: string; materializeIfMissing?: boolean; reset?: boolean }) => Promise<ApplyOutcome & { file: FileStatus }>;
	reconcileStartup: () => Promise<ApplyOutcome & { file: FileStatus }>;
	syncStatus: () => SyncStatus;
};

export type ConfigRead = {
	file: string;
	declarative: Overrides;
	sync: SyncStatus;
	ui: { focusRooms: string[] };
	groups: { id: string; label: string; help: string }[];
	settings: ConfigSetting[];
	generations: { n: number; at: number; by: string; why?: string; changes: Change[] }[];
	watchers: { id: number; thread: number; title?: string; name: string; source: string; every: number; cap: number; on: boolean; capped: boolean; last: number | null }[];
	policies: PolicyReadModel;
	activity?: ActivitySnapshot;
	ir: ConfigSourceMeta;
	picks?: unknown;
	plugins?: PluginManifest[];
	pluginSchemas?: Record<string, Record<string, SettingDef>>;
	pluginStatuses?: PluginStatus[];
};
// A setting's declaration as plain JSON: no `match` or `problem` validators.
type PublicDef<F = SettingDef> = F extends unknown ? Omit<F, "match" | "problem"> : never;
// A core setting, or a registered plugin's (then `plugin` names it).
export type ConfigSetting = PublicDef & {
	path: Path; value: unknown; last?: { n: number; at: number; by: string }; waiting?: boolean; plugin?: string;
};
export type ConfigFileRead = Overrides & { $ir?: ConfigSourceMeta };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const defaultSyncStatus = (home: string, refuse?: Refuser): SyncStatus => {
	const desired = latestGeneration(home);
	const file = inspectFile(home, refuse);
	const inSync = file.status === "in-sync" || (desired === 0 && file.status === "missing");
	return { desired, applied: desired, inSync, pendingRestart: [], file };
};

// Calls an optional plugin-registry callback without ever letting it (not ready, or throwing) break a read.
const safely = <T>(f: (() => T) | undefined): T | undefined => {
	try {
		return f?.();
	} catch {
		return undefined;
	}
};

export const configView = ({
	home,
	watchers,
	threadTitle,
	tree,
	refuse,
	sync,
	plugins,
}: Partial<Pick<Options, "watchers" | "threadTitle" | "tree" | "refuse" | "plugins">> & { home: string; sync?: SyncStatus }) => {
	const gens = generations(home, 1000), values = config(home);
	const log = gens.map((g, i) => ({ n: g.n, at: g.at, by: g.by, why: g.why, changes: changesOf(g, gens[i + 1]) }));
	const allWatchers = watchers?.all() ?? [];
	const currentSync = sync ?? defaultSyncStatus(home, refuse);
	const waiting = new Set(currentSync.pendingRestart);
	return {
		file: configFile(home),
		declarative: exportConfig(home),
		sync: currentSync,
		ui: { focusRooms: [...resolveUiPrefs(home).focusRooms] },
		groups: Object.entries(GROUPS).map(([id, g]) => ({ id, ...g })),
		settings: settingPaths().map((path): ConfigSetting => {
			const { match: _, problem: __, ...f } = settingDef(path) as SettingDef & { match?: unknown; problem?: unknown };
			const last = log.find((g) => g.changes.some((c) => c.path === path));
			const plugin = pluginOfSetting(path);
			return {
				path,
				...(f as PublicDef),
				...(plugin !== undefined && { plugin }),
				value: values[path],
				...(last && { last: { n: last.n, at: last.at, by: last.by } }),
				...(waiting.has(path) && { waiting: true }),
			};
		}),
		generations: log.slice(0, configHttp.generations),
		watchers: allWatchers.map((w) => ({ id: w.id, thread: w.thread, title: threadTitle?.(w.thread), name: w.name, source: w.source, every: w.every, cap: w.cap, on: !w.paused, capped: w.paused === 2, last: w.last_run })),
		policies: buildPolicySummary({ home, watchers: allWatchers, threadTitle }),
		...(tree && { activity: buildActivitySnapshot({ home, tree: tree(), watchers: allWatchers, plugins: safely(plugins) }) }),
	};
};

const VISUAL_SUFFIXES = [
	"preset",
	"layout",
	"density",
	"radius",
	"hairline",
	"scale",
	"geometry.minLaneW",
	"geometry.laneGap",
	"geometry.maxBoardW",
	"geometry.maxChatW",
	"geometry.railW",
	"geometry.composerPad",
	"font.display",
	"font.body",
	"font.mono",
	"font.ai",
	"light.surface",
	"light.surface2",
	"light.fg",
	"light.muted",
	"light.border",
	"light.accent",
	"light.alert",
	"light.viz",
	"light.provider.gemini",
	"light.provider.anthropic",
	"light.provider.openai",
	"light.provider.local",
	"dark.surface",
	"dark.surface2",
	"dark.fg",
	"dark.muted",
	"dark.border",
	"dark.accent",
	"dark.alert",
	"dark.viz",
	"dark.provider.gemini",
	"dark.provider.anthropic",
	"dark.provider.openai",
	"dark.provider.local",
] as const;

const readVisualConfig = (home: string, defaultScheme?: string): Record<string, unknown> => {
	const raw: Record<string, unknown> = {};
	for (const k of VISUAL_SUFFIXES) raw[`visual.${k}`] = conf(`visual.${k}` as Path, home);
	// visual.preset left at its default (config keeps no override equal to the default): the private instance's
	// defaultPreset from schemes.json when it names one, else the schema default (editorial).
	if (defaultScheme) {
		const set = generations(home, 1)[0]?.set ?? exportConfig(home);
		if (!Object.hasOwn(set, "visual.preset")) raw["visual.preset"] = defaultScheme;
	}
	return raw;
};

// The ordered registry: instance schemes, then visual.schemes (same id overrides), then the generic built-ins.
const visualRegistry = (home: string, instance: readonly VisualScheme[]): VisualScheme[] =>
	mergeVisualSchemes(instance, parseVisualSchemes(conf("visual.schemes", home), "config"));

const visualState = (o: Options) => {
	const instance = resolveVisualSchemes(o.home); // held in memory: no disk read
	const schemes = visualRegistry(o.home, o.instanceSchemes ?? instance.schemes);
	const identity = resolveVisualIdentity(readVisualConfig(o.home, o.instanceDefaultScheme ?? instance.defaultPreset), schemes);
	return { schemes, identity };
};

export const configRoutes = (o: Options): ConfigHandler => {
	const bootValues = config(o.home);
	const initialGen = latestGeneration(o.home);
	const tracker: { appliedGeneration: number; appliedAt?: number; applyError?: string } = {
		appliedGeneration: initialGen,
		...(initialGen > 0 && { appliedAt: Date.now() }),
	};

	// Serialize configuration effects in this host (UI, native, MCP and file reconcile share this queue).
	// Do not hold SQLite locks across provider calls; an external CLI may still advance desired independently.
	let applying: Promise<unknown> = Promise.resolve();
	const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
		const next = applying.then(fn, fn);
		applying = next.then(() => undefined, () => undefined);
		return next;
	};
	const failedPaths = new Set<Path>();
	const syncStatus = (): SyncStatus => {
		const desired = latestGeneration(o.home);
		const values = config(o.home);
		const pendingRestart = settingPaths().filter((p) => {
			const f = settingDef(p);
			// A plugin setting registered after boot has no boot value to differ from.
			return "applies" in f && f.applies === "restart" && Object.hasOwn(bootValues, p) && !same(values[p], bootValues[p]);
		});
		const file = inspectFile(o.home, o.refuse);
		const applied = tracker.appliedGeneration;
		const inSync =
			applied === desired &&
			!tracker.applyError && failedPaths.size === 0 &&
			pendingRestart.length === 0 &&
			(file.status === "in-sync" || (desired === 0 && file.status === "missing"));
		return {
			desired,
			applied,
			inSync,
			...(tracker.appliedAt !== undefined && { appliedAt: tracker.appliedAt }),
			...(tracker.applyError && { error: tracker.applyError }),
			pendingRestart,
			file,
		};
	};

	const runEffects = async (paths: Path[], changes: Change[]): Promise<void> => {
		for (const c of changes) console.log(`log: config ${c.path}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`);
		for (const c of changes) {
			// The cost views tell whose plan paid by these two records of when it switched.
			if (c.path === "threads.account") setState("anthropic", `switch:${Date.now()}`, { at: Date.now(), from: c.from, to: c.to }, o.home);
			if (c.path === "threads.neonPlan") planChanged(o.home, String(c.from), String(c.to));
		}
		await o.effects(paths);
	};

	// A later successful edit is not evidence that a different earlier failed effect ran.
	const recordApplied = (result: Extract<ApplyOutcome, { ok: true }>, allowEmpty = false): void => {
		if (result.generation !== latestGeneration(o.home)) {
			for (const path of result.paths) failedPaths.add(path);
			return;
		}
		for (const path of result.paths) failedPaths.delete(path);
		const pending = changesBetween(o.home, tracker.appliedGeneration, result.generation);
		if ((!result.paths.length && !allowEmpty) || failedPaths.size || pending.some(c => !result.paths.includes(c.path))) return;
		tracker.appliedGeneration = result.generation;
		tracker.appliedAt = Date.now();
		tracker.applyError = undefined;
	};
	const recordFailed = (result: Extract<ApplyOutcome, { ok: false }>) => {
		if (result.stage !== "effects") return;
		tracker.applyError = result.error;
		for (const path of result.paths ?? result.changes.map(c => c.path)) failedPaths.add(path);
	};

	const apply: ConfigHandler["apply"] = (ask, meta) => serialized(async () => {
		const res = await applyConfig(ask, { ...meta, home: o.home, refuse: o.refuse, effects: runEffects });
		if (res.ok) recordApplied(res);
		else recordFailed(res);
		return res;
	});

	const catchUpApplied = async (desired: number, file: FileStatus): Promise<(ApplyOutcome & { file: FileStatus }) | undefined> => {
		if (tracker.appliedGeneration >= desired && !failedPaths.size) return undefined;
		const pending = changesBetween(o.home, tracker.appliedGeneration, desired);
		const paths = [...new Set([...pending.map(c => c.path), ...failedPaths])];
		const refused = paths.length ? o.refuse(Object.fromEntries(paths.map(path => [path, conf(path, o.home)]))) : undefined;
		if (refused) {
			tracker.applyError = refused;
			return { ok: false, stage: "refuse", error: refused, changes: pending, generation: desired, file };
		}
		try {
			await runEffects(paths, pending);
			const res = { ok: true as const, changes: pending, generation: desired, paths, file };
			recordApplied(res, true);
			return res;
		} catch (e) {
			const error = e instanceof Error ? e.message : String(e);
			const res = { ok: false as const, stage: "effects" as const, error, changes: pending, generation: desired, paths, file };
			recordFailed(res);
			return res;
		}
	};

	// "config.json" or "log.config.ts": who a file reconciliation is by, unless the request names a sender.
	const sourceName = () => basename(configFile(o.home));
	const reconcileFromFileNow = async ({
		by = sourceName(),
		why = `loaded from ${sourceName()}`,
		materializeIfMissing = false,
		reset = false,
		startup = false,
	}: { by?: string; why?: string; materializeIfMissing?: boolean; reset?: boolean; startup?: boolean } = {}): Promise<ApplyOutcome & { file: FileStatus }> => {
		const res = await reconcileFile({
			home: o.home,
			by,
			why,
			refuse: o.refuse,
			effects: runEffects,
			materializeIfMissing,
			reset,
			startup,
		});
		if (res.ok) {
			recordApplied(res, true);
			const caughtUp = await catchUpApplied(res.generation, res.file);
			if (caughtUp) return caughtUp;
		} else recordFailed(res);
		return res;
	};

	const reconcileFromFile: ConfigHandler["reconcileFile"] = (meta = {}) => serialized(() => reconcileFromFileNow(meta));
	const reconcileStartup = (): Promise<ApplyOutcome & { file: FileStatus }> => serialized(async () => {
		const fileRes = await reconcileFromFileNow({ by: sourceName(), why: `loaded from ${sourceName()}`, materializeIfMissing: true, startup: true });
		// Even if config.json had no changes (or was refused), ensure the running model aligns with the active generation.
		if (o.currentModel) {
			const live = o.currentModel();
			const desiredModel = conf("threads.model", o.home);
			if (live && live !== desiredModel) {
				const refused = o.refuse({ "threads.model": desiredModel });
				const generation = latestGeneration(o.home);
				if (refused) {
					tracker.appliedGeneration = 0;
					tracker.applyError = refused;
					if (fileRes.ok) {
						return {
							ok: false,
							stage: "refuse",
							error: refused,
							changes: [{ path: "threads.model", from: live, to: desiredModel }],
							generation,
							file: inspectFile(o.home, o.refuse),
						};
					}
				} else {
					try {
						await runEffects(["threads.model"], []);
						tracker.appliedGeneration = generation;
						tracker.appliedAt = Date.now();
						tracker.applyError = undefined;
					} catch (e) {
						const error = e instanceof Error ? e.message : String(e);
						tracker.appliedGeneration = 0;
						tracker.applyError = error;
						if (fileRes.ok) {
							return { ok: false, stage: "effects", error, changes: [], generation, file: inspectFile(o.home, o.refuse) };
						}
					}
				}
			}
		}
		return fileRes;
	});

	// Evaluates an authored source first (so the sync file status is current), then adds its IR metadata.
	const view = async () => {
		await inspectFileAsync(o.home, o.refuse);
		return { ...configView({ ...o, sync: syncStatus() }), ir: await configSourceMeta(o.home), ...pluginParts() };
	};
	// Never lets a plugin registry that is not ready (or throws) break the config read: each part is isolated, plain
	// JSON copies of what the registry hands out.
	const pluginParts = (): Pick<ConfigRead, "plugins" | "pluginSchemas" | "pluginStatuses"> => {
		const list = safely(o.plugins);
		const schemas = safely(o.pluginSchemas);
		const statuses = safely(o.pluginStatuses);
		const copy = <T>(v: T): T | undefined => safely(() => JSON.parse(JSON.stringify(v)) as T);
		return {
			...(list && { plugins: safely(() => list.map((m) => ({ ...m, settings: [...m.settings], ...(m.ui && { ui: { ...m.ui } }) }))) }),
			...(schemas && { pluginSchemas: copy(schemas) }),
			...(statuses && { pluginStatuses: copy([...statuses]) }),
		};
	};

	const handler = (async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
		const fail = (why: string, status = 400, extra?: Record<string, unknown>) => (
			res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: why, ...extra })),
			true
		);
		if (url.pathname === "/api/visual/tokens.css" && (req.method === "GET" || req.method === "HEAD")) {
			const { identity, schemes } = visualState(o);
			const css = renderVisualCss(identity, { scope: "root", schemes });
			res.writeHead(200, {
				"content-type": "text/css; charset=utf-8",
				"cache-control": "no-store",
				"access-control-allow-origin": "*",
			});
			res.end(req.method === "HEAD" ? undefined : css);
			return true;
		}
		if (url.pathname === "/api/visual/tokens.json" && req.method === "GET") {
			const { identity, schemes } = visualState(o);
			const payload = {
				generation: generations(o.home, 1)[0]?.n ?? 0,
				identity,
				activeSchemeId: identity.preset,
				schemes,
				organigram: conf("visual.organigram", o.home),
				css: renderVisualCss(identity, { scope: "root", schemes }),
				surfaceCss: renderVisualCss(identity, { scope: "surface" }),
				hostCss: renderVisualCss(identity, { scope: "host", schemes }),
			};
			res.setHeader("cache-control", "no-store");
			return o.json(req, res, payload), true;
		}
		if (url.pathname === "/api/sidebar" && req.method === "GET") {
			const raw = conf("visual.sidebar", o.home);
			const items = parseSidebarConfig(raw);
			res.setHeader("cache-control", "no-store");
			return o.json(req, res, {
				generation: generations(o.home, 1)[0]?.n ?? 0,
				items,
				isDefault: isDefaultSidebar(items),
				raw,
			}), true;
		}
		if (url.pathname === "/api/sidebar/ai" && req.method === "POST") {
			let payload: { prompt?: unknown; items?: unknown };
			try {
				payload = JSON.parse(await o.body(req)) as { prompt?: unknown; items?: unknown };
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e));
			}
			const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
			let current: SidebarItem[];
			if (payload.items !== undefined) {
				const norm = normalizeSidebarItems(payload.items);
				if (!norm.items) return fail(norm.error ?? "invalid sidebar items");
				current = norm.items;
			} else {
				current = parseSidebarConfig(conf("visual.sidebar", o.home));
			}
			const tree = o.tree?.();
			const workspace = tree
				? {
					rooms: tree.rooms.filter((r) => r.home != null).map((r) => ({ id: r.id, title: r.title, kind: "room" as const })),
					artifacts: tree.artifacts.map((a) => ({ id: a.id, title: a.title, kind: "artifact" as const })),
				}
				: undefined;
			const outcome = await runSidebarAi({ prompt, items: current, workspace, complete: o.sidebarAiComplete });
			if (!outcome.ok) return fail(outcome.error, 400);
			res.setHeader("cache-control", "no-store");
			return o.json(req, res, outcome), true;
		}
		if (url.pathname === configHttp.evidence && req.method === configHttp.method) {
			const window = configHttp.window;
			const rawDays = Number(url.searchParams.get(window.param) ?? window.default);
			const days = Number.isFinite(rawDays) && rawDays >= 1 ? Math.min(window.max, Math.round(rawDays)) : window.default;
			res.setHeader("cache-control", "no-store");
			return (
				o.json(
					req,
					res,
					buildConfigEvidence({
						home: o.home,
						days,
						usage: o.evidence?.usage?.(days),
						stalls: o.evidence?.stalls?.(),
					}),
				),
				true
			);
		}
		if ((url.pathname === "/api/config/evidence/viewport" || url.pathname === "/api/config/evidence") && req.method === "POST") {
			let payload: unknown;
			try {
				payload = JSON.parse(await o.body(req));
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e));
			}
			const recorded = recordViewportSample(o.home, payload);
			if (!recorded.ok) return fail(recorded.error, 400);
			res.setHeader("cache-control", "no-store");
			return o.json(req, res, recorded), true;
		}
		if (url.pathname === configHttp.file && req.method === configHttp.method) {
			const { full, omitSource } = configHttp;
			const declarative = exportConfig(o.home, { full: url.searchParams.get(full[0]) === full[1] });
			const data: ConfigFileRead = url.searchParams.get(omitSource[0]) === omitSource[1]
				? declarative
				: { ...declarative, $ir: await configSourceMeta(o.home) };
			return o.json(req, res, data), true;
		}
		if (url.pathname === "/api/config/bake" && req.method === "POST") {
			let dryRun = false;
			try {
				const rawBody = (await o.body?.(req))?.trim();
				if (rawBody) dryRun = JSON.parse(rawBody)?.dryRun === true;
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e));
			}
			let bake: Awaited<ReturnType<typeof bakeLogConfig>>;
			try {
				bake = await bakeLogConfig(o.home, { dryRun });
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e), 500);
			}
			if (!bake.ok && !dryRun) return fail(`can't bake: ${bake.errors.join("; ")}`, 409, { bake });
			if (bake.written) console.log(`log: config baked into ${bake.path} (${bake.changes.length} change(s) folded in)`);
			return o.json(req, res, { bake, ...(await view()), picks: await o.picks?.() }), true;
		}
		if ((url.pathname === "/api/config/file" || url.pathname === "/api/config/reconcile") && req.method === "POST") {
			let why: string | undefined, reset = false;
			try {
				const rawBody = (await o.body?.(req))?.trim();
				if (rawBody) {
					const parsed = JSON.parse(rawBody);
					if (typeof parsed?.why === "string") why = parsed.why.slice(0, 200);
					reset = parsed?.reset === true;
				}
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e));
			}
			const by = (await o.sender?.(req)) ?? sourceName();
			const outcome = await reconcileFromFile({ by, why: why ?? `reconciled from ${sourceName()}`, reset });
			if (!outcome.ok) return fail(outcome.error, outcome.stage === "effects" ? 500 : outcome.stage === "conflict" ? 409 : 400, { stage: outcome.stage, sync: syncStatus() });
			return o.json(req, res, { ...(await view()), picks: await o.picks?.() }), true;
		}
		if (url.pathname === "/api/activity" && req.method === "GET") {
			const tree = o.tree?.() ?? { root: 1, rooms: [], artifacts: [] };
			return o.json(req, res, buildActivitySnapshot({ home: o.home, tree, watchers: o.watchers?.all() ?? [], plugins: safely(o.plugins) })), true;
		}
		if (url.pathname === configHttp.view && req.method === configHttp.method) {
			const data: ConfigRead = { ...(await view()), picks: await o.picks?.() };
			return o.json(req, res, data), true;
		}
		if (url.pathname === "/api/config" && req.method === "POST") {
			let payload: Record<string, unknown>;
			try {
				payload = JSON.parse(await o.body(req)) as Record<string, unknown>;
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e));
			}
			if (!payload || typeof payload !== "object" || Array.isArray(payload)) return fail("expected config command");
			if (payload.reconcile === true && [payload.set, payload.replace, payload.to].some(v => v !== undefined))
				return fail("choose exactly one config command");
			const expectedGeneration = payload.expectedGeneration;
			if (expectedGeneration !== undefined && (typeof expectedGeneration !== "number" || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 || payload.reconcile === true))
				return fail("expectedGeneration requires a nonnegative generation and a set, replace or to command");
			const by = (await o.sender?.(req)) ?? "a script";
			const why = typeof payload.why === "string" ? payload.why.slice(0, 200) : undefined;
			const outcome = payload.reconcile === true
				? await reconcileFromFile({ by, why: why ?? `reconciled from ${sourceName()}`, reset: payload.reset === true })
				: await apply({
					set: payload.set as Ask["set"],
					replace: payload.replace as Ask["replace"],
					to: payload.to as Ask["to"],
				}, { by, why, expectedGeneration });
			if (!outcome.ok) return fail(outcome.error, outcome.stage === "effects" ? 500 : outcome.stage === "conflict" ? 409 : 400, { stage: outcome.stage, sync: syncStatus() });
			return o.json(req, res, { ...(await view()), picks: await o.picks?.() }), true;
		}
		if (url.pathname === "/api/watchers" && req.method === "POST") {
			const { id, on } = JSON.parse(await o.body(req));
			if (!(o.watchers?.all() ?? []).some((w) => w.id === id) || typeof on !== "boolean") return fail("no such watcher");
			o.watchers.setPaused(id, on ? 0 : 1);
			console.log(`log: watcher ${id} ${on ? "resumed" : "paused"} from the contact card`);
			return o.json(req, res, { ...(await view()), picks: await o.picks?.() }), true;
		}
		return false;
	}) as ConfigHandler;

	handler.apply = apply;
	handler.reconcileFile = reconcileFromFile;
	handler.reconcileStartup = reconcileStartup;
	handler.syncStatus = syncStatus;
	return handler;
};
