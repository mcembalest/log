// Use the web lockfile's grammar at build time. The shared splitter also
// keeps each SVG text row self-contained across multiline tokens.
import hljs from "../../web/node_modules/highlight.js/lib/common.js";
import { splitHighlightedLines } from "../../web/src/lib/highlight-lines.ts";

export function highlightJs(src: string): string {
	const html = hljs.highlight(src, { language: "javascript", ignoreIllegals: true }).value;
	return splitHighlightedLines(html).join("\n");
}

/** Highlighted code as one element a line, for the numbered gutter (style.css counts them). The text is unchanged. */
export const codeLines = (html: string): string => html.split("\n").map((l, i, all) => `<span class="ln">${l}${i < all.length - 1 ? "\n" : ""}</span>`).join("");

/**
 * The app's .hljs-* rules from web/src/index.css, each color mixed a little toward the ink: a few of the light ones are
 * 3.4 to 4.1:1 on the code surface, and at 82% every one of them, light and dark, is at least AA (4.5:1).
 */
export function syntaxCss(indexCss: string): string {
	const rules = indexCss.match(/^(?:\.dark )?\.hljs-[^{}]*\{[^{}]*\}$/gm) ?? [];
	for (const [mode, dark] of [["light", false], ["dark", true]] as const)
		if (!rules.some((r) => r.startsWith(".dark") === dark)) throw new Error(`web/src/index.css: no ${mode} .hljs-* syntax colors`);
	return `${rules.map((r) => r.replace(/color: (#[0-9a-f]{3,8});/gi, "color: color-mix(in oklab, $1 82%, var(--ink));")).join("\n")}\n`;
}
