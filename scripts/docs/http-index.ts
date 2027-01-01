// Inspect only the public compiler inputs. Never import a server handler or evaluate its code.
import ts from "../../web/node_modules/typescript/lib/typescript.js";
import { fileHttp } from "../../files/file-http.ts";
import { configHttp } from "../../server/config-http.ts";
import { meshHttp } from "../../server/mesh-http.ts";
import { LIBRARY_OPERATIONS } from "../../library/operations.ts";
import { HTTP_INDEX } from "./http-data.ts";
import { operationRoutes } from "./http-operations.ts";
import { operationConflict, type OperationDecl } from "../../server/operations.ts";
import type { ModuleRef } from "./module-reference.ts";
export { renderRouteIndex } from "./http-render.ts";

type Match = { path?: string; method?: string };
export type Route = { path: string; method: string; conventional: boolean; query: string[]; source: string };
/** The static tables in http-data.ts: placeholder names, reviewed prefixes and the index's labels. */
export type HttpIndexData = {
	captures: readonly (readonly [capture: string, placeholder: string])[];
	prefixes: Readonly<Record<string, string>>;
	anchor: string;
	group: string;
	columns: readonly [string, string, string];
	coverage: { contract: string; query: string; route: string };
	conventional: string;
	summary: readonly string[];
};

// Declared operations (server/operations.ts), by the module that declares them: data modules, never handlers. Each
// must be reachable from log.ts, and its rows come from the declaration, checked against the module's source text.
const OPERATIONS: ReadonlyMap<string, readonly OperationDecl[]> = new Map([
	["library/operations.ts", LIBRARY_OPERATIONS],
]);

// Shared constants are also the source for the detailed response references.
const constants = new Map<string, string>();
for (const [name, spec] of Object.entries({ fileHttp, configHttp, meshHttp }))
	for (const [key, value] of Object.entries(spec)) if (typeof value === "string") constants.set(name + "." + key, value);

function literal(e: ts.Expression): string | undefined {
	if (ts.isStringLiteralLike(e)) return e.text;
	if (ts.isTemplateExpression(e)) {
		let s = e.head.text;
		for (const span of e.templateSpans) {
			const value = literal(span.expression);
			if (!value) return;
			s += value + span.literal.text;
		}
		return s;
	}
	return constants.get(e.getText());
}

// Expand only the anchored captures used by the core router. Unknown patterns need review.
function paths(pattern: string): string[] {
	const body = HTTP_INDEX.captures.reduce((text, [capture, placeholder]) => text.replace(capture, placeholder),
		pattern.slice(2, -2).replaceAll("\\/", "/"));
	if (!pattern.startsWith("/^") || !pattern.endsWith("$/")) throw new Error("Unreviewed HTTP matcher");
	const choices = /\(([a-z-]+(?:\|[a-z-]+)+)\)/.exec(body);
	return choices ? choices[1].split("|").map(c => body.replace(choices[0], c)) : [body];
}

function calls(node: ts.Node, name: string): boolean {
	if (ts.isFunctionLike(node)) return false;
	if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression)
		? node.expression.name.text : node.expression.getText()) === name) return true;
	return !!ts.forEachChild(node, child => calls(child, name) || undefined);
}

function queryKeys(nodes: readonly ts.Node[]) {
	const keys = new Set<string>();
	function visit(n: ts.Node) {
		if (ts.isFunctionLike(n)) return;
		if (ts.isCallExpression(n) && /^url\.searchParams\.(get|getAll|has)$/.test(n.expression.getText())) {
			const key = n.arguments[0] && literal(n.arguments[0]);
			if (key && /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(key) && !/token|password|secret|bearer/i.test(key)) keys.add(key);
		}
		ts.forEachChild(n, visit);
	}
	nodes.forEach(visit);
	return [...keys].sort();
}

const suffixes = new Map(Object.entries(HTTP_INDEX.prefixes));

function handler(block: ts.Block, source: string, add: (r: Route) => void) {
	const matches = new Map<string, string[]>();
	const aliases = new Map<string, ts.Expression>();
	let files = false;
	let method: string | undefined;
	const pathname = (e: ts.Expression) => e.getText() === "url.pathname" || aliases.get(e.getText())?.getText() === "url.pathname";
	const file = fileHttp.base + "/{id}";
	// Keep OR branches paired. (GET a || POST b) must never create POST a.
	function guard(e: ts.Expression, invert = false): Match[] {
		if (ts.isParenthesizedExpression(e)) return guard(e.expression, invert);
		if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return guard(e.operand, !invert);
		if (ts.isIdentifier(e)) {
			if (e.text === "what" && files && invert) return [{ path: file }];
			const routes = matches.get(e.text);
			if (routes && !invert) return routes.map(path => ({ path }));
			const alias = aliases.get(e.text);
			if (alias && ts.isBinaryExpression(alias) && alias.left.getText() === "req.method") return guard(alias, invert);
		}
		if (ts.isBinaryExpression(e)) {
			const op = e.operatorToken.kind;
			if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
				const a = guard(e.left, invert), b = guard(e.right, invert);
				if ((op === ts.SyntaxKind.BarBarToken) !== invert) return [...a, ...b];
				return a.flatMap(x => b.filter(y => (!x.method || !y.method || x.method === y.method)
					&& (!x.path || !y.path || x.path === y.path)).map(y => ({ ...x, ...y })));
			}
			if (op === (invert ? ts.SyntaxKind.ExclamationEqualsEqualsToken : ts.SyntaxKind.EqualsEqualsEqualsToken)) {
				const value = literal(e.right);
				if (e.left.getText() === "req.method") {
					if (!value) throw new Error("Dynamic HTTP method in " + source);
					return [{ method: value }];
				}
				if (pathname(e.left) && !value) throw new Error("Dynamic HTTP path in " + source);
				if (pathname(e.left) && value?.startsWith("/api/")) return [{ path: value }];
				if (files && e.left.getText() === "what" && value) return [{ path: file + "/" + value }];
			}
		}
		if (!invert && ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
			e.expression.name.text === "startsWith" && pathname(e.expression.expression)) {
			const prefix = literal(e.arguments[0]);
			if (prefix?.startsWith("/api/") && prefix.endsWith("/")) {
				const suffix = suffixes.get(prefix);
				if (!suffix) throw new Error("Review HTTP prefix in " + source);
				return [{ path: prefix + suffix }];
			}
		}
		return [{}];
	}

	function splitVerbs(statements: readonly ts.Statement[]) {
		const verbs = new Set<string>();
		for (const s of statements) {
			if (!ts.isIfStatement(s)) continue;
			for (const test of [...guard(s.expression), ...guard(s.expression, true)])
				if (test.method && !test.path) verbs.add(test.method);
		}
		if (!verbs.size) throw new Error("Missing HTTP method in " + source);
		return [...verbs];
	}

	for (const [i, statement] of block.statements.entries()) {
		if (ts.isVariableStatement(statement)) {
			for (const d of statement.declarationList.declarations) {
				if (!d.initializer || !ts.isIdentifier(d.name)) continue;
				aliases.set(d.name.text, d.initializer);
				const call = ts.isElementAccessExpression(d.initializer) ? d.initializer.expression : d.initializer;
				if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "match") continue;
				const receiver = call.expression.expression;
				if (receiver.getText() === "p.slice(fileHttp.base.length)" && aliases.get("p")?.getText() === "url.pathname") files = true;
				const re = call.arguments[0];
				if (pathname(receiver) && re && ts.isRegularExpressionLiteral(re) && re.text.startsWith("/^\\/api\\/"))
					matches.set(d.name.text, paths(re.text));
			}
			continue;
		}
		if (!ts.isIfStatement(statement)) continue;
		const branch = statement.thenStatement;
		if (ts.isIfStatement(branch) || (ts.isReturnStatement(branch) && calls(branch, "handle"))) continue;
		const reject = ts.isReturnStatement(branch) && branch.expression?.kind === ts.SyntaxKind.FalseKeyword;
		// Prefix exclusions dispatch to another branch. They are not registrations.
		if (reject && calls(statement.expression, "startsWith")) {
			if (ts.isBinaryExpression(statement.expression))
				method = guard(statement.expression.left, true).find(m => m.method)?.method;
			continue;
		}
		const conditions = guard(statement.expression, reject);
		const shared = new Set(conditions.map(c => c.path)).size > 1;
		for (const match of conditions) {
			const path = match.path;
			if (!path) {
				if (reject && match.method) method = match.method;
				continue;
			}
			let verbs = [match.method ?? method];
			// These handlers split the verb check from the path check.
			if (!verbs[0] && reject) verbs = splitVerbs(block.statements.slice(i + 1));
			if (path === file + "/check" && ts.isBlock(branch)) verbs = splitVerbs(branch.statements);
			if (path === "/api/file" && calls(branch, "serveFile")) verbs.push("HEAD");
			// An early return excludes other paths. Only inspect the remainder for a single-route handler.
			const body = reject ? block.statements.slice(i + 1) : [branch];
			const separate = reject && body.some(s => s.getText().includes("pathname"));
			const query = separate || shared || verbs.length > 1 ? [] : queryKeys(body);
			for (const verb of verbs) add({ path, method: verb ?? "GET", conventional: !verb, source, query });
		}
	}
}

export function httpRoutes(
	files: ReadonlyMap<string, string>, refs: readonly ModuleRef[],
	operations: ReadonlyMap<string, readonly OperationDecl[]> = OPERATIONS,
) {
	const modules = new Map(refs.map(m => [m.path, m]));
	const reachable = new Set(["log.ts"]);
	const routes = new Map<string, Route>();
	const add = (path: string, route: Route) => {
		if (!/^\/api(?:\/(?:[a-z0-9][a-z0-9.-]{0,39}|\{[a-z]+\}))+$/.test(route.path)
			|| !/^(GET|HEAD|PUT|POST|PATCH|DELETE)$/.test(route.method)) throw new Error("Review route in " + path);
		const key = route.method + " " + route.path;
		if (routes.has(key)) throw new Error("Duplicate HTTP guard: " + key);
		routes.set(key, route);
	};
	for (const path of reachable) {
		const ref = modules.get(path);
		if (!ref || path.startsWith("web/")) continue;
		for (const next of [...ref.imports, ...ref.reexports]) reachable.add(next);
		const source = files.get(path);
		if (!source || !source.includes("pathname")) continue;
		const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
		function visit(n: ts.Node) {
			if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)) && n.body && ts.isBlock(n.body) &&
				n.parameters[0]?.name.getText() === "req" && n.parameters[1]?.name.getText() === "res") {
				handler(n.body, path, route => add(path, route));
			}
			ts.forEachChild(n, visit);
		}
		visit(sf);
	}
	// Any indexed legacy guard on the same exact path is ambiguous, even with a different method.
	const legacyPaths = new Set([...routes.values()].map(r => r.path));
	const seenOperations: OperationDecl[] = [];
	for (const [path, declared] of operations) {
		const source = files.get(path);
		if (!source || !reachable.has(path)) throw new Error("Declared operations not served from log.ts: " + path);
		const rows = operationRoutes(declared, source, path);
		for (const op of declared) {
			for (const prior of seenOperations) {
				const why = operationConflict(op, prior);
				if (why) throw new Error(`Duplicate declared operation: ${why}`);
			}
			seenOperations.push(op);
		}
		for (const route of rows) {
			if (legacyPaths.has(route.path)) throw new Error("Operation path also has a legacy HTTP guard: " + route.path);
			add(path, route);
		}
	}
	return [...routes.values()].sort((a, b) => a.path === b.path ? a.method < b.method ? -1 : 1 : a.path < b.path ? -1 : 1);
}
