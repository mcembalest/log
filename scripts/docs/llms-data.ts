// The docs/llms.txt file list, as data only (see capabilities-data.ts for what that allows). An edit here runs the docs
// checks alone; build-docs.ts --check type-checks it and llms.ts holds the format, allowlist and privacy rules.
// Read a file before adding it: public, current, and nothing about one installation.
// Left out on purpose:
//   - docs/ui-modernization-plan.md: an internal plan
//   - docs/account-routing.md: says nothing calls the planner yet, but usage/shadow-routing.ts does
import type { LlmsSection } from "./llms.ts";

export const LLMS_SECTIONS: readonly LlmsSection[] = [
	{
		title: "Overview",
		entries: [
			{ source: "README.md", title: "README", note: "What Log is, how it works and the quickstart" },
			{ source: "docs/Log.md", title: "System design", note: "Folders and threads, history and memory, Code Mode, work and decisions, and running your own" },
			{ source: "docs/instances.md", title: "Private instances and releases", note: "State and instance folders, ConfigIR and log.config.ts, plugins, isolated releases, rollback and recovery" },
			{ source: "docs/CONTRIBUTING.md", title: "Contributing", note: "Where a change belongs, the checks to run, dependency updates and editing the docs" },
		],
	},
	{
		title: "MCP",
		entries: [
			{ source: "docs/scoped-mcp.md", title: "Scoped MCP", note: "The local listener, disabled by default: grants, tools, usage by thread, follow-ups, event polling and webhooks" },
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
];
