// Native TracePress (Ziems/tracepress) tool for codemode: runs cached, lineage-tracked
// map/reduce/fold pipelines over agent traces (JSON, in-memory JS rows, Claude Code, Codex,
// Harbor, ATIF, OTLP) using TypeSafe Jev (System One Noul/Choice) and/or frontier LMs.
import { installation } from "../server/installation.ts";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { defineTool } from "@earendil-works/pi-durable";
import { arr, num, obj, opt, str, unknown } from "@earendil-works/pi-schema";

const execFileAsync = promisify(execFile);
const UV_BIN = join(homedir(), ".local", "bin", "uv");
const DEFAULT_LM = "gemini/gemini-4-helium";
const DEFAULT_SYS1_LM = "typesafe:jev-latest";
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_RETURN_ROWS = 500;

export type TracepressField = {
	name: string;
	type: "noul" | "choice" | "str" | "bool" | "int" | "float";
	desc: string;
	choices?: string[];
};

export type TracepressSource = {
	kind: "json" | "jsonl" | "claude_code" | "codex" | "harbor" | "atif" | "otel";
	path?: string;
	project?: string;
	limit?: number;
	table?: string;
};

export type TracepressMapSpec = {
	signature?: string;
	instructions?: string;
	model?: string;
	fields?: TracepressField[];
	inputs?: string[];
};

export type TracepressReduceSpec = {
	signature: string;
	instructions?: string;
	model?: string;
};

export type TracepressArgs = {
	source?: TracepressSource;
	rows?: unknown[];
	levels?: string[];
	map?: TracepressMapSpec;
	groupBy?: string | string[];
	reduce?: TracepressReduceSpec;
	script?: string;
	defaultModel?: string;
	out?: string;
	timeoutMs?: number;
};

const expandHome = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

async function keychainSecret(service: string): Promise<string | undefined> {
	try {
		const { stdout } = await execFileAsync("security", ["find-generic-password", "-s", service, "-w"], { timeout: 2500 });
		const val = stdout.trim();
		return val || undefined;
	} catch {
		return undefined;
	}
}

async function buildEnv(): Promise<NodeJS.ProcessEnv> {
	const env: NodeJS.ProcessEnv = { ...process.env, TRACEPRESS_TELEMETRY: "0" };
	const [gem, ts] = await Promise.all([
		env.GEMINI_API_KEY ? Promise.resolve(env.GEMINI_API_KEY) : keychainSecret(installation.geminiWork),
		env.TYPESAFE_API_KEY ? Promise.resolve(env.TYPESAFE_API_KEY) : keychainSecret("typesafe"),
	]);
	if (gem) env.GEMINI_API_KEY = gem;
	if (ts) env.TYPESAFE_API_KEY = ts;
	return env;
}

export function buildRunnerPython(): string {
	return `
import json, os, sys, time
from typing import Annotated, Literal
import pandas as pd
import dspy
from dspy.experimental import Choice, Noul
import tracepress as tp

cfg = json.load(open(sys.argv[1]))
out_path = sys.argv[2]
default_lm = cfg.get("defaultModel") or "${DEFAULT_LM}"
tp.configure(lm=default_lm)

def to_plain(v):
    if v is None or isinstance(v, (str, int, float, bool)):
        return v
    if hasattr(v, "value") and hasattr(v, "probability"):
        return {"value": to_plain(v.value), "probability": float(v.probability)}
    if hasattr(v, "value") and hasattr(v, "probabilities"):
        return {"value": to_plain(v.value), "probabilities": {str(k): float(p) for k, p in v.probabilities.items()}}
    if isinstance(v, dict):
        return {str(k): to_plain(val) for k, val in v.items()}
    if isinstance(v, (list, tuple)):
        return [to_plain(x) for x in v]
    return str(v)

def row_to_dict(r):
    d = {}
    if getattr(r, "key", None):
        for k, v in r.key:
            d[str(k)] = to_plain(v)
    data = getattr(r, "data", None)
    if isinstance(data, dict):
        for k, v in data.items():
            d[str(k)] = to_plain(v)
    else:
        for k in dir(r):
            if k.startswith("_") or k in ("key", "data"):
                continue
            val = getattr(r, k)
            if not callable(val):
                d[k] = to_plain(val)
    return d

t0 = time.time()
stages = []
stats = {}

if cfg.get("script"):
    ns = {"tp": tp, "dspy": dspy, "pd": pd, "Choice": Choice, "Noul": Noul, "Annotated": Annotated, "Literal": Literal, "json": json, "os": os, "cfg": cfg}
    exec(compile(cfg["script"], "<tracepress-script>", "exec"), ns)
    raw_rows = ns.get("result", ns.get("rows", []))
    if hasattr(raw_rows, "collect"):
        raw_rows = raw_rows.collect()
    if isinstance(raw_rows, list) and raw_rows and not isinstance(raw_rows[0], dict):
        raw_rows = [row_to_dict(r) for r in raw_rows]
    stats["last_run"] = str(tp.last_run())
    stages.append("script")
    out_rows = to_plain(raw_rows) if isinstance(raw_rows, list) else [to_plain(raw_rows)]
else:
    src_cfg = cfg.get("source")
    rows_input = cfg.get("rows")
    if rows_input is not None:
        df = pd.DataFrame(rows_input)
        levels = cfg.get("levels") or []
        if not levels:
            if "_idx" not in df.columns:
                df.insert(0, "_idx", [str(i) for i in range(len(df))])
            levels = ["_idx"]
        tbl = tp.from_pandas(df, levels=levels)
        stages.append(f"rows({len(df)})")
    elif src_cfg:
        kind = src_cfg["kind"]
        path = os.path.expanduser(src_cfg["path"]) if src_cfg.get("path") else None
        if kind in ("json", "jsonl"):
            if kind == "jsonl":
                recs = [json.loads(line) for line in open(path) if line.strip()]
            else:
                recs = json.load(open(path))
                if isinstance(recs, dict) and "runs" in recs:
                    recs = recs["runs"]
            df = pd.DataFrame(recs)
            levels = cfg.get("levels") or []
            if not levels:
                if "_idx" not in df.columns:
                    df.insert(0, "_idx", [str(i) for i in range(len(df))])
                levels = ["_idx"]
            tbl = tp.from_pandas(df, levels=levels)
            stages.append(f"{kind}({len(df)})")
        else:
            reader = getattr(tp.read, kind)
            kw = {}
            if src_cfg.get("project"): kw["project"] = src_cfg["project"]
            if src_cfg.get("limit") is not None: kw["limit"] = int(src_cfg["limit"])
            src_obj = reader(path, **kw) if path else reader(**kw)
            tname = src_cfg.get("table") or "steps"
            tbl = src_obj.table(tname) if hasattr(src_obj, "table") else getattr(src_obj, tname)
            stages.append(f"read.{kind}.{tname}")
    else:
        raise ValueError("tracepress requires either rows, source, or script")

    map_cfg = cfg.get("map")
    if map_cfg:
        fields = map_cfg.get("fields") or []
        if fields:
            in_cols = map_cfg.get("inputs") or [c for c in tbl.schema.columns.keys()]
            ns_sig = {"__annotations__": {}}
            for col in in_cols:
                ns_sig["__annotations__"][col] = object
                ns_sig[col] = dspy.InputField()
            sys1_only = True
            for f in fields:
                ft = f["type"]
                fname = f["name"]
                desc = f.get("desc", fname)
                if ft == "noul":
                    ns_sig["__annotations__"][fname] = Noul
                elif ft == "choice":
                    choices = tuple(f.get("choices") or ["yes", "no"])
                    ns_sig["__annotations__"][fname] = Annotated[Literal[choices], Choice]
                else:
                    sys1_only = False
                    py_t = {"str": str, "bool": bool, "int": int, "float": float}.get(ft, str)
                    ns_sig["__annotations__"][fname] = py_t
                ns_sig[fname] = dspy.OutputField(desc=desc)
            sig = type("TraceMapSig", (dspy.Signature,), ns_sig)
            if map_cfg.get("instructions"):
                sig.__doc__ = map_cfg["instructions"]
            m_lm = map_cfg.get("model") or ("${DEFAULT_SYS1_LM}" if sys1_only else default_lm)
            tbl = tbl.lm_map(sig, lm=m_lm)
            stages.append(f"lm_map({m_lm})")
        elif map_cfg.get("signature"):
            m_lm = map_cfg.get("model") or default_lm
            kw = {"lm": m_lm}
            if map_cfg.get("instructions"): kw["instructions"] = map_cfg["instructions"]
            tbl = tbl.lm_map(map_cfg["signature"], **kw)
            stages.append(f"lm_map({m_lm})")

    gb = cfg.get("groupBy")
    red_cfg = cfg.get("reduce")
    if red_cfg:
        if gb:
            cols = [gb] if isinstance(gb, str) else list(gb)
            grouped = tbl.group_by(*cols)
            stages.append(f"group_by({','.join(cols)})")
        else:
            grouped = tbl.group_by()
            stages.append("group_by(all)")
        r_lm = red_cfg.get("model") or default_lm
        kw = {"lm": r_lm}
        if red_cfg.get("instructions"): kw["instructions"] = red_cfg["instructions"]
        tbl = grouped.lm_reduce(red_cfg["signature"], **kw)
        stages.append(f"lm_reduce({r_lm})")

    collected = tbl.collect()
    stats["last_run"] = str(tp.last_run())
    out_rows = [row_to_dict(r) for r in collected]

elapsed_ms = round((time.time() - t0) * 1000, 1)
if cfg.get("out"):
    save_p = os.path.expanduser(cfg["out"])
    os.makedirs(os.path.dirname(save_p) or ".", exist_ok=True)
    open(save_p, "w").write(json.dumps({"stages": stages, "stats": stats, "elapsedMs": elapsed_ms, "rows": out_rows}, indent=2))

payload = {
    "stages": stages,
    "stats": stats,
    "elapsedMs": elapsed_ms,
    "rowCount": len(out_rows),
    "truncated": len(out_rows) > ${MAX_RETURN_ROWS},
    "rows": out_rows[:${MAX_RETURN_ROWS}],
}
open(out_path, "w").write(json.dumps(payload))
`;
}

export async function runTracepress(args: TracepressArgs) {
	const dir = mkdtempSync(join(tmpdir(), "log-tp-"));
	const cfgPath = join(dir, "cfg.json");
	const pyPath = join(dir, "run.py");
	const outPath = join(dir, "out.json");
	try {
		const normalized: TracepressArgs = {
			...args,
			out: args.out ? expandHome(args.out) : undefined,
			source: args.source ? { ...args.source, path: args.source.path ? expandHome(args.source.path) : undefined } : undefined,
		};
		writeFileSync(cfgPath, JSON.stringify(normalized));
		writeFileSync(pyPath, buildRunnerPython());
		const env = await buildEnv();
		const timeout = Math.min(Math.max(args.timeoutMs ?? DEFAULT_TIMEOUT_MS, 5_000), MAX_TIMEOUT_MS);
		await execFileAsync(UV_BIN, ["run", "--with", "tracepress", "--with", "pandas", "python3", pyPath, cfgPath, outPath], {
			env,
			timeout,
			maxBuffer: 20 * 1024 * 1024,
		});
		return JSON.parse(readFileSync(outPath, "utf8")) as {
			stages: string[];
			stats: Record<string, string>;
			elapsedMs: number;
			rowCount: number;
			truncated: boolean;
			rows: any[];
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export const tracepressTool = () =>
	defineTool({
		name: "tracepress",
		subject: (args: any, outcome?: any) => {
			const out: Record<string, string | number | string[]> = {};
			if (args?.source?.kind) out.source = String(args.source.kind);
			if (args?.source?.path) out.path = String(args.source.path).slice(0, 100);
			if (args?.script) out.mode = "script";
			if (Array.isArray(outcome?.structuredOutput?.stages)) out.stages = outcome.structuredOutput.stages;
			if (typeof outcome?.structuredOutput?.rowCount === "number") out.rows = outcome.structuredOutput.rowCount;
			return out;
		},
		description:
			"Run cached, lineage-tracked TracePress (Ziems/tracepress) map/reduce/fold pipelines over agent traces (JSON/JSONL, in-memory JS rows, Claude Code, Codex, Harbor, ATIF, OTLP) with native TypeSafe Jev (System One Noul/Choice) and frontier LMs. Pass either declarative { source | rows, levels?, map?, groupBy?, reduce?, out? } or a custom Python { script } setting `result` (with `tp`, `dspy`, `pd`, `Choice`, `Noul` pre-imported and API keys injected).",
		parameters: obj({
			source: opt(obj({
				kind: str({ description: "Trace source: json | jsonl | claude_code | codex | harbor | atif | otel" }),
				path: opt(str({ description: "File or directory path (supports ~/...)" })),
				project: opt(str({ description: "Optional project filter for claude_code / codex" })),
				limit: opt(num({ description: "Optional session/trace limit" })),
				table: opt(str({ description: "Table to read from built-in source (default 'steps'; e.g. 'sessions', 'trials', 'tool_calls')" })),
			})),
			rows: opt(arr(unknown(), { description: "In-memory JS array of trace rows (piped from tools.sql or tools.read)" })),
			levels: opt(arr(str(), { description: "Key column names for rows/json tables (outermost first, e.g. ['run_id'])" })),
			map: opt(obj({
				signature: opt(str({ description: "DSPy signature string for lm_map (e.g. 'steps, deliverable -> summary, failure_mode')" })),
				instructions: opt(str({ description: "Optional instructions for lm_map" })),
				model: opt(str({ description: "Model string (e.g. 'typesafe:jev-latest', 'gemini/gemini-4-helium')" })),
				inputs: opt(arr(str(), { description: "Input columns when using structured `fields`" })),
				fields: opt(arr(obj({
					name: str(),
					type: str({ description: "noul | choice | str | bool | int | float" }),
					desc: str(),
					choices: opt(arr(str())),
				}), { description: "Typed output fields; noul/choice fields auto-use typesafe:jev-latest unless model is overridden" })),
			})),
			groupBy: opt(unknown({ description: "Column name or string[] to group by before reduce" })),
			reduce: opt(obj({
				signature: str({ description: "DSPy signature string for lm_reduce" }),
				instructions: opt(str({ description: "Optional instructions for lm_reduce" })),
				model: opt(str({ description: "Model string for reduce (default gemini/gemini-4-helium)" })),
			})),
			script: opt(str({ description: "Custom Python TracePress script (tp, dspy, pd, Choice, Noul available); assign output to `result`" })),
			defaultModel: opt(str({ description: "Default LM for TracePress (default gemini/gemini-4-helium)" })),
			out: opt(str({ description: "Optional path to save full JSON output to disk" })),
			timeoutMs: opt(num({ description: "Optional timeout in ms (default 120000, max 300000)" })),
		}),
		structuredOutputSchema: {
			type: "object",
			properties: {
				stages: { type: "array", items: { type: "string" } },
				stats: { type: "object" },
				elapsedMs: { type: "number" },
				rowCount: { type: "number" },
				truncated: { type: "boolean" },
				rows: { type: "array" },
			},
		},
		callers: ["tools"],
		execute: async (args) => {
			const res = await runTracepress(args as TracepressArgs);
			const text = `tracepress [${res.stages.join(" -> ")}]: ${res.rowCount} rows in ${res.elapsedMs} ms (${res.stats.last_run ?? ""})`;
			return { content: [{ type: "text" as const, text }], structuredOutput: res };
		},
	});
