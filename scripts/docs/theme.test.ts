import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, test } from "node:test";
import { BUILTIN_SCHEMES, LOG_PUBLIC_SCHEME, parseVisualSchemes, renderVisualCss, resolveVisualIdentity, VISUAL_PRESETS, visualSchemesProblem } from "../../web/src/lib/visual-tokens.ts";
import { codeLines, highlightJs, syntaxCss } from "./highlight.ts";
import { iconCss } from "./icons.ts";
import { matchesDocsInput, OVERVIEW_LAYOUT, overviewLayout } from "./inputs.ts";
import { codemodeMapProblems, headlineFocus, headlineInset } from "./codemode-map.ts";
import { CIRCUITS, circuitGraph, circuitWireProblems, codemodeMapSvg, frameAt, NARROW_VIEWPORT, visualProblems } from "./pilot.ts";
import { compileHeadlineSvg, docsThemeCss, headlineTokens, presetExampleProblems, PROFILE, profileProblem, standaloneTokens, type PublicationProfile } from "./theme.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const TEACH = "web/src/components/teach";
const template = read(`${TEACH}/thread-map.template.svg`);
const copy = (): PublicationProfile => structuredClone(PROFILE);

// selector -> its declarations
const blocks = (css: string) =>
	new Map([...css.matchAll(/^(\S[^{]*) \{\n([^}]*)\}/gm)].map((m) => [m[1], new Map([...m[2].matchAll(/^\t([\w-]+): (.*);$/gm)].map((d) => [d[1], d[2]]))]));

describe("publication profile", () => {
	test("the public examples use built-ins, even if the same ID is valid in an instance", () => {
		for (const example of ['{ "visual": { "preset": "studio" } }', "visual: { preset: 'studio' }", '"visual.preset": "studio"']) {
			assert.deepEqual(presetExampleProblems(example), []);
			for (const id of ["docs", "custom", "constructor"]) assert.equal(presetExampleProblems(example.replace("studio", id)).length, 1);
		}
		assert.deepEqual(presetExampleProblems('other: { preset: "custom" }'), []);
	});

	test("passes the shared strict scheme validation and survives parsing unchanged", () => {
		assert.equal(profileProblem(PROFILE), undefined);
		assert.deepEqual(Object.keys(PROFILE), ["docs"]);
		const schemes = [...PROFILE.docs];
		assert.equal(visualSchemesProblem(schemes), undefined);
		for (const [i, parsed] of parseVisualSchemes(schemes).entries()) {
			assert.equal(parsed.id, schemes[i].id);
			assert.deepEqual(parsed.fonts, schemes[i].fonts);
			for (const mode of ["light", "dark"] as const)
				for (const k of ["surface", "surface2", "fg", "muted", "border", "accent", "alert"] as const) assert.equal(parsed[mode][k], schemes[i][mode][k]);
		}
	});

	test("the public scheme compiles verbatim in the app without changing preset selection", () => {
		assert.equal(PROFILE.docs[0], LOG_PUBLIC_SCHEME);
		assert.ok(matchesDocsInput("web/src/lib/visual-tokens.ts"));
		assert.deepEqual(BUILTIN_SCHEMES.map(s => s.id), ["editorial", "studio", "high-contrast"]);
		const raw = { "visual.preset": LOG_PUBLIC_SCHEME.id };
		assert.deepEqual(resolveVisualIdentity(raw), resolveVisualIdentity({}));
		const instance = parseVisualSchemes([{ id: "docs", radius: 3 }], "instance");
		assert.equal(resolveVisualIdentity(raw, instance).radius, 3);
		const app = resolveVisualIdentity(raw, [LOG_PUBLIC_SCHEME]);
		assert.deepEqual(app, resolveVisualIdentity(raw, parseVisualSchemes(PROFILE.docs)));
		const css = renderVisualCss(app);
		for (const key of ["light", "dark", "radius", "hairline", "scale", "fonts", "density", "layout"] as const)
			assert.deepEqual(app[key], LOG_PUBLIC_SCHEME[key]);
		for (const value of [app.light.accent, app.dark.accent, app.fonts.mono, app.fonts.body])
			assert.ok(css.includes(value));
	});

	test("rejects an unsafe color or font, and a light color the diagrams can't mix", () => {
		const cases: [RegExp, (p: PublicationProfile) => void][] = [
			[/docs: light\.accent is not a color/, (p) => { p.docs[0].light.accent = "red;}body{display:none"; }],
			[/docs: dark\.providers\.local is not a color/, (p) => { p.docs[0].dark.providers!.local = "url(https://example.com)"; }],
			[/docs: fonts\.body is not a safe font stack/, (p) => { p.docs[0].fonts.body = "x</style>"; }],
			[/docs: light\.accent must be #rrggbb/, (p) => { p.docs[0].light.accent = "var(--accent)"; }],
			[/docs: light\.border must be #rrggbb/, (p) => { p.docs[0].light.border = "rgba(0,0,0,0.2)"; }],
			[/docs: light\.providers\.gemini must be #rrggbb/, (p) => { delete p.docs[0].light.providers; }],
		];
		for (const [want, edit] of cases) {
			const p = copy();
			edit(p);
			assert.match(profileProblem(p) ?? "", want);
			for (const compile of [docsThemeCss, headlineTokens, standaloneTokens]) assert.throws(() => compile(p), want);
		}
	});
});

describe("the docs wear Log's one public look", () => {
	const index = read("web/src/index.css");

	test("public docs take Studio roles without importing instance values", () => {
		const primary = PROFILE.docs[0];
		const studio = VISUAL_PRESETS.studio;
		for (const mode of ["light", "dark"] as const) {
			assert.equal(primary[mode].surface, mode === "light" ? studio.light.surface2 : studio.dark.surface);
			assert.equal(primary[mode].fg, studio[mode].fg);
			assert.equal(primary[mode].accent, studio[mode].accentInk);
			assert.equal(primary[mode].alert, studio[mode].alert);
		}
		assert.match(primary.light.border, /^#[0-9a-f]{6}$/i);
		assert.equal(primary.radius, studio.radius);
		assert.equal(primary.hairline, studio.hairline);
		assert.equal(primary.scale, 0.85);
		const prior = docsThemeCss();
		const custom = parseVisualSchemes([{ id: "docs", dark: { accent: "#cafeba" } }], "instance");
		assert.equal(resolveVisualIdentity({ "visual.preset": "docs" }, custom).dark.accent, "#cafeba");
		assert.equal(docsThemeCss(), prior);
		assert.ok(!prior.includes("#cafeba"));
		assert.deepEqual(PROFILE.docs[1].fonts, PROFILE.docs[0].fonts);
	});

	test("the secondary scheme is the built-in High-Contrast", () => {
		for (const mode of ["light", "dark"] as const) assert.deepEqual(PROFILE.docs[1][mode], VISUAL_PRESETS["high-contrast"][mode]);
	});

	test("code takes index.css's syntax colors, light and dark, and keeps its exact text", () => {
		const css = syntaxCss(index);
		assert.equal(css.trim().split("\n").length, index.match(/^(?:\.dark )?\.hljs-/gm)!.length);
		assert.ok(read("docs/index.html").includes(css));
		assert.throws(() => syntaxCss(".hljs-string { color: #2b8a3e; }"), /no dark/);

		const src = 'const n = await tools.read({ path: "a<b" }); // x\nreturn xs.map((x) => x.id > 0.6);';
		const html = highlightJs(src);
		for (const span of ['keyword">await', 'title function_">read', 'attr">path', 'string">&quot;a&lt;b&quot;', 'comment">// x', 'params">x', 'property">id', 'number">0.6'])
			assert.ok(html.includes(`<span class="hljs-${span}</span>`), span);
		const text = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
		assert.equal(text(html), src);
		assert.equal(text(codeLines(html)), src);
		assert.equal(codeLines(html).match(/class="ln"/g)!.length, 2);

		const script = [
			"/* <img src=x>",
			"   & comments */",
			"const pattern = /a+b/;",
			"const t = `</span> & ' ${",
			"  pattern.test(s) ? '<script>' : s",
			"}`;",
			"",
		].join("\n");
		const marked = highlightJs(script);
		assert.match(marked, /class="hljs-regexp"/);
		assert.doesNotMatch(marked, /<(?:img|script)\b/);
		assert.equal(text(codeLines(marked)), script);
		for (const line of marked.split("\n"))
			assert.equal(line.match(/<span /g)?.length ?? 0, line.match(/<\/span>/g)?.length ?? 0, line);
	});
});

describe("docs CSS variables", () => {
	test("compile for light, dark and both secondary scopes from the profile", () => {
		const css = blocks(docsThemeCss());
		assert.deepEqual([...css.keys()], [":root", ":root.dark", '[data-scheme="secondary"]', ':root.dark [data-scheme="secondary"]']);
		const [primary, secondary] = PROFILE.docs;
		for (const [selector, scheme, mode] of [
			[":root", primary, "light"],
			[":root.dark", primary, "dark"],
			['[data-scheme="secondary"]', secondary, "light"],
			[':root.dark [data-scheme="secondary"]', secondary, "dark"],
		] as const) {
			const vars = css.get(selector)!;
			const p = scheme[mode];
			const want = { bg: p.surface, ink: p.fg, muted: p.muted, panel: p.surface2, line: p.border, accent: p.accent, tint: `color-mix(in oklab, ${p.accent} 8%, transparent)`, alert: p.alert };
			for (const [name, value] of Object.entries(want)) assert.equal(vars.get(`--${name}`), value, `${selector} --${name}`);
			assert.equal(vars.get("color-scheme"), mode);
		}
		assert.equal(css.get(":root")!.get("--font-text"), primary.fonts.body);
		assert.equal(css.get(":root")!.get("--font-code"), primary.fonts.mono);
		assert.equal(css.get(":root")!.get("--radius"), "8px");
		assert.equal(css.get(":root")!.get("--scale"), "0.85");
		assert.equal(css.get(":root")!.get("--paper"), primary.light.surface);
	});

	test("controls, code and scoped circuits follow the same geometry and fonts", () => {
		const profile = copy();
		Object.assign(profile.docs[0], { radius: 6, hairline: 2, scale: 1.1 });
		const css = blocks(docsThemeCss(profile)).get(":root")!;
		assert.equal(css.get("--radius"), "6px");
		assert.equal(css.get("--hairline"), "2px");
		assert.equal(css.get("--scale"), "1.1");
		const style = read("scripts/docs/style.css");
		assert.doesNotMatch(style, /1px solid var\(--(?:line|frame)\)|border-radius: 4px/);
		assert.match(style, /main \[id\],[^{]*\{\s*scroll-margin-top: 66px;/);
		assert.ok(style.includes("--font-sans: var(--font-text)"));
		assert.ok(style.includes("--font-mono: var(--font-code)"));
		const guide = read("docs/index.html");
		assert.match(guide, /\.ts-mono\{font-family:var\(--font-mono,/);
		assert.doesNotMatch(guide, /\.ts-mono\{font-family:ui-monospace/);
		assert.ok(style.includes("--circuit-font-body: var(--font-text)"));
		assert.ok(style.includes("--circuit-font-mono: var(--font-code)"));
		const index = read("web/src/index.css");
		for (const step of ["sm", "md", "xl"]) {
			const rule = index.split("\n").find(line => line.trim().startsWith("--radius-" + step + ":"));
			assert.ok(rule && style.includes(rule.trim()), step);
		}
	});

	test("are the only source: style.css declares no theme variable and reads none that is missing", () => {
		const style = read("scripts/docs/style.css");
		const theme = blocks(docsThemeCss()).get(":root")!;
		for (const name of theme.keys()) if (name.startsWith("--")) assert.doesNotMatch(style, new RegExp(`^\\s*${name}:`, "m"));
		const own = new Set([...(iconCss() + style).matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
		for (const [, name] of style.matchAll(/var\((--[\w-]+)/g)) assert.ok(theme.has(name) || own.has(name), `${name} is defined nowhere`);
		assert.ok(read("docs/index.html").includes(docsThemeCss()));
		assert.ok(read("docs/codemode-map.svg").includes(standaloneTokens()));
	});
});

describe("headline diagram", () => {
	const svg = compileHeadlineSvg(template);

	test("compiles, repeatably, to the checked-in self-contained file", () => {
		assert.equal(compileHeadlineSvg(template), svg);
		assert.equal(read(`${TEACH}/thread-map.svg`), svg);
		assert.doesNotMatch(svg, /\{\{|\}\}|var\(/);
		assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1200 742"/);
	});

	test("each device reaches every client, with one shared Web port and one shared MCP port", () => {
		const links = [...svg.matchAll(/data-link="([^"]+)"/g)].map(m => m[1]);
		assert.deepEqual(links.sort(), ["desktop", "laptop", "phone"].flatMap(d => ["browser", "chatgpt", "claude"].map(c => d + " " + c)));
		assert.equal(svg.match(/href="#web-port"/g)?.length, 1);
		assert.equal(svg.match(/href="#mcp-port"/g)?.length, 1);
		const routes = [...svg.matchAll(/data-route="([^"]+)"/g)].map(m => m[1]);
		assert.deepEqual(routes.sort(), ["browser web", "chatgpt mcp", "chatgpt web", "claude mcp", "claude web"]);
		for (const [, port, x, y] of svg.matchAll(/<use href="#(web|mcp)-port" x="(\d+)" y="(\d+)"/g)) {
			const ends = [...svg.matchAll(/data-route="\w+ (\w+)" d="[^"]*? (\d+) (\d+)"/g)].filter(m => m[1] === port);
			assert.equal(ends.length, 2);
			assert.deepEqual(ends.map(m => [Number(m[2]) - Number(x), Number(m[3]) - Number(y)]), [[-32, 0], [32, 0]]);
		}
		for (const [mark, label] of [["tailscale", "Private network"], ["pi-official", "Thread history"], ["rex", "Workers"]]) {
			const pill = svg.split(`href="#mark-${mark}"`);
			assert.equal(pill.length, 2);
			assert.ok(pill[0].split("<g ").at(-1)?.includes('height="34" rx="17"'));
			assert.ok(pill[1].split("</g>")[0].includes(`>${label}</text>`));
		}
		for (const job of ["left", "main", "right"]) {
			const start = new RegExp(`data-job="${job}" d="M(\\d+) (\\d+)`).exec(svg)!;
			const end = new RegExp(`data-result="${job}" d="[^"]+V(\\d+)H(\\d+)"`).exec(svg)!;
			assert.equal(start[1], end[2]);
			assert.ok(Number(start[2]) < Number(end[1]));
		}
	});

	test("the overview zoom follows Main chat and the folder even when the frame moves", () => {
		const layout = /<g id="log-core" transform="[^"]+">/;
		const frame = (transform: string) => svg.replace(layout, `<g id="log-core" transform="${transform}">`);
		const original = frame("translate(0 0) scale(1)");
		const { width, height, x, y, w, h } = headlineFocus(original);
		assert.deepEqual([width, height, x, y, w, h], [1200, 742, 554, 266, 253, 198]);
		const moved = original.replace('data-focus="folder" x="649"', 'data-focus="folder" x="669"');
		assert.equal(headlineFocus(moved).w, w + 20);
		const zoom = (s: string) => codemodeMapSvg(s, PROFILE, "overview").match(/<rect data-zoom="main folder"[^>]+>/)?.[0];
		assert.ok(zoom(svg));
		assert.notEqual(zoom(original), zoom(moved));
		const enlarged = frame("translate(-120 -78.4) scale(1.2)");
		const focus = headlineFocus(enlarged);
		assert.deepEqual([focus.x, focus.y, focus.w, focus.h].map(n => Number(n.toFixed(1))), [544.8, 240.8, 303.6, 237.6]);
		assert.notEqual(zoom(original), zoom(enlarged));
		assert.throws(() => headlineFocus(frame("translate(0 0) scale(0)")), /Invalid Log frame/);
		assert.throws(() => headlineFocus(frame("translate(0 0) scale(2)")), /outside viewBox/);
		assert.throws(() => headlineFocus(svg.replace('data-focus="main"', "")), /one headline frame/);
		assert.throws(() => headlineFocus(svg.replace('data-focus="folder" x="649"', 'data-focus="folder" x="1199"')), /Invalid headline frame/);
	});

	test("uses every token the profile declares, and fails on one it doesn't", () => {
		const used = new Set([...template.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1]));
		assert.deepEqual([...used].sort(), Object.keys(headlineTokens()).sort());
		assert.throws(() => compileHeadlineSvg("<svg fill=\"{{color.nope}}\"/>"), /unknown token \{\{color\.nope\}\}/);
		assert.throws(() => compileHeadlineSvg('<svg fill="var(--accent)"/>'), /left unresolved/);
	});

	test("a new theme recolors the diagram but never the vendor marks or artifact pictures", () => {
		const p = copy();
		const { light } = p.docs[0];
		for (const k of ["surface", "surface2", "fg", "muted", "border", "accent", "alert"] as const) light[k] = "#010203";
		for (const k of ["gemini", "anthropic"] as const) light.providers![k] = "#010203";
		p.docs[0].fonts.body = '"My Font", serif';
		const themed = compileHeadlineSvg(template, p);
		assert.ok(themed.includes('font-family="&quot;My Font&quot;, serif"'));

		// A <g> from its opening tag to its matching close.
		const group = (src: string, at: number) => {
			let depth = 0;
			for (const m of src.slice(at).matchAll(/<g[ >]|<\/g>/g)) {
				depth += m[0] === "</g>" ? -1 : 1;
				if (!depth) return src.slice(at, at + m.index + m[0].length);
			}
			throw new Error("unclosed group");
		};
		const artwork = (src: string) => {
			const marks = ["claude", "chatgpt", "chrome", "log", "tailscale", "pi-official", "rex"].map((id) => {
				const at = src.indexOf(`<g id="mark-${id}"`);
				assert.ok(at >= 0, `mark-${id} is missing`);
				return group(src, at);
			});
			const pictures = [...src.matchAll(/<g transform="translate\(\d+ \d+\)"><rect width="32" height="29" rx="3"/g)].map((m) => group(src, m.index));
			assert.equal(pictures.length, 8);
			return [...marks, ...pictures];
		};
		const art = artwork(svg);
		assert.deepEqual(artwork(themed), art);
		assert.deepEqual(artwork(template), art);
		for (const literal of ["#D97757", "#EA4335", "#FBBC04", "#34A853", "#4285F4", "url(#log-face-hero)", "M420 280H280V140H0V0H420V280Z", "data:image/webp;base64,"])
			assert.ok(art.join("").includes(literal), literal);
		// Everything outside the artwork took the new theme: the one color left is the profile's.
		let rest = themed.replace(/<radialGradient[\s\S]*?<\/radialGradient>/, "");
		for (const piece of art) rest = rest.replace(piece, "");
		assert.deepEqual([...new Set([...rest.matchAll(/(?:fill|stroke|stop-color)="(#[^"]*)"/g)].map((m) => m[1]))], ["#010203"]);
	});
});

test("only bounded inert overview dimensions are valid", () => {
	assert.ok(matchesDocsInput(OVERVIEW_LAYOUT));
	for (const scalePercent of [38, 45]) for (const turnGap of [44, 55]) {
		const layout = { scalePercent, turnGap };
		assert.deepEqual(overviewLayout(JSON.stringify(layout)), layout);
	}
	for (const value of [null, [], {}, { scalePercent: 43 }, { scalePercent: 43, turnGap: 47, onload: "alert(1)" },
		...[37, 46, 43.1, "43", "<script/>", true, {}].map(scalePercent => ({ scalePercent, turnGap: 47 })),
		...[43, 56, 47.5, null].map(turnGap => ({ scalePercent: 43, turnGap }))]) {
		assert.equal(overviewLayout(JSON.stringify(value)), undefined);
	}
	for (const text of ["{", '{"scalePercent":43,"scalePercent":42,"turnGap":47}', '{"scalePercent":43,"turnGap":47,"__proto__":{}}', " ".repeat(257) + read(OVERVIEW_LAYOUT)])
		assert.equal(overviewLayout(text), undefined);
});

test("offline figures reject broken assets, unresolved labels and missing ink", () => {
	assert.deepEqual(visualProblems('<img src="missing.svg"><svg aria-labelledby="lost" fill="var(--d-typo)"></svg>', ""), [
		"missing accessible target #lost", "missing or invalid embedded SVG", "undefined diagram role --d-typo",
	]);
});

test("both circuit layouts keep the parsed wire endpoints and kinds", () => {
	const { g } = circuitGraph(CIRCUITS.branch);
	const fig = read("docs/index.html").split('id="fig-branch"')[1].split("</figure>")[0];
	assert.deepEqual(circuitWireProblems(fig, g), []);
	for (const broken of [
		fig.replace(/data-wire="e_1" data-from="[^"]+"/, 'data-wire="e_1" data-from="wrong"'),
		fig.replace(/data-wire="e_1~1" data-from="[^"]+"/, 'data-wire="e_1~1" data-from="wrong"'),
		fig.replace(/data-edge="[^"]+" data-role="control"/, 'data-edge="wrong" data-role="data"'),
	]) assert.ok(circuitWireProblems(broken, g).length);
});

test("triage and ranking use typed answers and retain the original inputs", async () => {
	const prompts: string[] = [];
	const run = (script: string) => runInNewContext(`(async () => {${script}})()`, {
		m: {},
		models: { classify: async (_: unknown, { state: { item } }: { state: { item: string } }) => ({
			answers: { urgent: { probability: Number(item) / 10 }, topic: { choice: "bug", confidence: Number(item) < 3 ? 0.5 : 0.8 } },
		}) },
		tools: {
			read: async ({ path }: { path: string }) => path === "inbox.json" ? '["2","1","4","3"]'
				: ({ "notes/a.md": "1\n\n2", "notes/b.md": "3\n\n4", "notes/c.md": "5\n\n6" } as Record<string, string>)[path],
			write: async () => {},
			llm_query: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return "done"; },
		},
	});
	const { ranked } = await run(CIRCUITS.sys1.script);
	assert.deepEqual(Array.from(ranked, (row: { item: string }) => row.item), ["4", "3", "2", "1"]);
	await run(CIRCUITS.pilot.script);
	assert.equal(prompts[0], "refine: " + Array(6).fill("bug").join("\n"));
	assert.deepEqual(prompts.slice(3), ["1", "2"]);
});

test("scatter, escalation and replay keep the full wiring diagram on a phone", () => {
	const html = read("docs/index.html");
	for (const id of ["fig-parallel", "fig-branch", "fig-replay"]) {
		const fig = html.split(`id="${id}"`)[1].split("</figure>")[0];
		const threshold = Number(/data-legible-px="(\d+)"/.exec(fig)?.[1]);
		assert.ok(threshold <= frameAt(NARROW_VIEWPORT), `${id} would switch to the ladder`);
		assert.ok(fig.includes(`@container (min-width: ${threshold}px) { #${id} .fig-wide { display: block; }`));
	}
});

test("the escalation circuit sends only low-confidence inputs to the second model", async () => {
	const spec = CIRCUITS.branch;
	const { g } = circuitGraph(spec);
	const query = g.nodes.find(n => n.toolName === "llm_query");
	assert.deepEqual(query?.multiplicity, { kind: "sparse", active: 2, total: 8, gateLabel: "filter" });
	const scored: string[] = [];
	const sent: string[] = [];
	// Include confident negatives and both sides of the 0.6 confidence boundary.
	const probabilities = [0.45, 0, 0.4, 0.6, 0.85, 1, 0.2, 0.55];
	await runInNewContext(`(async () => {${spec.script}})()`, {
		m: {},
		models: { classify: async (_: unknown, { state }: { state: { item: string } }) => {
			scored.push(state.item);
			return { answers: { keep: { probability: probabilities[scored.length - 1] } } };
		} },
		tools: { llm_query: async ({ prompt }: { prompt: string }) => sent.push(prompt) },
	});
	assert.equal(scored.length, 8);
	assert.deepEqual(sent, ["a", "h"]);
	assert.deepEqual(sent, spec.calls.filter(c => c.name === "llm_query").map(c => JSON.parse(c.args).prompt));
});

test("the compact thread and its Code Mode zoom share all three circuits", () => {
	const headline = compileHeadlineSvg(template);
	const original = codemodeMapSvg(headline);
	const nodesAndWires = (s: string) => [...s.matchAll(/data-(?:node|wire)="[^"]+"/g)].map(m => m[0]);
	for (const view of ["overview", "detail"] as const) {
		const svg = codemodeMapSvg(headline, PROFILE, view);
		assert.equal(svg, codemodeMapSvg(headline, PROFILE, view));
		assert.deepEqual(codemodeMapProblems(svg, headline), []);
		assert.deepEqual(nodesAndWires(svg), nodesAndWires(original));
		assert.equal(svg.match(/data-pane="diagram"/g)?.length, 3);
		if (view === "overview") {
			assert.match(svg, /data-place="subroom"/);
			assert.match(svg, /data-input="sibling"/);
			const scale = overviewLayout(read(OVERVIEW_LAYOUT))!.scalePercent / 100;
			const transforms = [...svg.matchAll(/data-compact-circuit="([^"]+)" transform="translate\([^)]+\) scale\(([^)]+)\)"/g)];
			assert.deepEqual(transforms.map(m => [Number(m[1]), Number(m[2])]), Array(3).fill([scale, scale]));
			assert.equal(svg.match(/data-dialogue=/g)?.length, 9);
			assert.equal(svg.match(/data-action="file"/g)?.length, 3);
			assert.equal(svg.match(/data-version="/g)?.length, 4);
			assert.doesNotMatch(svg, /data-pane="code"|JavaScript|models.classify/);
			const labeled = svg.replace('<g data-pane="diagram">', '$&<text>read</text>');
			assert.ok(codemodeMapProblems(labeled, headline).length);
		} else {
			assert.doesNotMatch(svg, /data-inset|data-place=/);
			assert.equal(svg.match(/data-pane="code"/g)?.length, 3);
			assert.match(svg, /models.classify/);
		}
	}
	assert.equal(codemodeMapSvg(headline), original);
});

describe("one identity", () => {
	const svg = compileHeadlineSvg(template);

	test("the diagrams' fonts and core colors are the primary scheme's own", () => {
		const { light, fonts } = PROFILE.docs[0];
		const t = headlineTokens();
		const want = { paper: light.surface, surface: light.surface2, ink: light.fg, muted: light.muted, logLine: light.border, return: light.accent, request: light.alert, mcp: light.providers!.gemini, ownerText: light.providers!.anthropic };
		for (const [name, value] of Object.entries(want)) assert.equal(t[`color.${name}`], value, name);
		assert.equal(t["font.body"], fonts.body);
		for (const [name, value] of Object.entries(t)) if (name.startsWith("color.")) assert.match(value, /^#[0-9a-f]{6}$/i, name);
		const css = standaloneTokens();
		for (const v of [light.surface, light.surface2, light.fg, light.muted, light.border, light.accent, light.alert, fonts.body, fonts.mono]) assert.ok(css.includes(`:${v};`), v);
	});

	test("theme.ts names no color or font outside the two docs schemes, and no picture keeps the old palette", () => {
		const theme = read("scripts/docs/theme.ts");
		assert.doesNotMatch(theme, /#[0-9a-f]{3,8}\b/i);
		assert.doesNotMatch(read("scripts/docs/codemode-map.ts"), /["'`(:]#[0-9a-f]{6}\b/i);
		// The old palette's colors may stay only where the template has them as literals (vendor marks and the miniature
		// artifact pictures are artwork), and in the copy of that artwork inside codemode-map.svg.
		const map = read("docs/thread-overview.svg");
		assert.ok(map.includes(headlineInset(svg)));
		const own = map.replace(headlineInset(svg), "");
		for (const old of ["Geist", "#24303a", "#0d6e66", "#c04a22", "#2b5c8f", "#fcfaf7", "#006adc"]) {
			const count = (text: string) => text.toLowerCase().split(old.toLowerCase()).length - 1;
			assert.equal(count(svg), count(template), `thread-map.svg ${old}`);
			for (const [file, text] of [["theme.ts", theme], ["index.html", read("docs/index.html")], ["codemode-map.svg", own]]) assert.equal(count(text), 0, `${file} ${old}`);
		}
		assert.doesNotMatch(template, /Geist/);
	});

	test("changing the primary scheme recolors the page, thread-map.svg and codemode-map.svg together", () => {
		const p = copy();
		p.docs[0].light.accent = "#7a0b8f";
		p.docs[0].light.surface = "#fdf1e3";
		p.docs[0].fonts.body = '"My Font", serif';
		const themed = compileHeadlineSvg(template, p);
		const map = codemodeMapSvg(themed, p);
		assert.deepEqual(codemodeMapProblems(map, themed), []);
		for (const [name, out, font] of [["docs CSS", docsThemeCss(p), '"My Font"'], ["thread-map.svg", themed, "&quot;My Font&quot;"], ["codemode-map.svg", map, '"My Font"']]) {
			for (const v of ["#7a0b8f", "#fdf1e3", font]) assert.ok(out.includes(v), `${name}: ${v}`);
			for (const v of [PROFILE.docs[0].light.accent, PROFILE.docs[0].light.surface]) assert.ok(!out.includes(v), `${name} still has ${v}`);
		}
		// Drawing another profile leaves no trace: the published one compiles as before.
		assert.equal(codemodeMapSvg(svg, PROFILE, "detail"), read("docs/codemode-map.svg"));
		assert.equal(codemodeMapSvg(svg, PROFILE, "overview"), read("docs/thread-overview.svg"));
	});

	test("only public scheme names, and no home path or credential, in the docs' source or output", () => {
		const files = [
			...readdirSync(join(ROOT, "scripts/docs")).filter((f) => !f.endsWith(".test.ts")).map((f) => `scripts/docs/${f}`),
			"docs/index.html", "docs/codemode-map.svg", "docs/thread-overview.svg", "docs/llms.txt", `${TEACH}/thread-map.svg`, `${TEACH}/thread-map.template.svg`,
		];
		const secrets = [/\/Users\/\w/, /\/home\/[a-z]\w*\//, /\b(?:sk|xox[abp]|gh[pousr])[-_][A-Za-z0-9]{16,}/, /\bAKIA[0-9A-Z]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY/];
		for (const file of files) for (const secret of secrets) assert.doesNotMatch(read(file), secret, file);
		assert.deepEqual(PROFILE.docs.map((s) => [s.id, s.label]), [["docs", "Log public"], ["docs-contrast", "High-Contrast"]]);
	});
});

test("the theme modules read nothing: no file, environment or package", () => {
	const theme = read("scripts/docs/theme.ts");
	const tokens = read("web/src/lib/visual-tokens.ts");
	assert.deepEqual([...theme.matchAll(/\bfrom "([^"]+)"/g)].map((m) => m[1]), ["../../web/src/lib/visual-tokens.ts"]);
	assert.deepEqual([...tokens.matchAll(/^import\b.*$/gm)], []);
	for (const src of [theme, tokens]) assert.doesNotMatch(src, /\bimport\(|\brequire\(|\bprocess\.|\bBun\.|\bhomedir\b/);
});
