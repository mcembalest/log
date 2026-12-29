import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveInstanceDir } from "./installation.ts";
import { logHome } from "./places.ts";

const rootDir = resolve(import.meta.dirname, "..");
const load = async <T = Record<string, any>>(full: string): Promise<T | null> =>
	existsSync(full) ? ((await import(pathToFileURL(full).href)) as T) : null;

export type InstanceCore = {
	dir: string;
	instanceDir: string;
	home: () => string;
	places: typeof import("./places.ts");
	integrations: typeof import("./integrations.ts");
	state: typeof import("./state.ts");
	secrets: typeof import("./secrets.ts");
	safegit: typeof import("../workers/safegit.ts");
	night: typeof import("./night.ts");
	reading: typeof import("../library/reading.ts");
	feedback: typeof import("../usage/feedback.ts");
};

export type InstanceBundle = {
	alertNote?: (e: unknown, err: string) => string | null;
	BACKUP_DIR?: string;
	backupScript?: string | null;
	personalPlugins?: readonly any[];
	shareLine?: (id: number, home: string) => string;
	migrateSideFiles?: (home: string) => void;
	MAX_LOGINS?: Iterable<string>;
};

let shareLineImpl: (id: number, home: string) => string = () => "";
const maxLoginsLive = new Set<string>();

const buildCore = async (dir: string, instanceDir: string): Promise<InstanceCore> => {
	const [places, integrations, state, secrets, safegit, night, reading, feedback] = await Promise.all([
		import(pathToFileURL(join(dir, "server/places.ts")).href),
		import(pathToFileURL(join(dir, "server/integrations.ts")).href),
		import(pathToFileURL(join(dir, "server/state.ts")).href),
		import(pathToFileURL(join(dir, "server/secrets.ts")).href),
		import(pathToFileURL(join(dir, "workers/safegit.ts")).href),
		import(pathToFileURL(join(dir, "server/night.ts")).href),
		import(pathToFileURL(join(dir, "library/reading.ts")).href),
		import(pathToFileURL(join(dir, "usage/feedback.ts")).href),
	]);
	return { dir, instanceDir, home: logHome, places, integrations, state, secrets, safegit, night, reading, feedback };
};

// Loads optional private/personal modules from an external instance dir ($LOG_INSTANCE / <release>/instance) via
// createInstance(core), falling back to legacy in-tree modules when present. Public log-server runs cleanly with none.
export const loadOptionalModules = async (dir = rootDir, env: NodeJS.ProcessEnv = process.env) => {
	const inst = resolveInstanceDir(dir, env);
	const externalEntry = [join(inst, "plugins/personal.ts"), join(inst, "index.ts")].find((p) => existsSync(p));
	if (externalEntry) {
		const mod = await load<{ createInstance?: (core: InstanceCore) => InstanceBundle | Promise<InstanceBundle> }>(externalEntry);
		if (typeof mod?.createInstance === "function") {
			const core = await buildCore(dir, inst);
			const bundle = (await mod.createInstance(core)) ?? {};
			if (bundle.shareLine) shareLineImpl = bundle.shareLine;
			if (bundle.MAX_LOGINS) {
				maxLoginsLive.clear();
				for (const login of bundle.MAX_LOGINS) maxLoginsLive.add(String(login).toLowerCase());
			}
			const backupScript =
				bundle.backupScript !== undefined
					? bundle.backupScript
					: existsSync(join(inst, "plugins/backup.ts"))
						? join(inst, "plugins/backup.ts")
						: null;
			return {
				alertNote: (bundle.alertNote ?? (() => null)) as (e: unknown, err: string) => string | null,
				BACKUP_DIR: (bundle.BACKUP_DIR ?? join(logHome(env), "backups")) as string,
				backupScript,
				instanceDir: inst,
				personalPlugins: [...(bundle.personalPlugins ?? [])] as any[],
				shareLine: (bundle.shareLine ?? (() => "")) as (id: number, home: string) => string,
				migrateSideFiles: (bundle.migrateSideFiles ?? (() => {})) as (home: string) => void,
				MAX_LOGINS: maxLoginsLive as ReadonlySet<string>,
			};
		}
	}

	const [backup, personal, sharing, migrate, voice] = await Promise.all([
		load(join(dir, "server/backup.ts")),
		load(join(dir, "plugins/personal.ts")),
		load(join(dir, "server/sharing.ts")),
		load(join(dir, "scripts/one-record.ts")),
		load(join(dir, "server/voice.ts")),
	]);
	if (sharing?.shareLine) shareLineImpl = sharing.shareLine as (id: number, home: string) => string;
	if (voice?.MAX_LOGINS) {
		maxLoginsLive.clear();
		for (const login of voice.MAX_LOGINS as Iterable<string>) maxLoginsLive.add(String(login).toLowerCase());
	}
	const backupScript = existsSync(join(dir, "server/backup.ts")) ? join(dir, "server/backup.ts") : null;
	return {
		alertNote: (backup?.alertNote ?? (() => null)) as (e: unknown, err: string) => string | null,
		BACKUP_DIR: (backup?.BACKUP_DIR ?? join(logHome(env), "backups")) as string,
		backupScript,
		instanceDir: inst,
		personalPlugins: (personal?.personalPlugins ?? []) as any[],
		shareLine: (sharing?.shareLine ?? (() => "")) as (id: number, home: string) => string,
		migrateSideFiles: (migrate?.migrate ?? (() => {})) as (home: string) => void,
		MAX_LOGINS: maxLoginsLive as ReadonlySet<string>,
	};
};

// Static defaults only await leaf in-tree modules (backup, voice); loading sharing/personal here deadlocks any caller of
// server/sharing.ts (sharing -> secrets -> origin -> optional -> sharing). External instances populate maxLoginsLive on loadOptionalModules().
const [backupMod, voiceMod] = await Promise.all([load(join(rootDir, "server/backup.ts")), load(join(rootDir, "server/voice.ts"))]);
if (voiceMod?.MAX_LOGINS) {
	for (const login of voiceMod.MAX_LOGINS as Iterable<string>) maxLoginsLive.add(String(login).toLowerCase());
}
export const BACKUP_DIR = (backupMod?.BACKUP_DIR ?? join(logHome(), "backups")) as string;
export const MAX_LOGINS: ReadonlySet<string> = maxLoginsLive;
export const shareLine = (id: number, home: string): string => shareLineImpl(id, home);
