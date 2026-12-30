// The #system-map capabilities table: what Log can do, implemented or proposed, each row's sources and the tokens that
// ground it in live code. build-docs.ts renders it (renderSystemMapTable) and --check proves every source and grounding
// token still exists, both badges stay, external apps stay delegated clients (never principals), and no middot chains.
import { existsSync, readFileSync } from "node:fs";
import { modules, names } from "../../web/src/lib/vocabulary.ts";
import { join } from "node:path";

export type CapabilityStatus = "implemented" | "proposed";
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

const REPO = "https://github.com/mcembalest/log";
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const CAPABILITIES: readonly CapabilitySpec[] = [
	{
		id: "server-http",
		name: "Server, HTTP & SSE",
		status: "implemented",
		mode: "default",
		sources: ["log.ts", "server/http.ts", "server/config.ts", "server/config-ir.ts", "server/define-log.ts", "server/config-api.ts", "server/health.ts"],
		anchor: "mod-server",
		inputs: "HTTP /api/*, typed log.config.ts or JSON config, Keychain secrets",
		outputs: "SSE streams, static web bundle, /api/health, /api/config/bake",
		invariants: "Loopback :4747; typed source and live generations remain separate until bake; secrets stay in Keychain and out of logs/repo",
		grounding: [
			{ file: "server/config.ts", token: "export const SCHEMA" },
			{ file: "server/config-ir.ts", token: "compileConfigIR" },
			{ file: "server/config-api.ts", token: "/api/config/bake" },
			{ file: "server/health.ts", token: "orphans" },
		],
	},
	{
		id: "rooms-artifacts",
		name: `${names.files} & ${names.folders}`,
		status: "implemented",
		mode: "default",
		sources: ["files/folders.ts", "files/files.ts", "files/filebacked.ts"],
		anchor: "mod-" + modules.files.id,
		inputs: "artifact tool calls, disk file-watch events",
		outputs: "Folders and versioned files with their own threads, sandboxed file previews",
		invariants: "One home room per artifact; references cross rooms; server never commits git",
		grounding: [
			{ file: "files/filebacked.ts", token: "export const OUTSIDE" },
			{ file: "files/files.ts", token: "ArtifactDoc" },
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
		outputs: "Pi Durable append-only log.sqlite multithread history, compacted context views, provider turns",
		invariants: "Pi Durable defines multithread history in log.sqlite; context is a view; provider-neutral via HarnessAdapter",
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
		sources: ["workers/jobs.ts", "workers/runner.ts", "workers/jobs-worktree.ts", "workers/jobs-lifecycle.ts", "workers/sheet.ts", "server/scoped-mcp.ts", "web/src/components/PlexModal.tsx"],
		anchor: "mod-workers",
		inputs: "Rex worker formulas, --cwd, --after, --uncontained; owner MCP job_submit",
		outputs: "Job records, isolated git worktrees, Apple containers, ASK:/DONE callbacks, Plex (#plex)",
		invariants: "Rex defines the multiplexer below threads; contained in worktree by default; --uncontained explicit; owner lands & verifies",
		grounding: [
			{ file: "workers/runner.ts", token: "execRun" },
			{ file: "workers/jobs.ts", token: "landJob" },
			{ file: "server/scoped-mcp.ts", token: "job_submit" },
			{ file: "web/src/lib/modals.ts", token: "#plex" },
		],
	},
	{
		id: "memory-todos",
		name: "Memory, Standing, Keys & Todos",
		status: "implemented",
		mode: "default",
		sources: ["memory/memory.ts", "memory/standing.ts", "memory/keys.ts", "todos/todos.ts", "todos/prs.ts", "server/pr-reconcile.ts", "specs/tla/TodoLifecycle.tla"],
		anchor: "mod-memory",
		inputs: "Cited memory writes, verbatim standing asks, CAS todo patches, worker and read-only GitHub PR observations",
		outputs: "SQLite tables, budgeted prompt pins, todo gates, ownership and canonical TodoItem.prs reconciliation",
		invariants: "CAS base revision guards todos; full-SHA transition keys guard PR handoffs; standing holds verbatim user words across compaction",
		grounding: [
			{ file: "todos/todos.ts", token: "TodoItem" },
			{ file: "todos/prs.ts", token: "reconcilePrs" },
			{ file: "server/pr-reconcile.ts", token: "createPrReconciler" },
			{ file: "specs/tla/TodoLifecycle.tla", token: "MODULE TodoLifecycle" },
		],
	},
	{
		id: "topos-mesh",
		name: `${names.topos}: Organigram, Timeweave, Timewire`,
		status: "implemented",
		mode: "default",
		sources: ["explorer/sheaf.ts", "explorer/sheaf-scope.ts", "explorer/timewire.ts", "explorer/weave.ts", "explorer/topos-entities.ts", "explorer/event-index.ts", "server/mesh-stream.ts", "server/organs.ts", "web/src/components/ToposShell.tsx", "web/src/lib/organigram-layout.ts", "web/src/components/explorer/topos-ring.ts", "web/src/components/explorer/TimeweaveView.tsx", "web/src/components/explorer/TimewireView.tsx", "web/src/components/explorer/RoomLocalChart.tsx"],
		anchor: "mod-" + modules.topos.id,
		inputs: "GET /api/explorer/sheaf?days=N&room=ID, /api/explorer/topos, /api/explorer/weave, /api/explorer/timewire, /api/mesh/snapshot, /api/mesh/stream SSE",
		outputs: "Todos ⟲ Topos, configurable Organigram, Timeweave, Timewire, folder zoom with breadcrumbs and crossing-edge boundary stubs",
		invariants: "Organigram, Timeweave and Timewire read devices, accounts, organs and threads from one list (/api/explorer/topos) and seat them on one ring; Room subsite restricts SQL before edge/worker/overlap caps; crossing edges keep stable IDs and count once; SSE cursors isolate per subscriber; TODO_ORGAN_ROLES allowlist keeps new organs and Mesh fail-closed without todo access",
		grounding: [
			{ file: "explorer/sheaf-scope.ts", token: "subsiteOf" },
			{ file: "explorer/timewire.ts", token: "export const timewire" },
			{ file: "web/src/lib/organigram-layout.ts", token: "parseOrganigramConfig" },
			{ file: "explorer/topos-entities.ts", token: "export const toposEntities" },
			{ file: "web/src/components/explorer/topos-ring.ts", token: "export function seatThreads" },
			{ file: "web/src/components/explorer/TimeweaveView.tsx", token: "export function TimeweaveView" },
			{ file: "server/mesh-stream.ts", token: "createMeshStream" },
			{ file: "server/organs.ts", token: "TODO_ORGAN_ROLES" },
			{ file: "web/src/components/ToposShell.tsx", token: "ToposShell" },
			{ file: "web/src/components/explorer/RoomLocalChart.tsx", token: "RoomLocalChart" },
		],
	},
	{
		id: "design-layout",
		name: "Layout & Design Kit",
		status: "implemented",
		mode: "default",
		sources: ["web/src/lib/log-layout-ir.ts", "web/src/lib/layout-calc-core.ts", "web/src/lib/geometry-proof.ts", "web/src/lib/declarative-drag.ts", "web/src/components/DesignCalculusStudio.tsx"],
		anchor: "mod-web",
		inputs: "Design configuration, viewport, layout and drag constraints",
		outputs: "Compiled layout IR, CSS geometry, interval proofs, device optimization, declarative drag frames and Design Kit geometry studio",
		invariants: "Geometry derived from LOG_LAYOUT_IR; exact evaluation, smooth dual evaluation and interval proofs share the layout program",
		grounding: [
			{ file: "web/src/lib/log-layout-ir.ts", token: "export const LOG_LAYOUT_IR" },
			{ file: "web/src/lib/layout-calc-core.ts", token: "export function evalSmoothDual" },
			{ file: "web/src/lib/geometry-proof.ts", token: "proveVisualGeometry" },
			{ file: "web/src/lib/declarative-drag.ts", token: "export class DragSpec" },
		],
	},
	{
		id: "scoped-mcp",
		name: "Scoped Local MCP Listener",
		status: "implemented",
		mode: "opt-in",
		sources: ["server/scoped-mcp.ts", "server/mcp-events.ts", "server/mcp-webhooks.ts", "server/organs.ts", "docs/scoped-mcp.md"],
		anchor: "server/scoped-mcp.ts",
		inputs: "Loopback POST 127.0.0.1:4749/mcp + per-client SHA-256 grants (0600)",
		outputs: "Authorized programmatic MCP access to threads and tools, optional log.third follow-ups (LOG_MCP_FOLLOW_UP=1), event polls",
		invariants: "Interface separate from web (:4747/:4748) and disabled by default; travels over localhost or a separately authorized private transport; separate read and send allowlists; TODO_ORGAN_ROLES excludes membrane organs and MCP send threads from shared todo access; 6-hop / 10 rpm cap; external apps are delegated clients, never principals",
		grounding: [
			{ file: "server/scoped-mcp.ts", token: "LOG_MCP_FOLLOW_UP" },
			{ file: "server/mcp-events.ts", token: "polling" },
			{ file: "server/organs.ts", token: "TODO_ORGAN_ROLES" },
		],
	},
	{
		id: "mcp-gateway-tsnet",
		name: "OAuth 2.1 RS Gateway & Isolated tsnet :443 Edge",
		status: "implemented",
		mode: "opt-in",
		sources: ["server/mcp-gateway.ts", "server/mcp-edge.ts", "edge/tsnet-mcp/config.go", "edge/tsnet-mcp/handler.go", "docs/mcp-tsnet-edge.md"],
		anchor: "server/mcp-gateway.ts",
		inputs: "Private network transport (dedicated tsnet :443 node or approved tunnel) -> 127.0.0.1:4750",
		outputs: "Validated JWT/introspected delegated client calls forwarded to 127.0.0.1:4749/mcp",
		invariants: "Off by default; private tsnet :443 access without public Funnel or touching :4747/:4748; deny-all path/method allowlist; strips browser/proxy headers; rejects :4747/:4748",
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
		outputs: "Vendor-cloud delegated client sessions bound to human principal sub",
		invariants: "Not enabled by default; private tailnet browser reachability does not establish vendor-cloud access; requires explicit operator approval; never proxies UI (:4747) or ACP",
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

// Every source file exists and every grounding token is in its file, so a row can't outlive the code it describes.
export function verifyCapabilities(root: string): string[] {
	const errors: string[] = [];
	for (const cap of CAPABILITIES) {
		for (const src of cap.sources) if (!existsSync(join(root, src))) errors.push(`capability ${cap.id}: source ${src} doesn't exist`);
		for (const g of cap.grounding ?? []) {
			const abs = join(root, g.file);
			if (!existsSync(abs)) errors.push(`capability ${cap.id}: grounding file ${g.file} doesn't exist`);
			else if (!readFileSync(abs, "utf8").includes(g.token)) errors.push(`capability ${cap.id}: "${g.token}" not found in ${g.file}`);
		}
	}
	if (!CAPABILITIES.some((c) => c.status === "implemented") || !CAPABILITIES.some((c) => c.status === "proposed")) errors.push("capabilities: the table needs both implemented and proposed rows");
	return errors;
}

export function renderSystemMapTable(anchors?: ReadonlySet<string>): string {
	const rows = CAPABILITIES.map((cap) => {
		const badge =
			cap.status === "implemented"
				? `<span class="status-tag status-impl">implemented${cap.mode === "opt-in" ? " (opt-in)" : ""}</span>`
				: `<span class="status-tag status-prop">proposed</span>`;
		const links = cap.sources.map((src) => `<a href="${REPO}/blob/main/${esc(src)}"><code>${esc(src)}</code></a>`).join(" ");
		const titleCell =
			cap.anchor && (!anchors || anchors.has(cap.anchor))
				? `<a href="#${esc(cap.anchor)}"><strong>${esc(cap.name)}</strong></a>`
				: `<strong>${esc(cap.name)}</strong>`;
		return `<tr id="cap-${esc(cap.id)}"><td><div class="cap-head">${titleCell} ${badge}</div><div class="cap-sources">${links}</div></td><td><div class="cap-io"><span class="cap-k">In</span> ${esc(cap.inputs)}</div><div class="cap-io"><span class="cap-k">Out</span> ${esc(cap.outputs)}</div></td><td>${esc(cap.invariants)}</td></tr>`;
	}).join("\n");
	return `<div class="table-scroll"><table class="system-map" data-group="capability"><thead><tr><th>Capability &amp; source</th><th>Inputs / Outputs</th><th>Invariants</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
