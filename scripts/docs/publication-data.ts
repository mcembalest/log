// The public editorial choices. Text stays in the named sources, diagrams and contracts in their compilers.
// Empty heading selects the source introduction. Only explicitly reviewed sections are included.
import type { Publication } from "./publication.ts";

export const PUBLICATION: Publication = {
	profile: "public",
	chapters: [
		{ id: "introduction", title: "Introduction", figures: ["versions"] },
		{ id: "running-your-own", title: "Devices & accounts", parts: ["account-routing"] },
		{ id: "architecture", title: "Chat & threads", figures: ["todos", "usage"], parts: ["history-memory-library", "codemode"] },
		{ id: "files-folders", title: "Files & folders", figures: ["overview"] },
		{ id: "models", title: "Multiplexer" },
		{ id: "plugins", title: "Plugins", parts: ["private-plugins"] },
		{ id: "mcp", title: "MCP", parts: ["mcp-setup", "worker-jobs", "mcp-events", "mcp-gateway", "mcp-tsnet", "mcp-reference"] },
		{ id: "config-reference", title: "Configuration", parts: ["instances", "cfg-*"] },
		{ id: "api-reference", title: "Reference", figures: ["headline"], parts: ["system-map", "http-reference", "codemode-reference", "module-reference", "mod-*"] },
	],
	sections: [
		{ id: "history-memory-library", title: "Context and memory" },
		{ id: "codemode", title: "Code Mode", figures: ["codemode"] },
	],
	guides: [
		{
			id: "mcp-setup", title: "Set up MCP", source: "scoped-mcp",
			sections: [
				{ heading: "", id: "mcp-listener", title: "Start the private listener" },
				{ heading: "Grants and permissions", id: "mcp-grants" },
				{ heading: "Read current thread state", id: "mcp-state" },
				{ heading: "Control a thread", id: "mcp-control" },
				{ heading: "Usage by thread", id: "mcp-usage" },
				{ heading: "Optional follow-ups", id: "mcp-send" },
				{ heading: "Message attachments", id: "mcp-attachments" },
			],
			links: [
				{ target: "mcp-reference", label: "MCP tool schemas" },
				{ target: "worker-jobs", label: "Direct worker jobs" },
				{ target: "mcp-events", label: "Events and polling" },
				{ target: "mcp-gateway", label: "OAuth gateway" },
				{ target: "mcp-tsnet", label: "Private tsnet edge" },
			],
		},
		{
			id: "worker-jobs", title: "Direct worker jobs", source: "scoped-mcp",
			sections: [
				{ heading: "Direct worker jobs", id: "worker-access", title: "Workspaces and accounts" },
				{ heading: "Submit work", id: "worker-submit" },
				{ heading: "Conditional admission", id: "worker-admission" },
				{ heading: "Notifications", id: "worker-notifications" },
				{ heading: "Exact receipts", id: "worker-receipts" },
				{ heading: "Review and land changes", id: "worker-land" },
			],
			links: [
				{ target: "mcp-grants", label: "Permissions" },
				{ target: "mcp-job-events", label: "Worker status polling" },
				{ target: "models", label: "Workers and the multiplexer" },
			],
		},
		{
			id: "mcp-events", title: "MCP events", source: "scoped-mcp",
			sections: [
				{ heading: "Local event polling", id: "mcp-poll" },
				{ heading: "Worker status polling", id: "mcp-job-events" },
				{ heading: "Polling cursors", id: "mcp-cursors" },
				{ heading: "Optional webhook delivery", id: "mcp-webhooks" },
			],
			links: [{ target: "mcp-setup", label: "Set up MCP" }, { target: "worker-receipts", label: "Exact receipts" }],
		},
		{
			id: "instances", title: "Private instances and releases", source: "instances",
			sections: [
				{ heading: "Prebuilt setup", id: "prebuilt-setup" },
				{ heading: "State and instance directories", id: "instance-directories" },
				{ heading: "Declarative config: `ConfigIR`, `log.config.ts` and live patches", id: "config-ir", title: "ConfigIR, log.config.ts and live patches" },
				{ heading: "Releases and rollback", id: "instance-releases" },
				{ heading: "Reverting to a release that predates ConfigIR", id: "config-ir-rollback" },
				{ heading: "Offline recovery drill", id: "instance-recovery" },
			],
			links: [{ target: "quickstart", label: "Quickstart" }, { target: "config-reference", label: "Configuration" }, { target: "http-reference", label: "HTTP API" }],
		},
		{
			id: "private-plugins", title: "Private plugins", source: "instances",
			sections: [
				{ heading: "External plugin seam (`createInstance`)", id: "instance-plugins", title: "Instance entry point" },
				{ heading: "Plugin selection", id: "plugin-selection" },
			],
			links: [{ target: "instance-directories", label: "Instance directory" }, { target: "mcp-listener", label: "MCP listener" }],
		},
		{
			id: "account-routing", title: "Account routing", source: "account-routing",
			sections: [
				{ heading: "", id: "routing-planner", title: "Route planning" },
				{ heading: "Automatic recovery and credentials", id: "routing-recovery" },
				{ heading: "Per-provider accounts and payer roles", id: "routing-accounts" },
			],
			links: [{ target: "cfg-backup", label: "Backup settings" }, { target: "harness/account-routing.ts", label: "Planner API" }, { target: "harness/failover.ts", label: "Recovery API" }],
		},
		{
			id: "mcp-gateway", title: "MCP OAuth gateway", source: "mcp-gateway",
			sections: [
				{ heading: "", id: "gateway-transport", title: "Transport and permissions" },
				{ heading: "Run the isolated canary", id: "gateway-canary" },
				{ heading: "Obtain approval before connecting a real client", id: "gateway-approval" },
				{ heading: "Start privately on the backend host", id: "gateway-start" },
				{ heading: "First-call acceptance", id: "gateway-test" },
			],
			links: [{ target: "mcp-grants", label: "Local grants" }, { target: "mcp-tsnet", label: "Private tsnet edge" }],
		},
		{
			id: "mcp-tsnet", title: "Private tsnet edge", source: "mcp-tsnet-edge",
			sections: [
				{ heading: "", id: "tsnet-transport", title: "Private transport" },
				{ heading: "Topology", id: "tsnet-topology" },
				{ heading: "Hard deny-all allowlist", id: "tsnet-policy", title: "Allowed requests" },
				{ heading: "Local mock tests (zero tailnet calls)", id: "tsnet-test" },
				{ heading: "Optional `tsnet` `:443` build (only after operator approval)", id: "tsnet-build", title: "Optional build after approval" },
			],
			links: [{ target: "mcp-gateway", label: "OAuth gateway" }, { target: "mcp-setup", label: "Private listener" }],
		},
	],
	llms: [
		{
			title: "Overview",
			entries: [
				{ source: "README.md", title: "README", note: "What Log is, how it works and the quickstart" },
				{ source: "docs/Log.md", title: "System design", note: "Folders and threads, history and memory, Code Mode, work and decisions, and running your own" },
				{ source: "docs/instances.md", title: "Private instances and releases", note: "State and instance folders, ConfigIR and log.config.ts, plugins, isolated releases, rollback and recovery" },
				{ source: "docs/plugins.md", title: "Plugins", note: "The Kernel and swappable plugins: manifest fields, routes, extensions, ui, docThread, LOG_PLUGINS and fault isolation" },
				{ source: "docs/CONTRIBUTING.md", title: "Contributing", note: "Where a change belongs, the checks to run, dependency updates and editing the docs" },
			],
		},
		{
			title: "MCP",
			entries: [
				{ source: "docs/scoped-mcp.md", title: "Scoped MCP", note: "Private listener, permissions, thread controls, direct workers, exact receipts, event polling and webhooks" },
				{ source: "docs/mcp-gateway.md", title: "OAuth gateway", note: "Optional loopback process that verifies OAuth access tokens and maps each client to a local grant" },
				{ source: "docs/mcp-tsnet-edge.md", title: "tsnet edge", note: "Optional, isolated Go private network transport with a deny-all allowlist" },
				{ source: "docs/mcp-synthetic-canary.md", title: "Synthetic canary", note: "Fail-closed edge proxy and a local canary harness that uses only synthetic data" },
			],
		},
		{
			title: "Operations",
			entries: [
				{ source: "docs/observe.md", title: "Observe from Code Mode", note: "Compact local snapshots of threads, workers, congestion and release state" },
				{ source: "docs/passive-feedback.md", title: "Passive feedback index", note: "Record screen feedback as an owner pointer instead of a coordinator follow-up" },
				{ source: "docs/ask-canary.md", title: "Queued asks by owner", note: "Shadow and canary trial of queued ask delivery, with its limits, recovery and rollback" },
			],
		},
	],
};
