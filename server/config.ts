// Log is a function of one config. Every setting is a line in SCHEMA with its default; code reads it with
// conf("nightly.time"), and nowhere else decides it. What the user (or a thread) changed is a set of overrides, and each
// change adds a generation: the whole set of overrides then, who made it and why. The newest generation is the config;
// going back to an older one adds a generation too, so nothing is lost. The contact card is a view of this
// (config-api.ts, web/src/components/settings), and `bun server/config.ts` prints it.
//
// State is not config: conversations, memory, todos, artifacts and threads' own watchers (listeners.ts) stay in their
// tables. A secret is only ever named here (its Keychain item), never held.
import { existsSync } from "node:fs";
import { append, get, getDoc, stateDb } from "./state.ts";
import { logHome } from "./places.ts";

type Base = { group: Group; label: string; help: string; applies?: "restart"; pick?: string };
type Field =
	| (Base & { type: "switch"; default: boolean })
	| (Base & { type: "choice"; default: string; options: Record<string, string> })
	| (Base & { type: "time"; default: string })
	| (Base & { type: "number"; default: number; min: number; max: number; step?: number; unit?: string })
	| (Base & { type: "text"; default: string; match?: RegExp })
	| (Base & { type: "list"; default: string[]; options: Record<string, string>; ordered?: true });

export const GROUPS = {
	threads: { label: "Threads", help: "What answers you, here and in every thread" },
	workers: { label: "Workers", help: "What runs a job that doesn't say" },
	nightly: { label: "Nightly jobs", help: "The jobs Log starts on its own each night" },
	backup: { label: "When a model is down", help: "Which model takes over, and for how long" },
	limits: { label: "Limits and alerts", help: "How much waits on you, and what counts as expensive" },
	memory: { label: "Memory", help: "What Log looks up before it answers" },
	local: { label: "Local model", help: "A model running on your own machine" },
	wiring: { label: "Connections", help: "The outside services Log is wired to" },
} as const;
export type Group = keyof typeof GROUPS;

const ACCOUNT = { ap: "AP", personal: "Personal" };
const THREAD_MODELS = { Opus: "Claude Opus 5.6", Fable: "Claude Fable 5.2", NeonApi: "Gemini 4 Neon (API)", Neon: "Gemini 4 Neon (agy)", GPT: "GPT-6.2 Sol", Local: "Local model" };
const JOB_MODELS = { sonnet: "Sonnet 5.6", opus: "Opus 5.6", haiku: "Haiku 5.5" };
const NIGHT_JOBS = { "vet-code": "Check the code and explainers", "vet-memos": "Check the memos", "rex-experiment": "Try one thing in Rex" };

// `pick`: chosen together with others in one select (model and whose account pays), so the card shows no control of its own.
export const SCHEMA = {
	"threads.model": { group: "threads", type: "choice", default: "Opus", options: THREAD_MODELS, pick: "threads", label: "Model", help: "Every thread runs on it from its next turn." },
	"threads.account": { group: "threads", type: "choice", default: "ap", options: ACCOUNT, pick: "threads", label: "Claude account", help: "Whose Claude plan pays for threads." },
	"threads.neonPlan": { group: "threads", type: "choice", default: "pro", options: { pro: "AI Pro plan", key: "API key" }, pick: "threads", label: "Neon through agy: plan", help: "What pays when Neon runs through agy." },
	"threads.neonEffort": { group: "threads", type: "choice", default: "high", options: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high" }, label: "Neon's effort", help: "How hard Gemini 4 Neon thinks before it answers." },
	"threads.compactAt": { group: "threads", type: "number", default: 400_000, min: 60_000, max: 900_000, step: 10_000, unit: "tokens", applies: "restart", label: "Compact at", help: "A thread longer than this is summarized. Higher remembers more and costs more per turn." },
	"threads.lean": { group: "threads", type: "switch", default: true, label: "Light routine wakes", help: "A routine note wakes a thread without rereading its whole transcript." },
	"threads.trim": { group: "threads", type: "switch", default: true, label: "Trim old tool output", help: "Old tool results leave a thread's view; they stay readable in the history." },
	"workers.model": { group: "workers", type: "choice", default: "sonnet", options: JOB_MODELS, pick: "workers", label: "Model", help: "What a job runs on when it doesn't name a model." },
	"workers.account": { group: "workers", type: "choice", default: "ap", options: ACCOUNT, pick: "workers", label: "Account", help: "Whose Claude plan pays for jobs." },
	"nightly.on": { group: "nightly", type: "switch", default: true, label: "Run every night", help: "Off, nothing starts until you turn it on again." },
	"nightly.time": { group: "nightly", type: "time", default: "23:30", label: "Start at", help: "The mini's time. Changing it to a time already past today starts tonight's run now if it hasn't run." },
	"nightly.model": { group: "nightly", type: "choice", default: "sonnet", options: JOB_MODELS, pick: "nightly", label: "Model", help: "What the nightly jobs run on." },
	"nightly.account": { group: "nightly", type: "choice", default: "ap", options: ACCOUNT, pick: "nightly", label: "Account", help: "Whose Claude plan pays for the nightly jobs." },
	"nightly.jobs": { group: "nightly", type: "list", default: Object.keys(NIGHT_JOBS), options: NIGHT_JOBS, label: "Jobs", help: "Which ones run." },
	"backup.on": { group: "backup", type: "switch", default: true, label: "Switch over by itself", help: "When a provider refuses (no credit, signed out), threads move to the next model and finish the turn." },
	"backup.chain": { group: "backup", type: "list", ordered: true, default: ["NeonApi", "Opus", "Fable", "Neon", "GPT", "Local"], options: THREAD_MODELS, label: "Order", help: "Tried from the top; one that isn't signed in is skipped." },
	"backup.all": { group: "backup", type: "switch", default: true, label: "Move every thread", help: "Off, only the thread that failed moves." },
	"backup.cooldown": { group: "backup", type: "number", default: 30, min: 1, max: 1440, unit: "minutes", label: "Try it again after", help: "How long a provider that refused is left alone." },
	"limits.gates": { group: "limits", type: "number", default: 8, min: 1, max: 50, unit: "decisions", label: "Waiting on you, at most", help: "Threads hold back new questions past this many." },
	"limits.parkDays": { group: "limits", type: "number", default: 7, min: 1, max: 60, unit: "days", label: "Put away a question after", help: "Unanswered this long, it leaves your list until the weekly review." },
	"limits.alertUsd": { group: "limits", type: "number", default: 100, min: 5, max: 10_000, step: 5, unit: "dollars", label: "Tell me when something passes", help: "A todo's total, or a thread's week. The ! on a cost stays at $100." },
	"memory.recall": { group: "memory", type: "switch", default: true, label: "Recall", help: "Adds a few related lines from memory and your past messages to what you send." },
	"local.url": { group: "local", type: "text", default: "", match: /^https?:\/\/\S+$/, label: "Address", help: "An OpenAI-style endpoint, such as llama.cpp's http://127.0.0.1:8080/v1." },
	"local.model": { group: "local", type: "text", default: "", label: "Model id", help: "The name the endpoint knows it by." },
	"local.name": { group: "local", type: "text", default: "", label: "Shown as", help: "Empty shows the model id." },
	"local.context": { group: "local", type: "number", default: 131_072, min: 4096, max: 2_000_000, unit: "tokens", label: "Context", help: "How much it can hold at once." },
	"local.maxTokens": { group: "local", type: "number", default: 16_384, min: 512, max: 1_000_000, unit: "tokens", label: "Longest answer", help: "The most it may write in one go." },
	"local.reasoning": { group: "local", type: "switch", default: false, label: "Thinks before answering", help: "On for a reasoning model." },
	"local.keyItem": { group: "local", type: "text", default: "", match: /^[a-z0-9-]{1,40}$/, label: "Key's Keychain name", help: "Only if the endpoint wants a key: the name you gave it under Secrets." },
	"wiring.deadman": { group: "wiring", type: "text", default: "", match: /^https:\/\/\S+$/, label: "Dead-man watch", help: "The Worker that pushes to your phone when the mini goes quiet." },
	"wiring.voiceAccount": { group: "wiring", type: "text", default: "", label: "Voice inbox: Cloudflare account", help: "Where your voice notes land before the mini fetches them." },
	"wiring.voiceBucket": { group: "wiring", type: "text", default: "", label: "Voice inbox: bucket", help: "The R2 bucket they land in." },
	"wiring.shareKv": { group: "wiring", type: "text", default: "", applies: "restart", label: "Shared pages: names store", help: "The Cloudflare KV namespace with who can open each page." },
	"wiring.shareOwners": { group: "wiring", type: "text", default: "", label: "Shared pages: owners", help: "Emails that own what they share, with commas between." },
} as const satisfies Record<string, Field>;

export type Path = keyof typeof SCHEMA;
type Widen<T> = T extends boolean ? boolean : T extends number ? number : T extends readonly string[] ? string[] : string;
export type Value<P extends Path> = Widen<(typeof SCHEMA)[P]["default"]>;
export type Overrides = Partial<Record<Path, unknown>>;
export type Generation = { n: number; at: number; by: string; why?: string; set: Overrides };

const field = (p: string): Field => {
	if (!Object.hasOwn(SCHEMA, p)) throw new Error(`no setting ${p}`);
	return SCHEMA[p as Path];
};
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// The value as it would be kept, or an error that says what is wrong with it.
export const checked = (p: string, v: unknown): unknown => {
	const f = field(p);
	const bad = (want: string) => new Error(`${f.label}: ${want}`);
	switch (f.type) {
		case "switch":
			if (typeof v !== "boolean") throw bad("on or off");
			return v;
		case "choice":
			if (typeof v !== "string" || !Object.hasOwn(f.options, v)) throw bad(`one of ${Object.keys(f.options).join(", ")}`);
			return v;
		case "time":
			if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad("a time such as 23:30");
			return v;
		case "number":
			if (typeof v !== "number" || !Number.isFinite(v) || v < f.min || v > f.max) throw bad(`between ${f.min.toLocaleString("en-US")} and ${f.max.toLocaleString("en-US")}`);
			return v;
		case "text": {
			const t = typeof v === "string" ? v.trim() : undefined;
			if (t === undefined || t.length > 500 || (t && f.match && !f.match.test(t))) throw bad("doesn't look right");
			return t;
		}
		case "list":
			if (!Array.isArray(v) || new Set(v).size !== v.length || v.some((x) => typeof x !== "string" || !Object.hasOwn(f.options, x))) throw bad(`from ${Object.keys(f.options).join(", ")}`);
			return f.ordered ? v : Object.keys(f.options).filter((k) => v.includes(k));
	}
};

const rows = (home: string, tail: string): Generation[] =>
	existsSync(`${home}/log.sqlite`)
		? (stateDb(home).prepare(`SELECT key, value, at FROM log_state WHERE store = 'generation' ORDER BY key DESC ${tail}`).all() as { key: string; value: string; at: number }[]).map((r) => ({ ...JSON.parse(r.value), n: Number(r.key), at: r.at }))
		: [];
export const generations = (home = logHome(), limit = 50): Generation[] => rows(home, `LIMIT ${Math.trunc(limit)}`);
const newest = (home: string): Overrides => rows(home, "LIMIT 1")[0]?.set ?? {};

// One setting now. A kept value the schema no longer accepts counts as its default.
export const conf = <P extends Path>(p: P, home = logHome()): Value<P> => valueIn(newest(home), p) as Value<P>;
const valueIn = (set: Overrides, p: Path): unknown => {
	if (!Object.hasOwn(set, p)) return SCHEMA[p].default;
	try {
		return checked(p, set[p]);
	} catch {
		return SCHEMA[p].default;
	}
};
export const config = (home = logHome()): Record<Path, unknown> => {
	const set = newest(home);
	return Object.fromEntries((Object.keys(SCHEMA) as Path[]).map((p) => [p, valueIn(set, p)])) as Record<Path, unknown>;
};

export type Change = { path: Path; from: unknown; to: unknown };
const between = (a: Overrides, b: Overrides): Change[] =>
	(Object.keys(SCHEMA) as Path[]).flatMap((path) => {
		const from = valueIn(a, path), to = valueIn(b, path);
		return same(from, to) ? [] : [{ path, from, to }];
	});
export const changesOf = (g: Generation, before?: Generation): Change[] => between(before?.set ?? {}, g.set);

// What `patch` (null puts a setting back to its default) or going back to generation `to` would change, and the
// overrides after it. Changes nothing.
export const plan = (ask: { set?: Record<string, unknown>; to?: number }, home = logHome()): { next: Overrides; changes: Change[] } => {
	const now = newest(home);
	let next: Overrides;
	if (ask.to !== undefined) {
		const g = rows(home, "").find((x) => x.n === ask.to);
		if (!g) throw new Error(`no generation ${ask.to}`);
		next = g.set;
	} else {
		next = { ...now };
		for (const [p, v] of Object.entries(ask.set ?? {})) {
			const f = field(p), kept = v === null ? f.default : checked(p, v);
			if (same(kept, f.default)) delete next[p as Path];
			else next[p as Path] = kept;
		}
	}
	return { next, changes: between(now, next) };
};
// Makes the change: one new generation, or none when nothing would differ.
export const change = (ask: { set?: Record<string, unknown>; to?: number }, by: string, home = logHome(), why?: string): Change[] => {
	const { next, changes } = plan(ask, home);
	if (changes.length) append("generation", { by, ...(why && { why }), set: next }, home);
	return changes;
};

// Generation 1: what Log was running on before the config, from the records each setting used to have.
export const importOld = (home: string, model: string): void => {
	if (generations(home, 1).length) return;
	const old = (store: string, key: string) => get(store, key, undefined, home);
	const night = getDoc("night", {}, home), neon = getDoc("neon", {}, home), voice = old("config", "voice-drop"), over = old("config", "provider_fallback");
	const was: Record<string, unknown> = {
		"threads.model": model,
		"threads.account": old("anthropic", "account")?.account,
		"threads.neonPlan": neon.plan,
		"threads.neonEffort": neon.effort,
		"workers.model": old("models", "default")?.model,
		"workers.account": old("models", "default")?.account,
		"nightly.time": night.routine,
		"nightly.on": night.enabled,
		"backup.on": over?.autoFailover,
		"backup.chain": over?.chain,
		"backup.all": over?.switchAll,
		"wiring.deadman": old("config", "deadman")?.url,
		"wiring.voiceAccount": voice?.account,
		"wiring.voiceBucket": voice?.bucket,
		"wiring.shareKv": old("config", "share-kv-namespace"),
		"wiring.shareOwners": old("config", "share-owners"),
	};
	const set = Object.fromEntries(Object.entries(was).filter(([p, v]) => {
		try {
			return v !== undefined && checked(p, v) !== undefined;
		} catch {
			return false;
		}
	}));
	change({ set }, "Log", home, "what Log was already running on");
};

if (import.meta.main) {
	const set = newest(logHome());
	for (const [p, v] of Object.entries(config())) console.log(`${Object.hasOwn(set, p) ? "*" : " "} ${p} = ${JSON.stringify(v)}`);
	console.log("\n* changed from its default. Change one with POST /api/config {\"set\": {path: value}}, go back with {\"to\": n}.");
	const gens = generations(logHome(), 11);
	for (const [i, g] of gens.slice(0, 10).entries())
		console.log(`${g.n}  ${new Date(g.at).toLocaleString()}  ${g.by}${g.why ? `: ${g.why}` : ""}  ${changesOf(g, gens[i + 1]).map((c) => `${c.path} ${JSON.stringify(c.to)}`).join(", ")}`);
}
