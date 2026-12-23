import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { logHome } from "./places.ts";

const rootDir = resolve(import.meta.dirname, "..");
const load = async <T = Record<string, any>>(dir: string, rel: string): Promise<T | null> => {
	const full = join(dir, rel);
	return existsSync(full) ? ((await import(full)) as T) : null;
};

// Loads optional private/personal modules when present (omitted in the public log-server export).
export const loadOptionalModules = async (dir = rootDir) => {
	const [backup, personal, sharing, migrate, voice] = await Promise.all([
		load(dir, "./server/backup.ts"),
		load(dir, "./plugins/personal.ts"),
		load(dir, "./server/sharing.ts"),
		load(dir, "./scripts/one-record.ts"),
		load(dir, "./server/voice.ts"),
	]);
	return {
		alertNote: (backup?.alertNote ?? (() => null)) as (e: unknown, err: string) => string | null,
		BACKUP_DIR: (backup?.BACKUP_DIR ?? join(logHome(), "backups")) as string,
		personalPlugins: (personal?.personalPlugins ?? []) as any[],
		shareLine: (sharing?.shareLine ?? (() => "")) as (id: number, home: string) => string,
		migrateSideFiles: (migrate?.migrate ?? (() => {})) as (home: string) => void,
		MAX_LOGINS: (voice?.MAX_LOGINS ?? new Set<string>()) as ReadonlySet<string>,
	};
};

const defaults = await loadOptionalModules(rootDir);
export const BACKUP_DIR = defaults.BACKUP_DIR;
export const MAX_LOGINS = defaults.MAX_LOGINS;
export const shareLine = defaults.shareLine;
