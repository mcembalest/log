// The HTTP reference's static tables, as data only: string literals, arrays and objects. An edit here runs the docs
// checks alone (scripts/change-scope.ts, scope docs-data), so docsDataProblem in inputs.ts, which both the classifier
// and build-docs.ts --check run, refuses anything else: no calls, other imports or statements. The matcher, the
// route and method allowlists and the secret-key filter stay in http-index.ts, which is code and takes the full checks.
import type { HttpIndexData } from "./http-index.ts";

export const HTTP_INDEX: HttpIndexData = {
	// Anchored router captures and the placeholder each documents, applied in order to the first match.
	captures: [
		["([^/]+)", "{id}"],
		["(block:[0-9a-f-]{36})", "{block}"],
		["([A-Za-z0-9_.-]+)/([0-9a-fA-F]{4,40})", "{repo}/{commit}"],
	],
	// Reviewed `url.pathname.startsWith` prefixes and the path tail each documents. Any other prefix is a build error.
	prefixes: {
		"/api/tool/": "{id}",
		"/api/tool-image/": "{entry}/{index}",
		"/api/q/": "{name}",
		"/api/secrets/": "{name}",
	},
	// Row anchors are anchor + lowercase method + "-" + the path after /api/, slashes as "-" and braces dropped.
	anchor: "http-",
	group: "http",
	columns: ["Method and path", "Coverage", "Query keys"],
	coverage: { contract: "Contract", query: "Query keys", route: "Route only" },
	conventional: "*",
	// {pairs}, {paths} and {contracts} are the counts, each at most once; any other {name} is a build error.
	summary: [
		"{pairs} method and path pairs across {paths} paths in the core web server. Optional plugins can add routes.",
		"The {contracts} linked contracts describe response types. Other rows show only the route and any query keys read directly in its branch. Keys can be incomplete. A blank cell leaves inputs unspecified. An asterisk marks a conventional GET where the route does not explicitly require it.",
	],
};
