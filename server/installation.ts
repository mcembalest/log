// Installation-specific names, never credentials. Resolved from:
//   1. <release>/instance when running from an immutable release snapshot (so rollback restores it atomically),
//   2. LOG_INSTANCE (explicit private instance dir),
//   3. <LOG_HOME>/instance (default: ~/.log-server/instance),
//   4. legacy <repo>/installation/ if present.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { logHome, logInstance } from "./home.ts";
import { parseVisualSchemes, SAFE_SCHEME_ID_RE, type VisualScheme } from "../web/src/lib/visual-tokens.ts";

const ROOT = resolve(import.meta.dirname, "..");

const defaults = {
	launchPrefix: "local.log.",
	workDomain: "example.com",
	claudeWork: "log-claude-token",
	claudePersonal: "log-claude-token-personal",
	geminiWork: "log-gemini-token-work",
	geminiPersonal: "log-gemini-token",
	cloudflareItem: "log-cloudflare-token",
	cloudflareAccount: "",
	googleItem: "rexcel-google-login",
	googleAccount: "",
	legacyName: "",
	preamble: "",
	development: "",
};
type Profile = typeof defaults;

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
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Expected an installation object");
	const result = {...defaults};
	for (const [key, value] of Object.entries(raw)) {
		if (!Object.hasOwn(defaults, key) || typeof value !== "string" || value.includes("\0"))
			throw Error("Invalid installation field: " + key);
		if (defaults[key as keyof Profile] && !value.trim()) throw Error("Empty installation field: " + key);
		result[key as keyof Profile] = value;
	}
	if (!/^[a-zA-Z0-9.-]+\.$/.test(result.launchPrefix)) throw Error("Invalid service prefix");
	return Object.freeze(result);
}

export function readUiPrefs(path: string): UiPrefs {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze({ focusRooms: Object.freeze([]) });
		throw error;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Expected a UI preferences object");
	const focus = (raw as { focusRooms?: unknown }).focusRooms ?? [];
	if (!Array.isArray(focus) || focus.some((v) => typeof v !== "string")) throw Error("Invalid focusRooms");
	return Object.freeze({ focusRooms: Object.freeze([...focus]) });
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
	const obj = !!raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { schemes?: unknown; defaultPreset?: unknown }) : undefined;
	const list = Array.isArray(raw) ? raw : obj?.schemes;
	if (!Array.isArray(list)) throw Error("Expected a schemes array or { schemes: [...] }");
	const def = obj?.defaultPreset;
	if (def !== undefined && (typeof def !== "string" || !SAFE_SCHEME_ID_RE.test(def))) throw Error("Invalid defaultPreset");
	const schemes = Object.freeze(parseVisualSchemes(list, "instance").map((s) => Object.freeze(s)));
	return Object.freeze({ schemes, ...(def !== undefined && { defaultPreset: def }) });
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
export const installation = readInstallation(join(instanceDir, "profile.json"));
export const uiPrefs = readUiPrefs(join(instanceDir, "ui.json"));
const schemesFile = loadInstanceSchemes(join(instanceDir, "schemes.json"));
export const instanceSchemes: readonly VisualScheme[] = schemesFile.schemes;
export const instanceDefaultScheme: string | undefined = schemesFile.defaultPreset;
export const isRelay = (text: string) => {
	const intro = text.slice(0, 300);
	return /^\[(From |Handoff)/.test(text.trimStart()) || intro.includes("Not the user speaking") ||
		!!installation.legacyName && intro.includes(`Not ${installation.legacyName} speaking`);
};
