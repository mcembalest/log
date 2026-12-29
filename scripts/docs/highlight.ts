// The docs' JavaScript in the app's own syntax colors. The app highlights with highlight.js (CodemodeScriptView.tsx) and
// colors its classes in web/src/index.css. The docs build before any install, so highlightJs marks the small, known
// scripts they show with the same classes, and syntaxCss lifts the colors out of index.css instead of copying them. Pure.
import { escapeXml as esc } from "../../web/src/components/teach/scene.ts";

const KEYWORDS = new Set("async await break case catch class const continue default delete do else export extends finally for from function if import in instanceof let new of return static switch throw try typeof var void while yield".split(" "));
const LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);
const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d[\d_]*(?:\.\d+)?\b)|\(([\w$,\s]*)\)(?=\s*=>)|([A-Za-z_$][\w$]*)/g;

// A token over several lines is marked line by line, so codeLines can cut between them.
const mark = (cls: string, text: string) => text.split("\n").map((t) => (t ? `<span class="hljs-${cls}">${esc(t)}</span>` : "")).join("\n");

/** Script source to HTML with highlight.js's classes. Its text is exactly the source. */
export function highlightJs(src: string): string {
	let out = "";
	let at = 0;
	for (const m of src.matchAll(TOKEN)) {
		const [all, comment, string, number, params, word] = m;
		out += esc(src.slice(at, m.index));
		at = m.index + all.length;
		if (comment !== undefined) out += mark("comment", all);
		else if (string !== undefined) out += mark("string", all);
		else if (number !== undefined) out += mark("number", all);
		else if (params !== undefined) out += `(${params.trim() ? mark("params", params) : params})`;
		else {
			const before = src.slice(0, m.index).trimEnd().at(-1);
			const after = src.slice(at).trimStart()[0];
			if (before === ".") out += mark(after === "(" ? "title function_" : "property", word);
			else if (after === ":" && (before === "{" || before === ",")) out += mark("attr", word);
			else if (KEYWORDS.has(word)) out += mark("keyword", word);
			else if (LITERALS.has(word)) out += mark("literal", word);
			else if (/^[A-Z][a-z]|^JSON$/.test(word)) out += mark("title class_", word);
			else if (after === "(") out += mark("title function_", word);
			else out += word;
		}
	}
	return out + esc(src.slice(at));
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
