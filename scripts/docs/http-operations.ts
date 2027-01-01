// HTTP Reference rows for declared operations (server/operations.ts), from the declaration alone: method, canonical
// path, aliases and query keys. No response schema is invented; a row with keys reads "Query keys", as any route does.
// Two independent readings must agree before a row is emitted: the evaluated declaration module (validated by
// operationProblems) and the tracked source text, parsed here as a pure literal without evaluating it. No compiler
// loads here, so this is testable where web/node_modules is not installed.
import { operationPaths, operationProblems, type OperationDecl } from "../../server/operations.ts";
import type { Route } from "./http-index.ts";

/** Each `defineOperation({...})` object literal in `source`, parsed as data. Anything but string literals, arrays of
 * them and plain keys is refused: no identifiers, spreads, templates, comments or computed values. */
export function declaredOperationsInSource(source: string, file: string): unknown[] {
	const out: unknown[] = [];
	const call = "defineOperation(";
	for (let at = source.indexOf(call); at !== -1; at = source.indexOf(call, at + call.length)) {
		const open = at + call.length;
		if (source[open] !== "{") throw new Error(`Review operation in ${file}: defineOperation takes an object literal`);
		let depth = 0, end = -1, quoted = false;
		for (let i = open; i < source.length; i++) {
			const c = source[i];
			if (quoted) {
				if (c === "\\") i++;
				else if (c === '"') quoted = false;
			} else if (c === '"') quoted = true;
			else if (c === "{") depth++;
			else if (c === "}" && --depth === 0) { end = i + 1; break; }
		}
		if (end === -1 || source[end] !== ")") throw new Error(`Review operation in ${file}: unterminated declaration`);
		const text = source.slice(open, end);
		// Keys are bare identifiers; values are double-quoted strings or arrays of them. Everything else fails JSON.
		if (/[`'$]|\/\/|\/\*|\.\.\./.test(text)) throw new Error(`Review operation in ${file}: not a pure literal`);
		const json = text.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":').replace(/,(\s*[}\]])/g, "$1");
		try {
			out.push(JSON.parse(json));
		} catch {
			throw new Error(`Review operation in ${file}: not a pure literal`);
		}
	}
	return out;
}

// Key order is not meaning: compare with keys sorted at every level.
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) =>
	x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x);

/** Route index rows for one module's declared operations, after both readings agree. Deterministic: declaration order,
 * canonical path first, query keys sorted. */
export function operationRoutes(declared: readonly OperationDecl[], source: string, file: string): Route[] {
	const parsed = declaredOperationsInSource(source, file);
	for (const op of declared) {
		const problems = operationProblems(op);
		if (problems.length) throw new Error(`Review operation in ${file}: ${problems.join("; ")}`);
	}
	if (canonical(parsed) !== canonical(declared)) throw new Error(`Operation declarations in ${file} differ from their source`);
	return declared.flatMap(op => operationPaths(op).map(path => ({ path, method: op.method, conventional: false, query: [...op.query].sort(), source: file })));
}
