import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArtifactScheme } from "../web/src/lib/artifact-scheme.ts";
import { MEDIA_OBSERVER_SCRIPT } from "../web/src/lib/media-use.ts";

// ---- Rendering: our own bundle, esbuild, Tailwind ----

const web = (dir: string): string => join(dir, "web", "node_modules");
// Bare imports an artifact may use, mapped to files of the bundle.
const RUNTIME: Record<string, string> = {
	react: "react.js",
	"react/jsx-runtime": "react-jsx-runtime.js",
	"react/jsx-dev-runtime": "react-jsx-runtime.js",
	"react-dom": "react-dom.js",
	"react-dom/client": "react-dom-client.js",
	"lucide-react": "lucide-react.js",
	"@xyflow/react": "xyflow.js",
	reactflow: "xyflow.js",
	elkjs: "elkjs.js",
	"elkjs/lib/elk.bundled.js": "elkjs.js",
	"elkjs/lib/elk-api": "elkjs.js",
	// shadcn/ui + Design Kit composites: imported as "@log/ui", "@/design-kit", or "@/components/ui/<name>" (web/file-runtime/ui.ts)
	"@log/ui": "ui.js",
	"@/design-kit": "ui.js",
	"@/lib/utils": "ui.js",
	cn: "ui.js",
};
const uiNames = (dir: string): string[] => {
	try {
		return readdirSync(join(dir, "web", "src", "components", "ui"))
			.filter((f) => f.endsWith(".tsx") && f !== "sonner.tsx")
			.map((f) => f.slice(0, -4));
	} catch {
		return [];
	}
};
const designKitNames = (dir: string): string[] => {
	try {
		return readdirSync(join(dir, "web", "src", "design-kit"))
			.filter((f) => f.endsWith(".tsx"))
			.map((f) => f.slice(0, -4));
	} catch {
		return [];
	}
};
// A source that imports shadcn/ui or @log/ui gets log's theme (index.css: tokens, light and dark, base layer,
// animations) and the classes its components use; any other keeps the plain Tailwind it always had.
const USES_UI = /["'](?:@log\/ui|@\/design-kit(?:\/[\w-]+)?|@\/components\/ui\/[\w-]+|@\/lib\/utils)["']/;
// The frame is srcdoc in an opaque origin, so the bundle's URLs are absolute; the view fills in its origin.
const ORIGIN = "__ARTIFACT_ORIGIN__";
let runtime: Record<string, string> = RUNTIME;
const importMap = (): string =>
	`<script type="importmap">${JSON.stringify({ imports: Object.fromEntries(Object.entries(runtime).map(([k, f]) => [k, `${ORIGIN}/artifact-runtime/${f}`])) })}</script>`;
// The theme's dark tokens hang on .dark, as in the app; the frame follows the system scheme, as the app does.
const DARK = `<script>(()=>{const m=matchMedia("(prefers-color-scheme: dark)");const f=()=>document.documentElement.classList.toggle("dark",m.matches);f();m.addEventListener("change",f)})()</script>`;
const script = (s: string): string => JSON.stringify(s).replace(/</g, "\\u003c");
// No network: scripts, styles, images, fonts and media come from the page itself or our bundle; fetch and the like go nowhere.
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: ${ORIGIN}; style-src 'unsafe-inline' ${ORIGIN}; img-src data: blob: ${ORIGIN}; font-src data: ${ORIGIN}; media-src data: blob: ${ORIGIN}; worker-src blob:; connect-src 'none'">`;
// Live root visual identity + compiled layout geometry sync: loads /api/visual/tokens.css on initial paint and
// updates tokens, `--log-*` geometry vars, and `window.logLayout` in-place on postMessage.
// Emitted after compiled Tailwind/index.css so root visual tokens and [data-scheme] scopes win over default shadcn
// variables while still allowing author styles in <head> or inline Tailwind classes to override cleanly.
const VISUAL_SYNC = `<link id="log-visual-tokens" rel="stylesheet" href="${ORIGIN}/api/visual/tokens.css"><style id="log-visual-live"></style><style id="log-layout-vars"></style><script>(()=>{const r=document.documentElement;addEventListener("message",(e)=>{const d=e.data;if(!d||typeof d!=="object")return;if(d.type==="log:visual"){if(typeof d.css==="string"){const s=document.getElementById("log-visual-live");if(s)s.textContent=d.css;}if(typeof d.layoutCss==="string"){const l=document.getElementById("log-layout-vars");if(l)l.textContent=d.layoutCss;}if(d.geometry&&typeof d.geometry==="object"){window.logLayout=d.geometry;if(typeof d.geometry.mobile==="boolean")r.dataset.mobile=d.geometry.mobile?"1":"0";try{window.dispatchEvent(new CustomEvent("log:layout",{detail:d.geometry}));}catch{}}if(typeof d.layout==="string")r.dataset.visualLayout=d.layout;if(typeof d.density==="string")r.dataset.visualDensity=d.density;if(typeof d.scheme==="string"&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(d.scheme))r.dataset.activeScheme=d.scheme;}else if(d.type==="log:theme"){r.classList.toggle("dark",!!d.dark);r.dataset.theme=d.dark?"dark":"light";}})})()</script>`;
const BASE_HEAD = `${CSP}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`;
const BASE_TAIL = `${VISUAL_SYNC}${MEDIA_OBSERVER_SCRIPT}<style>:where(html,body){min-height:100%}body{margin:0}</style>`;
const BASE = `${BASE_HEAD}${BASE_TAIL}`;
// Errors show in the frame and go to the view (artifact:error), so a broken version says why.
const ERRORS = `<script>(()=>{const show=(m)=>{parent.postMessage({type:"artifact:error",message:String(m)},"*");const p=document.createElement("pre");p.style.cssText="margin:0;padding:12px;color:#c00;white-space:pre-wrap;font:12px ui-monospace,monospace";p.textContent=String(m);document.body.prepend(p)};addEventListener("error",(e)=>show(e.error?.stack||e.message));addEventListener("unhandledrejection",(e)=>show(e.reason?.stack||e.reason))})()</script>`;

const errorPage = (message: string): string =>
	`<!doctype html><html><head>${BASE}</head><body><pre style="margin:0;padding:12px;color:#c00;white-space:pre-wrap;font:12px ui-monospace,monospace">${message.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"))}</pre><script>parent.postMessage({type:"artifact:error",message:${script(message)}},"*")</script></body></html>`;

type EsbuildModule = {
	transform: (source: string, opts: Record<string, unknown>) => Promise<{ code: string }>;
};
type TailwindCompiler = {
	build: (candidates: string[]) => string;
};
type TailwindModule = {
	compile: (
		css: string,
		opts: {
			base: string;
			loadStylesheet: (id: string) => Promise<{ path: string; base: string; content: string }>;
			loadModule?: (id: string, base: string, kind: "plugin" | "config") => Promise<{ path: string; base: string; module: unknown }>;
		},
	) => Promise<TailwindCompiler>;
};
type OxideScanner = (content: string, extension: string) => string[];

export const makeRenderer = (dir: string) => {
	const require = createRequire(join(web(dir), "x.js"));
	runtime = {
		...RUNTIME,
		...Object.fromEntries(uiNames(dir).map((n) => [`@/components/ui/${n}`, "ui.js"])),
		...Object.fromEntries(designKitNames(dir).map((n) => [`@/design-kit/${n}`, "ui.js"])),
	};
	let esbuild: EsbuildModule | undefined;
	let tailwind: TailwindCompiler | undefined;
	let themed: TailwindCompiler | undefined;
	let uiSource: string | undefined;
	let scanner: OxideScanner | undefined;
	const tools = async (): Promise<{ esbuild: EsbuildModule; tailwind: TailwindCompiler; scanner: OxideScanner }> => {
		esbuild ??= (await import(join(web(dir), "esbuild", "lib", "main.js"))) as EsbuildModule;
		if (!tailwind) {
			const { compile } = (await import(join(web(dir), "tailwindcss", "dist", "lib.mjs"))) as TailwindModule;
			const twDir = join(web(dir), "tailwindcss");
			tailwind = await compile('@import "tailwindcss";', {
				base: twDir,
				loadStylesheet: async () => ({ path: join(twDir, "index.css"), base: twDir, content: await readFile(join(twDir, "index.css"), "utf8") }),
			});
		}
		scanner ??= (() => {
			try {
				const { Scanner } = require("@tailwindcss/oxide") as { Scanner: new (o: Record<string, never>) => { scanFiles(files: Array<{ content: string; extension: string }>): string[] } };
				return (content: string, extension: string) => new Scanner({}).scanFiles([{ content, extension }]);
			} catch {
				return (content: string) => content.split(/[\s"'`{}<>=;]+/).filter(Boolean);
			}
		})();
		return { esbuild, tailwind, scanner };
	};
	// log's own index.css, compiled once: its imports resolved from web/, the Geist font left to the system's sans.
	const themedTools = async (): Promise<{ themed: TailwindCompiler; uiSource: string }> => {
		await tools();
		if (!themed || uiSource === undefined) {
			const { compile } = (await import(join(web(dir), "tailwindcss", "dist", "lib.mjs"))) as TailwindModule;
			const src = join(dir, "web", "src");
			const files: Record<string, string> = {
				tailwindcss: join(web(dir), "tailwindcss", "index.css"),
				"./typeset.css": join(src, "typeset.css"),
				"tw-animate-css": join(web(dir), "tw-animate-css", "dist", "tw-animate.css"),
				"shadcn/tailwind.css": join(web(dir), "shadcn", "dist", "tailwind.css"),
			};
			// Lower top-level :root and .dark token blocks to zero specificity so /api/visual/tokens.css
			// (:where(:root), :where([data-scheme])) and live log:visual updates override shadcn defaults cleanly.
			const indexCss = (await readFile(join(src, "index.css"), "utf8")).replace(/^(:root|\.dark)\s*\{/gm, ":where($1) {");
			themed = await compile(indexCss, {
				base: src,
				// Only index.css may request the bundled fallback. Never resolve a module from CSS input.
				loadModule: async (id, base, kind) => {
					if (base !== src || kind !== "plugin" || id !== "../scripts/provider-defaults.ts")
						throw new Error("Unsupported artifact theme module");
					const { default: plugin } = await import("../web/scripts/provider-defaults.ts");
					return { path: join(src, id), base: join(src, "../scripts"), module: plugin };
				},
				loadStylesheet: async (id) => {
					const path = files[id];
					return path ? { path, base: join(path, ".."), content: await readFile(path, "utf8") } : { path: id, base: src, content: "" };
				},
			});
			const uiFiles = [
				...uiNames(dir).map((n) => join(src, "components", "ui", `${n}.tsx`)),
				...designKitNames(dir).map((n) => join(src, "design-kit", `${n}.tsx`)),
			];
			uiSource = (await Promise.all(uiFiles.map((f) => readFile(f, "utf8")))).join("\n");
		}
		return { themed, uiSource };
	};
	// The Tailwind CSS for exactly the classes a source uses: web/'s Tailwind v4, compiled per version and cached, so
	// any class works (arbitrary values too) and the frame carries a few KB rather than a whole prebuilt sheet.
	const css = async (source: string, extension: string): Promise<string> => {
		const { tailwind: tw, scanner: scan } = await tools();
		if (!USES_UI.test(source)) return tw.build(scan(source, extension));
		const { themed: th, uiSource: ui } = await themedTools();
		return th.build([...scan(source, extension), ...scan(ui, "tsx")]);
	};
	const frame = async (type: string, source: string): Promise<string | undefined> => {
		if (type === "react") {
			const { esbuild: eb } = await tools();
			let code: string;
			try {
				code = (await eb.transform(source, { loader: "tsx", jsx: "automatic", format: "esm", target: "es2022", sourcefile: "artifact.tsx" })).code;
			} catch (e: unknown) {
				return errorPage(e instanceof Error ? e.message : String(e));
			}
			const flow = /["']@xyflow\/react["']|["']reactflow["']/.test(source) ? `<link rel="stylesheet" href="${ORIGIN}/artifact-runtime/xyflow.css">` : "";
			const dark = USES_UI.test(source) ? DARK : "";
			const scheme = parseArtifactScheme("react", source);
			const htmlOpen = scheme ? `<html data-scheme="${scheme}">` : "<html>";
			return `<!doctype html>${htmlOpen}<head>${BASE_HEAD}${dark}${importMap()}${flow}<style>${await css(source, "tsx")}</style>${BASE_TAIL}${ERRORS}</head><body><div id="root"></div><script type="module">
const url = URL.createObjectURL(new Blob([${script(code)}], { type: "text/javascript" }));
const [{ createElement }, { createRoot }, m] = await Promise.all([import("react"), import("react-dom/client"), import(url)]);
if (typeof m.default !== "function") throw new Error("The artifact has no default export (a React component).");
createRoot(document.getElementById("root")).render(createElement(m.default));
</script></body></html>`;
		}
		if (type === "html") {
			const scheme = parseArtifactScheme("html", source);
			const head = `${BASE_HEAD}${importMap()}<style>${await css(source, "html")}</style>${BASE_TAIL}${ERRORS}`;
			if (/<head[^>]*>/i.test(source)) {
				let doc = source.replace(/<head[^>]*>/i, (h) => h + head);
				if (scheme && /<html\b[^>]*>/i.test(doc) && !/<html\b[^>]*\bdata-scheme\s*=/i.test(doc)) {
					doc = doc.replace(/<html\b([^>]*)>/i, `<html$1 data-scheme="${scheme}">`);
				}
				return doc;
			}
			const htmlOpen = scheme ? `<html data-scheme="${scheme}">` : "<html>";
			return `<!doctype html>${htmlOpen}<head>${head}</head><body>${source}</body></html>`;
		}
		if (type === "svg") {
			const scheme = parseArtifactScheme("svg", source);
			const htmlOpen = scheme ? `<html data-scheme="${scheme}">` : "<html>";
			return `<!doctype html>${htmlOpen}<head>${BASE_HEAD}${BASE_TAIL}<style>body{display:grid;place-items:center;min-height:100vh}svg{max-width:100%;height:auto}</style></head><body>${source}</body></html>`;
		}
		return undefined; // markdown and code render in the view itself
	};
	return { frame };
};
