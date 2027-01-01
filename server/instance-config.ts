// The non-secret instance side-files (profile.json, ui.json, schemes.json, mesh.json) as one declarative section.
//
//   export default defineLog({ …, instance: { profile: { legacyName: "…" }, ui: { focusRooms: ["12"] }, schemes: […], mesh: { accounts: […] } } });
//
// One set of sanitizers serves both homes of this data: the legacy <instanceDir>/*.json side-files (installation.ts,
// mesh-stream.ts; tolerant, for migration) and the `instance` section of a Config IR (config-ir.ts; strict: anything
// malformed is a compile error). Precedence, field by field:
//   adopted log.config.ts `instance` > <instanceDir>/{profile,ui,schemes,mesh}.json > built-in defaults.
//
// Compiling is pure: reading, compiling, dry-running or showing a config source never changes what runs. The running
// section is an immutable snapshot published only by adoptConfigInstance(), which config.ts reconcileFile (startup and
// live reconcile) and a written bake call after a clean compile, and which is persisted in log.sqlite (log_state
// "config-instance", as separate `active` and `desired` snapshots) so a fresh process — a CLI, the watchdog, a worker,
// a deploy — reads the active snapshot on boot without evaluating log.config.ts. An invalid edit adopts nothing, so the
// previous snapshot stays active.
//
// `profile` names launch identity, payer and Keychain items, so it is restart-required: a live adoption keeps the active
// profile, records the new one as desired and reports `pendingRestart: ["profile"]`; `ui`, `schemes` and `mesh` apply
// live. Only a startup reconcile promotes the desired profile, so the server and every process spawned after it switch
// together (one restart boundary), and none switches before it.
//
// null resets: `instance: null`, `instance.<section>: null` or a field set to null means "not declared here", so that
// section or field falls back to its side-file and then the built-in default (and, when layers are composed, clears
// what a lower layer declared). An empty list (`focusRooms: []`, `devices: []`) is declared and shows none.
// mcp-grants.json (token hashes) and every secret stay out of this section.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { get as getState, set as setState } from "./state.ts";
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

// ── mesh ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// Public display metadata only (accounts & devices). Tolerant (side-file): every string clipped, unknown fields dropped,
// entries without an id and label or with bad links skipped, a file that isn't an object reads as none. Strict (an
// authored config): every malformed entry, field, kind or link is an error, so the config fails to compile.
export type InstanceMesh = { accounts?: MeshAccountSpec[]; devices?: MeshDeviceSpec[] };
const ACCOUNT_KINDS = ["mcp", "host", "unconnected"] as const;
const LINK_KINDS = ["device", "pwa", "direct"] as const;
const ACCOUNT_FIELDS = ["id", "label", "sub", "clientId", "target", "kind", "role"];
const DEVICE_FIELDS = ["id", "label", "sub", "role", "links"];
const clip = (v: unknown, max: number): string | undefined => {
	if (typeof v !== "string") return undefined;
	const s = v.replace(/\s+/g, " ").trim();
	return s ? (s.length > max ? s.slice(0, max) : s) : undefined;
};
class MeshProblem extends Error {}
// A text field: clipped; in strict mode a present field must be a non-blank string (required ones must be present).
const text = (item: Record<string, unknown>, key: string, max: number, where: string, strict: boolean, required = false): string | undefined => {
	const v = item[key];
	const out = clip(v, max);
	if (strict && (required ? !out : v !== undefined && !out)) throw new MeshProblem(`${where}.${key}: ${required ? "required, " : ""}must be a non-empty string`);
	return out;
};
const unknownFields = (item: Record<string, unknown>, allowed: string[], where: string) => {
	for (const k of Object.keys(item)) if (!allowed.includes(k)) throw new MeshProblem(`${where}.${k}: no such field`);
};
const meshAccount = (item: unknown, where: string, strict: boolean): MeshAccountSpec | undefined => {
	if (!isObject(item)) {
		if (strict) throw new MeshProblem(`${where}: must be an object`);
		return undefined;
	}
	if (strict) unknownFields(item, ACCOUNT_FIELDS, where);
	const id = text(item, "id", 64, where, strict, true), label = text(item, "label", 80, where, strict, true);
	const sub = text(item, "sub", 120, where, strict), clientId = text(item, "clientId", 64, where, strict);
	const target = text(item, "target", 64, where, strict), role = text(item, "role", 64, where, strict);
	const kind = (ACCOUNT_KINDS as readonly unknown[]).includes(item.kind) ? (item.kind as MeshAccountSpec["kind"]) : undefined;
	if (strict && item.kind !== undefined && !kind) throw new MeshProblem(`${where}.kind: must be one of ${ACCOUNT_KINDS.join(", ")}`);
	if (!id || !label) return undefined;
	return { id, label, ...(sub ? { sub } : {}), ...(clientId ? { clientId } : {}), ...(target ? { target } : {}), ...(kind ? { kind } : {}), ...(role ? { role } : {}) };
};
const meshDevice = (item: unknown, where: string, strict: boolean): MeshDeviceSpec | undefined => {
	if (!isObject(item)) {
		if (strict) throw new MeshProblem(`${where}: must be an object`);
		return undefined;
	}
	if (strict) unknownFields(item, DEVICE_FIELDS, where);
	const id = text(item, "id", 64, where, strict, true), label = text(item, "label", 80, where, strict, true);
	const sub = text(item, "sub", 120, where, strict), role = text(item, "role", 64, where, strict);
	if (strict && item.links !== undefined && !Array.isArray(item.links)) throw new MeshProblem(`${where}.links: must be a list`);
	const links: MeshDeviceLink[] = [];
	for (const [i, l] of (Array.isArray(item.links) ? item.links : []).entries()) {
		const at = `${where}.links[${i}]`;
		if (!isObject(l)) {
			if (strict) throw new MeshProblem(`${at}: must be an object`);
			continue;
		}
		if (strict) unknownFields(l, ["to", "kind"], at);
		const to = text(l, "to", 64, at, strict, true);
		const kind = (LINK_KINDS as readonly unknown[]).includes(l.kind) ? (l.kind as MeshDeviceLink["kind"]) : undefined;
		if (strict && !kind) throw new MeshProblem(`${at}.kind: must be one of ${LINK_KINDS.join(", ")}`);
		if (to && kind) links.push({ to, kind });
	}
	if (!id || !label) return undefined;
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
		if (v === undefined || v === null) continue; // null: not declared, falls back to mesh.json
		if (!Array.isArray(v)) {
			if (strict) throw Error(`Invalid mesh ${k}: must be a list`);
			continue;
		}
		const mapped: (MeshAccountSpec | MeshDeviceSpec | undefined)[] =
			k === "accounts" ? v.map((x, i) => meshAccount(x, `accounts[${i}]`, strict)) : v.map((x, i) => meshDevice(x, `devices[${i}]`, strict));
		const keep = mapped.filter((x) => x !== undefined);
		if (strict) {
			const seen = new Set<string>();
			for (const [i, x] of keep.entries()) {
				if (seen.has(x.id)) throw Error(`${k}[${i}].id: duplicate id ${JSON.stringify(x.id)}`);
				seen.add(x.id);
			}
		}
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

// The validated (strict) section: sections in fixed order, empty ones dropped; undefined when nothing is declared.
// Problems land in `errors` (prefixed instance.<section>), which fails the compile. A null section or field is not
// declared: it is dropped here and falls back to its side-file, then the built-in default.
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
			const s = fn(isObject(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null)) : v);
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

// ── the adopted snapshot ─────────────────────────────────────────────────────────────────────────────────────────
// What runs, per home: the instance section of the last config source that was adopted (reconciled) after compiling
// cleanly. Deep-frozen; replaced whole, never edited. Two snapshots are kept, in memory and in log.sqlite:
//   `instance` (persisted as `active`): what runs now — in the server and in every fresh process (worker, CLI,
//     watchdog, deploy) — so they all agree on the payer and Keychain names.
//   `declared` (persisted as `desired`): what was last adopted. It differs from `active` only in restart-required
//     sections (profile) after a live adoption changed them; those are listed in `pendingRestart`.
// The single restart boundary is the startup reconcile: it promotes the declared profile into `active` (atomically,
// with ui, schemes and mesh), so the restarted server and every process spawned after it flip together.
export const RESTART_SECTIONS: readonly InstanceSection[] = ["profile"];
export type ActiveInstance = Readonly<{
	instance: Readonly<ConfigInstance> | undefined; // active: what the server and every fresh process run
	declared: Readonly<ConfigInstance> | undefined; // desired: last adopted; its profile runs after the next startup reconcile
	pendingRestart: readonly InstanceSection[]; // sections adopted but held until restart
	adoptedAt: number | undefined; // undefined: nothing adopted yet, side-files and defaults only
}>;
const STORE = "config-instance";
const NONE: ActiveInstance = Object.freeze({ instance: undefined, declared: undefined, pendingRestart: Object.freeze([]), adoptedAt: undefined });
const active = new Map<string, ActiveInstance>();
const keyOf = (home: string): string => resolve(home);
const hasDb = (home: string): boolean => existsSync(join(home, "log.sqlite"));
const freeze = <T>(v: T): T => {
	if (v && typeof v === "object") {
		for (const x of Object.values(v)) freeze(x);
		Object.freeze(v);
	}
	return v;
};
const snapshot = (instance: ConfigInstance | undefined): Readonly<ConfigInstance> | undefined =>
	instance && Object.keys(instance).length ? freeze(structuredClone(instance)) : undefined;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const pendingOf = (running: ConfigInstance | undefined, declared: ConfigInstance | undefined): InstanceSection[] =>
	RESTART_SECTIONS.filter((s) => !same(running?.[s], declared?.[s]));

// The persisted snapshots, re-validated (a row written by another release is checked again). Undefined when none.
// A row from before active/desired were split ({ instance }) reads as both.
type Persisted = { active: ConfigInstance | undefined; desired: ConfigInstance | undefined; at: number };
const readPersisted = (home: string): Persisted | undefined => {
	if (!hasDb(home)) return undefined;
	try {
		const row = getState(STORE, "", undefined, home) as { active?: unknown; desired?: unknown; instance?: unknown; at?: number } | undefined;
		if (!row) return undefined;
		const split = Object.hasOwn(row, "active");
		const errors: string[] = [];
		const activeSection = normalizeInstance((split ? row.active : row.instance) ?? undefined, errors);
		const desired = split ? normalizeInstance(row.desired ?? undefined, errors) : activeSection;
		if (errors.length) {
			console.error(`[instance-config] ignoring the persisted instance snapshot: ${errors.join("; ")}`);
			return undefined;
		}
		return { active: activeSection, desired, at: typeof row.at === "number" ? row.at : 0 };
	} catch {
		return undefined;
	}
};

// The running snapshot for a home. The first read in a process boots from the persisted `active` snapshot
// (synchronously; no config evaluation), so every entry point — server, CLI, worker — runs the same section, and a
// profile adopted live stays pending (in `declared`) until a startup reconcile promotes it.
export const activeConfigInstance = (home: string): ActiveInstance => {
	const key = keyOf(home);
	let a = active.get(key);
	if (!a) {
		const p = readPersisted(home);
		if (p) {
			const instance = snapshot(p.active);
			const declared = same(p.active, p.desired) ? instance : snapshot(p.desired);
			a = Object.freeze({ instance, declared, pendingRestart: Object.freeze(pendingOf(instance, declared)), adoptedAt: p.at });
		} else a = NONE;
		active.set(key, a);
	}
	return a;
};
export const getConfigInstance = (home: string): Readonly<ConfigInstance> | undefined => activeConfigInstance(home).instance;

// Publishes a cleanly compiled section (undefined: the source declares none, so side-files and defaults apply) and
// persists both snapshots. Only reconcile (config.ts reconcileFile) and a written bake call this, and only when the
// compile is ok. `startup` (the boot reconcile) makes everything active; otherwise ui, schemes and mesh go active at
// once while restart-required sections keep their active value, are recorded in `declared` only and are listed in
// pendingRestart — for this process and for every fresh process — until the next startup reconcile.
export const adoptConfigInstance = (home: string, instance: ConfigInstance | undefined, { startup = false, persist = true } = {}): ActiveInstance => {
	const declared = snapshot(instance);
	const running = activeConfigInstance(home).instance;
	const pendingRestart = startup ? [] : pendingOf(running, declared);
	let next = declared;
	if (pendingRestart.length) {
		const held: ConfigInstance = { ...declared };
		for (const s of pendingRestart) {
			if (running?.[s]) (held as Record<string, unknown>)[s] = running[s];
			else delete held[s];
		}
		next = snapshot(Object.fromEntries(INSTANCE_SECTIONS.filter((s) => held[s]).map((s) => [s, held[s]])) as ConfigInstance);
	}
	const at = Date.now();
	if (persist && hasDb(home)) setState(STORE, "", { active: next ?? null, desired: declared ?? null, at }, home, at);
	const a: ActiveInstance = Object.freeze({ instance: next, declared, pendingRestart: Object.freeze(pendingRestart), adoptedAt: at });
	active.set(keyOf(home), a);
	return a;
};
// The restart boundary when the startup reconcile can't adopt the source (invalid or missing file): the last adopted
// (desired) section was compiled cleanly when it was adopted, so a held profile still goes active now. No-op (the same
// snapshot object) when nothing is pending.
export const promotePendingConfigInstance = (home: string): ActiveInstance => {
	const a = activeConfigInstance(home);
	return a.pendingRestart.length ? adoptConfigInstance(home, a.declared as ConfigInstance | undefined, { startup: true }) : a;
};
// Forgets this process's snapshot for a home (the persisted one is kept), so the next read boots from it again.
// For tests and tools that simulate a fresh process; never called on a read path.
export const forgetActiveConfigInstance = (home: string): void => void active.delete(keyOf(home));

// Where each running section comes from, with the names of its declared fields only (never values). `applies` says
// whether an adopted change takes effect live or at the next restart; `pendingRestart` marks an adopted change this
// process is still holding back; `pendingFile` marks a config source whose (clean) section differs from the adopted one
// and is not running until a reconcile adopts it.
export type InstanceSectionSummary = {
	source: "log.config" | "log.config+side-file" | "side-file" | "default";
	declared: string[];
	applies: "live" | "restart";
	pendingRestart: boolean;
	pendingFile: boolean;
};
export type InstanceSourceSummary = Record<InstanceSection, InstanceSectionSummary>;
export const summarizeInstance = (
	instance: ConfigInstance | undefined,
	sideFiles: Partial<Record<InstanceSection, boolean>>,
	{ pendingRestart = [], file }: { pendingRestart?: readonly InstanceSection[]; file?: { instance: ConfigInstance | undefined; adopted: ConfigInstance | undefined } } = {},
): InstanceSourceSummary => {
	const out = {} as InstanceSourceSummary;
	for (const s of INSTANCE_SECTIONS) {
		const declared = Object.keys(instance?.[s] ?? {});
		const onDisk = !!sideFiles[s];
		out[s] = {
			source: declared.length ? (onDisk ? "log.config+side-file" : "log.config") : onDisk ? "side-file" : "default",
			declared,
			applies: RESTART_SECTIONS.includes(s) ? "restart" : "live",
			pendingRestart: pendingRestart.includes(s),
			pendingFile: !!file && !same(file.instance?.[s], file.adopted?.[s]),
		};
	}
	return out;
};

function isObject(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}
