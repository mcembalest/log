// Render the HTTP route index from parsed routes and the static tables in http-data.ts. No compiler loads here, so
// the renderer and its byte parity with docs/index.html can be tested without the parser's dependencies.
import { HTTP_INDEX } from "./http-data.ts";
import type { Route } from "./http-index.ts";

/** One summary line with its counts. Every placeholder must appear exactly once and nothing else may look like one. */
function fill(template: string, counts: Record<string, number>): string {
	let out = template;
	for (const [name, count] of Object.entries(counts)) {
		if (out.split(`{${name}}`).length > 2) throw new Error(`HTTP index summary repeats {${name}}`);
		out = out.replace(`{${name}}`, String(count));
	}
	const stray = /\{[A-Za-z]+\}/.exec(out);
	if (stray) throw new Error(`Unknown HTTP index placeholder ${stray[0]}`);
	return out;
}

/** The anchor a route row registers, so other sections can link to it. */
function routeAnchor(r: Pick<Route, "method" | "path">): string {
	return HTTP_INDEX.anchor + r.method.toLowerCase() + "-" + r.path.slice(5).replaceAll("/", "-").replace(/[{}]/g, "");
}

// Detailed sections register their own heading IDs. Missing or stale coverage is a build error.
export function renderRouteIndex(routes: Route[], contracts: ReadonlyMap<string, string>) {
	const { coverage: label, columns, conventional, summary } = HTTP_INDEX;
	const unmatched = new Set(contracts.keys());
	const rows = routes.map(r => {
		const pair = r.method + " " + r.path;
		const target = contracts.get(pair);
		unmatched.delete(pair);
		const id = routeAnchor(r);
		const coverage = target ? `<a href="#${target}">${label.contract}</a>` : r.query.length ? label.query : label.route;
		const keys = r.query.map(k => `<code>${k}</code>`).join(", ");
		return `<tr id="${id}"><td><a href="#${id}"><code>${pair}</code></a>${r.conventional ? conventional : ""}</td><td>${coverage}</td><td>${keys}</td></tr>`;
	});
	if (unmatched.size) throw new Error("No handler for " + [...unmatched].join(", "));
	const counts = { pairs: routes.length, paths: new Set(routes.map(r => r.path)).size, contracts: contracts.size };
	const lines = summary.map(line => fill(line, counts));
	const head = columns.map(c => `<th>${c}</th>`).join("");
	return `${lines.map(line => `<p>${line}</p>`).join("\n ")}
 <div class="table-scroll"><table data-group="${HTTP_INDEX.group}"><thead><tr>${head}</tr></thead><tbody>${rows.join("\n")}</tbody></table></div>`;
}
