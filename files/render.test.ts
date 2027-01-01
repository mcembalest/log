import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArtifactScheme, stripMarkdownFrontmatter } from "../web/src/lib/artifact-scheme.ts";
import { DEFAULT_PROVIDER_COLORS } from "../web/src/lib/visual-tokens.ts";
import { makeRenderer } from "./render.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("files/render @log/ui support", () => {
	test("maps @log/ui into the importmap, enables dark-mode listener, and compiles design-kit classes", async () => {
		const { frame } = makeRenderer(ROOT);
		const src = `
import { MetricStrip, StatusRow, CompactTable, SplitSurface, PanelHeader } from "@log/ui";
export default function Demo() {
  return (
    <div className="p-4">
      <PanelHeader title="Demo" meta="v1" />
      <MetricStrip items={[{ label: "Cost", value: "$1.23" }]} />
      <StatusRow label="Build" state="done" frac={1} metric="ok" />
      <CompactTable rows={[{ id: "a", n: 1 }]} columns={[{ key: "id", label: "ID", render: (r) => r.id }]} rowKey={(r) => r.id} />
      <SplitSurface primary={<div>A</div>} secondary={<div>B</div>} />
    </div>
  );
}
`;
		const html = await frame("react", src);
		assert.ok(html, "expected compiled HTML frame");
		assert.ok(html.includes('"@log/ui":"__ARTIFACT_ORIGIN__/artifact-runtime/ui.js"'));
		assert.ok(html.includes('"@/design-kit":"__ARTIFACT_ORIGIN__/artifact-runtime/ui.js"'));
		assert.ok(html.includes('"@/design-kit/MetricStrip":"__ARTIFACT_ORIGIN__/artifact-runtime/ui.js"'));
		assert.ok(html.includes("prefers-color-scheme: dark"));
		assert.ok(html.includes("tabular-nums"));
		assert.ok(html.includes("--color-brand"));
	});

	test("plain React artifacts without @log/ui or shadcn keep lightweight Tailwind without dark script", async () => {
		const { frame } = makeRenderer(ROOT);
		const html = await frame("react", `export default function Plain() { return <div className="p-2">hi</div>; }`);
		assert.ok(html, "expected compiled HTML frame");
		assert.ok(!html.includes("prefers-color-scheme: dark"));
		assert.ok(!html.includes("--provider-gemini:"));
	});

	test("react, html, and svg artifact frames inherit /api/visual/tokens.css and live log:visual sync", async () => {
		const { frame } = makeRenderer(ROOT);
		const reactHtml = await frame("react", `export default function A() { return <div />; }`);
		const rawHtml = await frame("html", `<h1>Report</h1>`);
		const svgHtml = await frame("svg", `<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`);
		for (const doc of [reactHtml, rawHtml, svgHtml]) {
			assert.ok(doc, "expected rendered frame");
			assert.ok(doc.includes('href="__ARTIFACT_ORIGIN__/api/visual/tokens.css"'));
			assert.ok(doc.includes('id="log-layout-vars"'));
			assert.ok(doc.includes('d.type==="log:visual"'));
			assert.ok(doc.includes("window.logLayout=d.geometry"));
			assert.ok(doc.includes("r.dataset.activeScheme=d.scheme"));
			assert.ok(doc.startsWith("<!doctype html><html>"), "default artifacts omit data-scheme to inherit root primary");
		}
	});

	test("@log/ui React artifacts place compiled index.css before visual tokens and lower :root/.dark specificity", async () => {
		const { frame } = makeRenderer(ROOT);
		const src = `
import { MetricStrip } from "@log/ui";
export default function Demo() {
  return <div className="bg-background text-foreground"><MetricStrip items={[{ label: "A", value: "1" }]} /></div>;
}
`;
		const html = await frame("react", src);
		assert.ok(html, "expected compiled HTML frame");
		const styleIdx = html.indexOf("<style>");
		const tokensIdx = html.indexOf('id="log-visual-tokens"');
		assert.ok(styleIdx > 0 && tokensIdx > styleIdx, "compiled Tailwind/index.css must precede log-visual-tokens");
		const compiledCss = html.slice(styleIdx, tokensIdx);
		assert.ok(compiledCss.includes(":where(:root)"), "expected lowered :where(:root) in compiled index.css");
		assert.ok(compiledCss.includes(":where(.dark)"), "expected lowered :where(.dark) in compiled index.css");
		assert.ok(!/(?:^|[}\s]):root\s*\{/.test(compiledCss), "unlayered :root must not clobber :where(:root) tokens");
		assert.ok(!/(?:^|[}\s])\.dark\s*\{/.test(compiledCss), "unlayered .dark must not clobber :where([data-scheme]) tokens");
	});

	test("themed frames include offline provider defaults before live overrides and treat author CSS as data", async () => {
		const { frame } = makeRenderer(ROOT);
		const author = '<style>@plugin "./not-an-input.mjs";</style>';
		const html = await frame("html", `${author}<main data-ui="@log/ui" class="text-provider-gemini"></main>`);
		assert.ok(html && html.includes(author));
		const css = html.split('id="log-visual-tokens"')[0];
		assert.match(css, /\.text-provider-gemini\s*\{\s*color: var\(--provider-gemini\)/);
		for (const [mode, selector] of [["light", ":where(:root)"], ["dark", ":where(.dark)"]] as const) {
			const block = css.split(selector).find(part => /^\s*\{\s*--provider-/.test(part));
			assert.ok(block, mode);
			for (const [key, value] of Object.entries(DEFAULT_PROVIDER_COLORS[mode])) {
				assert.ok(block.includes(`--provider-${key}: ${value};`));
				assert.ok(block.includes(`--provider-${key}-alt: color-mix(in oklab,var(--provider-${key})`));
			}
		}
	});

	test("the artifact theme rejects other plugins and config directives", async () => {
		const dir = mkdtempSync(join(tmpdir(), "log-render-theme-"));
		try {
			const src = join(dir, "web", "src");
			mkdirSync(src, { recursive: true });
			symlinkSync(join(ROOT, "web", "node_modules"), join(dir, "web", "node_modules"), "dir");
			writeFileSync(join(src, "other.mjs"), 'throw new Error("unexpected module execution");');
			for (const rule of ['@plugin "./other.mjs";', '@config "../scripts/provider-defaults.ts";']) {
				writeFileSync(join(src, "index.css"), rule);
				await assert.rejects(makeRenderer(dir).frame("html", '<main data-ui="@log/ui"></main>'), /Unsupported artifact theme module/);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("whole-artifact scheme opt-in propagates data-scheme onto <html> for react, html, and svg", async () => {
		const { frame } = makeRenderer(ROOT);
		const reactSecondary = await frame("react", `// @scheme: secondary\nexport default function A() { return <div />; }`);
		assert.ok(reactSecondary?.startsWith('<!doctype html><html data-scheme="secondary">'));

		const reactBlock = await frame("react", `/* @scheme: red-blue */\nexport default function B() { return <div />; }`);
		assert.ok(reactBlock?.startsWith('<!doctype html><html data-scheme="red-blue">'));

		const htmlMeta = await frame("html", `<!doctype html><html><head><meta name="log:scheme" content="secondary"></head><body><h1>Hi</h1></body></html>`);
		assert.ok(htmlMeta?.includes('<html data-scheme="secondary">'));

		const htmlNative = await frame("html", `<!doctype html><html data-scheme="red-blue"><head></head><body><h1>Hi</h1></body></html>`);
		assert.ok(htmlNative?.includes('<html data-scheme="red-blue">'));
		assert.equal((htmlNative?.match(/data-scheme=/g) ?? []).length, 1, "does not duplicate existing data-scheme on <html>");

		const htmlFrag = await frame("html", `<!-- @scheme: secondary -->\n<main>Hi</main>`);
		assert.ok(htmlFrag?.startsWith('<!doctype html><html data-scheme="secondary">'));

		const svgSecondary = await frame("svg", `<svg data-scheme="secondary" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`);
		assert.ok(svgSecondary?.startsWith('<!doctype html><html data-scheme="secondary">'));

		const svgComment = await frame("svg", `<!-- @scheme: red-blue -->\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`);
		assert.ok(svgComment?.startsWith('<!doctype html><html data-scheme="red-blue">'));

		const invalidReact = await frame("react", `// @scheme: bad"value\nexport default function C() { return <div />; }`);
		assert.ok(invalidReact?.startsWith("<!doctype html><html>"), "invalid scheme pragma is ignored");
	});
});

describe("artifact scheme parsing & markdown sanitization", () => {
	test("parseArtifactScheme reads markdown frontmatter and rejects invalid slugs", () => {
		assert.equal(parseArtifactScheme("markdown", "---\ntitle: Demo\nscheme: secondary\n---\n# Hi\n"), "secondary");
		assert.equal(parseArtifactScheme("markdown", '---\nscheme: "red-blue"\n---\nBody'), "red-blue");
		assert.equal(parseArtifactScheme("markdown", "---\nscheme: bad;color:red\n---\nBody"), undefined);
		assert.equal(parseArtifactScheme("markdown", "# No frontmatter\nscheme: secondary\n"), undefined);
		assert.equal(stripMarkdownFrontmatter("---\nscheme: secondary\n---\n# Title\n"), "# Title\n");
	});

	test("markdown sanitizer preserves safe data-scheme/data-theme/data-ai-note/data-alert and strips unsafe attributes", () => {
		const md = [
			'<figure data-scheme="secondary" data-theme="dark">Figure A</figure>',
			'<div data-scheme="red-blue" data-ai-note="">Note</div>',
			'<div data-alert="">Alert</div>',
			'<div data-scheme="bad;value" onclick="alert(1)">Unsafe</div>',
		].join("\n\n");
		const html = execFileSync(process.execPath, [join(ROOT, "web/scripts/md2html.ts")], {
			cwd: join(ROOT, "web"),
			input: md,
			encoding: "utf8",
		});
		assert.ok(html.includes('data-scheme="secondary"'), `expected secondary data-scheme in: ${html}`);
		assert.ok(html.includes('data-theme="dark"'), `expected data-theme in: ${html}`);
		assert.ok(html.includes('data-scheme="red-blue"'), `expected red-blue data-scheme in: ${html}`);
		assert.ok(html.includes("data-ai-note"), `expected data-ai-note in: ${html}`);
		assert.ok(html.includes("data-alert"), `expected data-alert in: ${html}`);
		assert.ok(!html.includes("bad;value"), `unsafe data-scheme must be stripped: ${html}`);
		assert.ok(!html.includes("onclick"), `onclick must be stripped: ${html}`);
	});
});
