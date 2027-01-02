import { observe } from "../server/observe.ts";
import { defineTool, defineExtension, wrapTool } from "@earendil-works/pi-durable";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { byteLen } from "../server/codemode-calls.ts";
import { conf, SCHEMA } from "../server/config.ts";
export { createLlmQuery, LLM_QUERY_TOOL } from "./llm-query.ts";

// Code mode: the model may write one JavaScript script that calls these same tools (await tools.bash({ command }), ...)
// in a QuickJS sandbox, so a fan-out over many cels or files returns a few lines instead of every output. Scripts
// survive a restart: each result a script got is journaled and replayed, and its unfinished calls follow their own
// replay policy. Only `read` may rerun after a crash (reading again is side-effect-free); `write`, `edit`, and `bash`
// may not (a replayed write would overwrite intervening edits, an edit apply twice, a command act twice), so an
// interrupted one is reported to the script, or the model, as interrupted. todo is replay-safe already.
export const observeTool = defineTool({
	name: "observe", callers: ["tools"], replay: "safe",
	description: "Live Log snapshot (prefer over shell polling): omit all for default snapshot, or select threads/workers (true for active/blocked/recent, or up to 8 IDs), release (git/live SHA), congestion (counts + blockedIds/askIds), orphans, mail (bounded read-only mailbox summary, no bodies). Check partial.",
	parameters: { type: "object", additionalProperties: false, properties: {
		threads: { anyOf: [{ type: "boolean" }, { type: "array", maxItems: 8, items: { type: "integer" } }] },
		workers: { anyOf: [{ type: "boolean" }, { type: "array", maxItems: 8, items: { type: "string" } }] },
		release: { type: "boolean" }, congestion: { type: "boolean" }, orphans: { type: "boolean" },
		mail: { type: "boolean" },
	} },
	structuredOutputSchema: { type: "object", additionalProperties: true },
	execute: async (args, api, context) => {
		// Never widen a restricted tool set to include cross-thread or filesystem metadata.
		const enabled = new Set((await api.agent(context)).callable.map(t => t.name));
		if (!enabled.has("sql") || !enabled.has("bash")) throw new Error("observe requires local SQL and bash access");
		const structuredOutput = observe(args);
		return { structuredOutput, output: [{ type: "text", text: JSON.stringify(structuredOutput) }] };
	},
});

const READ_FILE_DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const READ_FILE_HARD_MAX_BYTES = 16 * 1024 * 1024;

// Non-truncating file / JSON loader for codemode scripts (avoids tools.read's 50KB/2000-line truncation breaking JSON.parse).
export const readFileTool = defineTool({
	name: "read_file",
	callers: ["tools"],
	replay: "safe",
	description:
		"Non-truncating file/JSON reader for codemode scripts (up to 16 MiB, default 4 MiB). Pass `json: true` to parse JSON on the host into `{ path, bytes, data }` without hitting tools.read's 50KB/2000-line cliff.",
	parameters: {
		type: "object",
		additionalProperties: false,
		required: ["path"],
		properties: {
			path: { type: "string", description: "File path (absolute, relative, or ~/...)." },
			json: { type: "boolean", description: "When true, parse as JSON and return `{ path, bytes, data }`." },
			maxBytes: { type: "number", description: "Explicit byte limit (default 4 MiB, max 16 MiB). Throws instead of silently truncating if larger." },
		},
	},
	structuredOutputSchema: { type: "object", additionalProperties: true },
	execute: async (args: any) => {
		const rawPath = typeof args?.path === "string" ? args.path.trim() : "";
		if (!rawPath) throw new Error("read_file: path is required.");
		const resolvedPath = rawPath.startsWith("~/") ? join(homedir(), rawPath.slice(2)) : resolve(rawPath);
		const limit =
			typeof args?.maxBytes === "number" && Number.isFinite(args.maxBytes) && args.maxBytes > 0
				? Math.min(READ_FILE_HARD_MAX_BYTES, Math.floor(args.maxBytes))
				: READ_FILE_DEFAULT_MAX_BYTES;
		const st = statSync(resolvedPath);
		if (!st.isFile()) throw new Error(`read_file: not a regular file: ${resolvedPath}`);
		if (st.size > limit) {
			throw new Error(
				`read_file: ${resolvedPath} is ${st.size.toLocaleString("en-US")} bytes (over ${limit.toLocaleString("en-US")}-byte limit). Pass a larger maxBytes (up to 16 MiB) or stream via bash/sql instead of truncating.`,
			);
		}
		const text = readFileSync(resolvedPath, "utf8");
		if (args?.json === true) {
			let data: any;
			try {
				data = JSON.parse(text);
			} catch (e: any) {
				throw new Error(`read_file: JSON parse failed for ${resolvedPath} (${st.size} bytes): ${e?.message ?? e}`);
			}
			const structuredOutput = { path: resolvedPath, bytes: st.size, data };
			return { structuredOutput, output: [{ type: "text" as const, text: JSON.stringify(structuredOutput) }] };
		}
		const lines = text.length === 0 ? 0 : text.split("\n").length;
		const structuredOutput = { path: resolvedPath, bytes: st.size, lines, text };
		return { structuredOutput, output: [{ type: "text" as const, text }] };
	},
});

export const replaySafe = defineExtension({
	name: "replay",
	tools: [observeTool, readFileTool],
	wraps: ["read"].map((name) => wrapTool({ name } as any, (tool: any) => ({ ...tool, replay: "safe" }))),
});

// Context-boundary membrane for direct top-level tool calls (nested calls inside codemode keep full output out of
// context — up to 1 MiB for bash — so scripts can filter without extra round-trips).
// Byte/line/time caps are codemode.bashInlineBytes, codemode.bashInlineLines, codemode.readInlineBytes,
// codemode.readInlineLines and codemode.bashTimeoutSec in server/config.ts, read live.
export const CODEMODE_MODEL_CONCURRENCY_DEFAULT = SCHEMA["codemode.modelConcurrency"].default;
export const CODEMODE_MODEL_CONCURRENCY_MAX = SCHEMA["codemode.modelConcurrency"].max;

export const codemodeModelConcurrency = (raw = process.env.LOG_CODEMODE_MODEL_CONCURRENCY): number => {
	const base = conf("codemode.modelConcurrency");
	const n = raw !== undefined && raw.trim() !== "" ? Number(raw) : base;
	if (!Number.isFinite(n)) return base;
	return Math.max(1, Math.min(CODEMODE_MODEL_CONCURRENCY_MAX, Math.floor(n)));
};
export const codemodeMaxOutputTokens = (): number => conf("codemode.maxOutputTokens");

export const capTail = (text: string, maxBytes = conf("codemode.bashInlineBytes"), maxLines = conf("codemode.bashInlineLines")) => {
	const lines = text.split("\n");
	let out = lines.length > maxLines ? lines.slice(-maxLines).join("\n") : text;
	if (Buffer.byteLength(out, "utf8") > maxBytes) {
		const slice = out.slice(-maxBytes);
		const nl = slice.indexOf("\n");
		out = nl >= 0 && nl < slice.length - 1 ? slice.slice(nl + 1) : slice;
	}
	return { text: out, truncated: out.length < text.length, totalBytes: Buffer.byteLength(text, "utf8"), totalLines: lines.length };
};

export const capHead = (text: string, maxBytes = conf("codemode.readInlineBytes"), maxLines = conf("codemode.readInlineLines")) => {
	const lines = text.split("\n");
	const kept: string[] = [];
	let bytes = 0;
	for (let i = 0; i < lines.length && i < maxLines; i++) {
		const b = Buffer.byteLength(lines[i], "utf8") + (i ? 1 : 0);
		if (kept.length > 0 && bytes + b > maxBytes) break;
		kept.push(lines[i]);
		bytes += b;
	}
	const out = kept.join("\n");
	return { text: out, truncated: kept.length < lines.length, shownLines: kept.length, totalLines: lines.length };
};

// A thread's bash stops at codemode.bashTimeoutSec whatever timeout it asks for: the user's message waits behind a running tool
// And an unbounded grep held main for 2.4 h. Longer work goes to a durable job.
export const bashCap = defineExtension({
	name: "bash-cap",
	wraps: [
		wrapTool({ name: "bash" } as any, (tool: any) => ({
			...tool,
			description: `${tool.description ?? ""} Inline commands block this thread for up to ${conf("codemode.bashTimeoutSec")}s; submit long work via rexcel.`,
			subject: (args: any): Record<string, string> => {
				const raw = typeof args?.command === "string" ? args.command : "";
				const line =
					raw
						.split("\n")
						.map((l: string) => l.trim())
						.find((l: string) => l && !l.startsWith("#") && !/^export\s+PATH=/.test(l) && !/^cd\s+\S+$/.test(l)) ??
					raw.trim();
				return { command: line.slice(0, 160) };
			},
			execute: async (args: Record<string, any>, api: any, context: any) => {
				const cap = conf("codemode.bashTimeoutSec");
				const timeout = Math.min(args?.timeout ?? cap, cap);
				try {
					const res = await tool.execute({ ...args, timeout }, api, context);
					if (api?.caller !== "tools" && typeof res?.structuredOutput?.output === "string") {
						const raw: string = res.structuredOutput.output;
						const maxBytes = conf("codemode.bashInlineBytes"), maxLines = conf("codemode.bashInlineLines");
						const capped = capTail(raw, maxBytes, maxLines);
						if (capped.truncated) {
							let spill = res.structuredOutput.fullOutputPath as string | undefined;
							if (!spill) {
								try {
									spill = join(tmpdir(), `log-bash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`);
									writeFileSync(spill, raw, "utf8");
								} catch {
									spill = undefined;
								}
							}
							const msg = `Inline bash output capped to ${maxLines} lines / ${Math.round(maxBytes / 1000)}KB (${capped.totalLines} lines, ${capped.totalBytes} bytes total).${spill ? ` Full output: ${spill} — inspect with codemode or read.` : " Use codemode to filter large output out of context."}`;
							return {
								...res,
								output: [{ type: "text", text: capped.text }],
								diagnostics: [...(res.diagnostics ?? []), { severity: "info", code: "inline_cap", message: msg }],
							};
						}
					}
					return res;
				} catch (e: unknown) {
					const msg = e instanceof Error ? e.message : String(e);
					if (!/timed out/.test(msg)) throw e;
					throw new Error(`${msg}. Check partial results and active jobs before retrying. Submit remaining work with rexcel run 'command' --key STAGE-VERSION. Add --heavy for CPU-intensive jobs.`);
				}
			},
		})),
		wrapTool({ name: "read" } as any, (tool: any) => ({
			...tool,
			execute: async (args: Record<string, any>, api: any, context: any) => {
				const res = await tool.execute(args, api, context);
				if (api?.caller !== "tools" && args?.limit === undefined && Array.isArray(res?.output) && res.output.length === 1 && res.output[0]?.type === "text") {
					const raw: string = res.output[0].text;
					const maxBytes = conf("codemode.readInlineBytes");
					const capped = capHead(raw, maxBytes);
					if (capped.truncated) {
						const start = Math.max(1, Number(args?.offset ?? 1));
						const end = start + capped.shownLines - 1;
						const msg = `Inline read capped to ${capped.shownLines} lines / ${Math.round(maxBytes / 1000)}KB (showing lines ${start}-${end}). Use offset=${end + 1} with limit, or tools.read inside codemode to filter out of context.`;
						return {
							...res,
							output: [{ type: "text", text: capped.text }],
							diagnostics: [...(res.diagnostics ?? []), { severity: "info", code: "inline_cap", message: msg }],
						};
					}
				}
				if (api?.caller === "tools" && Array.isArray(res?.output)) {
					const txt = res.output.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("\n");
					if (/\[Showing lines \d+-\d+ of \d+|output truncated|Use offset=\d+/i.test(txt)) {
						return {
							...res,
							diagnostics: [
								...(res.diagnostics ?? []),
								{
									severity: "info",
									code: "read_truncated",
									message: "tools.read truncated this file; for untruncated reads or JSON.parse inside codemode, use `await tools.read_file({ path, json: true })`.",
								},
							],
						};
					}
				}
				return res;
			},
		})),
	],
});

export const SYS1_CAPABILITY_SPEC = [
	"System One (`models.classify`): zero-output-token, single-prefill typed evaluator (`state` + named `questions` -> calibrated `answers`). It does not generate free-form text or drive control flow; your script owns loops, branching, composition, and side effects while System One supplies calibrated judgments over unstructured text and images faster than an LLM.",
	"- `state`: any structured JSON object (multi-record trees, pairs to compare) and/or `images` (multi-image supported; e.g. up to 32/req on Clef-2, 262k multimodal tokens on Gemini Decision 2). Point questions at nested fields via backticked dot/index paths (e.g. `items[0].body`).",
	"- Exact `answers[id]` return shapes (do NOT guess field names):",
	"  - `bool` -> `{ type: \"bool\", probability: number }` (calibrated P(true) in `[0,1]`; use `.probability`, NEVER `.probabilities.true`).",
	"  - `choice` -> `{ type: \"choice\", choice: string, probabilities: Record<string, number>, confidence: number }` (act on `.probabilities[ans.choice]`).",
	"  - `score` -> `{ type: \"score\", score: number, confidence: number }` (**0-indexed** `0..criteria.length-1` in `.score`).",
	"  - Backends outside the core schema may also expose spatial `box`/`boxes` (`jev-1.16.0`, `d1-2B`), `estimate` (median + [p10, p90]), or `read` (calibrated span extraction).",
	"- System Two (`tools.llm_query` / `models.complete`): returns an object `{ text, parsed?, thinking?, model, stopReason, errorMessage?, usage?, budget? }`. When `json: true`, read `r.parsed` directly (NEVER call `JSON.parse(r)`). Pass `softBudget: true` for checkpoint-safe budget returns.",
	"- Image generation: call `models.getAvailableOfType(\"image\")` (includes Gemini `gemini-nano-banana-3`, `gemini-3.1-flash-image`, `gemini-3-pro-image`) + `models.generateImages(model, { input }, { aspectRatio?, size? })`; show outputs in chat with `image(block)`.",
	"- Untruncated file/JSON reads: `tools.read` caps at 50KB/2000 lines; for manifests or large JSON inside codemode, use `await tools.read_file({ path, json: true })`.",
	"- Per-block UI display hint (optional line 1-2 comment): `// @show: both | diagram | code | none` (or `\"show\"` in `// @options:`). Use `none` for routine plumbing (git, tests, builds, quick file reads) so the chat stays clean; use `diagram` or `both` when the dataflow, SQL plan, or model orchestration is worth visualizing; user toggles always override.",
].join("\n");

// Zero-latency (<2ms) static pre-flight validator for codemode scripts: catches syntax/escaping errors,
// known wrong tool argument keys, SQL `entries` column typos, and classify/llm_query return-shape traps
// BEFORE booting QuickJS or spending API latency/money. Conservative rules only (zero false positives).
export const preflightCodemode = (code: string): { ok: true } | { ok: false; errors: string[] } => {
	const errors: string[] = [];
	const src = typeof code === "string" ? code : "";

	// 1. Parse-only JS syntax check (never executes).
	try {
		new vm.Script(`async function __codemode_preflight__() {\n${src}\n}`, { filename: "codemode.js" });
	} catch (e: any) {
		const msg = e instanceof Error ? e.message : String(e);
		const lineMatch = /codemode\.js:(\d+)/.exec(String(e?.stack ?? ""));
		const rawLine = lineMatch ? Math.max(1, Number(lineMatch[1]) - 1) : undefined;
		const snippet = rawLine ? src.split("\n")[rawLine - 1]?.trim().slice(0, 120) : undefined;
		errors.push(`SyntaxError${rawLine ? ` at line ${rawLine}` : ""}: ${msg}${snippet ? ` -> ${snippet}` : ""}`);
		return { ok: false, errors };
	}

	// 2. Known invalid tool argument keys (literal object calls).
	const argChecks: Array<[RegExp, string]> = [
		[/\btools\.keys\s*\(\s*\{[^}]*\blist\s*:/, "tools.keys({}) takes no 'list' field (call tools.keys({}) to list; valid fields: set, retire)."],
		[/\btools\.history\s*\(\s*\{[^}]*\bkinds\s*:/, "tools.history takes singular 'kind', not 'kinds' (valid: query, kind, from, to, before, limit, id, full, around, tail)."],
		[/\btools\.bash\s*\(\s*\{[^}]*\bcmd\s*:/, "tools.bash takes 'command', not 'cmd'."],
		[/\btools\.read\s*\(\s*\{[^}]*\b(file|filePath)\s*:/, "tools.read takes 'path', not 'file' or 'filePath'."],
		[/\btools\.sql\s*\(\s*\{[^}]*\bsql\s*:/, "tools.sql takes 'query', not 'sql'."],
	];
	for (const [re, hint] of argChecks) {
		if (re.test(src)) errors.push(hint);
	}

	// 3. Common llm_query / models.classify return-shape traps.
	if (/\bJSON\.parse\s*\(\s*await\s+(?:tools\.llm_query|models\.complete)\s*\(/.test(src)) {
		errors.push("tools.llm_query / models.complete returns an object { text, parsed?, ... }, not a JSON string; pass `json: true` and read `r.parsed` (or `JSON.parse(r.text)`).");
	}
	if (/type\s*:\s*["']bool["']/.test(src) && /\.probabilities\.(true|false)\b/.test(src)) {
		errors.push("models.classify `bool` answers return `.probability` (number in [0,1]), NOT `.probabilities.true` or `.probabilities.false`.");
	}

	// 4. Common SQL `entries` schema mistakes (entries has ONLY: id, conversation_id, head, commit_seq, record).
	// Conservative: only checks direct SELECT ... FROM entries queries without CTEs (WITH) or JSON extraction.
	const sqlSelectRe = /\bSELECT\s+([\s\S]{1,220}?)\s+FROM\s+entries\b/gi;
	let m: RegExpExecArray | null;
	while ((m = sqlSelectRe.exec(src)) !== null) {
		const before = src.slice(Math.max(0, m.index - 40), m.index);
		if (/\bWITH\b/i.test(before)) continue;
		const selectList = m[1].replace(/'[^']*'/g, "''");
		if (/(?:^|,)\s*at\s*(?:,|$|\s+AS\b)/i.test(selectList)) {
			errors.push("SQL `entries` has no `at` column (and `at` is a DuckDB keyword); columns are (id, conversation_id, head, commit_seq, record). Use `json_extract(record, '$.data.at')`.");
		}
		if (/(?:^|,)\s*(?:kind|thread_id|role|content)\s*(?:,|$|\s+AS\b)/i.test(selectList)) {
			errors.push("SQL `entries` columns are ONLY (id, conversation_id, head, commit_seq, record); extract kind/role/text from JSON `record` (e.g. `json_extract_string(record, '$.kind')`).");
		}
	}

	return errors.length > 0 ? { ok: false, errors } : { ok: true };
};

// Appends the unified System One/Two/Image/Read specification and installs the zero-latency pre-flight validator on codemode.
export const sys1Description = defineExtension({
	name: "sys1-description",
	wraps: [
		wrapTool({ name: "codemode" } as any, (tool: any) => ({
			...tool,
			description: typeof tool.description === "string" && !tool.description.includes("System One (`models.classify`)")
				? `${tool.description}\n\n${SYS1_CAPABILITY_SPEC}`
				: tool.description,
			execute: async (args: any, api: any, context: any) => {
				if (typeof args?.code === "string") {
					const check = preflightCodemode(args.code);
					if (!check.ok) {
						throw new Error(`Codemode pre-flight check failed (0ms, no tool/API calls made):\n- ${check.errors.join("\n- ")}`);
					}
				}
				return tool.execute(args, api, context);
			},
		})),
	],
});

// Records the out-of-context output size of every nested codemode tool call (`api.caller === "tools"`)
// so the Context-Boundary Execution Strip shows exact out -> in byte compression even after pi-durable prunes temp docs.
const METERED_TOOLS = ["read", "write", "edit", "bash", "history", "memory", "standing", "keys", "todo", "job_submit", "artifact", "sql", "tracepress", "llm_query", "pi.codemode.models.classify"];
export const codemodeMeter = (
	record: (nestedCallId: string, outBytes: number) => void,
	recordSys1?: (nestedCallId: string, result: unknown) => void,
	recordSys2?: (nestedCallId: string, result: unknown) => void,
) =>
	defineExtension({
		name: "codemode-meter",
		wraps: METERED_TOOLS.map((name) =>
			wrapTool({ name } as any, (tool: any) => ({
				...tool,
				execute: async (args: any, api: any, context: any) => {
					const res = await tool.execute(args, api, context);
					const cid = (api as any)?.callId;
					if (api?.caller === "tools" && typeof cid === "string") {
						const payload = (res as any)?.structuredOutput ?? (res as any)?.content ?? res;
						const sz = byteLen(payload);
						record(cid, sz);
						if (name === "pi.codemode.models.classify" && recordSys1 && (res as any)?.structuredOutput) {
							recordSys1(cid, (res as any).structuredOutput);
						}
						if (name === "llm_query" && recordSys2 && (res as any)?.structuredOutput) {
							recordSys2(cid, (res as any).structuredOutput);
						}
					}
					return res;
				},
			})),
		),
	});
