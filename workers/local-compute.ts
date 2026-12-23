// Local & mbp (96 GB M3 the user) zero-token compute ergonomics over llama.cpp (no Ollama) + Rex native tunnels.
// CLI:
//   bun workers/local-compute.ts status
//   bun workers/local-compute.ts serve [MODEL_OR_PATH] [--host mini|mbp] [--port 8080] [--ctx 32768]
//   bun workers/local-compute.ts tunnel [--host mbp] [--local-port 8081] [--remote-port 8080]
//   bun workers/local-compute.ts run "<prompt>" [--url URL] [--model NAME] [--name NAME] [--todo ID] [--from THREAD]
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { putJobRun } from "../server/runs.ts";

export type LocalModel = { name: string; path: string; sizeGb: number };
export type EndpointStatus = { label: string; url: string; reachable: boolean; models: string[]; error?: string };
export type ComputeStatus = {
	llamaServerBin: string | null;
	models: LocalModel[];
	endpoints: EndpointStatus[];
	mbpRex: { reachable: boolean; version?: string; error?: string };
};

const HOME = homedir();
const LOG_HOME = process.env.REXCEL_HOME || process.env.LOG_HOME || join(HOME, ".log");
const REXCEL = new URL("../rexcel", import.meta.url).pathname;
const MODEL_DIRS = [join(LOG_HOME, "models"), join(HOME, "Models")];
const DEFAULT_ENDPOINTS = [
	{ label: "mbp-tunnel", url: "http://127.0.0.1:8081" },
	{ label: "mini-local", url: "http://127.0.0.1:8080" },
];

const execOut = (cmd: string, args: string[], timeout = 3000): Promise<{ ok: boolean; out: string }> =>
	new Promise((resolve) =>
		execFile(cmd, args, { timeout, maxBuffer: 2 << 20 }, (err, stdout, stderr) =>
			resolve({ ok: !err, out: `${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim() }),
		),
	);

export function listLocalModels(dirs: string[] = MODEL_DIRS): LocalModel[] {
	const out: LocalModel[] = [];
	const seen = new Set<string>();
	for (const d of dirs) {
		if (!existsSync(d)) continue;
		for (const name of readdirSync(d)) {
			if (!name.endsWith(".gguf")) continue;
			const p = join(d, name);
			if (seen.has(p)) continue;
			seen.add(p);
			try {
				const st = statSync(p);
				if (st.isFile()) out.push({ name, path: p, sizeGb: Math.round((st.size / 1e9) * 100) / 100 });
			} catch {}
		}
	}
	return out.sort((a, b) => b.sizeGb - a.sizeGb);
}

export async function probeEndpoint(label: string, url: string, timeoutMs = 1500): Promise<EndpointStatus> {
	const base = url.replace(/\/+$/, "");
	const target = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
	const ac = new AbortController();
	const t = setTimeout(() => ac.abort(), timeoutMs);
	try {
		const r = await fetch(target, { signal: ac.signal });
		if (!r.ok) return { label, url: base, reachable: false, models: [], error: `HTTP ${r.status}` };
		const j = (await r.json()) as { data?: Array<{ id?: string }> };
		const models = (j.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
		return { label, url: base, reachable: true, models };
	} catch (e: unknown) {
		return { label, url: base, reachable: false, models: [], error: e instanceof Error ? e.message : String(e) };
	} finally {
		clearTimeout(t);
	}
}

export async function probeLocalCompute(): Promise<ComputeStatus> {
	const [whichBin, mbpRes, ...endpoints] = await Promise.all([
		execOut("/usr/bin/which", ["llama-server"], 1500),
		execOut("rex", ["-S", "mbp", "server", "status", "--timeout", "2s"], 3000),
		...DEFAULT_ENDPOINTS.map((e) => probeEndpoint(e.label, e.url)),
	]);
	const bin = whichBin.ok && whichBin.out ? whichBin.out.split("\n")[0] : existsSync("/opt/homebrew/bin/llama-server") ? "/opt/homebrew/bin/llama-server" : null;
	const ver = mbpRes.ok ? mbpRes.out.match(/^version:\s*(.+)$/m)?.[1]?.trim() : undefined;
	return {
		llamaServerBin: bin,
		models: listLocalModels(),
		endpoints,
		mbpRex: mbpRes.ok ? { reachable: true, version: ver } : { reachable: false, error: mbpRes.out.split("\n")[0] || "unreachable" },
	};
}

export function resolveModelPath(spec?: string, dirs: string[] = MODEL_DIRS): string | undefined {
	const models = listLocalModels(dirs);
	if (!spec) return models[0]?.path;
	if (existsSync(spec)) return spec;
	const low = spec.toLowerCase();
	return models.find((m) => m.name.toLowerCase() === low || m.name.toLowerCase().includes(low))?.path;
}

export function makeRunId(now = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `run-${stamp}-${randomBytes(3).toString("hex")}`;
}

export async function runLocalCompletion(opts: {
	prompt: string;
	url?: string;
	model?: string;
	name?: string;
	todo?: string;
	thread?: number;
	home?: string;
}): Promise<{ id: string; status: "DONE" | "FAILED"; content: string; tokens: number; wallMs: number; endpoint: string }> {
	const home = opts.home ?? LOG_HOME;
	let ep: EndpointStatus | undefined;
	if (opts.url) {
		ep = await probeEndpoint("custom", opts.url, 2500);
	} else {
		for (const cand of DEFAULT_ENDPOINTS) {
			const p = await probeEndpoint(cand.label, cand.url, 1500);
			if (p.reachable) {
				ep = p;
				break;
			}
		}
	}
	if (!ep || !ep.reachable) {
		throw new Error(
			`No reachable llama-server endpoint (checked ${opts.url ?? DEFAULT_ENDPOINTS.map((e) => `${e.label} ${e.url}`).join(", ")}). Start one with: rexcel local serve  or  rexcel local tunnel`,
		);
	}
	const model = opts.model || ep.models[0] || "local";
	const id = makeRunId();
	const started = Date.now();
	const logDir = join(home, "runs");
	mkdirSync(logDir, { recursive: true });
	const logPath = join(logDir, `${id}.log`);
	const base = ep.url.replace(/\/+$/, "");
	const chatUrl = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
	const place = ep.label === "mbp-tunnel" ? "mbp-tunnel" : "local";

	const writeRow = (status: string, extra: { ended?: number; result?: string; recordExtra?: Record<string, unknown> } = {}) => {
		const rec = {
			id,
			runner: "structured",
			name: opts.name ?? `local-${basename(model).slice(0, 28)}`,
			kind: "shell",
			model,
			place,
			endpoint: ep!.url,
			from: opts.thread !== undefined ? String(opts.thread) : undefined,
			todo: opts.todo,
			outcome: status,
			start: started,
			...(extra.ended !== undefined ? { end: extra.ended } : {}),
			...(extra.result !== undefined ? { result: extra.result } : {}),
			usage: { cost: 0, ...(typeof extra.recordExtra?.tokens === "number" ? { tokens: extra.recordExtra.tokens } : {}) },
			prompt: opts.prompt.slice(0, 500),
			...(extra.recordExtra ?? {}),
		};
		putJobRun(rec, home);
	};

	writeRow("running");
	writeFileSync(logPath, `[${new Date(started).toISOString()}] START ${id} (${place} · ${model} · ${chatUrl})\nPROMPT: ${opts.prompt}\n`);
	try {
		const res = await fetch(chatUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ model, messages: [{ role: "user", content: opts.prompt }], temperature: 0.2 }),
		});
		const ended = Date.now();
		if (!res.ok) {
			const errTxt = (await res.text()).slice(0, 400);
			writeFileSync(logPath, `\n[${new Date(ended).toISOString()}] FAILED HTTP ${res.status}: ${errTxt}\n`, { flag: "a" });
			writeRow("FAILED", { ended, result: `FAILED: HTTP ${res.status} ${errTxt.slice(0, 160)}` });
			return { id, status: "FAILED", content: errTxt, tokens: 0, wallMs: ended - started, endpoint: ep.url };
		}
		const j = (await res.json()) as {
			choices?: Array<{ message?: { content?: string } }>;
			usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
		};
		const content = String(j.choices?.[0]?.message?.content ?? "").trim();
		const tokens = Number(j.usage?.total_tokens ?? (j.usage?.prompt_tokens ?? 0) + (j.usage?.completion_tokens ?? 0));
		const firstLine = content.split("\n").find((l) => l.trim())?.trim().slice(0, 220) || "completed";
		writeFileSync(logPath, `\n[${new Date(ended).toISOString()}] DONE (${((ended - started) / 1000).toFixed(1)}s, ${tokens} tok, $0.00)\n${content}\n`, { flag: "a" });
		writeRow("DONE", {
			ended,
			result: `DONE: ${firstLine}`,
			recordExtra: { tokens, wallMs: ended - started, usage: { cost: 0, tokens } },
		});
		return { id, status: "DONE", content, tokens, wallMs: ended - started, endpoint: ep.url };
	} catch (e: unknown) {
		const ended = Date.now();
		const msg = e instanceof Error ? e.message : String(e);
		writeFileSync(logPath, `\n[${new Date(ended).toISOString()}] FAILED: ${msg}\n`, { flag: "a" });
		writeRow("FAILED", { ended, result: `FAILED: ${msg.slice(0, 200)}` });
		return { id, status: "FAILED", content: msg, tokens: 0, wallMs: ended - started, endpoint: ep.url };
	}
}

function parseFlag(args: string[], flag: string): string | undefined {
	const i = args.indexOf(flag);
	return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

async function main() {
	const [sub = "status", ...rest] = process.argv.slice(2);
	if (sub === "status") {
		const st = await probeLocalCompute();
		if (rest.includes("--json")) return void console.log(JSON.stringify(st, null, 2));
		console.log(`llama-server: ${st.llamaServerBin ?? "NOT FOUND (brew install llama.cpp)"}`);
		console.log(`mbp Rex:      ${st.mbpRex.reachable ? `online (${st.mbpRex.version ?? "ok"})` : `offline (${st.mbpRex.error})`}`);
		console.log("Endpoints (OpenAI-compatible, $0.00):");
		for (const e of st.endpoints) {
			console.log(`  ${e.label.padEnd(11)} ${e.url.padEnd(22)} ${e.reachable ? `UP (${e.models.join(", ") || "ready"})` : `down (${e.error})`}`);
		}
		console.log(`GGUF models (${st.models.length}):`);
		for (const m of st.models) console.log(`  ${m.sizeGb.toFixed(2).padStart(6)} GB  ${m.path}`);
		return;
	}
	if (sub === "serve") {
		const host = parseFlag(rest, "--host") ?? "mini";
		const port = parseFlag(rest, "--port") ?? "8080";
		const ctx = parseFlag(rest, "--ctx") ?? "32768";
		const spec = rest.find((a) => !a.startsWith("--") && a !== host && a !== port && a !== ctx);
		if (host === "mbp") {
			const modelArg = spec || "$HOME/Models/*.gguf";
			const cmd = `llama-server -m ${modelArg} --host 127.0.0.1 --port ${port} -ngl 99 --ctx-size ${ctx} --flash-attn on --metrics`;
			const r = await execOut("rex", ["-S", "mbp", "run", "--keep-open", "--label", "llama-mbp", "--", "sh", "-lc", cmd], 10_000);
			if (!r.ok) {
				console.error(`? mbp serve failed: ${r.out}`);
				process.exit(1);
			}
			console.log(`Started llama-server on mbp:${port}. Forward locally with: rexcel local tunnel --remote-port ${port}`);
			return;
		}
		const modelPath = resolveModelPath(spec);
		if (!modelPath) {
			console.error(`? no GGUF model found${spec ? ` matching '${spec}'` : ""} in ${MODEL_DIRS.join(", ")}`);
			process.exit(2);
		}
		const cmd = `llama-server -m '${modelPath.replace(/'/g, "'\\''")}' --host 127.0.0.1 --port ${port} -ngl 99 --ctx-size ${ctx} --flash-attn on --metrics`;
		const cels = await execOut(REXCEL, ["cels"], 5000);
		const anchor = cels.out.split("\n").find((l) => /^[01]*\.[01]*$/.test(l.trim()))?.trim();
		const target = anchor ? ["--beside", anchor] : [".0"];
		const r = await execOut(REXCEL, ["set", ...target, cmd, "--name", `llama-${port}`, "--detach"], 25_000);
		if (!r.ok) {
			console.error(`? local serve failed: ${r.out}`);
			process.exit(1);
		}
		console.log(`Started detached llama-server (${basename(modelPath)}) on http://127.0.0.1:${port}/v1 (block ${r.out.split("\n").at(-1)})`);
		return;
	}
	if (sub === "tunnel") {
		const host = parseFlag(rest, "--host") ?? "mbp";
		const lport = parseFlag(rest, "--local-port") ?? "8081";
		const rport = parseFlag(rest, "--remote-port") ?? "8080";
		const cmd = `rex forward -S ${host} -L 127.0.0.1:${lport}:127.0.0.1:${rport}`;
		const cels = await execOut(REXCEL, ["cels"], 5000);
		const anchor = cels.out.split("\n").find((l) => /^[01]*\.[01]*$/.test(l.trim()))?.trim();
		const target = anchor ? ["--beside", anchor] : [".0"];
		const r = await execOut(REXCEL, ["set", ...target, cmd, "--name", `tunnel-${host}-${lport}`, "--detach"], 25_000);
		if (!r.ok) {
			console.error(`? tunnel failed: ${r.out}`);
			process.exit(1);
		}
		console.log(`Started detached Rex tunnel ${host}:${rport} -> http://127.0.0.1:${lport}/v1 (block ${r.out.split("\n").at(-1)})`);
		return;
	}
	if (sub === "run") {
		const url = parseFlag(rest, "--url");
		const model = parseFlag(rest, "--model");
		const name = parseFlag(rest, "--name");
		const todo = parseFlag(rest, "--todo");
		const fromRaw = parseFlag(rest, "--from") ?? process.env.REXCEL_THREAD;
		const skip = new Set<number>();
		for (let i = 0; i < rest.length; i++) {
			if (["--url", "--model", "--name", "--todo", "--from"].includes(rest[i])) {
				skip.add(i);
				skip.add(i + 1);
			}
		}
		const prompt = rest.filter((_, i) => !skip.has(i)).join(" ").trim();
		if (!prompt) {
			console.error('usage: rexcel local run "<prompt>" [--url URL] [--model NAME] [--name NAME] [--todo ID]');
			process.exit(2);
		}
		const res = await runLocalCompletion({ prompt, url, model, name, todo, thread: fromRaw ? Number(fromRaw) : undefined });
		console.log(`${res.id} ${res.status} (${(res.wallMs / 1000).toFixed(1)}s, ${res.tokens} tok, $0.00 via ${res.endpoint})\n${res.content}`);
		process.exit(res.status === "DONE" ? 0 : 1);
	}
	console.error("usage: rexcel local [status|serve|tunnel|run]");
	process.exit(2);
}

if (import.meta.main) void main();
