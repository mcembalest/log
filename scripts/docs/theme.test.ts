import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { parseVisualSchemes, VISUAL_PRESETS, visualSchemesProblem } from "../../web/src/lib/visual-tokens.ts";
import { codeLines, highlightJs, syntaxCss } from "./highlight.ts";
import { iconCss } from "./icons.ts";
import { compileHeadlineSvg, docsThemeCss, headlineTokens, PROFILE, profileProblem, standaloneTokens, type PublicationProfile } from "./theme.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const TEACH = "web/src/components/teach";
const template = read(`${TEACH}/thread-map.template.svg`);
const copy = (): PublicationProfile => structuredClone(PROFILE);

// selector -> its declarations
const blocks = (css: string) =>
	new Map([...css.matchAll(/^(\S[^{]*) \{\n([^}]*)\}/gm)].map((m) => [m[1], new Map([...m[2].matchAll(/^\t([\w-]+): (.*);$/gm)].map((d) => [d[1], d[2]]))]));

describe("publication profile", () => {
	test("passes the shared strict scheme validation and survives parsing unchanged", () => {
		assert.equal(profileProblem(PROFILE), undefined);
		const schemes = [...PROFILE.docs, PROFILE.headline];
		assert.equal(visualSchemesProblem(schemes), undefined);
		for (const [i, parsed] of parseVisualSchemes(schemes).entries()) {
			assert.equal(parsed.id, schemes[i].id);
			assert.deepEqual(parsed.fonts, schemes[i].fonts);
			for (const mode of ["light", "dark"] as const)
				for (const k of ["surface", "surface2", "fg", "muted", "border", "accent", "alert"] as const) assert.equal(parsed[mode][k], schemes[i][mode][k]);
		}
	});

	test("rejects an unsafe color, extra color or font, and a missing tint", () => {
		const cases: [RegExp, (p: PublicationProfile) => void][] = [
			[/docs: light\.accent is not a color/, (p) => { p.docs[0].light.accent = "red;}body{display:none"; }],
			[/headline: extra\.light\.log is not a color/, (p) => { p.headline.extra.light.log = "url(https://example.com)"; }],
			[/docs: fonts\.body is not a safe font stack/, (p) => { p.docs[0].fonts.body = "x</style>"; }],
			[/docs: extra\.dark\.tint is missing/, (p) => { delete p.docs[0].extra.dark.tint; }],
			[/docs-contrast: extra\.light\.card is missing/, (p) => { delete p.docs[1].extra.light.card; }],
		];
		for (const [want, edit] of cases) {
			const p = copy();
			edit(p);
			assert.match(profileProblem(p) ?? "", want);
			assert.throws(() => docsThemeCss(p), want);
		}
	});
});

describe("the docs wear the app's stock look", () => {
	const index = read("web/src/index.css");
	// The one rule of index.css with this selector that declares the token.
	const token = (selector: string, name: string) => {
		const values = [...index.matchAll(new RegExp(`^${selector.replace(/[.:]/g, "\\$&")} \\{\\n([^}]*)\\}`, "gm"))].flatMap((m) => [...m[1].matchAll(new RegExp(`^\\s*${name}: ([^;]+);`, "gm"))].map((d) => d[1]));
		assert.equal(values.length, 1, `web/src/index.css: ${selector} ${name}`);
		return values[0];
	};

	test("the primary scheme is web/src/index.css's own tokens, verbatim", () => {
		const [primary] = PROFILE.docs;
		for (const [mode, selector, brand] of [["light", ":root", "@theme"], ["dark", ".dark", ".dark"]] as const) {
			const want = { surface: "--background", surface2: "--muted", fg: "--foreground", muted: "--muted-foreground", border: "--border", alert: "--destructive" } as const;
			for (const [key, name] of Object.entries(want)) assert.equal(primary[mode][key as keyof typeof want], token(selector, name), `${mode} ${key} is ${name}`);
			assert.equal(primary[mode].accent, token(brand, "--color-brand-text"), `${mode} accent`);
			assert.equal(primary.extra[mode].card, token(selector, "--card"), `${mode} card`);
		}
		assert.equal(`${primary.radius! / 16}rem`, token(":root", "--radius"));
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
		const text = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
		assert.equal(text(html), src);
		assert.equal(text(codeLines(html)), src);
		assert.equal(codeLines(html).match(/class="ln"/g)!.length, 2);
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
			const want = { bg: p.surface, ink: p.fg, muted: p.muted, panel: p.surface2, line: p.border, accent: p.accent, tint: scheme.extra[mode].tint, card: scheme.extra[mode].card, alert: p.alert };
			for (const [name, value] of Object.entries(want)) assert.equal(vars.get(`--${name}`), value, `${selector} --${name}`);
			assert.equal(vars.get("color-scheme"), mode);
		}
		assert.equal(css.get(":root")!.get("--font-text"), primary.fonts.body);
		assert.equal(css.get(":root")!.get("--font-code"), primary.fonts.mono);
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
		assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1300 920"/);
	});

	test("uses every token the profile declares, and fails on one it doesn't", () => {
		const used = new Set([...template.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1]));
		assert.deepEqual([...used].sort(), Object.keys(headlineTokens()).sort());
		assert.throws(() => compileHeadlineSvg("<svg fill=\"{{color.nope}}\"/>"), /unknown token \{\{color\.nope\}\}/);
		const p = copy();
		p.headline.light.accent = "var(--accent)";
		assert.throws(() => compileHeadlineSvg(template, p), /left unresolved/);
	});

	test("a new theme recolors the diagram but never the vendor marks or artifact pictures", () => {
		const p = copy();
		for (const k of ["surface", "surface2", "fg", "muted", "border", "accent", "alert"] as const) p.headline.light[k] = "#010203";
		p.headline.light.viz = ["#010203"];
		for (const k of Object.keys(p.headline.extra.light)) p.headline.extra.light[k] = "#010203";
		p.headline.fonts.body = '"My Font", serif';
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

test("the theme modules read nothing: no file, environment or package", () => {
	const theme = read("scripts/docs/theme.ts");
	const tokens = read("web/src/lib/visual-tokens.ts");
	assert.deepEqual([...theme.matchAll(/\bfrom "([^"]+)"/g)].map((m) => m[1]), ["../../web/src/lib/visual-tokens.ts"]);
	assert.deepEqual([...tokens.matchAll(/^import\b.*$/gm)], []);
	for (const src of [theme, tokens]) assert.doesNotMatch(src, /\bimport\(|\brequire\(|\bprocess\.|\bBun\.|\bhomedir\b/);
});
