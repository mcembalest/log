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

/**
 * Docs data modules: the rows of a table and nothing else, so an edit runs the docs checks alone (scope docs-data).
 * Each file is its exact import lines, then one `export const` of string literals, arrays, objects, `+` and the
 * vocabulary names in DATA_REF. Nothing in it can call, import, assign or define anything, so it runs no code and
 * reaches only the docs modules that import it. The classifier and build-docs.ts --check share this grammar; --check
 * also type-checks the files, which the docs-data scope otherwise skips.
 */
export const DOCS_DATA: ReadonlyMap<string, readonly string[]> = new Map([
	["scripts/docs/capabilities-data.ts", [
		'import type { CapabilitySpec } from "./capabilities.ts";',
		'import { modules, names } from "../../web/src/lib/vocabulary.ts";',
		"export const CAPABILITIES: readonly CapabilitySpec[] = ",
	]],
	["scripts/docs/publication-data.ts", [
		'import type { Publication } from "./publication.ts";',
		"export const PUBLICATION: Publication = ",
	]],
	["scripts/docs/http-data.ts", [
		'import type { HttpIndexData } from "./http-index.ts";',
		"export const HTTP_INDEX: HttpIndexData = ",
	]],
]);
// Plain string properties of web/src/lib/vocabulary.ts, named one by one so no chain reaches a prototype or a function.
const DATA_REF = /^(?:names\.(?:files|folders|library|topos|plex|runtime)|modules\.(?:files|library|topos|runtime)\.(?:id|title|dir|former))$/;
// A comment ends at any line terminator JavaScript knows, so nothing after U+2028 hides as a comment.
const DATA_TOKEN = /\s+|\/\/[^\n\r\u2028\u2029]*|"(?:[^"\\\n\r]|\\[^\n\r])*"|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|[[\]{},:+;]/y;

/** Why `source` is not a valid docs data module at `path`, or undefined when it is. */
export function docsDataProblem(path: string, source: string): string | undefined {
	const header = DOCS_DATA.get(path);
	if (!header) return "not a docs data module";
	if (source.length > 1 << 18) return "docs data module over 256 KiB";
	// Comment and blank lines, then each import line exactly, then the declaration.
	const lines = source.split("\n");
	let i = 0;
	const skip = () => { while (i < lines.length && /^[ \t]*(?:\/\/.*)?$/.test(lines[i])) i++; };
	for (const line of header.slice(0, -1)) {
		skip();
		if (lines[i++] !== line) return `docs data module must import exactly: ${line}`;
	}
	skip();
	const declaration = lines.slice(i).join("\n");
	const head = header.at(-1)!;
	if (!declaration.startsWith(head)) return `docs data module must declare: ${head.trim()}`;
	const tokens: string[] = [];
	for (let at = head.length; at < declaration.length; ) {
		DATA_TOKEN.lastIndex = at;
		const m = DATA_TOKEN.exec(declaration);
		if (!m) return `docs data module: unexpected ${JSON.stringify(declaration[at])} (data only)`;
		at = DATA_TOKEN.lastIndex;
		if (!/^\s|^\/\//.test(m[0])) tokens.push(m[0]);
	}
	let t = 0;
	const isString = (tok = "") => tok.startsWith('"');
	const value = (depth: number): string | undefined => {
		if (depth > 8) return "nested too deep";
		const open = tokens[t];
		if (open === "[" || open === "{") {
			t++;
			const close = open === "[" ? "]" : "}";
			const keys = new Set<string>();
			while (tokens[t] !== close) {
				if (open === "{") {
					const key = tokens[t++];
					// A quoted key without escapes, so its name is the text between the quotes.
					if (!key || !/^(?:[A-Za-z_$][\w$]*|"[^"\\]*")$/.test(key)) return `bad key ${JSON.stringify(key ?? "end of file")}`;
					const name = isString(key) ? key.slice(1, -1) : key;
					if (name === "__proto__" || keys.has(name)) return `duplicate or reserved key ${JSON.stringify(name)}`;
					keys.add(name);
					if (tokens[t++] !== ":") return `expected : after ${JSON.stringify(name)}`;
				}
				const bad = value(depth + 1);
				if (bad) return bad;
				if (tokens[t] === ",") t++;
				else if (tokens[t] !== close) return `expected , or ${close}`;
			}
			t++;
			return;
		}
		for (;;) {
			const atom = tokens[t++];
			if (!atom || !(isString(atom) || DATA_REF.test(atom))) return `not a string, array, object or vocabulary name: ${JSON.stringify(atom ?? "end of file")}`;
			if (tokens[t] !== "+") return;
			t++;
		}
	};
	const bad = value(0);
	if (bad) return `docs data module: ${bad}`;
	if (tokens[t] !== ";" || t + 1 !== tokens.length) return "docs data module: anything after the declaration's ; (data only)";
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
