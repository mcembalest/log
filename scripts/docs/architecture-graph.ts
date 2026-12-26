// Canonical code-derived architecture graph and deterministic viewpoint circuits.
// One graph feeds both the modular System Map and the four viewpoint diagrams.
// Every node and capability is verified against checked-in repo files and live symbols at build time.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	circuitFigure,
	edge,
	escapeSvg,
	node,
	route,
	type Boundary,
	type Circuit,
	type Node,
	type Point,
	type Tone,
	type Wire,
} from "./circuit.ts";

export type CapabilityStatus = "implemented" | "proposed";
export type ViewpointId = "thread-worker" | "pi-vs-durable" | "room-artifact" | "mcp-rex-tailscale";

export interface GroundingCheck {
	file: string;
	token: string;
}

export interface CapabilitySpec {
	id: string;
	name: string;
	status: CapabilityStatus;
	mode: "default" | "opt-in" | "design";
	sources: string[];
	anchor?: string;
	inputs: string;
	outputs: string;
	invariants: string;
	grounding?: GroundingCheck[];
}

export interface GraphNode {
	id: string;
	title: string;
	detail: string;
	tone: Tone;
	status: CapabilityStatus;
	source?: string;
	anchor?: string;
	grounding?: GroundingCheck;
}

export interface GraphEdge {
	id: string;
	from: string;
	to: string;
	tone?: Tone;
	dashed?: boolean;
	label?: string;
}

const REPO = "https://github.com/mcembalest/log";

export const CAPABILITIES: readonly CapabilitySpec[] = [
	{
		id: "server-http",
		name: "Server, HTTP & SSE",
		status: "implemented",
		mode: "default",
		sources: ["log.ts", "server/http.ts", "server/config.ts", "server/health.ts"],
		anchor: "mod-server",
		inputs: "HTTP /api/*, config.json, Keychain secrets",
		outputs: "SSE streams, static web bundle, /api/health",
		invariants: "Loopback :4747; secrets stay in Keychain and out of logs/repo",
		grounding: [
			{ file: "server/config.ts", token: "export const SCHEMA" },
			{ file: "server/health.ts", token: "orphans" },
		],
	},
	{
		id: "rooms-artifacts",
		name: "Rooms & Artifacts",
		status: "implemented",
		mode: "default",
		sources: ["artifacts/rooms.ts", "artifacts/artifacts.ts", "artifacts/filebacked.ts"],
		anchor: "mod-artifacts",
		inputs: "artifact tool calls, disk file-watch events",
		outputs: "Versioned ArtifactDoc, sandboxed runtime frame, temp+rename writes",
		invariants: "One home room per artifact; references cross rooms; server never commits git",
		grounding: [
			{ file: "artifacts/filebacked.ts", token: "export const OUTSIDE" },
			{ file: "artifacts/artifacts.ts", token: "ArtifactDoc" },
		],
	},
	{
		id: "durable-harness",
		name: "Durable Thread Harness (Pi Durable + ACP)",
		status: "implemented",
		mode: "default",
		sources: ["harness/harness.ts", "harness/models.ts", "harness/acp.ts", "harness/view.ts", "harness/compaction.ts"],
		anchor: "mod-harness",
		inputs: "User messages, third-person mail, listeners, pinned memory/standing/keys",
		outputs: "Append-only log.sqlite entries, compacted context views, provider turns",
		invariants: "log.sqlite is source of truth; context is a view; provider-neutral via HarnessAdapter",
		grounding: [
			{ file: "harness/harness.ts", token: "export interface HarnessAdapter" },
			{ file: "harness/acp.ts", token: "export const ACP_CAPABILITIES" },
		],
	},
	{
		id: "codemode",
		name: "Code Mode & Typed Sub-calls",
		status: "implemented",
		mode: "default",
		sources: ["harness/codemode.ts", "harness/llm-query.ts", "harness/sql.ts"],
		anchor: "codemode",
		inputs: "JavaScript snippet, tool calls, DuckDB SQL, models.classify / complete",
		outputs: "Capped summary return, durable execution journal",
		invariants: "Intermediate tool output stays out of thread context; replay skips interrupted writes",
		grounding: [
			{ file: "harness/codemode.ts", token: "codemode" },
			{ file: "harness/llm-query.ts", token: "llm_query" },
		],
	},
	{
		id: "workers-rex",
		name: "Workers, Rex & Containment",
		status: "implemented",
		mode: "default",
		sources: ["workers/jobs.ts", "workers/runner.ts", "workers/jobs-worktree.ts", "workers/jobs-lifecycle.ts", "workers/sheet.ts"],
		anchor: "mod-workers",
		inputs: "rexcel run formulas, --cwd, --after, --uncontained",
		outputs: "Job records, isolated git worktrees, Apple containers, ASK:/DONE callbacks",
		invariants: "Contained in worktree by default; --uncontained explicit; owner lands & verifies",
		grounding: [
			{ file: "workers/runner.ts", token: "execRun" },
			{ file: "workers/jobs.ts", token: "landJob" },
		],
	},
	{
		id: "memory-todos",
		name: "Memory, Standing, Keys & Todos",
		status: "implemented",
		mode: "default",
		sources: ["memory/memory.ts", "memory/standing.ts", "memory/keys.ts", "todos/todos.ts", "specs/tla/TodoLifecycle.tla"],
		anchor: "mod-memory",
		inputs: "Cited memory writes, verbatim standing asks, CAS todo patches",
		outputs: "SQLite tables, budgeted prompt pins, todo gates & ownership",
		invariants: "CAS base revision guards todos; standing holds verbatim user words across compaction",
		grounding: [
			{ file: "todos/todos.ts", token: "TodoItem" },
			{ file: "specs/tla/TodoLifecycle.tla", token: "MODULE TodoLifecycle" },
		],
	},
	{
		id: "scoped-mcp",
		name: "Scoped Local MCP Listener",
		status: "implemented",
		mode: "opt-in",
		sources: ["server/scoped-mcp.ts", "server/mcp-events.ts", "server/mcp-webhooks.ts", "docs/scoped-mcp.md"],
		anchor: "server/scoped-mcp.ts",
		inputs: "Loopback POST 127.0.0.1:4749/mcp + per-client SHA-256 grants (0600)",
		outputs: "Scoped reads, optional log.third follow-ups (LOG_MCP_FOLLOW_UP=1), event polls",
		invariants: "Disabled by default; explicit thread ID allowlist; 6-hop / 10 rpm cap; external apps are delegated clients, never principals",
		grounding: [
			{ file: "server/scoped-mcp.ts", token: "LOG_MCP_FOLLOW_UP" },
			{ file: "server/mcp-events.ts", token: "polling" },
		],
	},
	{
		id: "mcp-gateway-tsnet",
		name: "OAuth 2.1 RS Gateway & Isolated tsnet :443 Edge",
		status: "implemented",
		mode: "opt-in",
		sources: ["server/mcp-gateway.ts", "server/mcp-edge.ts", "edge/tsnet-mcp/config.go", "edge/tsnet-mcp/handler.go", "docs/mcp-tsnet-edge.md"],
		anchor: "server/mcp-gateway.ts",
		inputs: "HTTPS :443 (/mcp + /.well-known/oauth-protected-resource) -> 127.0.0.1:4750",
		outputs: "Validated JWT/introspected delegated client calls forwarded to 127.0.0.1:4749/mcp",
		invariants: "Off by default; deny-all path/method allowlist; strips browser/proxy headers; rejects :4747/:4748",
		grounding: [
			{ file: "server/mcp-gateway.ts", token: "oauth-protected-resource" },
			{ file: "edge/tsnet-mcp/config.go", token: "4747" },
			{ file: "edge/tsnet-mcp/handler.go", token: "PathWellKnownMCP" },
		],
	},
	{
		id: "cloud-mcp-edge",
		name: "Public Cloud Remote MCP Connector",
		status: "proposed",
		mode: "design",
		sources: ["docs/mcp-gateway.md", "docs/mcp-tsnet-edge.md"],
		inputs: "Operator-approved managed OAuth issuer + authorized external HTTPS tunnel",
		outputs: "Remote delegated client sessions bound to human principal sub",
		invariants: "Not enabled by default; requires explicit operator approval; never proxies UI (:4747) or ACP",
	},
	{
		id: "compiled-workflows",
		name: "Compiled Workflows (Model -> Code)",
		status: "proposed",
		mode: "design",
		sources: ["harness/codemode.ts", "harness/llm-query.ts"],
		inputs: "Repeated multi-step Code Mode scripts and calibrated System One checks",
		outputs: "Deterministic local workflows promoted from proven thread scripts",
		invariants: "Design-stage; threads currently execute ad-hoc scripts inside QuickJS Code Mode",
	},
];

// Single canonical graph of system nodes. Viewpoints project subsets of these IDs.
export const GRAPH_NODES: Readonly<Record<string, GraphNode>> = {
	// Thread <-> Worker
	thread_owner: {
		id: "thread_owner",
		title: "Owner thread",
		detail: "main / room / artifact · log.ts",
		tone: "model",
		status: "implemented",
		source: "log.ts",
		grounding: { file: "log.ts", token: "pi-durable" },
	},
	rexcel_cli: {
		id: "rexcel_cli",
		title: "rexcel CLI & store",
		detail: "workers/jobs.ts · --key --after",
		tone: "pure",
		status: "implemented",
		source: "workers/jobs.ts",
		anchor: "workers/jobs.ts",
		grounding: { file: "workers/jobs.ts", token: "handleJobs" },
	},
	rex_runner: {
		id: "rex_runner",
		title: "Rex window · runner.ts",
		detail: "workers/runner.ts · execRun / sweepRuns",
		tone: "write",
		status: "implemented",
		source: "workers/runner.ts",
		anchor: "workers/runner.ts",
		grounding: { file: "workers/runner.ts", token: "execRun" },
	},
	worker_contained: {
		id: "worker_contained",
		title: "Contained worker (default)",
		detail: "Apple container + git worktree",
		tone: "write",
		status: "implemented",
		source: "workers/jobs-worktree.ts",
		anchor: "workers/jobs-worktree.ts",
		grounding: { file: "workers/jobs-worktree.ts", token: "makeWorktree" },
	},
	worker_host: {
		id: "worker_host",
		title: "Host worker (--uncontained)",
		detail: "explicit opt-in · launchd / Keychain",
		tone: "write",
		status: "implemented",
		source: "workers/capacity.ts",
		anchor: "workers/capacity.ts",
		grounding: { file: "workers/capacity.ts", token: "admissionBlockers" },
	},
	worker_land: {
		id: "worker_land",
		title: "ASK: / DONE -> rexcel land",
		detail: "workers/jobs-lifecycle.ts · owner verifies",
		tone: "read",
		status: "implemented",
		source: "workers/jobs-lifecycle.ts",
		anchor: "workers/jobs-lifecycle.ts",
		grounding: { file: "workers/jobs-lifecycle.ts", token: "tidyWorktrees" },
	},

	// Pi vs Pi Durable
	pi_ai: {
		id: "pi_ai",
		title: "pi-ai (stateless turn API)",
		detail: "harness/models.ts · providers + streaming",
		tone: "model",
		status: "implemented",
		source: "harness/models.ts",
		anchor: "harness/models.ts",
		grounding: { file: "harness/models.ts", token: "MODELS" },
	},
	harness_seam: {
		id: "harness_seam",
		title: "HarnessAdapter seam",
		detail: "harness/harness.ts · piAiAdapter | ACP",
		tone: "pure",
		status: "implemented",
		source: "harness/harness.ts",
		anchor: "harness/harness.ts",
		grounding: { file: "harness/harness.ts", token: "piAiAdapter" },
	},
	acp_cli: {
		id: "acp_cli",
		title: "ACP external CLI adapter",
		detail: "harness/acp.ts · JSON-RPC stdio",
		tone: "model",
		status: "implemented",
		source: "harness/acp.ts",
		anchor: "harness/acp.ts",
		grounding: { file: "harness/acp.ts", token: "ACP_CAPABILITIES" },
	},
	pi_durable: {
		id: "pi_durable",
		title: "pi-durable runtime",
		detail: "durable tasks, tool loop, replay",
		tone: "pure",
		status: "implemented",
		source: "harness/harness.ts",
		anchor: "harness/harness.ts",
	},
	log_sqlite: {
		id: "log_sqlite",
		title: "log.sqlite (append-only)",
		detail: "entries · docs · memory · todos",
		tone: "read",
		status: "implemented",
		source: "memory/history.ts",
		anchor: "memory/history.ts",
		grounding: { file: "memory/history.ts", token: "history" },
	},
	context_view: {
		id: "context_view",
		title: "Context view & compaction",
		detail: "harness/view.ts + compaction.ts",
		tone: "read",
		status: "implemented",
		source: "harness/compaction.ts",
		anchor: "harness/compaction.ts",
		grounding: { file: "harness/compaction.ts", token: "compact" },
	},

	// Room <-> Artifact
	main_room: {
		id: "main_room",
		title: "Main outer room",
		detail: "root thread · artifacts/rooms.ts",
		tone: "neutral",
		status: "implemented",
		source: "artifacts/rooms.ts",
		anchor: "artifacts/rooms.ts",
		grounding: { file: "artifacts/rooms.ts", token: "RoomMember" },
	},
	child_room: {
		id: "child_room",
		title: "Room (nested)",
		detail: "durable thread + member index",
		tone: "pure",
		status: "implemented",
		source: "artifacts/rooms.ts",
		anchor: "artifacts/rooms.ts",
	},
	artifact_doc: {
		id: "artifact_doc",
		title: "ArtifactDoc (1 home room)",
		detail: "artifacts.ts · versions[1..n]",
		tone: "model",
		status: "implemented",
		source: "artifacts/artifacts.ts",
		anchor: "artifacts/artifacts.ts",
	},
	artifact_refs: {
		id: "artifact_refs",
		title: "Cross-room refs & mail",
		detail: "harness/mail.ts · log.third",
		tone: "read",
		status: "implemented",
		source: "harness/mail.ts",
		anchor: "harness/mail.ts",
		grounding: { file: "harness/mail.ts", token: "mail" },
	},
	file_backed: {
		id: "file_backed",
		title: "File-backed disk sync",
		detail: "filebacked.ts · atomic rename",
		tone: "write",
		status: "implemented",
		source: "artifacts/filebacked.ts",
		anchor: "artifacts/filebacked.ts",
	},
	artifact_runtime: {
		id: "artifact_runtime",
		title: "Sandboxed frame",
		detail: "/artifact-runtime/ · UI",
		tone: "pure",
		status: "implemented",
		source: "artifacts/render.ts",
		anchor: "artifacts/render.ts",
		grounding: { file: "artifacts/render.ts", token: "render" },
	},

	// MCP / Rex / Tailscale
	local_client: {
		id: "local_client",
		title: "Local MCP client",
		detail: "loopback bearer · per-client grant",
		tone: "neutral",
		status: "implemented",
		source: "docs/scoped-mcp.md",
	},
	remote_client: {
		id: "remote_client",
		title: "Cloud remote MCP client",
		detail: "proposed · OAuth + HTTPS tunnel",
		tone: "neutral",
		status: "proposed",
		source: "docs/mcp-gateway.md",
	},
	tsnet_edge: {
		id: "tsnet_edge",
		title: "Isolated tsnet :443 edge",
		detail: "edge/tsnet-mcp/ · off by default",
		tone: "read",
		status: "implemented",
		source: "edge/tsnet-mcp/handler.go",
	},
	oauth_gateway: {
		id: "oauth_gateway",
		title: "OAuth 2.1 gateway :4750",
		detail: "mcp-gateway.ts · off by default",
		tone: "pure",
		status: "implemented",
		source: "server/mcp-gateway.ts",
		anchor: "server/mcp-gateway.ts",
	},
	scoped_mcp: {
		id: "scoped_mcp",
		title: "Scoped MCP 127.0.0.1:4749",
		detail: "scoped-mcp.ts · opt-in grants",
		tone: "model",
		status: "implemented",
		source: "server/scoped-mcp.ts",
		anchor: "server/scoped-mcp.ts",
	},
	log_core: {
		id: "log_core",
		title: "Log core :4747 (local UI/API)",
		detail: "log.ts · log.sqlite · local only",
		tone: "read",
		status: "implemented",
		source: "log.ts",
		grounding: { file: "log.ts", token: "4747" },
	},
	rex_local: {
		id: "rex_local",
		title: "Rex terminal / worker sheet",
		detail: "workers/sheet.ts · host-only",
		tone: "write",
		status: "implemented",
		source: "workers/sheet.ts",
		anchor: "workers/sheet.ts",
		grounding: { file: "workers/sheet.ts", token: "sheet" },
	},
};

export const GRAPH_EDGES: readonly GraphEdge[] = [
	// Thread <-> Worker
	{ id: "tw_submit", from: "thread_owner", to: "rexcel_cli", tone: "pure", label: "rexcel run" },
	{ id: "tw_spawn", from: "rexcel_cli", to: "rex_runner", tone: "write", label: "Rex window" },
	{ id: "tw_contained", from: "rex_runner", to: "worker_contained", tone: "write", label: "default" },
	{ id: "tw_host", from: "rex_runner", to: "worker_host", tone: "write", dashed: true, label: "--uncontained" },
	{ id: "tw_contained_done", from: "worker_contained", to: "worker_land", tone: "read" },
	{ id: "tw_host_done", from: "worker_host", to: "worker_land", tone: "read" },
	{ id: "tw_callback", from: "worker_land", to: "thread_owner", tone: "read", label: "latent callback" },

	// Pi vs Pi Durable
	{ id: "pd_pi_seam", from: "pi_ai", to: "harness_seam", tone: "model", label: "direct API" },
	{ id: "pd_acp_seam", from: "acp_cli", to: "harness_seam", tone: "model", label: "ACP stdio" },
	{ id: "pd_seam_durable", from: "harness_seam", to: "pi_durable", tone: "pure", label: "capabilities" },
	{ id: "pd_durable_db", from: "pi_durable", to: "log_sqlite", tone: "write", label: "commit entries" },
	{ id: "pd_db_view", from: "log_sqlite", to: "context_view", tone: "read", label: "project + compact" },
	{ id: "pd_view_durable", from: "context_view", to: "pi_durable", tone: "read", label: "next turn context" },

	// Room <-> Artifact
	{ id: "ra_main_child", from: "main_room", to: "child_room", tone: "pure", label: "contains" },
	{ id: "ra_child_doc", from: "child_room", to: "artifact_doc", tone: "model", label: "1 home room" },
	{ id: "ra_doc_refs", from: "artifact_doc", to: "artifact_refs", tone: "read", label: "tell / flag" },
	{ id: "ra_doc_file", from: "artifact_doc", to: "file_backed", tone: "write", label: "write / watch" },
	{ id: "ra_doc_frame", from: "artifact_doc", to: "artifact_runtime", tone: "pure", label: "render version" },
	{ id: "ra_refs_main", from: "artifact_refs", to: "main_room", tone: "read", label: "cross-room ref" },

	// MCP / Rex / Tailscale
	{ id: "mrt_remote_edge", from: "remote_client", to: "tsnet_edge", tone: "neutral", dashed: true, label: "HTTPS :443" },
	{ id: "mrt_edge_gw", from: "tsnet_edge", to: "oauth_gateway", tone: "read", dashed: true, label: "127.0.0.1:4750" },
	{ id: "mrt_gw_mcp", from: "oauth_gateway", to: "scoped_mcp", tone: "pure", dashed: true, label: "127.0.0.1:4749" },
	{ id: "mrt_local_mcp", from: "local_client", to: "scoped_mcp", tone: "model", label: "POST /mcp" },
	{ id: "mrt_mcp_core", from: "scoped_mcp", to: "log_core", tone: "read", label: "granted threads" },
	{ id: "mrt_core_rex", from: "log_core", to: "rex_local", tone: "write", label: "local jobs only" },
];

const EDGE_MAP = new Map(GRAPH_EDGES.map((e) => [e.id, e]));

interface PlacedNodeSpec {
	id: string;
	x: number;
	y: number;
	w: number;
}

interface ViewpointLayout {
	id: ViewpointId;
	heading: string;
	caption: string;
	title: string;
	width?: number;
	height: number;
	nodes: PlacedNodeSpec[];
	boundaries?: Boundary[];
	wires: (placed: Record<string, Node>, edgeOf: (id: string) => GraphEdge) => Wire[];
	edgeIds: string[];
}

const hrefFor = (gn: GraphNode, anchors?: ReadonlySet<string>): string | undefined => {
	if (gn.anchor && (!anchors || anchors.has(gn.anchor))) return "#" + gn.anchor;
	if (gn.source) return `${REPO}/blob/main/${gn.source}`;
	return undefined;
};

export const VIEWPOINTS: Readonly<Record<ViewpointId, ViewpointLayout>> = {
	"thread-worker": {
		id: "thread-worker",
		heading: "Thread ↔ Worker",
		caption:
			"Threads stay responsive by submitting long or compute-heavy jobs through rexcel. Workers default to an Apple container + isolated git worktree; only --uncontained runs on the Mac host, and the owner thread verifies and lands the result.",
		title: "Thread to worker lifecycle: owner thread submits via rexcel CLI to runner.ts, branching into contained container+worktree (default) or explicit --uncontained host, returning ASK:/DONE callbacks before rexcel land.",
		height: 452,
		nodes: [
			{ id: "thread_owner", x: 340, y: 16, w: 268 },
			{ id: "rexcel_cli", x: 340, y: 102, w: 268 },
			{ id: "rex_runner", x: 340, y: 188, w: 284 },
			{ id: "worker_contained", x: 180, y: 282, w: 268 },
			{ id: "worker_host", x: 500, y: 282, w: 268 },
			{ id: "worker_land", x: 340, y: 378, w: 300 },
		],
		boundaries: [{ x: 24, y: 254, w: 632, h: 98, label: "EXECUTION ISOLATION BOUNDARY" }],
		edgeIds: ["tw_submit", "tw_spawn", "tw_contained", "tw_host", "tw_contained_done", "tw_host_done", "tw_callback"],
		wires: (p, e) => [
			edge(p.thread_owner, p.rexcel_cli, e("tw_submit").tone, 0, 0, false, e("tw_submit").label),
			edge(p.rexcel_cli, p.rex_runner, e("tw_spawn").tone, 0, 0, false, e("tw_spawn").label),
			edge(p.rex_runner, p.worker_contained, e("tw_contained").tone, -70, 0, false, e("tw_contained").label),
			edge(p.rex_runner, p.worker_host, e("tw_host").tone, 70, 0, true, e("tw_host").label),
			edge(p.worker_contained, p.worker_land, e("tw_contained_done").tone, 0, -76),
			edge(p.worker_host, p.worker_land, e("tw_host_done").tone, 0, 76),
			route(
				[p.worker_land.x - p.worker_land.w / 2, p.worker_land.y + p.worker_land.h / 2],
				[p.thread_owner.x - p.thread_owner.w / 2, p.thread_owner.y + p.thread_owner.h / 2],
				e("tw_callback").tone ?? "read",
				[
					[12, p.worker_land.y + p.worker_land.h / 2],
					[12, p.thread_owner.y + p.thread_owner.h / 2],
				],
				false,
				e("tw_callback").label,
				[66, 210],
			),
		],
	},
	"pi-vs-durable": {
		id: "pi-vs-durable",
		heading: "Pi vs Pi Durable",
		caption:
			"pi-ai (and ACP adapters) handle stateless model turns; pi-durable owns durability, tool execution, crash replay, and log.sqlite commits. Thread context is projected from log.sqlite and compacted without losing verbatim history.",
		title: "Separation between stateless model turn providers (pi-ai and ACP) behind HarnessAdapter and stateful durable execution (pi-durable, append-only log.sqlite, and projected/compacted context view).",
		height: 416,
		nodes: [
			{ id: "pi_ai", x: 185, y: 40, w: 266 },
			{ id: "acp_cli", x: 495, y: 40, w: 266 },
			{ id: "harness_seam", x: 340, y: 136, w: 300 },
			{ id: "pi_durable", x: 340, y: 230, w: 280 },
			{ id: "log_sqlite", x: 166, y: 336, w: 252 },
			{ id: "context_view", x: 514, y: 336, w: 252 },
		],
		boundaries: [
			{ x: 24, y: 12, w: 632, h: 96, label: "STATELESS TURN PROVIDERS (PROVIDER-NEUTRAL)" },
			{ x: 24, y: 204, w: 632, h: 200, label: "DURABLE RUNTIME & APPEND-ONLY RECORD" },
		],
		edgeIds: ["pd_pi_seam", "pd_acp_seam", "pd_seam_durable", "pd_durable_db", "pd_db_view", "pd_view_durable"],
		wires: (p, e) => [
			edge(p.pi_ai, p.harness_seam, e("pd_pi_seam").tone, 0, -68, false, e("pd_pi_seam").label),
			edge(p.acp_cli, p.harness_seam, e("pd_acp_seam").tone, 0, 68, false, e("pd_acp_seam").label),
			edge(p.harness_seam, p.pi_durable, e("pd_seam_durable").tone, 0, 0, false, e("pd_seam_durable").label),
			edge(p.pi_durable, p.log_sqlite, e("pd_durable_db").tone, -74, 0, false, e("pd_durable_db").label),
			route(
				[p.log_sqlite.x + p.log_sqlite.w / 2, p.log_sqlite.y + 26],
				[p.context_view.x - p.context_view.w / 2, p.context_view.y + 26],
				e("pd_db_view").tone ?? "read",
				[[340, p.log_sqlite.y + 26]],
				false,
				"project",
				[340, p.log_sqlite.y + 14],
			),
			route(
				[p.context_view.x, p.context_view.y],
				[p.pi_durable.x + 74, p.pi_durable.y + p.pi_durable.h],
				e("pd_view_durable").tone ?? "read",
				[
					[p.context_view.x, 304],
					[p.pi_durable.x + 74, 304],
				],
				false,
				e("pd_view_durable").label,
				[520, 296],
			),
		],
	},
	"room-artifact": {
		id: "room-artifact",
		heading: "Room ↔ Artifact",
		caption:
			"Main is the outer room. Each nested room and artifact has its own durable thread. Every artifact belongs to one home room, can be referenced across rooms via mail/flags, renders versioned snapshots in a sandboxed frame, and optionally mirrors a file on disk via atomic temp+rename.",
		title: "Room and artifact topology: main outer room contains nested rooms, each artifact has one home room, cross-room references flow via third-person mail, versions render in a sandboxed runtime, and file-backed artifacts sync atomically with disk.",
		height: 392,
		nodes: [
			{ id: "main_room", x: 340, y: 18, w: 280 },
			{ id: "child_room", x: 340, y: 108, w: 280 },
			{ id: "artifact_doc", x: 340, y: 198, w: 296 },
			{ id: "artifact_refs", x: 120, y: 314, w: 204 },
			{ id: "artifact_runtime", x: 340, y: 314, w: 204 },
			{ id: "file_backed", x: 560, y: 314, w: 204 },
		],
		edgeIds: ["ra_main_child", "ra_child_doc", "ra_doc_refs", "ra_doc_frame", "ra_doc_file", "ra_refs_main"],
		wires: (p, e) => [
			edge(p.main_room, p.child_room, e("ra_main_child").tone, 0, 0, false, e("ra_main_child").label),
			edge(p.child_room, p.artifact_doc, e("ra_child_doc").tone, 0, 0, false, e("ra_child_doc").label),
			edge(p.artifact_doc, p.artifact_refs, e("ra_doc_refs").tone, -88, 0, false, e("ra_doc_refs").label),
			edge(p.artifact_doc, p.artifact_runtime, e("ra_doc_frame").tone, 0, 0, false, e("ra_doc_frame").label),
			edge(p.artifact_doc, p.file_backed, e("ra_doc_file").tone, 88, 0, false, e("ra_doc_file").label),
			route(
				[p.artifact_refs.x - p.artifact_refs.w / 2, p.artifact_refs.y + 26],
				[p.main_room.x - p.main_room.w / 2, p.main_room.y + 26],
				e("ra_refs_main").tone ?? "read",
				[
					[12, p.artifact_refs.y + 26],
					[12, p.main_room.y + 26],
				],
				false,
				e("ra_refs_main").label,
				[78, 168],
			),
		],
	},
	"mcp-rex-tailscale": {
		id: "mcp-rex-tailscale",
		heading: "MCP / Rex / Tailscale",
		caption:
			"One role per layer. Local scoped MCP (127.0.0.1:4749, implemented · opt-in) serves explicit per-client thread grants. The OAuth RS gateway (:4750) and isolated tsnet :443 edge are implemented but off by default; public cloud remote connectors remain proposed. External agents are delegated clients scoped to the human principal, and Rex/UI (:4747) are never exposed over MCP.",
		title: "Layered boundaries for MCP, Rex, and Tailscale: proposed cloud remote client through off-by-default tsnet :443 edge and OAuth RS gateway :4750 alongside local delegated MCP client into opt-in loopback scoped MCP :4749, feeding local Log core :4747 and host-only Rex workers.",
		width: 720,
		height: 540,
		nodes: [
			{ id: "remote_client", x: 188, y: 44, w: 274 },
			{ id: "local_client", x: 532, y: 148, w: 274 },
			{ id: "tsnet_edge", x: 188, y: 148, w: 274 },
			{ id: "oauth_gateway", x: 188, y: 252, w: 274 },
			{ id: "scoped_mcp", x: 532, y: 252, w: 274 },
			{ id: "log_core", x: 360, y: 368, w: 300 },
			{ id: "rex_local", x: 360, y: 460, w: 300 },
		],
		boundaries: [
			{ x: 24, y: 14, w: 324, h: 306, label: "OFF-BY-DEFAULT / PROPOSED EDGE" },
			{ x: 372, y: 118, w: 324, h: 202, label: "IMPLEMENTED LOOPBACK (OPT-IN)" },
			{ x: 24, y: 338, w: 672, h: 188, label: "HOST-ONLY CORE & REX (NEVER PROXIED)" },
		],
		edgeIds: ["mrt_remote_edge", "mrt_edge_gw", "mrt_gw_mcp", "mrt_local_mcp", "mrt_mcp_core", "mrt_core_rex"],
		wires: (p, e) => [
			edge(p.remote_client, p.tsnet_edge, e("mrt_remote_edge").tone, 0, 0, true, e("mrt_remote_edge").label),
			edge(p.tsnet_edge, p.oauth_gateway, e("mrt_edge_gw").tone, 0, 0, true, e("mrt_edge_gw").label),
			route(
				[p.oauth_gateway.x + p.oauth_gateway.w / 2, p.oauth_gateway.y + 26],
				[p.scoped_mcp.x - p.scoped_mcp.w / 2, p.scoped_mcp.y + 26],
				e("mrt_gw_mcp").tone ?? "pure",
				[[360, p.oauth_gateway.y + 26]],
				true,
				":4749",
				[360, p.oauth_gateway.y + 16],
			),
			edge(p.local_client, p.scoped_mcp, e("mrt_local_mcp").tone, 0, 0, false, e("mrt_local_mcp").label),
			edge(p.scoped_mcp, p.log_core, e("mrt_mcp_core").tone, 0, 72, false, e("mrt_mcp_core").label),
			edge(p.log_core, p.rex_local, e("mrt_core_rex").tone, 0, 0, false, e("mrt_core_rex").label),
		],
	},
};

export function verifyArchitectureGraph(root: string): void {
	const checkFile = (rel: string, who: string) => {
		if (!existsSync(join(root, rel))) throw new Error(`Architecture graph ${who} references missing file: ${rel}`);
	};
	const checkGrounding = (g: GroundingCheck, who: string) => {
		const abs = join(root, g.file);
		if (!existsSync(abs)) throw new Error(`Architecture grounding ${who} missing file: ${g.file}`);
		const text = readFileSync(abs, "utf8");
		if (!text.includes(g.token)) {
			throw new Error(`Architecture grounding ${who}: "${g.token}" not found in ${g.file}`);
		}
	};
	for (const cap of CAPABILITIES) {
		for (const src of cap.sources) checkFile(src, `capability:${cap.id}`);
		for (const g of cap.grounding ?? []) checkGrounding(g, `capability:${cap.id}`);
	}
	for (const gn of Object.values(GRAPH_NODES)) {
		if (gn.source) checkFile(gn.source, `node:${gn.id}`);
		if (gn.grounding) checkGrounding(gn.grounding, `node:${gn.id}`);
	}
	for (const ge of GRAPH_EDGES) {
		if (!GRAPH_NODES[ge.from]) throw new Error(`Edge ${ge.id} unknown from node: ${ge.from}`);
		if (!GRAPH_NODES[ge.to]) throw new Error(`Edge ${ge.id} unknown to node: ${ge.to}`);
	}
	for (const vp of Object.values(VIEWPOINTS)) {
		const placedIds = new Set(vp.nodes.map((n) => n.id));
		for (const pn of vp.nodes) {
			if (!GRAPH_NODES[pn.id]) throw new Error(`Viewpoint ${vp.id} references unknown node: ${pn.id}`);
		}
		for (const eid of vp.edgeIds) {
			const ge = EDGE_MAP.get(eid);
			if (!ge) throw new Error(`Viewpoint ${vp.id} references unknown edge: ${eid}`);
			if (!placedIds.has(ge.from) || !placedIds.has(ge.to)) {
				throw new Error(`Viewpoint ${vp.id} edge ${eid} endpoint not placed in viewpoint`);
			}
		}
	}
}

export function buildViewpointCircuit(id: ViewpointId, anchors?: ReadonlySet<string>): Circuit {
	const vp = VIEWPOINTS[id];
	const placed: Record<string, Node> = {};
	const nodes: Node[] = vp.nodes.map((spec) => {
		const gn = GRAPH_NODES[spec.id];
		const built = node(spec.x, spec.y, spec.w, gn.title, gn.detail, gn.tone, {
			href: hrefFor(gn, anchors),
			dashed: gn.status === "proposed",
		});
		placed[spec.id] = built;
		return built;
	});
	const edgeOf = (eid: string) => {
		const ge = EDGE_MAP.get(eid);
		if (!ge) throw new Error(`Unknown graph edge: ${eid}`);
		return ge;
	};
	return {
		title: vp.title,
		width: vp.width,
		height: vp.height,
		nodes,
		boundaries: vp.boundaries,
		wires: vp.wires(placed, edgeOf),
	};
}

export function viewpointFigure(id: ViewpointId, anchors?: ReadonlySet<string>): string {
	const vp = VIEWPOINTS[id];
	return circuitFigure(buildViewpointCircuit(id, anchors), vp.caption);
}

export function renderSystemMapTable(anchors?: ReadonlySet<string>): string {
	const rows = CAPABILITIES.map((cap) => {
		const badge =
			cap.status === "implemented"
				? `<span class="status-tag status-impl">implemented${cap.mode === "opt-in" ? " · opt-in" : ""}</span>`
				: `<span class="status-tag status-prop">proposed</span>`;
		const links = cap.sources
			.map((src) => `<a href="${REPO}/blob/main/${escapeSvg(src)}"><code>${escapeSvg(src)}</code></a>`)
			.join(" ");
		const titleCell =
			cap.anchor && (!anchors || anchors.has(cap.anchor))
				? `<a href="#${escapeSvg(cap.anchor)}"><strong>${escapeSvg(cap.name)}</strong></a>`
				: `<strong>${escapeSvg(cap.name)}</strong>`;
		return `<tr id="cap-${escapeSvg(cap.id)}"><td><div class="cap-head">${titleCell} ${badge}</div><div class="cap-sources">${links}</div></td><td><div class="cap-io"><span class="cap-k">In</span> ${escapeSvg(cap.inputs)}</div><div class="cap-io"><span class="cap-k">Out</span> ${escapeSvg(cap.outputs)}</div></td><td>${escapeSvg(cap.invariants)}</td></tr>`;
	}).join("\n");
	return `<div class="table-scroll"><table class="system-map" data-group="capability"><thead><tr><th>Capability &amp; source</th><th>Inputs / Outputs</th><th>Invariants</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
