// Shared zero-dep artifact scheme declaration & Markdown frontmatter helper.
// Single source of truth for server (`artifacts/render.ts`, `artifacts/pdf.ts`) and web
// (`ArtifactView.tsx`, `ArtifactPreview.tsx`, `Clothes.tsx`).
//
// Artifacts inherit Log's primary root visual scheme by default (via `/api/visual/tokens.css` and
// `[data-visual-surface]`). Any artifact can cleanly opt into another registered scheme (e.g. `secondary`
// or an explicit scheme slug) without hardcoding colors:
//   - markdown: YAML frontmatter `scheme: secondary`
//   - react:    leading comment pragma `// @scheme: secondary` or `/* @scheme: secondary */`
//   - html:     `<html data-scheme="secondary">`, `<meta name="log:scheme" content="secondary">`, or `<!-- @scheme: secondary -->`
//   - svg:      `<svg data-scheme="secondary">` or `<!-- @scheme: secondary -->`
import { SAFE_SCHEME_ID_RE } from "./visual-tokens.ts";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const LEADING_XML_COMMENT_RE = /^(?:\s*(?:<!doctype\b[^>]*>|<\?xml\b[^>]*\?>)\s*)*<!--([\s\S]*?)-->/i;
const PRAGMA_RE = /@scheme\s*:\s*([^\r\n]+)/i;

const validScheme = (raw: string | undefined): string | undefined => {
	if (!raw) return undefined;
	const id = raw.trim().replace(/^["']|["']$/g, "").trim().toLowerCase();
	return SAFE_SCHEME_ID_RE.test(id) ? id : undefined;
};

export const stripMarkdownFrontmatter = (source: string): string => source.replace(FRONTMATTER_RE, "");

const parsePragmaLine = (text: string): string | undefined => {
	const m = text.match(PRAGMA_RE);
	if (!m) return undefined;
	const token = m[1]!.trim().replace(/\s*(?:\*\/|-->).*$/, "").trim();
	return validScheme(token);
};

const parseReactPragma = (source: string): string | undefined => {
	const head = source.slice(0, 2048);
	let i = 0;
	while (i < head.length) {
		while (i < head.length && /\s/.test(head[i]!)) i++;
		if (head.startsWith("//", i)) {
			const end = head.indexOf("\n", i);
			const line = end === -1 ? head.slice(i) : head.slice(i, end);
			if (PRAGMA_RE.test(line)) return parsePragmaLine(line);
			i = end === -1 ? head.length : end + 1;
			continue;
		}
		if (head.startsWith("/*", i)) {
			const end = head.indexOf("*/", i + 2);
			const block = end === -1 ? head.slice(i + 2) : head.slice(i + 2, end);
			if (PRAGMA_RE.test(block)) return parsePragmaLine(block);
			i = end === -1 ? head.length : end + 2;
			continue;
		}
		break;
	}
	return undefined;
};

const parseTagAttr = (source: string, tag: "html" | "svg"): string | undefined => {
	const tagMatch = source.match(new RegExp(`<${tag}\\b([^>]*)>`, "i"));
	if (!tagMatch) return undefined;
	const attr = tagMatch[1]!.match(/\bdata-scheme\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
	return validScheme(attr?.[1] ?? attr?.[2] ?? attr?.[3]);
};

const parseHtmlMeta = (source: string): string | undefined => {
	const metas = source.matchAll(/<meta\b([^>]*)>/gi);
	for (const m of metas) {
		const attrs = m[1]!;
		const name = attrs.match(/\bname\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
		const nameVal = (name?.[1] ?? name?.[2] ?? name?.[3] ?? "").trim().toLowerCase();
		if (nameVal !== "log:scheme") continue;
		const content = attrs.match(/\bcontent\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
		const scheme = validScheme(content?.[1] ?? content?.[2] ?? content?.[3]);
		if (scheme) return scheme;
	}
	return undefined;
};

const parseLeadingXmlComment = (source: string): string | undefined => {
	const m = source.slice(0, 2048).match(LEADING_XML_COMMENT_RE);
	if (!m) return undefined;
	return parsePragmaLine(m[1]!);
};

export const parseArtifactScheme = (type: string, source: string): string | undefined => {
	if (typeof source !== "string" || !source) return undefined;
	if (type === "markdown") {
		const fm = source.match(FRONTMATTER_RE);
		if (!fm) return undefined;
		for (const line of fm[1]!.split(/\r?\n/)) {
			const m = line.match(/^\s*scheme\s*:\s*([^#\r\n]+)/i);
			if (m) return validScheme(m[1]);
		}
		return undefined;
	}
	if (type === "react") return parseReactPragma(source);
	if (type === "html") return parseTagAttr(source, "html") ?? parseHtmlMeta(source) ?? parseLeadingXmlComment(source);
	if (type === "svg") return parseTagAttr(source, "svg") ?? parseLeadingXmlComment(source);
	return undefined;
};
