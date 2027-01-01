// The non-secret instance side-files (profile.json, ui.json, schemes.json, mesh.json) as one declarative section.
//
//   export default defineLog({ …, instance: { profile: { legacyName: "…" }, ui: { focusRooms: ["12"] }, schemes: […], mesh: { accounts: […] } } });
//
// One set of sanitizers serves both homes of this data: the legacy <instanceDir>/*.json side-files (installation.ts,
// mesh-stream.ts) and the `instance` section of a Config IR (config-ir.ts). Precedence, field by field:
//   log.config.ts `instance` > <instanceDir>/{profile,ui,schemes,mesh}.json > built-in defaults.
// The per-home registry holds the section of the last config source that compiled cleanly (define-log.ts
// loadConfigSource sets and clears it); runtime readers consult it first. mcp-grants.json (token hashes) is never here.
import { resolve } from "node:path";
import { parseVisualSchemes, SAFE_SCHEME_ID_RE, type VisualScheme } from "../web/src/lib/visual-tokens.ts";
import type { MeshAccountSpec, MeshDeviceLink, MeshDeviceSpec } from "./mesh-stream.ts";

// ── profile ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// Installation-specific names (service prefix, Keychain item names, prompt text), never credentials.
export const PROFILE_DEFAULTS = Object.freeze({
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
});
export type InstallationProfile = { -readonly [K in keyof typeof PROFILE_DEFAULTS]: string };
export type ProfileField = keyof InstallationProfile;
export const PROFILE_FIELDS = Object.keys(PROFILE_DEFAULTS) as ProfileField[];
const LAUNCH_PREFIX_RE = /^[a-zA-Z0-9.-]+\.$/;

// A partial profile: only allowlisted string fields; a field with a non-empty default can't be blank. Throws on anything else.
export const sanitizeProfile = (raw: unknown): Partial<InstallationProfile> => {
	if (!isObject(raw)) throw Error("Expected an installation object");
	const out: Partial<InstallationProfile> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (!Object.hasOwn(PROFILE_DEFAULTS, key) || typeof value !== "string" || value.includes("\0")) throw Error("Invalid installation field: " + key);
		if (PROFILE_DEFAULTS[key as ProfileField] && !value.trim()) throw Error("Empty installation field: " + key);
		out[key as ProfileField] = value;
	}
	if (out.launchPrefix !== undefined && !LAUNCH_PREFIX_RE.test(out.launchPrefix)) throw Error("Invalid service prefix");
	// Allowlist order, so the same fields always compare and render the same.
	return Object.fromEntries(PROFILE_FIELDS.filter((k) => Object.hasOwn(out, k)).map((k) => [k, out[k]])) as Partial<InstallationProfile>;
};

// ── ui ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type InstanceUi = { focusRooms?: string[] };
export const sanitizeUi = (raw: unknown, { strict = false } = {}): InstanceUi => {
	if (!isObject(raw)) throw Error("Expected a UI preferences object");
	if (strict) for (const k of Object.keys(raw)) if (k !== "focusRooms") throw Error("Invalid UI preferences field: " + k);
	const focus = raw.focusRooms;
	if (focus === undefined || focus === null) return {};
	if (!Array.isArray(focus) || focus.some((v) => typeof v !== "string")) throw Error("Invalid focusRooms");
	return { focusRooms: [...(focus as string[])] };
};

// ── schemes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type InstanceSchemes = { schemes?: VisualScheme[]; defaultPreset?: string };
// A schemes array, or { schemes?: [...], defaultPreset?: "<id>" }. Wrong shapes throw; individual entries and fields are
// sanitized or skipped by parseVisualSchemes. `requireList` keeps the side-file rule that the list itself must be there.
export const sanitizeSchemes = (raw: unknown, { requireList = false, strict = false } = {}): InstanceSchemes => {
	const obj = isObject(raw) ? raw : undefined;
	if (obj && strict) for (const k of Object.keys(obj)) if (k !== "schemes" && k !== "defaultPreset") throw Error("Invalid schemes field: " + k);
	const list = Array.isArray(raw) ? raw : obj?.schemes;
	if (list === undefined ? requireList || !obj : !Array.isArray(list)) throw Error("Expected a schemes array or { schemes: [...] }");
	const def = obj?.defaultPreset;
	if (def !== undefined && (typeof def !== "string" || !SAFE_SCHEME_ID_RE.test(def))) throw Error("Invalid defaultPreset");
	return {
		...(list !== undefined && { schemes: parseVisualSchemes(list, "instance") }),
		...(def !== undefined && { defaultPreset: def as string }),
	};
};

// ── mesh ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Public display metadata only (accounts & devices): every string clipped, unknown fields dropped, entries without an
// id and label skipped. A side-file that isn't an object reads as none; the IR (strict) reports wrong shapes instead.
export type InstanceMesh = { accounts?: MeshAccountSpec[]; devices?: MeshDeviceSpec[] };
const optText = (v: unknown, max = 120): string | undefined => {
	if (typeof v !== "string") return undefined;
	const s = v.replace(/\s+/g, " ").trim();
	return s ? (s.length > max ? s.slice(0, max) : s) : undefined;
};
const meshAccount = (item: unknown): MeshAccountSpec | undefined => {
	if (!isObject(item)) return undefined;
	const id = optText(item.id, 64), label = optText(item.label, 80);
	if (!id || !label) return undefined;
	const sub = optText(item.sub, 120), clientId = optText(item.clientId, 64), target = optText(item.target, 64), role = optText(item.role, 64);
	const kind = item.kind === "mcp" || item.kind === "host" || item.kind === "unconnected" ? item.kind : undefined;
	return { id, label, ...(sub ? { sub } : {}), ...(clientId ? { clientId } : {}), ...(target ? { target } : {}), ...(kind ? { kind } : {}), ...(role ? { role } : {}) };
};
const meshDevice = (item: unknown): MeshDeviceSpec | undefined => {
	if (!isObject(item)) return undefined;
	const id = optText(item.id, 64), label = optText(item.label, 80);
	if (!id || !label) return undefined;
	const sub = optText(item.sub, 120), role = optText(item.role, 64);
	const links: MeshDeviceLink[] = [];
	for (const l of Array.isArray(item.links) ? item.links : []) {
		if (!isObject(l)) continue;
		const to = optText(l.to, 64);
		const kind = l.kind === "device" || l.kind === "pwa" || l.kind === "direct" ? l.kind : undefined;
		if (to && kind) links.push({ to, kind });
	}
	return { id, label, ...(sub ? { sub } : {}), ...(role ? { role } : {}), links };
};
export const sanitizeMesh = (raw: unknown, { strict = false } = {}): InstanceMesh => {
	if (!isObject(raw)) {
		if (strict) throw Error("Expected a mesh object");
		return {};
	}
	const out: InstanceMesh = {};
	for (const [k, v] of Object.entries(raw)) {
		if (k !== "accounts" && k !== "devices") {
			if (strict) throw Error("Invalid mesh field: " + k);
			continue;
		}
		if (v === undefined) continue;
		if (!Array.isArray(v)) {
			if (strict) throw Error(`Invalid mesh ${k}: must be a list`);
			continue;
		}
		const mapped: (MeshAccountSpec | MeshDeviceSpec | undefined)[] = k === "accounts" ? v.map(meshAccount) : v.map(meshDevice);
		const keep = mapped.filter((x) => x !== undefined);
		// A side-file's empty list is the same as none; a declared empty list deliberately shows none.
		if (strict || keep.length) (out as Record<string, unknown>)[k] = keep;
	}
	return { ...(out.accounts && { accounts: out.accounts }), ...(out.devices && { devices: out.devices }) };
};

// ── the section ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type ConfigInstance = {
	profile?: Partial<InstallationProfile>;
	ui?: InstanceUi;
	schemes?: InstanceSchemes;
	mesh?: InstanceMesh;
};
export type InstanceSection = keyof ConfigInstance;
export const INSTANCE_SECTIONS: readonly InstanceSection[] = ["profile", "ui", "schemes", "mesh"];
// What an author may write: schemes also as a bare list.
export type ConfigInstanceInput = {
	profile?: Partial<InstallationProfile>;
	ui?: InstanceUi;
	schemes?: InstanceSchemes | VisualScheme[] | Record<string, unknown>[] | { schemes?: Record<string, unknown>[]; defaultPreset?: string };
	mesh?: { accounts?: Partial<MeshAccountSpec>[]; devices?: Partial<MeshDeviceSpec>[] };
};

// The validated section: sections in fixed order, empty ones dropped; undefined when nothing is declared.
// Problems land in `errors` (prefixed instance.<section>) and that section is dropped.
export const normalizeInstance = (raw: unknown, errors: string[]): ConfigInstance | undefined => {
	if (raw === undefined || raw === null) return undefined;
	if (!isObject(raw)) {
		errors.push("instance: must be an object");
		return undefined;
	}
	for (const k of Object.keys(raw)) if (!(INSTANCE_SECTIONS as string[]).includes(k) && !k.startsWith("$")) errors.push(`instance.${k}: no such section (expected ${INSTANCE_SECTIONS.join(", ")})`);
	const out: ConfigInstance = {};
	const run = <S extends InstanceSection>(section: S, fn: (v: unknown) => ConfigInstance[S]) => {
		const v = raw[section];
		if (v === undefined || v === null) return;
		try {
			const s = fn(v);
			if (s && Object.keys(s).length) out[section] = s;
		} catch (e) {
			errors.push(`instance.${section}: ${e instanceof Error ? e.message : String(e)}`);
		}
	};
	run("profile", sanitizeProfile);
	run("ui", (v) => sanitizeUi(v, { strict: true }));
	run("schemes", (v) => sanitizeSchemes(v, { strict: true }));
	run("mesh", (v) => sanitizeMesh(v, { strict: true }));
	return Object.keys(out).length ? out : undefined;
};

// Later layers win field by field within a section; null clears a field (or a whole section) back to the fallback.
// Schemes given as a bare list become { schemes }. Pure; the result is validated when compiled.
export const mergeInstances = (...layers: unknown[]): Record<string, unknown> | undefined => {
	const out: Record<string, Record<string, unknown>> = {};
	let any = false;
	for (const layer of layers) {
		if (layer === undefined) continue;
		if (!isObject(layer)) throw new Error("instance: must be an object");
		any = true;
		for (const [section, v] of Object.entries(layer)) {
			if (v === undefined) continue;
			if (v === null) {
				delete out[section];
				continue;
			}
			const fields = section === "schemes" && Array.isArray(v) ? { schemes: v } : v;
			if (!isObject(fields)) throw new Error(`instance.${section}: must be an object`);
			const next = { ...out[section] };
			for (const [f, x] of Object.entries(fields)) {
				if (x === undefined) continue;
				delete next[f]; // keep a later layer's key order
				if (x !== null) next[f] = x;
			}
			out[section] = next;
		}
	}
	return any ? out : undefined;
};

// ── registry ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const registry = new Map<string, ConfigInstance>();
const keyOf = (home: string): string => resolve(home);
export const setConfigInstance = (home: string, instance: ConfigInstance | undefined): void => {
	if (instance && Object.keys(instance).length) registry.set(keyOf(home), instance);
	else registry.delete(keyOf(home));
};
export const getConfigInstance = (home: string): ConfigInstance | undefined => registry.get(keyOf(home));
export const clearConfigInstance = (home: string): void => void registry.delete(keyOf(home));

// Where each section comes from, with the names of the declared fields only (never their values).
export type InstanceSourceSummary = Record<InstanceSection, { source: "log.config" | "log.config+side-file" | "side-file" | "default"; declared: string[] }>;
export const summarizeInstance = (instance: ConfigInstance | undefined, sideFiles: Partial<Record<InstanceSection, boolean>>): InstanceSourceSummary => {
	const out = {} as InstanceSourceSummary;
	for (const s of INSTANCE_SECTIONS) {
		const declared = Object.keys(instance?.[s] ?? {});
		const file = !!sideFiles[s];
		out[s] = { source: declared.length ? (file ? "log.config+side-file" : "log.config") : file ? "side-file" : "default", declared };
	}
	return out;
};

function isObject(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}
