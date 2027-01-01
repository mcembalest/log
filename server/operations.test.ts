// Declared operations (operations.ts) and their fail-closed registration and dispatch in plugins.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { claimConflict, defineOperation, operationConflict, operationPaths, operationProblems, type OperationDecl } from "./operations.ts";
import { createPluginRegistry, type LogPlugin, type PluginHelpers } from "./plugins.ts";

const ALL = { all: true, names: new Set<string>() };
const OP: OperationDecl = { id: "test.read", method: "GET", path: "/api/test/read", aliases: ["/api/t/read"], query: ["path"] };

test("defineOperation freezes a valid declaration and refuses anything ambiguous or malformed", () => {
	const op = defineOperation(OP);
	assert.deepEqual(op, OP);
	assert.ok(Object.isFrozen(op) && Object.isFrozen(op.aliases) && Object.isFrozen(op.query));
	assert.deepEqual(operationPaths(op), ["/api/test/read", "/api/t/read"]);
	const bad: [Record<string, unknown>, RegExp][] = [
		[{ ...OP, method: "POST" }, /method "POST"/],
		[{ ...OP, method: "get" }, /method "get"/],
		[{ ...OP, id: "Read" }, /dotted lowercase id/],
		[{ ...OP, id: "read" }, /dotted lowercase id/],
		[{ ...OP, path: "/api/test/read/" }, /not an exact \/api path/],
		[{ ...OP, path: "/api/test/{id}" }, /not an exact/],
		[{ ...OP, path: "/api/test/../x" }, /not an exact/],
		[{ ...OP, path: "/api/test%2Fread" }, /not an exact/],
		[{ ...OP, path: "/media/x" }, /not an exact/],
		[{ ...OP, aliases: ["/api/test/read"] }, /declared twice/],
		[{ ...OP, aliases: "/api/t/read" }, /aliases must be an array/],
		[{ ...OP, query: ["token"] }, /query key "token"/],
		[{ ...OP, query: ["path", "path"] }, /query key path is declared twice/],
		[{ ...OP, query: Array(1) }, /query must be an array of strings/],
		[{ ...OP, schema: {} }, /keys must be exactly/],
		[{ id: OP.id, method: OP.method, path: OP.path, query: [] }, /keys must be exactly/],
	];
	for (const [decl, why] of bad) assert.throws(() => defineOperation(decl as OperationDecl), why, JSON.stringify(decl));
	assert.deepEqual(operationProblems(null), ["operation is not an object"]);
});

test("conflicts: exact overlap between operations and any prefix or path claim touching one", () => {
	assert.equal(operationConflict(OP, { ...OP, id: "other.read", path: "/api/other", aliases: [] }), undefined);
	assert.match(operationConflict(OP, { ...OP, id: "other.read", path: "/api/other", aliases: ["/api/t/read"] })!, /path \/api\/t\/read/);
	assert.match(operationConflict(OP, { ...OP })!, /declared twice/);
	assert.equal(claimConflict(OP, { method: "GET", path: "/api/test" }), undefined);
	assert.equal(claimConflict(OP, { prefix: "/api/test/reader" }), undefined);
	// Method does not matter: any claim on the same path is ambiguous.
	assert.match(claimConflict(OP, { method: "POST", path: "/api/t/read" })!, /is operation test.read's path/);
	for (const prefix of ["/api/", "/api/t/", "/api/test/re", "/api/t/read"]) assert.match(claimConflict(OP, { prefix })!, /covers operation/, prefix);
});

type Seen = string[];
const opPlugin = (name: string, op: OperationDecl, seen: Seen, over: Partial<LogPlugin> = {}): LogPlugin => ({
	name,
	operations: [op],
	setup: () => ({ operations: { [op.id]: (_q, res, url) => (seen.push(`${name} ${url.pathname}`), res.writeHead(200).end(name), true) } }),
	...over,
});
const start = (plugins: LogPlugin[]) => createPluginRegistry({ enabled: ALL, operationPlugins: plugins }).registerAll(plugins).start({} as any);
const failures = (reg: ReturnType<typeof start>) => reg.failed().map((s) => [s.name, s.error]);

test("registration fails closed on every ambiguous declaration, whichever plugin starts first", () => {
	const seen: Seen = [];
	const alias = { ...OP, id: "rival.read", path: "/api/rival", aliases: ["/api/test/read"] };
	assert.deepEqual(failures(start([opPlugin("a", OP, seen), opPlugin("b", alias, seen)])), [["b", "path /api/test/read is declared by operations test.read and rival.read (plugin a)"]]);
	assert.deepEqual(failures(start([opPlugin("a", OP, seen), opPlugin("b", { ...OP, path: "/api/x", aliases: [] }, seen)])), [["b", "operation id test.read is declared twice (plugin a)"]]);
	// Two operations in one plugin sharing a path.
	const twice: LogPlugin = { name: "twice", operations: [OP, alias], setup: () => ({}) };
	assert.deepEqual(failures(start([twice])), [["twice", "path /api/test/read is declared by operations test.read and rival.read"]]);
	// Route claims: exact path or covering prefix, from another plugin before or after, or the plugin's own.
	const exact: LogPlugin = { name: "exact", routes: [{ method: "POST", path: "/api/t/read" }], setup: () => ({}) };
	const prefix: LogPlugin = { name: "prefix", routes: [{ prefix: "/api/test/" }], setup: () => ({}) };
	assert.deepEqual(failures(start([exact, opPlugin("a", OP, seen)])), [["a", "route /api/t/read is operation test.read's path (plugin exact)"]]);
	assert.deepEqual(failures(start([opPlugin("a", OP, seen), exact])), [["exact", "route /api/t/read is operation test.read's path (plugin a)"]]);
	assert.deepEqual(failures(start([prefix, opPlugin("a", OP, seen)])), [["a", "route prefix /api/test/* covers operation test.read's path /api/test/read (plugin prefix)"]]);
	assert.deepEqual(failures(start([opPlugin("a", OP, seen), prefix])), [["prefix", "route prefix /api/test/* covers operation test.read's path /api/test/read (plugin a)"]]);
	assert.deepEqual(failures(start([opPlugin("a", OP, seen, { routes: [{ path: "/api/test/read" }] })])), [["a", "route /api/test/read is operation test.read's path (plugin a)"]]);
	// ownAuth (before frontDoor) never owns an operation path, in either order.
	const hook: LogPlugin = { name: "hook", setup: () => ({ ownAuth: ["/api/t/read"] }) };
	assert.deepEqual(failures(start([hook, opPlugin("a", OP, seen)])), [["a", "operation test.read's path /api/t/read is ownAuth of plugin hook"]]);
	assert.deepEqual(failures(start([opPlugin("a", OP, seen), hook])), [["hook", "ownAuth /api/t/read is a path of operation test.read"]]);
	// A malformed declaration (not through defineOperation) and handler binding: exactly one per declared id.
	assert.match(String(failures(start([opPlugin("a", { ...OP, method: "DELETE" as "GET" }, seen)]))), /operation refused: test.read: method "DELETE"/);
	assert.deepEqual(failures(start([{ name: "none", operations: [OP], setup: () => ({}) }])), [["none", "no handler for operation test.read"]]);
	assert.deepEqual(failures(start([{ name: "extra", setup: () => ({ operations: { "x.y": () => true } }) }])), [["extra", "handler for undeclared operation x.y"]]);
	assert.deepEqual(seen, []);
});

test("a refused plugin after setup is stopped, and its paths are not dispatched", async () => {
	let stopped = 0;
	const reg = start([{ name: "none", operations: [OP], setup: () => ({ stop: () => void stopped++ }) }]);
	await new Promise((r) => setTimeout(r, 0));
	assert.equal(stopped, 1);
	assert.deepEqual(reg.operations(), []);
	assert.equal(await reg.handleOperation({ method: "GET" } as any, {} as any, new URL("http://l/api/test/read"), {} as PluginHelpers), false);
});

const fake = () => {
	const r: any = { status: 0, headers: {}, text: "", headersSent: false };
	r.writeHead = (s: number, h?: Record<string, string>) => ((r.status = s), (r.headers = h ?? {}), (r.headersSent = true), r);
	r.end = (b?: string) => ((r.text = b ?? ""), r);
	return r;
};

test("dispatch: exact paths only, declared method only, and a declining or throwing handler fails closed", async () => {
	const seen: Seen = [];
	const reg = start([opPlugin("a", OP, seen)]);
	const call = async (path: string, method = "GET") => {
		const res = fake();
		return { handled: await reg.handleOperation({ method, resume: () => {} } as any, res, new URL(path, "http://l"), {} as PluginHelpers), res };
	};
	for (const p of ["/api/test/read?path=x", "/api/t/read"]) assert.deepEqual([(await call(p)).res.status, (await call(p)).res.text], [200, "a"]);
	for (const p of ["/api/test/read/", "/api/test", "/API/t/read", "/api/t/read/x"]) assert.equal((await call(p)).handled, false, p);
	const post = await call("/api/t/read", "POST");
	assert.deepEqual([post.handled, post.res.status, post.res.headers.allow], [true, 405, "GET"]);
	assert.deepEqual(seen, ["a /api/test/read", "a /api/test/read", "a /api/t/read", "a /api/t/read"]);

	const quiet = start([{ name: "q", operations: [OP], setup: () => ({ operations: { [OP.id]: () => false } }) }]);
	const loud = start([{ name: "l", operations: [OP], setup: () => ({ operations: { [OP.id]: () => { throw new Error("boom"); } } }) }]);
	for (const [reg2, error] of [[quiet, "operation test.read did not answer"], [loud, "plugin l failed"]] as const) {
		const res = fake();
		assert.equal(await reg2.handleOperation({ method: "GET" } as any, res, new URL("http://l/api/t/read"), {} as PluginHelpers), true);
		assert.deepEqual([res.status, JSON.parse(res.text)], [500, { error }]);
	}
});

test("admission snapshots before every setup and prevents later mutation of early paths or bindings", async () => {
	const raw = { id: "test.read", method: "GET" as const, path: "/api/test/read", aliases: ["/api/t/read"], query: ["path"] };
	const seen: string[] = [];
	const earlier: LogPlugin = { name: "earlier", setup: () => { raw.path = "/api/file"; raw.aliases.push("/api/health"); } };
	const admitted = opPlugin("admitted", raw, seen, {
		setup: () => {
			raw.aliases[0] = "/api/config";
			const bound = { [raw.id]: (_q: any, res: any, url: URL) => (seen.push(url.pathname), res.writeHead(200).end("ok"), true) };
			return { operations: bound };
		},
	});
	const reg = createPluginRegistry({ enabled: ALL, operationPlugins: [admitted] }).registerAll([earlier, admitted]).start({} as any);
	assert.deepEqual(reg.failed(), []);
	assert.deepEqual(reg.operations(), [OP]);
	assert.ok(Object.isFrozen(reg.operations()[0]) && Object.isFrozen(reg.operations()[0]!.aliases));
	for (const path of ["/api/file", "/api/health", "/api/config"]) {
		const res = fake();
		assert.equal(await reg.handleOperation({ method: "GET" } as any, res, new URL("http://l" + path), {} as PluginHelpers), false);
	}
	for (const path of [OP.path, ...OP.aliases]) {
		const res = fake();
		assert.equal(await reg.handleOperation({ method: "GET" } as any, res, new URL("http://l" + path), {} as PluginHelpers), true);
		assert.equal(res.status, 200);
	}
	assert.deepEqual(seen, [OP.path, ...OP.aliases]);
	// Naming an operation does not opt a plugin into early dispatch.
	const denied = createPluginRegistry({ enabled: ALL }).register(admitted).start({} as any);
	assert.deepEqual(failures(denied), [["admitted", "declared operations are not admitted by the Kernel"]]);
});

test("declared handlers that fail after sending headers terminate the partial response", async () => {
	for (const throws of [false, true]) {
		let destroyed = false;
		const reg = start([{ name: "partial", operations: [OP], setup: () => ({ operations: {
			[OP.id]: (_q, res) => { res.writeHead(200); if (throws) throw Error("partial"); return false; },
		} }) }]);
		const res = Object.assign(fake(), { writableEnded: false, destroy: () => { destroyed = true; } });
		assert.equal(await reg.handleOperation({ method: "GET" } as any, res, new URL("http://l" + OP.path), {} as PluginHelpers), true);
		assert.equal(destroyed, true);
	}
});
