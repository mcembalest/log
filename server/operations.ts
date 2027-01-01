// Operation registry (pilot): one declaration binds a read-only operation to its canonical path and any aliases, for
// both dispatch (plugins.ts handleOperation, right after origin.ts frontDoor in log.ts serve) and the generated HTTP
// Reference (scripts/docs/http-operations.ts). A declaration is data only: no handler, no response schema. The handler
// comes from the declaring plugin's setup, bound by the operation's id.
//
// Opt-in and narrow on purpose. Legacy routes (log.ts serve, plugins' `handle`, `routes` claims) are untouched and
// unindexed here; ownAuth (before frontDoor) stays separate: an operation path is never an ownAuth path.
// Fail closed: a malformed declaration, an exact path shared by two operations (or twice in one), an exact route claim
// on an operation path, or a claimed prefix that covers one is refused at plugin start. Precedence over undeclared
// legacy matchers is by order: operations dispatch before any legacy route, and answer every owned path (405 for an
// undeclared method), so a legacy catchall never sees one.
// No Node imports: the docs build loads this module (and the declarations) without evaluating any server handler.

/** The methods an operation may declare. The pilot admits reads only. */
export const OPERATION_METHODS = ["GET"] as const;
export type OperationMethod = (typeof OPERATION_METHODS)[number];

/** A declared operation: what is dispatched and what the Reference shows, nothing more. */
export type OperationDecl = {
	readonly id: string;
	readonly method: OperationMethod;
	/** The canonical path. */
	readonly path: string;
	/** Other exact paths served by the same handler. */
	readonly aliases: readonly string[];
	/** Query keys the handler reads. */
	readonly query: readonly string[];
};

const ID = /^[a-z][a-z0-9-]{0,39}(?:\.[a-z][a-z0-9-]{0,39}){1,3}$/;
// Exact paths only: no placeholders, no trailing slash, no dot segments, no encoding. Same shape the route index admits.
const PATH = /^\/api(?:\/[a-z0-9][a-z0-9-]{0,39})+$/;
const QUERY = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const SECRETISH = /token|password|secret|bearer/i;
const KEYS = ["aliases", "id", "method", "path", "query"];

/** Every path an operation owns, canonical first. */
export const operationPaths = (op: OperationDecl): readonly string[] => [op.path, ...op.aliases];

/** Problems with one declaration (empty when valid). Strict: unknown keys, non-strings and duplicates are refused. */
export function operationProblems(value: unknown): string[] {
	if (!value || typeof value !== "object" || Array.isArray(value)) return ["operation is not an object"];
	const op = value as Record<string, unknown>;
	const out: string[] = [];
	const keys = Object.keys(op).sort();
	if (keys.join(",") !== KEYS.join(",")) out.push(`operation keys must be exactly ${KEYS.join(", ")} (got ${keys.join(", ")})`);
	const id = typeof op.id === "string" && ID.test(op.id) ? op.id : undefined;
	if (!id) out.push(`operation id ${JSON.stringify(op.id)} is not a dotted lowercase id`);
	const label = id ?? "operation";
	if (!(OPERATION_METHODS as readonly unknown[]).includes(op.method)) out.push(`${label}: method ${JSON.stringify(op.method)} is not one of ${OPERATION_METHODS.join(", ")}`);
	const strings = (v: unknown, what: string): string[] => {
		if (!Array.isArray(v) || [...v].some((s) => typeof s !== "string")) return out.push(`${label}: ${what} must be an array of strings`), [];
		return v as string[];
	};
	const paths = [op.path, ...strings(op.aliases, "aliases")];
	for (const p of paths) if (typeof p !== "string" || !PATH.test(p)) out.push(`${label}: path ${JSON.stringify(p)} is not an exact /api path`);
	const dup = paths.find((p, i) => paths.indexOf(p) !== i);
	if (dup !== undefined) out.push(`${label}: path ${dup} is declared twice`);
	const query = strings(op.query, "query");
	for (const k of query) if (!QUERY.test(k) || SECRETISH.test(k)) out.push(`${label}: query key ${JSON.stringify(k)} is not allowed`);
	const dupKey = query.find((k, i) => query.indexOf(k) !== i);
	if (dupKey !== undefined) out.push(`${label}: query key ${dupKey} is declared twice`);
	return out;
}

const freeze = (op: OperationDecl): OperationDecl =>
	Object.freeze({ id: op.id, method: op.method, path: op.path, aliases: Object.freeze([...op.aliases]), query: Object.freeze([...op.query]) });

/** Validate and freeze a declaration; throws on any problem, so a bad declaration never loads. */
export function defineOperation(op: OperationDecl): OperationDecl {
	const problems = operationProblems(op);
	if (problems.length) throw new Error(problems.join("; "));
	return freeze(op);
}

/** A route claim as plugins.ts declares it (kept structural so this module imports nothing). */
export type RouteClaim = { method?: string; path?: string; prefix?: string };

/** Why a route claim conflicts with an operation, or undefined. Method is ignored: any overlap is ambiguous. */
export function claimConflict(op: OperationDecl, claim: RouteClaim): string | undefined {
	for (const p of operationPaths(op)) {
		if (claim.path !== undefined && claim.path === p) return `route ${claim.path} is operation ${op.id}'s path`;
		if (claim.prefix !== undefined && p.startsWith(claim.prefix)) return `route prefix ${claim.prefix}* covers operation ${op.id}'s path ${p}`;
	}
	return undefined;
}

/** Why two operations conflict (a shared exact path), or undefined. */
export function operationConflict(a: OperationDecl, b: OperationDecl): string | undefined {
	if (a.id === b.id) return `operation id ${a.id} is declared twice`;
	const theirs = new Set(operationPaths(b));
	const shared = operationPaths(a).find((p) => theirs.has(p));
	return shared === undefined ? undefined : `path ${shared} is declared by operations ${b.id} and ${a.id}`;
}
