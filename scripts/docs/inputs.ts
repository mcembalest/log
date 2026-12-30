import { formerPaths, modules } from "../../web/src/lib/vocabulary.ts";

// Canonical registry of every input directory/pattern that feeds `scripts/build-docs.ts`,
// `scripts/docs/pilot.ts`, and `scripts/docs/capabilities.ts`.
// Never match GENERATED_DOCS, `node_modules`, or user state.

/** Every file `scripts/build-docs.ts` writes. Watching one would rebuild forever. */
export const GENERATED_DOCS: readonly string[] = [
	"docs/index.html",
	"docs/codemode-map.svg",
	"docs/thread-overview.svg",
	"docs/llms.txt",
	"web/src/components/teach/thread-map.svg",
];

/** The headline diagram: its source and the compiled copy that `teach/lessons.tsx` imports, so a change needs a web build. */
export const DIAGRAM_ASSETS: readonly string[] = [
	"web/src/components/teach/thread-map.template.svg",
	"web/src/components/teach/thread-map.svg",
];

/** One docs-only input. The classifier and the renderer use the same closed numeric schema. */
export const OVERVIEW_LAYOUT = "docs/thread-overview.layout.json";
export type OverviewLayout = { scalePercent: number; turnGap: number };

export function overviewLayout(source: string): OverviewLayout | undefined {
	if (source.length > 256) return;
	try {
		const value = JSON.parse(source);
		// Round-trip plain integers only. Reject duplicate keys, escapes and alternate numeric spellings.
		if (!value || JSON.stringify(value) !== source.replace(/[ \t\r\n]/g, "")) return;
		if (Object.keys(value).sort().join(",") !== "scalePercent,turnGap") return;
		const { scalePercent, turnGap } = value;
		// Leave space for the neighboring message, the version wire and the next turn.
		if (!Number.isInteger(scalePercent) || scalePercent < 38 || scalePercent > 45) return;
		if (!Number.isInteger(turnGap) || turnGap < 44 || turnGap > 55) return;
		return { scalePercent, turnGap };
	} catch {
		return;
	}
}

/** Public markdown: README.md and the files directly in docs/. No app code imports or reads these. */
export const isPublicMarkdown = (path: string): boolean => /^(?:README|docs\/[A-Za-z0-9][\w.-]*)\.md$/.test(path);

export interface WatchSpec {
	dir: string;
	filter: RegExp;
	recursive?: boolean;
}

// Keep the public production roots and the watcher in lockstep.
export const SUBSYSTEMS: { id: string; title: string; dir: string }[] = [
	{ id: "server", title: "Server & Config", dir: "server" },
	{ id: "harness", title: "Harness & Models", dir: "harness" },
	{ id: "workers", title: "Workers & Containment", dir: "workers" },
	modules.files,
	{ id: "memory", title: "Memory & Standing", dir: "memory" },
	{ id: "todos", title: "Todos & Gates", dir: "todos" },
	{ id: "usage", title: "Usage & Telemetry", dir: "usage" },
	modules.topos,
	modules.library,
	{ id: "deadman", title: "Watchdog", dir: "deadman" },
	{ id: "web", title: "Web interface", dir: "web/src" },
	modules.runtime,
];

export const moduleRoots = SUBSYSTEMS.map(s => s.dir);

// Build redirects only for actual pages. A path may carry a declaration/member suffix in the client.
export function moduleAliases(paths: readonly string[]) {
	const aliases: Record<string, string> = {};
	for (const { id, dir, former } of Object.values(modules)) {
		aliases["mod-" + former] = "mod-" + id;
		const oldDir = dir.replace(/[^/]+$/, former);
		for (const path of paths) {
			if (!path.startsWith(dir + "/")) continue;
			const old = formerPaths[path] ?? oldDir + path.slice(dir.length);
			if (old !== path) aliases[old] = path;
		}
	}
	return aliases;
}

const production = /^(?!.*(?:^|\/)\.)(?!.*(?:^|\/)(?:__tests__|tests?|__fixtures__|fixtures|node_modules|dist|build)\/)(?!.*\.(?:test|spec|stories|d)\.)(?!components\/teach\/(?:check|layout)\.ts$)[A-Za-z0-9_./-]+\.(?:tsx?|mjs)$/;
export const isModule = (path: string) => path === "log.ts" || moduleRoots.some(dir => path.startsWith(dir + "/") && production.test(path.slice(dir.length + 1)));
export const WATCH_SPECS: readonly WatchSpec[] = [
	{ dir: ".", filter: /^(README\.md|log\.ts)$/ },
	...moduleRoots.map(dir => ({ dir, filter: production, recursive: true })),
	{ dir: "web", filter: /^(package\.json|bun\.lock)$/ },
	{ dir: "docs", filter: /(?:\.md|^thread-overview\.layout\.json)$/ },
	{ dir: "scripts", filter: /^build-docs\.ts$/ },
	{ dir: "scripts/docs", filter: /^(?!.*\.test\.).*\.(ts|js|mjs|css)$/ },
	{ dir: "specs/tla", filter: /\.tla$/ },
	{ dir: "edge/tsnet-mcp", filter: /\.go$/ },
	{ dir: "web/public", filter: /^log\.svg$/ },
	{ dir: "web/src", filter: /^index\.css$/ },
	{ dir: "web/src/components/teach", filter: /^(thread-map(?:\.template|-phone)\.svg|layout\.json)$/ },
	{ dir: "web/src/components", filter: /^(circuit-styles\.css)$/ },
];

export function matchesDocsInput(relPath: string): boolean {
	const clean = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
	const slash = clean.lastIndexOf("/");
	const dir = slash === -1 ? "." : clean.slice(0, slash);
	const base = slash === -1 ? clean : clean.slice(slash + 1);
	for (const spec of WATCH_SPECS) {
		if (spec.recursive ? clean.startsWith(spec.dir + "/") && spec.filter.test(clean.slice(spec.dir.length + 1)) : spec.dir === dir && spec.filter.test(base)) return true;
	}
	return false;
}
