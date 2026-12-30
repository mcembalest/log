// Only these public files may be opened, regardless of an editorial data edit.
import { PRIVATE } from "./llms.ts";
import type { Guide } from "./publication.ts";
import { PUBLICATION } from "./publication-data.ts";

// The docs build uses Bun. Node-based link checks can load the pure route map without a runtime adapter.
type Render = (text: string) => string;
declare const Bun: { markdown: {
	render(source: string, handlers: Record<"text" | "html" | "image" | "heading" | "paragraph" | "emphasis" | "strong" |
		"listItem" | "thead" | "tbody" | "tr" | "th" | "td" | "table" | "code" | "codespan", Render> & {
		list(text: string, meta: { ordered: boolean }): string;
		link(text: string, meta: { href: string }): string;
	}, options: { tables: boolean }): string;
} };

const reviewed = new Set(["instances", "scoped-mcp", "mcp-gateway", "mcp-tsnet-edge", "account-routing"]);
const repo = "https://github.com/mcembalest/log";
const routes = new Map<string, string>([
	["../README.md#quickstart", "#quickstart"],
	["../server/secrets.ts", "#server/secrets.ts"],
	["../edge/tsnet-mcp/", repo + "/tree/main/edge/tsnet-mcp"],
	["mcp-gateway.example.json", repo + "/blob/main/docs/mcp-gateway.example.json"],
	["mcp-tsnet-edge.example.json", repo + "/blob/main/docs/mcp-tsnet-edge.example.json"],
]);
for (const guide of PUBLICATION.guides) {
	if (!reviewed.has(guide.source)) throw Error("Unreviewed guide source");
	const file = guide.source + ".md";
	if (!routes.has(file)) routes.set(file, "#" + guide.id);
	for (const { heading, id } of guide.sections) {
		if (heading) routes.set(file + "#" + heading.toLowerCase().replace(/[^\w -]/g, "").replaceAll(" ", "-"), "#" + id);
	}
}
export function guideLink(path: string): string {
	const local = routes.get(path);
	if (local) return local;
	if (/^https:\/\/(github\.com|developers\.openai\.com|auth0\.com|modelcontextprotocol\.io|support\.claude\.com)\//.test(path)) return new URL(path).href;
	throw Error("Unrecognized guide link");
}

const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const tag = (name: string) => (s: string) => `<${name}>${s}</${name}>`;
const forbidden = (): never => { throw Error("Unexpected HTML, image or nested heading in guide"); };

// Text nodes (including code) are escaped exactly once. Only renderer-owned markup is emitted.
export function renderMarkdown(body: string, tools: ReadonlySet<string>) {
	const html = Bun.markdown.render(body, {
		text: esc, html: forbidden, image: forbidden, heading: forbidden,
		paragraph: tag("p"), emphasis: tag("em"), strong: tag("strong"), listItem: tag("li"),
		list: (s, { ordered }) => tag(ordered ? "ol" : "ul")(s),
		thead: tag("thead"), tbody: tag("tbody"), tr: tag("tr"), th: tag("th"), td: tag("td"),
		table: s => `<div class="table-scroll"><table>${s}</table></div>`,
		code: s => `<pre><code>${s.trimEnd()}</code></pre>`,
		codespan: s => tools.has(s) ? `<a href="#mcp-${esc(s)}"><code>${s}</code></a>` : `<code>${s}</code>`,
		link: (s, { href }) => `<a href="${esc(guideLink(href))}">${s}</a>`,
	}, { tables: true });
	// Serialized names (artifact.version_created, etc.) and source paths stay verbatim.
	const prose = html.replace(/<code>[\s\S]*?<\/code>|<[^>]+>/g, "");
	const stale = /\b(?:Explorer(?:[’']s| view)|artifact threads?|other rooms)\b/.exec(prose);
	if (stale) throw Error("Retired guide wording: " + stale[0]);
	return html;
}

export function renderGuide(guide: Guide, markdown: string, tools: ReadonlySet<string>) {
	const parts = markdown.replace(/\r\n/g, "\n").replace(/^# [^\n]+(?:\n|$)/, "").split(/^#{2,3} /m);
	const sections = new Map<string, string>();
	sections.set("", parts.shift()!.trim());
	for (const part of parts) {
		const [name, ...rest] = part.split("\n");
		if (sections.has(name)) throw Error("Duplicate guide heading: " + name);
		sections.set(name, rest.join("\n").trim());
	}
	const links = guide.links.map(l => `<li><a href="#${esc(l.target)}">${esc(l.label)}</a></li>`).join("");
	return `<ul class="related">${links}</ul>` + guide.sections.map(({ heading, title, id }) => {
		const body = sections.get(heading);
		if (!body) throw Error(`Missing guide section: ${guide.source} / ${heading}`);
		for (const [what, re] of PRIVATE) if (re.test(body)) throw Error(`Private content in ${guide.source}: ${what}`);
		return `<h2 id="${esc(id)}"><a href="#${esc(id)}">${esc(title ?? heading)}</a></h2>\n${renderMarkdown(body, tools)}`;
	}).join("\n");
}

// Compile one parent per reference. The source registry must be partitioned exactly once.
// Chapter ids and subsection ids stay addressable in the standalone HTML.
type Page = { id: string; title: string; file: string; body: string; group: string };
export function composePages(pages: Page[]) {
	const remaining = new Map(pages.map(p => [p.id, p]));
	if (remaining.size !== pages.length) throw Error("Duplicate page");
	const take = (id: string) => {
		const p = remaining.get(id);
		if (!p || !/^[a-z][a-z0-9-]*$/.test(id)) throw Error("Unknown or repeated docs page: " + id);
		remaining.delete(id);
		return p;
	};
	const roots = PUBLICATION.chapters.map(({ id, title, parts }) => {
		const p = take(id);
		const children = (parts ?? []).flatMap(part => {
			if (!part.endsWith("-*")) return [take(part)];
			const matching = pages.filter(item => item.id.startsWith(part.slice(0, -1)));
			if (!matching.length) throw Error("Unmatched reference group: " + part);
			return matching.map(item => take(item.id));
		});
		const toc = `<button type="button" class="source" data-find="${id}">Search ${esc(title)}</button>`;
		const body = toc + p.body + children.map(child =>
			`<section id="${child.id}" data-doc-part="${child.id}" data-file="${esc(child.file)}"><h2 class="part-title"><a href="#${child.id}">${esc(child.title)}</a></h2>${child.body}</section>`
		).join("\n");
		return { ...p, title, body };
	});
	if (remaining.size) throw Error("Unplaced docs pages: " + [...remaining.keys()].join(", "));
	return roots;
}
