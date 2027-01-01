// Probe the Organigram MCP App against a synthetic Log on loopback. Never touches a real home, grant or instance data.
//
//   node --experimental-strip-types scripts/organigram-app-probe.ts [--advertise-apps] [--app-info] [--serve]
//
// Default: act as a host over HTTP in both negotiation eras (2025-11-25 initialize, 2026-07-28 per-request _meta) and
// print one JSON report that keeps three stages apart:
//   metadata: tools/list names ui://log/organigram; resources/list and resources/read give an MCP App document
//   render:   organigram_view returns a scene with a revision, plus text and SVG fallbacks
//   refresh:  since=<revision> answers unchanged; after a new synthetic entry the revision moves
// --advertise-apps  send the io.modelcontextprotocol/ui client capability (mimeTypes text/html;profile=mcp-app)
// --app-info        include the tool _meta, resource _meta and HTML size in the report
// --serve           keep the synthetic listener up and print its URL and a throwaway bearer token, for a pinned
//                   MCP Inspector on the same machine (Streamable HTTP, header Authorization: Bearer <token>)
// Passing here proves the server contract only. It is not proof that any particular host renders the app.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { listener } from "../server/scoped-mcp.ts";
import { APP_MIME, ORGANIGRAM_TOOL, ORGANIGRAM_URI } from "../server/mcp-organigram-app.ts";
import { CANARY, FIXTURE_ORGANS, fixtureDb, fixtureTree } from "../server/organigram-app/fixture.ts";

const flags = new Set(process.argv.slice(2));
for (const f of flags) if (!["--advertise-apps", "--app-info", "--serve"].includes(f)) { console.error("unknown flag " + f); process.exit(2); }
const home = mkdtempSync(tmpdir() + "/log-organigram-probe-");
const db = fixtureDb();
const token = randomBytes(32).toString("hex");
writeFileSync(home + "/mcp-grants.json", JSON.stringify([{ app: "probe-owner", tier: "principal-admin", sha256: createHash("sha256").update(token).digest("hex") }]), { mode: 0o600 });
process.env.LOG_MCP_APPS = "1";
const refuse = () => { throw new Error("probe: models, workers and messages are out of bounds"); };
const http = listener({ home, organigramOrgans: () => FIXTURE_ORGANS, harness: new Proxy({}, { get: refuse }), submitUser: refuse, note: refuse, thirdInput: refuse } as never, fixtureTree, db);
http.listen(0, "127.0.0.1");
await once(http, "listening");
const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
const cleanup = () => { http.close(); db.close(); rmSync(home, { recursive: true, force: true }); };

if (flags.has("--serve")) {
	console.log(JSON.stringify({ url, authorization: "Bearer " + token, note: "synthetic fixture; Ctrl-C to stop" }, null, 2));
	process.once("SIGINT", () => { cleanup(); process.exit(0); });
} else {
	const caps = flags.has("--advertise-apps") ? { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [APP_MIME] } } } : {};
	const post = async (era: "legacy" | "modern", method: string, params: Record<string, unknown>) => {
		const headers: Record<string, string> = { authorization: "Bearer " + token, accept: "application/json, text/event-stream", "content-type": "application/json" };
		if (era === "modern") Object.assign(headers, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
			...(method === "tools/call" ? { "Mcp-Name": String(params.name) } : method === "resources/read" ? { "Mcp-Name": String(params.uri) } : {}) });
		const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": caps,
			"io.modelcontextprotocol/clientInfo": { name: "organigram-probe", version: "1" } };
		const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: era === "modern" ? { ...params, _meta } : params }) });
		const raw = await res.text();
		const body = raw ? JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw) : {};
		if (body.error || !body.result) throw new Error(`${era} ${method}: ${res.status} ${raw.slice(0, 200)}`);
		return { raw, result: body.result };
	};
	const stage = async (fn: () => Promise<Record<string, unknown>>) => { try { return { ok: true, ...(await fn()) }; } catch (e) { return { ok: false, error: String((e as Error).message) }; } };
	const report: Record<string, unknown> = { url: "loopback (synthetic)", advertiseApps: flags.has("--advertise-apps") };
	for (const era of ["legacy", "modern"] as const) {
		const negotiated = await stage(async () => era === "legacy"
			? { protocolVersion: (await post(era, "initialize", { protocolVersion: "2025-11-25", capabilities: caps, clientInfo: { name: "organigram-probe", version: "1" } })).result.protocolVersion }
			: { supportedVersions: (await post(era, "server/discover", {})).result.supportedVersions });
		let revision = "";
		const metadata = await stage(async () => {
			const tool = (await post(era, "tools/list", {})).result.tools.find((t: any) => t.name === ORGANIGRAM_TOOL);
			if (tool?._meta?.ui?.resourceUri !== ORGANIGRAM_URI) throw new Error("tool does not name the ui:// resource");
			const listed = (await post(era, "resources/list", {})).result.resources.find((r: any) => r.uri === ORGANIGRAM_URI);
			const doc = (await post(era, "resources/read", { uri: ORGANIGRAM_URI })).result.contents[0];
			if (listed?.mimeType !== APP_MIME || doc?.mimeType !== APP_MIME || !/^<!doctype html>/.test(doc.text)) throw new Error("resource is not an MCP App document");
			return flags.has("--app-info") ? { toolMeta: tool._meta, resourceMeta: doc._meta, htmlBytes: Buffer.byteLength(doc.text) } : {};
		});
		const render = await stage(async () => {
			const { raw, result } = await post(era, "tools/call", { name: ORGANIGRAM_TOOL, arguments: { width: 390, height: 844 } });
			if (raw.includes(CANARY.split(" ")[0])) throw new Error("entry text leaked");
			revision = result.structuredContent.revision;
			return { revision, nodes: result.structuredContent.scene.nodes.length, edges: result.structuredContent.scene.links.length,
				fallbacks: result.content.map((c: any) => c.type === "resource" ? c.resource.mimeType : c.type === "image" ? c.mimeType : c.type) };
		});
		const refresh = await stage(async () => {
			const same = (await post(era, "tools/call", { name: ORGANIGRAM_TOOL, arguments: { since: revision, width: 390, height: 844 } })).result.structuredContent;
			if (!same.unchanged) throw new Error("expected unchanged");
			db.prepare("INSERT INTO entries(conversation_id, commit_seq, record) VALUES (10, 2, '{}')").run();
			const moved = (await post(era, "tools/call", { name: ORGANIGRAM_TOOL, arguments: { since: revision, width: 390, height: 844 } })).result.structuredContent;
			if (moved.unchanged || moved.revision === revision || !moved.scene) throw new Error("expected a new revision");
			return { unchanged: true, movedTo: moved.revision };
		});
		report[era] = { negotiated, metadata, render, refresh };
	}
	console.log(JSON.stringify(report, null, 2));
	cleanup();
	const ok = ["legacy", "modern"].every(e => Object.values(report[e] as Record<string, { ok: boolean }>).every(s => s.ok));
	process.exit(ok ? 0 : 1);
}
