// The typed Config IR: one versioned JSON envelope every declarative source compiles to before it touches the store.
//
//   { version: 1, sourceKind: "ts" | "json" | "cue" | "nix" | …, values: { "group.key": value }, plugins?, constraints?, instance? }
//
// `log.config.ts` (defineLog, define-log.ts) produces it natively; `cue export --out json` or `nix eval --json` can emit the
// same envelope (or plain nested/flat values) and goes through the exact same compileConfigIR(): every key and value is
// checked against SCHEMA (and registered plugin settings) with checked() from config.ts, defaults are dropped (minimal overrides), plugin defaults sit
// under the config's own values, and built-in plus custom constraints run on the effective config (defaults + overrides).
//
// `instance` is the optional non-secret installation section ({ profile?, ui?, schemes?, mesh? }) that can stand in for the
// <instanceDir>/*.json side-files; it is sanitized with the same rules as those files (instance-config.ts) and is never
// part of `values` or the live generations. Token hashes (mcp-grants.json) and credentials never belong here.
//
// Effective runtime state = this authored layer + the live generations in log.sqlite (config.ts). Nothing here reads or
// writes disk or state: compile, compose, check and render are pure, so the same input always gives the same output.
import { mergeInstances, normalizeInstance, type ConfigInstance, type ConfigInstanceInput } from "./instance-config.ts";
import { GROUPS, checked, isSetting, settingDef, settingPaths, type Change, type Group, type Overrides, type Path, type Value } from "./config.ts";

export const CONFIG_IR_VERSION = 1;
export type SourceKind = "ts" | "js" | "json" | "cue" | "nix" | "inline" | (string & {});

// The effective config a constraint sees: every setting, defaults filled in.
export type EffectiveConfig = { readonly [P in Path]: Value<P> };

// One JSON-able comparison. `value: { ref: "other.path" }` compares against another setting.
export type ConstraintOp = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "in" | "notIn" | "includes" | "excludes" | "nonEmpty" | "empty";
export type ConstraintAssertion = { path: Path; op: ConstraintOp; value?: unknown };

// A named invariant. `assert` (all must hold, optionally only `when` all hold) survives JSON, so CUE/Nix can declare it;
// `check` is a TS predicate (true/undefined passes, false or a string fails with that message) and stays in log.config.ts.
export type ConfigConstraint = {
	name: string;
	message?: string;
	when?: ConstraintAssertion[];
	assert?: ConstraintAssertion[];
	check?: (config: EffectiveConfig) => boolean | string | void | undefined;
};
export type ConstraintResult = { name: string; ok: boolean; builtin: boolean; message?: string };

// A plugin layer: defaults applied under the config's own values, plus its own constraints. enabled: false contributes nothing.
export type PluginDeclaration = { name: string; enabled?: boolean; defaults?: Overrides; constraints?: ConfigConstraint[] };

export type ConfigIR = {
	version: typeof CONFIG_IR_VERSION;
	sourceKind: SourceKind;
	values: Overrides;
	plugins?: PluginDeclaration[];
	constraints?: ConfigConstraint[];
	instance?: ConfigInstanceInput;
};
export type { ConfigInstance, ConfigInstanceInput };
export type CompiledConfig = {
	version: typeof CONFIG_IR_VERSION;
	sourceKind: SourceKind;
	values: Overrides; // validated, minimal (no defaults), schema order, plugin defaults folded in
	plugins: PluginDeclaration[];
	constraints: ConfigConstraint[];
	instance?: ConfigInstance; // sanitized; absent when nothing is declared
	results: ConstraintResult[];
	errors: string[]; // schema and structural problems, then failed constraints
	ok: boolean;
};

// Invariants that hold for every Log, whatever the source.
export const BUILTIN_CONSTRAINTS: readonly ConfigConstraint[] = [
	{
		name: "system.ports-distinct",
		message: "system.port, system.embedPort and system.scanPort must all differ",
		check: (c) => new Set([c["system.port"], c["system.embedPort"], c["system.scanPort"]]).size === 3,
	},
	{
		name: "local.max-tokens-within-context",
		message: "local.maxTokens must not exceed local.context",
		check: (c) => c["local.maxTokens"] <= c["local.context"],
	},
	{
		name: "routing.domains-disjoint",
		message: "a room or thread can't be routed to both work and personal",
		check: (c) =>
			!c["routing.workRooms"].some((id) => c["routing.personalRooms"].includes(id)) &&
			!c["routing.workThreads"].some((id) => c["routing.personalThreads"].includes(id)),
	},
];

const RESERVED = new Set(["version", "sourceKind", "values", "plugins", "constraints", "instance"]);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
export const isConfigIR = (v: unknown): v is ConfigIR => isPlainObject(v) && Object.hasOwn(v, "version") && (v.values === undefined || isPlainObject(v.values));

// Nested groups ({ visual: { preset } }), flat dot paths ({ "visual.preset": … }) or both, to flat dot paths.
// `$`-prefixed keys ($schema, $comment) are ignored. A path given twice with different values is an error.
export const flattenValues = (input: Record<string, unknown>, errors: string[] = [], prefix = "", out: Record<string, unknown> = {}): Record<string, unknown> => {
	for (const [k, v] of Object.entries(input)) {
		if (k.startsWith("$") || v === undefined) continue;
		const path = prefix ? `${prefix}.${k}` : k;
		if (isPlainObject(v)) flattenValues(v, errors, path, out);
		else if (Object.hasOwn(out, path) && !same(out[path], v)) errors.push(`${path}: set twice with different values`);
		else out[path] = v;
	}
	return out;
};

// Validated, minimal overrides in schema order. null means "back to the default".
const validate = (flat: Record<string, unknown>, errors: string[], where = ""): Overrides => {
	const kept: Overrides = {};
	for (const [p, v] of Object.entries(flat)) {
		if (!isSetting(p)) {
			errors.push(`${where}${p}: no such setting`);
			continue;
		}
		if (v === null) continue;
		try {
			const k = checked(p, v);
			if (!same(k, settingDef(p).default)) kept[p as Path] = k;
		} catch (e) {
			errors.push(`${where}${p}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	return ordered(kept);
};
const ordered = (set: Overrides): Overrides => {
	const out: Overrides = {};
	for (const p of settingPaths()) if (Object.hasOwn(set, p)) out[p] = set[p];
	return out;
};

const OPS = new Set<ConstraintOp>(["eq", "ne", "lt", "lte", "gt", "gte", "in", "notIn", "includes", "excludes", "nonEmpty", "empty"]);
const normalizeConstraints = (raw: unknown, errors: string[], where = ""): ConfigConstraint[] => {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) return errors.push(`${where}constraints: must be a list`), [];
	const out: ConfigConstraint[] = [];
	for (const c of raw) {
		if (!isPlainObject(c) || typeof c.name !== "string" || !c.name.trim()) {
			errors.push(`${where}constraints: each needs a name`);
			continue;
		}
		const lists = [c.when, c.assert].filter((x) => x !== undefined);
		const wellFormed = lists.every(
			(xs) => Array.isArray(xs) && xs.every((a) => isPlainObject(a) && typeof a.path === "string" && isSetting(a.path) && OPS.has(a.op as ConstraintOp)),
		);
		if (!wellFormed) {
			errors.push(`${where}constraint ${c.name}: each assertion needs a known path and one of ${[...OPS].join(", ")}`);
			continue;
		}
		if (c.check !== undefined && typeof c.check !== "function") {
			errors.push(`${where}constraint ${c.name}: check must be a function`);
			continue;
		}
		if (c.check === undefined && c.assert === undefined) {
			errors.push(`${where}constraint ${c.name}: needs assert or check`);
			continue;
		}
		out.push({
			name: c.name.trim(),
			...(typeof c.message === "string" && { message: c.message }),
			...(c.when !== undefined && { when: c.when as ConstraintAssertion[] }),
			...(c.assert !== undefined && { assert: c.assert as ConstraintAssertion[] }),
			...(c.check !== undefined && { check: c.check as ConfigConstraint["check"] }),
		});
	}
	return out;
};

const normalizePlugins = (raw: unknown, errors: string[]): PluginDeclaration[] => {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) return errors.push("plugins: must be a list"), [];
	const out: PluginDeclaration[] = [];
	for (const p of raw) {
		if (!isPlainObject(p) || typeof p.name !== "string" || !p.name.trim()) {
			errors.push("plugins: each needs a name");
			continue;
		}
		const where = `plugin ${p.name}: `;
		if (p.defaults !== undefined && !isPlainObject(p.defaults)) {
			errors.push(`${where}defaults must be an object`);
			continue;
		}
		const defaults = p.defaults ? validate(flattenValues(p.defaults, errors), errors, where) : {};
		const constraints = normalizeConstraints(p.constraints, errors, where);
		out.push({
			name: p.name.trim(),
			...(typeof p.enabled === "boolean" && { enabled: p.enabled }),
			...(Object.keys(defaults).length > 0 && { defaults }),
			...(constraints.length > 0 && { constraints }),
		});
	}
	return dedupe(out);
};
// Later declarations with the same name replace earlier ones, keeping the first position.
const dedupe = <T extends { name: string }>(xs: readonly T[]): T[] => {
	const at = new Map<string, number>();
	const out: T[] = [];
	for (const x of xs) {
		const i = at.get(x.name);
		if (i === undefined) at.set(x.name, out.push(x) - 1);
		else out[i] = x;
	}
	return out;
};

export const effectiveConfig = (values: Overrides): EffectiveConfig => {
	const out: Record<string, unknown> = {};
	for (const p of settingPaths()) out[p] = Object.hasOwn(values, p) ? values[p] : settingDef(p).default;
	return out as EffectiveConfig;
};

const holds = (c: EffectiveConfig, a: ConstraintAssertion): boolean => {
	const v: unknown = c[a.path];
	const ref = isPlainObject(a.value) && typeof a.value.ref === "string" && isSetting(a.value.ref) ? c[a.value.ref as Path] : a.value;
	const n = (x: unknown) => (typeof x === "number" ? x : Number.NaN);
	switch (a.op) {
		case "eq": return same(v, ref);
		case "ne": return !same(v, ref);
		case "lt": return n(v) < n(ref);
		case "lte": return n(v) <= n(ref);
		case "gt": return n(v) > n(ref);
		case "gte": return n(v) >= n(ref);
		case "in": return Array.isArray(ref) && ref.some((x) => same(x, v));
		case "notIn": return Array.isArray(ref) && !ref.some((x) => same(x, v));
		case "includes": return Array.isArray(v) && v.some((x) => same(x, ref));
		case "excludes": return Array.isArray(v) && !v.some((x) => same(x, ref));
		case "nonEmpty": return Array.isArray(v) || typeof v === "string" ? v.length > 0 : v !== undefined && v !== null;
		case "empty": return Array.isArray(v) || typeof v === "string" ? v.length === 0 : v === undefined || v === null;
	}
};
const describe = (a: ConstraintAssertion): string => `${a.path} ${a.op}${a.value === undefined ? "" : ` ${JSON.stringify(a.value)}`}`;

// Runs built-in (unless builtins: false) and custom constraints against the effective config of these overrides.
export const checkConstraints = (values: Overrides, constraints: readonly ConfigConstraint[] = [], { builtins = true } = {}): ConstraintResult[] => {
	const c = effectiveConfig(values);
	const run = (k: ConfigConstraint, builtin: boolean): ConstraintResult => {
		try {
			if (k.when && !k.when.every((a) => holds(c, a))) return { name: k.name, ok: true, builtin };
			const failed = k.assert?.find((a) => !holds(c, a));
			if (failed) return { name: k.name, ok: false, builtin, message: k.message ?? `expected ${describe(failed)}` };
			const r = k.check?.(c);
			if (r === false || typeof r === "string") return { name: k.name, ok: false, builtin, message: typeof r === "string" && r ? r : (k.message ?? "constraint failed") };
			return { name: k.name, ok: true, builtin };
		} catch (e) {
			return { name: k.name, ok: false, builtin, message: `threw: ${e instanceof Error ? e.message : String(e)}` };
		}
	};
	return [...(builtins ? BUILTIN_CONSTRAINTS.map((k) => run(k, true)) : []), ...constraints.map((k) => run(k, false))];
};

export type CompileOptions = { sourceKind?: SourceKind; builtins?: boolean };

// Any declarative input → the validated IR plus constraint results. Never throws: problems land in `errors`, ok is false.
export const compileConfigIR = (input: unknown, { sourceKind, builtins = true }: CompileOptions = {}): CompiledConfig => {
	const errors: string[] = [];
	let raw: Record<string, unknown> = {}, kind: SourceKind = sourceKind ?? "inline", plugins: unknown, constraints: unknown, inst: unknown;
	if (!isPlainObject(input)) errors.push("config must be an object");
	else if (isConfigIR(input)) {
		if (input.version !== CONFIG_IR_VERSION) errors.push(`unsupported ConfigIR version ${JSON.stringify(input.version)} (expected ${CONFIG_IR_VERSION})`);
		for (const k of Object.keys(input)) if (!RESERVED.has(k) && !k.startsWith("$")) errors.push(`${k}: not part of a ConfigIR envelope`);
		raw = input.values ?? {};
		kind = typeof input.sourceKind === "string" && input.sourceKind ? input.sourceKind : (sourceKind ?? "json");
		({ plugins, constraints, instance: inst } = input);
	} else {
		const { plugins: p, constraints: c, instance: i, ...rest } = input;
		raw = rest;
		plugins = p;
		constraints = c;
		inst = i;
	}
	const own = validate(flattenValues(raw, errors), errors);
	const plugs = normalizePlugins(plugins, errors);
	const cons = normalizeConstraints(constraints, errors);
	const instance = normalizeInstance(inst, errors);
	const active = plugs.filter((p) => p.enabled !== false);
	const values = ordered(Object.assign({}, ...active.map((p) => p.defaults ?? {}), own) as Overrides);
	const results = checkConstraints(values, [...active.flatMap((p) => p.constraints ?? []), ...cons], { builtins });
	for (const r of results) if (!r.ok) errors.push(`constraint ${r.name}: ${r.message}`);
	return { version: CONFIG_IR_VERSION, sourceKind: kind, values, plugins: plugs, constraints: cons, ...(instance && { instance }), results, errors, ok: errors.length === 0 };
};

// Pure, deterministic layering (base, plugin defaults, local overlay, …): later values win (null resets to the default),
// plugins and constraints concatenate with later same-named entries replacing earlier ones, `instance` merges field by
// field within each section (null clears a field or section). Returns an uncompiled IR.
export const composeConfigs = (...layers: unknown[]): ConfigIR => {
	const values: Record<string, unknown> = {};
	const plugins: PluginDeclaration[] = [];
	const constraints: ConfigConstraint[] = [];
	const instances: unknown[] = [];
	let sourceKind: SourceKind = "inline";
	for (const layer of layers) {
		if (layer === undefined || layer === null) continue;
		if (!isPlainObject(layer)) throw new Error("composeConfigs: each layer must be an object");
		let rest: Record<string, unknown>, p: unknown, c: unknown, i: unknown;
		if (isConfigIR(layer)) {
			({ plugins: p, constraints: c, instance: i } = layer);
			rest = { ...layer.values };
			if (typeof layer.sourceKind === "string" && layer.sourceKind) sourceKind = layer.sourceKind;
		} else ({ plugins: p, constraints: c, instance: i, ...rest } = layer);
		if (i !== undefined && i !== null) instances.push(i);
		const errors: string[] = [];
		const flat = flattenValues(rest, errors);
		if (errors.length) throw new Error(`composeConfigs: ${errors.join("; ")}`);
		for (const [k, v] of Object.entries(flat)) {
			delete values[k]; // keep a later layer's key order
			values[k] = v;
		}
		if (Array.isArray(p)) plugins.push(...(p as PluginDeclaration[]));
		if (Array.isArray(c)) constraints.push(...(c as ConfigConstraint[]));
	}
	let instance: Record<string, unknown> | undefined;
	try {
		instance = mergeInstances(...instances);
	} catch (e) {
		throw new Error(`composeConfigs: ${e instanceof Error ? e.message : String(e)}`);
	}
	return {
		version: CONFIG_IR_VERSION,
		sourceKind,
		values: values as Overrides,
		...(plugins.length > 0 && { plugins: dedupe(plugins) }),
		...(constraints.length > 0 && { constraints: dedupe(constraints) }),
		...(instance && Object.keys(instance).length > 0 && { instance: instance as ConfigInstanceInput }),
	};
};

// What changes between two sets of overrides (both read with defaults filled in).
export const diffOverrides = (from: Overrides, to: Overrides): Change[] => {
	const a = effectiveConfig(from), b = effectiveConfig(to);
	return settingPaths().flatMap((path) => (same(a[path], b[path]) ? [] : [{ path, from: a[path], to: b[path] }]));
};

// ── Rendering log.config.ts ──────────────────────────────────────────────────────────────────────────────────────────
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const key = (k: string): string => (IDENT.test(k) ? k : JSON.stringify(k));
const num = (n: number): string =>
	Number.isInteger(n) && Math.abs(n) >= 10_000 ? `${n < 0 ? "-" : ""}${String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "_")}` : String(n);
const literal = (v: unknown, indent: string): string => {
	if (typeof v === "number") return num(v);
	if (typeof v === "string" || typeof v === "boolean" || v === null) return JSON.stringify(v);
	if (Array.isArray(v)) {
		const items = v.map((x) => literal(x, `${indent}\t`));
		const one = `[${items.join(", ")}]`;
		return one.length <= 80 && !one.includes("\n") ? one : `[\n${items.map((x) => `${indent}\t${x},`).join("\n")}\n${indent}]`;
	}
	if (isPlainObject(v)) {
		const entries = Object.entries(v).filter(([, x]) => x !== undefined && typeof x !== "function");
		if (!entries.length) return "{}";
		return `{\n${entries.map(([k, x]) => `${indent}\t${key(k)}: ${literal(x, `${indent}\t`)},`).join("\n")}\n${indent}}`;
	}
	throw new Error(`can't render ${typeof v}`);
};

export type RenderOptions = {
	importFrom?: string; // module specifier for defineLog (default: this checkout's server/define-log.ts, passed by define-log.ts)
	header?: string;
	plugins?: readonly PluginDeclaration[];
	constraints?: readonly ConfigConstraint[]; // only JSON-able ones render; `check` functions are dropped
	instance?: ConfigInstance | ConfigInstanceInput; // sanitized first; empty sections are omitted
};

// Clean, deterministic log.config.ts: one block per schema group (GROUPS order, keys in SCHEMA order), defaults omitted.
// compileConfigIR(evaluated file).values deep-equals compileConfigIR(overrides).values.
export const renderLogConfigTs = (overrides: Overrides | Record<string, unknown>, opts: RenderOptions = {}): string => {
	const errors: string[] = [];
	const values = validate(flattenValues(overrides as Record<string, unknown>, errors), errors);
	if (errors.length) throw new Error(`renderLogConfigTs: ${errors.join("; ")}`);
	const byGroup = new Map<Group, [string, unknown][]>();
	const flat: [string, unknown][] = [];
	for (const [p, v] of Object.entries(values) as [Path, unknown][]) {
		const g = settingDef(p).group;
		// A plugin setting outside its group's prefix ("notes.max" in system) stays one flat dotted key, so it reads back
		// as the same path rather than as system.notes.max.
		if (!p.startsWith(`${g}.`)) {
			flat.push([p, v]);
			continue;
		}
		const rest = p.startsWith(`${g}.`) ? p.slice(g.length + 1) : p;
		const list = byGroup.get(g) ?? [];
		list.push([rest, v]);
		byGroup.set(g, list);
	}
	const body: string[] = [];
	for (const g of Object.keys(GROUPS) as Group[]) {
		const entries = byGroup.get(g);
		if (!entries) continue;
		body.push(`\t// ${GROUPS[g].label}`, `\t${key(g)}: {`, ...entries.map(([k, v]) => `\t\t${key(k)}: ${literal(v, "\t\t")},`), "\t},");
	}
	if (flat.length) body.push("\t// Plugin settings", ...flat.map(([k, v]) => `\t${key(k)}: ${literal(v, "\t")},`));
	const plugins = (opts.plugins ?? []).map(({ constraints, ...p }) => ({
		...p,
		...(constraints?.some((c) => !c.check) && { constraints: constraints.filter((c) => !c.check) }),
	}));
	if (plugins.length) body.push(`\tplugins: ${literal(plugins, "\t")},`);
	const constraints = (opts.constraints ?? []).filter((c) => !c.check);
	if (constraints.length) body.push(`\tconstraints: ${literal(constraints, "\t")},`);
	if (opts.instance !== undefined) {
		const instance = normalizeInstance(opts.instance, errors);
		if (errors.length) throw new Error(`renderLogConfigTs: ${errors.join("; ")}`);
		if (instance) body.push("\t// Instance (non-secret; stands in for the instance/*.json side-files)", `\tinstance: ${literal(instance, "\t")},`);
	}
	const header = opts.header ?? [
		"// Log's declarative config. Edit freely: live edits from the app are kept as generations in log.sqlite and never",
		"// rewrite this file; POST /api/config/bake folds them back in here. Settings left at their defaults are omitted.",
	].join("\n");
	return `${header ? `${header}\n` : ""}import { defineLog } from ${JSON.stringify(opts.importFrom ?? "./define-log.ts")};\n\nexport default defineLog({\n${body.join("\n")}${body.length ? "\n" : ""}});\n`;
};
