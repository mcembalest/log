import { existsSync } from "node:fs";
import { join } from "node:path";

const load = async <T = Record<string, any>>(dir: string, rel: string): Promise<T | null> => {
	const full = join(dir, rel);
	return existsSync(full) ? ((await import(full)) as T) : null;
};

// Loads optional private/personal modules when present (omitted in the public log-server export).
export const loadOptionalModules = async (dir: string) => {
	const [backup, personal, sharing, migrate] = await Promise.all([
		load(dir, "./server/backup.ts"),
		load(dir, "./plugins/personal.ts"),
		load(dir, "./server/sharing.ts"),
		load(dir, "./scripts/one-record.ts"),
	]);
	return {
		alertNote: (backup?.alertNote ?? (() => null)) as (e: unknown, err: string) => string | null,
		personalPlugins: (personal?.personalPlugins ?? []) as any[],
		shareLine: (sharing?.shareLine ?? (() => "")) as (id: number, home: string) => string,
		migrateSideFiles: (migrate?.migrate ?? (() => {})) as (home: string) => void,
	};
};
