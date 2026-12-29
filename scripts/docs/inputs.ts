// Canonical registry of every input directory/pattern that feeds `scripts/build-docs.ts`,
// `scripts/docs/pilot.ts`, and `scripts/docs/capabilities.ts`.
// Never match GENERATED_DOCS, `node_modules`, or user state.

/** Every file `scripts/build-docs.ts` writes. Watching one would rebuild forever. */
export const GENERATED_DOCS: readonly string[] = [
	"docs/index.html",
	"docs/codemode-map.svg",
	"docs/llms.txt",
	"web/src/components/teach/thread-map.svg",
];

/** The headline diagram: its source and the compiled copy that `teach/lessons.tsx` imports, so a change needs a web build. */
export const DIAGRAM_ASSETS: readonly string[] = [
	"web/src/components/teach/thread-map.template.svg",
	"web/src/components/teach/thread-map.svg",
];

/** Public markdown: README.md and the files directly in docs/. No app code imports or reads these. */
export const isPublicMarkdown = (path: string): boolean => /^(?:README|docs\/[A-Za-z0-9][\w.-]*)\.md$/.test(path);

export interface WatchSpec {
	dir: string;
	filter: RegExp;
}

export const WATCH_SPECS: readonly WatchSpec[] = [
	{ dir: ".", filter: /^(README\.md|log\.ts)$/ },
	{ dir: "server", filter: /\.(ts|mjs)$/ },
	{ dir: "harness", filter: /\.(ts|mjs)$/ },
	{ dir: "workers", filter: /\.(ts|mjs)$/ },
	{ dir: "artifacts", filter: /\.(ts|mjs)$/ },
	{ dir: "memory", filter: /\.(ts|mjs)$/ },
	{ dir: "todos", filter: /\.(ts|mjs)$/ },
	{ dir: "usage", filter: /\.(ts|mjs)$/ },
	{ dir: "explorer", filter: /\.(ts|mjs)$/ },
	{ dir: "ref", filter: /\.(ts|mjs)$/ },
	{ dir: "docs", filter: /\.md$/ },
	{ dir: "scripts", filter: /^build-docs\.ts$/ },
	{ dir: "scripts/docs", filter: /\.(ts|js|css)$/ },
	{ dir: "specs/tla", filter: /\.tla$/ },
	{ dir: "edge/tsnet-mcp", filter: /\.go$/ },
	{ dir: "web/public", filter: /^log\.svg$/ },
	{ dir: "web/src", filter: /^index\.css$/ },
	{ dir: "web/src/components/teach", filter: /^(thread-map(?:\.template|-phone)\.svg|graphs\.ts|scene\.ts|layout\.json)$/ },
	{ dir: "web/src/components", filter: /^(circuit-styles\.css|ToposShell\.tsx|Codemode\.tsx)$/ },
	{ dir: "web/src/components/explorer", filter: /^(?!.*\.test\.ts$).*\.(ts|tsx)$/ },
	{ dir: "web/src/lib", filter: /^(?![\w-]+\.test\.ts$)[\w-]+\.ts$/ },
];

export function matchesDocsInput(relPath: string): boolean {
	const clean = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
	const slash = clean.lastIndexOf("/");
	const dir = slash === -1 ? "." : clean.slice(0, slash);
	const base = slash === -1 ? clean : clean.slice(slash + 1);
	for (const spec of WATCH_SPECS) {
		if (spec.dir === dir && spec.filter.test(base)) return true;
	}
	return false;
}
