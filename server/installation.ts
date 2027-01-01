// Installation-specific names, never credentials. Resolved from:
//   1. <release>/instance when running from an immutable release snapshot (so rollback restores it atomically),
//   2. LOG_INSTANCE (explicit private instance dir),
//   3. <LOG_HOME>/instance (default: ~/.log-server/instance),
//   4. legacy <repo>/installation/ if present.
// Each side-file (profile.json, ui.json, schemes.json) can instead be declared in log.config.ts under `instance`. Once a
// reconcile adopts it, that snapshot (its `active` half is persisted in log.sqlite, so any fresh process boots on it) wins
// field by field (instance-config.ts); the side-file and then the built-in default fill the rest. The profile is
// restart-required: a live adoption keeps the active profile here and in every fresh process until a startup reconcile.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { logHome, logInstance } from "./home.ts";
import type { VisualScheme } from "../web/src/lib/visual-tokens.ts";
import { getConfigInstance, PROFILE_DEFAULTS, PROFILE_FIELDS, sanitizeProfile, sanitizeSchemes, sanitizeUi, type InstallationProfile } from "./instance-config.ts";

const ROOT = resolve(import.meta.dirname, "..");

const defaults: InstallationProfile = { ...PROFILE_DEFAULTS };
type Profile = InstallationProfile;

export type UiPrefs = {
	readonly focusRooms: readonly string[];
};

export function resolveInstanceDir(dir = ROOT, env: NodeJS.ProcessEnv = process.env): string {
	// Immutable release snapshot wins when running a staged release with a bundled instance snapshot.
	if (existsSync(join(dir, "release.json")) && existsSync(join(dir, "instance"))) {
		return join(dir, "instance");
	}
	if (env.LOG_INSTANCE) return resolve(env.LOG_INSTANCE);
	const inHome = join(logHome(env), "instance");
	if (existsSync(inHome)) return inHome;
	const legacy = join(dir, "installation");
	if (existsSync(legacy)) return legacy;
	return logInstance(env);
}

export function readInstallation(path: string): Readonly<Profile> {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze({...defaults});
		throw error;
	}
	return Object.freeze({ ...defaults, ...sanitizeProfile(raw) });
}

export function readUiPrefs(path: string): UiPrefs {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze({ focusRooms: Object.freeze([]) });
		throw error;
	}
	return Object.freeze({ focusRooms: Object.freeze(sanitizeUi(raw).focusRooms ?? []) });
}

export type VisualSchemesFile = {
	readonly schemes: readonly VisualScheme[];
	readonly defaultPreset?: string;
};

// Optional private color schemes (<instanceDir>/schemes.json), kept out of the public repo: either a JSON array of
// schemes or { schemes: [...], defaultPreset?: "<id>" }. Missing file is none; malformed JSON or a wrong shape
// throws; individual invalid entries and fields are sanitized or skipped (visual-tokens.ts parseVisualSchemes).
export function readVisualSchemesFile(path: string): VisualSchemesFile {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze({ schemes: Object.freeze([]) });
		throw error;
	}
	const { schemes = [], defaultPreset } = sanitizeSchemes(raw, { requireList: true });
	return Object.freeze({ schemes: Object.freeze(schemes.map((s) => Object.freeze(s))), ...(defaultPreset !== undefined && { defaultPreset }) });
}

export function readVisualSchemes(path: string): readonly VisualScheme[] {
	return readVisualSchemesFile(path).schemes;
}

// A broken cosmetic file must never stop the server: report it and run on the built-ins.
const loadInstanceSchemes = (path: string): VisualSchemesFile => {
	try {
		return readVisualSchemesFile(path);
	} catch (error) {
		console.error(`[installation] ignoring ${path}: ${(error as Error).message}`);
		return Object.freeze({ schemes: Object.freeze([]) });
	}
};

export const instanceDir = resolveInstanceDir(ROOT);
// The side-files as they were at startup (read once, as before). log.config.ts's `instance` section is layered over
// them at read time, field by field, so the live views below follow the config source without re-reading disk.
const fileProfile = readInstallation(join(instanceDir, "profile.json"));
const fileUiPrefs = readUiPrefs(join(instanceDir, "ui.json"));
const schemesFile = loadInstanceSchemes(join(instanceDir, "schemes.json"));
// Side-file values only (kept for callers that want them); runtime readers use the resolve* helpers or live views.
export const instanceSchemes: readonly VisualScheme[] = schemesFile.schemes;
export const instanceDefaultScheme: string | undefined = schemesFile.defaultPreset;

// Precedence for each field: adopted log.config.ts `instance` (for this home) > side-file > built-in default.
export function resolveInstallation(home = logHome(), file: Readonly<Profile> = fileProfile): Readonly<Profile> {
	const declared = getConfigInstance(home)?.profile;
	return declared ? Object.freeze({ ...file, ...declared }) : file;
}
// The profile a home runs on right now, as one immutable snapshot: the adopted `instance.profile`, else that home's
// profile.json, else the defaults. Payer and credential names (Keychain items, work domain) read it at use time.
export function currentInstallation(home = logHome()): Readonly<Profile> {
	if (resolve(home) === resolve(logHome())) return resolveInstallation(home);
	let file: Readonly<Profile>;
	try {
		file = readInstallation(join(home, "instance", "profile.json"));
	} catch {
		file = Object.freeze({ ...defaults });
	}
	return resolveInstallation(home, file);
}
export function resolveUiPrefs(home = logHome(), file: UiPrefs = fileUiPrefs): UiPrefs {
	const focus = getConfigInstance(home)?.ui?.focusRooms;
	return focus ? Object.freeze({ focusRooms: Object.freeze([...focus]) }) : file;
}
export function resolveVisualSchemes(home = logHome(), file: VisualSchemesFile = schemesFile): VisualSchemesFile {
	const declared = getConfigInstance(home)?.schemes;
	if (!declared) return file;
	const schemes = declared.schemes ? Object.freeze(declared.schemes.map((s) => Object.freeze({ ...s }))) : file.schemes;
	const defaultPreset = declared.defaultPreset ?? file.defaultPreset;
	return Object.freeze({ schemes, ...(defaultPreset !== undefined && { defaultPreset }) });
}

// Live views for the running home: every read resolves against the adopted snapshot. A field copied at import time (a
// module-level const) sees the snapshot adopted before this process started (the profile doesn't change live anyway);
// prefer reading at use time, e.g. currentInstallation().claudeWork.
export const installation: Readonly<Profile> = Object.freeze(
	Object.defineProperties({} as Profile, Object.fromEntries(PROFILE_FIELDS.map((k) => [k, { enumerable: true, get: () => currentInstallation()[k] }]))),
);
export const uiPrefs: UiPrefs = Object.freeze(Object.defineProperty({} as UiPrefs, "focusRooms", { enumerable: true, get: () => resolveUiPrefs().focusRooms }));
export const isRelay = (text: string) => {
	const intro = text.slice(0, 300);
	return /^\[(From |Handoff)/.test(text.trimStart()) || intro.includes("Not the user speaking") ||
		!!installation.legacyName && intro.includes(`Not ${installation.legacyName} speaking`);
};
