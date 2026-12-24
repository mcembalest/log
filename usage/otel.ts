// Claude Code on the user's laptops reports its own calls here, through its built-in OpenTelemetry export (logs, OTLP
// http/json): POST /v1/logs. Each claude_code.api_request and claude_code.tool_result event becomes one line in
// log_state "cc-otel" (state.ts): { at, host, user, session, ev, model, cost, tokens, ms, tool, ok }. Never prompt or
// tool text: those attributes are dropped even if a laptop is set to send them. /v1/metrics and /v1/traces answer 200
// and keep nothing (set OTEL_METRICS_EXPORTER=none). Views: laptop-calls, laptop-cost (usage/views.sql).
// A laptop sends with, in ~/.claude/settings.json "env": CLAUDE_CODE_ENABLE_TELEMETRY=1, OTEL_LOGS_EXPORTER=otlp,
// OTEL_METRICS_EXPORTER=none, OTEL_EXPORTER_OTLP_PROTOCOL=http/json,
// OTEL_EXPORTER_OTLP_ENDPOINT=, OTEL_RESOURCE_ATTRIBUTES=host.name=<laptop name>.
import type { IncomingMessage, ServerResponse } from "node:http";
import { appendAll } from "../server/state.ts";

const BODY_MAX = 4 * 1024 * 1024;
const KEEP = new Set(["claude_code.api_request", "claude_code.tool_result", "claude_code.api_error"]);

type OtlpValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean };
type OtlpAttr = { key: string; value?: OtlpValue };
type OtlpLogRecord = { attributes?: OtlpAttr[]; timeUnixNano?: string | number };
type OtlpBody = { resourceLogs?: Array<{ resource?: { attributes?: OtlpAttr[] }; scopeLogs?: Array<{ logRecords?: OtlpLogRecord[] }> }> };

const val = (v?: OtlpValue): string | number | boolean | undefined =>
	v == null ? undefined : (v.stringValue ?? (v.intValue != null ? Number(v.intValue) : (v.doubleValue ?? v.boolValue)));
const attrs = (list?: OtlpAttr[]): Record<string, string | number | boolean | undefined> => Object.fromEntries((list ?? []).map((a) => [a.key, val(a.value)]));
const num = (x: unknown): number | undefined => (x == null || x === "" || Number.isNaN(Number(x)) ? undefined : Number(x));

// The kept lines of one OTLP logs body (exported for tests).
export const linesOf = (body?: OtlpBody) => {
	const out: Array<Record<string, unknown>> = [];
	for (const rl of body?.resourceLogs ?? []) {
		const r = attrs(rl.resource?.attributes);
		for (const sl of rl.scopeLogs ?? [])
			for (const lr of sl.logRecords ?? []) {
				const a = attrs(lr.attributes);
				const ev = a["event.name"] ? `claude_code.${String(a["event.name"]).replace(/^claude_code\./, "")}` : undefined;
				if (!ev || !KEEP.has(ev)) continue;
				const at = num(a["event.timestamp"] ? Date.parse(String(a["event.timestamp"])) : undefined) ?? Math.round(Number(lr.timeUnixNano ?? 0) / 1e6);
				out.push({
					at,
					host: r["host.name"] ?? r["host.id"] ?? "?",
					user: a["user.email"] ?? r["user.email"],
					session: a["session.id"],
					ev: ev.slice("claude_code.".length),
					model: a.model,
					cost: num(a.cost_usd),
					tokens: { input: num(a.input_tokens), output: num(a.output_tokens), cacheRead: num(a.cache_read_tokens), cacheWrite: num(a.cache_creation_tokens) },
					ms: num(a.duration_ms),
					tool: a.tool_name,
					ok: a.success === undefined ? undefined : a.success === true || a.success === "true",
				});
			}
	}
	return out;
};

export const handleOtel = async (req: IncomingMessage, res: ServerResponse, url: URL, { home }: { home?: string }): Promise<boolean> => {
	if (!url.pathname.startsWith("/v1/") || req.method !== "POST" || !["/v1/logs", "/v1/metrics", "/v1/traces"].includes(url.pathname)) return false;
	const chunks: Buffer[] = [];
	let n = 0;
	for await (const c of req) {
		const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
		n += buf.length;
		if (n > BODY_MAX) return res.writeHead(413).end(), true;
		chunks.push(buf);
	}
	if (url.pathname !== "/v1/logs") return res.writeHead(200, { "content-type": "application/json" }).end("{}"), true;
	if (!String(req.headers["content-type"] ?? "").includes("json")) return res.writeHead(415, { "content-type": "application/json" }).end('{"error":"send OTLP as http/json"}'), true;
	let body: OtlpBody;
	try {
		body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as OtlpBody;
	} catch {
		return res.writeHead(400).end(), true;
	}
	const lines = linesOf(body);
	if (lines.length) appendAll("cc-otel", lines, home);
	res.writeHead(200, { "content-type": "application/json" }).end("{}");
	return true;
};
