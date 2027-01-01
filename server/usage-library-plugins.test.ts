// The usage and library standard plugins, alone and through log.ts's HTTP chain in its order: the ownAuth owner
// (plugins.handleOwnAuth), origin.ts frontDoor, declared operations (plugins.handleOperation), the plugins
// (plugins.handle), then the kernel's file transport
// (library/files.ts handleFiles). The chain runs on a real HTTP server with the real frontDoor, handleFiles,
// provenance, use and OTLP handlers; only log.ts's data callbacks are stubs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

// files.ts reads its viewable roots from the home folder when it loads: a temp home, set before it is imported.
const home = mkdtempSync(join(tmpdir(), "usage-library-home-"));
const savedEnv = { HOME: process.env.HOME, EMBED_ORIGIN: process.env.EMBED_ORIGIN, LOG_PLUGINS: process.env.LOG_PLUGINS };
process.env.HOME = home;
process.env.EMBED_ORIGIN = "http://embed.test";
delete process.env.LOG_PLUGINS;

const { handleFiles } = await import("../library/files.ts");
const { makeRefTrace } = await import("../library/provenance.ts");
const { handleOtel, handleUse } = await import("../usage/use-api.ts");
const { change, SCHEMA } = await import("./config.ts");
const { body, json, send } = await import("./http.ts");
const { frontDoor, rendersAsPage, toEmbed, webOrigins, embedOrigins } = await import("./origin.ts");
const { roots } = await import("./places.ts");
const { createPluginRegistry, declaredConfigSchemas, parsePluginFilter } = await import("./plugins.ts");
const { LIBRARY_ROUTES, libraryPlugin } = await import("./library-plugin.ts");
const { LIBRARY_OPERATIONS, LIBRARY_PROVENANCE } = await import("../library/operations.ts");
const { USAGE_ROUTES, usagePlugin } = await import("./usage-plugin.ts");
type LogPlugin = import("./plugins.ts").LogPlugin;
type PluginHelpers = import("./plugins.ts").PluginHelpers;
type PluginFilter = import("./plugins.ts").PluginFilter;
type UsagePluginDeps = import("./usage-plugin.ts").UsagePluginDeps;
type LibraryPluginDeps = import("./library-plugin.ts").LibraryPluginDeps;

type Call = [string, ...unknown[]];
const ALL: PluginFilter = { all: true, names: new Set() };
const TOKEN = "t".repeat(64);

// The chat's media folder, under a viewable root of the temp home so /api/file reads it too.
const media = join(roots(home)[0]!, "media");
mkdirSync(media, { recursive: true });
writeFileSync(join(media, "note.md"), "# hi\n");
writeFileSync(join(media, "page.html"), "<p>x</p>");

after(() => {
	for (const [k, v] of Object.entries(savedEnv)) v === undefined ? delete process.env[k] : (process.env[k] = v);
	rmSync(home, { recursive: true, force: true });
});

const usageDeps = (calls: Call[], over: Partial<UsagePluginDeps> = {}): UsagePluginDeps => ({
	home,
	dir: "/repo",
	overview: (day) => (calls.push(["overview", day]), { overview: day ?? null }),
	routingShadow: (threadId) => (calls.push(["shadow", threadId]), { shadow: threadId ?? null }),
	congestion: (owner, fresh) => (calls.push(["congestion", owner, fresh]), { owner, fresh }),
	quota: (since) => (calls.push(["quota", since]), { since: since ?? null }),
	report: async () => (calls.push(["report"]), { report: true }),
	cost: { handle: async (req, res, url, { json }) => (url.pathname === "/api/cost/daily" ? (calls.push(["cost"]), json(req, res, { cost: "daily" }), true) : false) },
	// The real use-api.ts and otel.ts handlers, as log.ts passes them.
	use: (req, res, url) => handleUse(req, res, url, { home, sender: () => "test" }),
	otel: (req, res, url) => handleOtel(req, res, url, { home }),
	q: async (args, opts) => (calls.push(["q", args, opts]), { rows: [] }) as any,
	...over,
});

// The real makeRefTrace over a database that isn't there: its validation answers before it reads anything.
const realTrace = () => makeRefTrace({ dbPath: join(home, "none.sqlite"), userHome: home, title: () => undefined, artifacts: () => [], readSnapshot: async () => undefined, allTodos: async () => [] });
const libraryDeps = (calls: Call[], over: Partial<LibraryPluginDeps> = {}): LibraryPluginDeps => ({
	refTrace: () => (calls.push(["refTrace:made"]), realTrace()),
	...over,
});

// ---- the plugins on their own ----

const direct = (plugins: LogPlugin[]) => {
	const reg = createPluginRegistry({ enabled: ALL, operationPlugins: plugins }).registerAll(plugins).start({ home } as any);
	let sent: unknown;
	const helpers: PluginHelpers = { json: (_req, _res, v) => void (sent = v), body: async () => "" };
	const call = async (path: string, method = "GET") => {
		sent = undefined;
		const r: any = { status: 0, headers: {}, bodyText: "", headersSent: false };
		r.writeHead = (s: number, h?: Record<string, unknown>) => ((r.status = s), (r.headers = h ?? {}), (r.headersSent = true), r);
		r.end = (b?: unknown) => ((r.bodyText = b === undefined ? "" : String(b)), r);
		const req = { method, headers: {} } as any, url = new URL(path, "http://localhost");
		const handled = (await reg.handleOperation(req, r, url, helpers)) || (await reg.handle(req, r, url, helpers));
		return { handled, sent, res: r };
	};
	return { reg, call };
};

test("usage and library are standard plugins with public manifests, route claims and no ownAuth", () => {
	const usage = usagePlugin(usageDeps([])), library = libraryPlugin(libraryDeps([]));
	for (const [p, name] of [[usage, "usage"], [library, "library"]] as const) {
		assert.equal(p.name, name);
		assert.equal(p.kind, "standard");
		assert.equal(p.version, "1.0.0");
		assert.ok(p.description && p.description.length > 10);
		assert.equal(p.required, undefined);
	}
	assert.equal(library.description, "Library: mentions and provenance of Library files");
	assert.equal(usage.routes, USAGE_ROUTES);
	assert.deepEqual(library.routes, [{ method: "GET", path: "/api/mentions" }]);
	assert.equal(library.routes, LIBRARY_ROUTES);
	// Provenance is one declared operation: canonical path and alias, claimed by the declaration, not by `routes`.
	assert.equal(library.operations, LIBRARY_OPERATIONS);
	assert.deepEqual(LIBRARY_OPERATIONS, [{ id: "library.provenance", method: "GET", path: "/api/library/provenance", aliases: ["/api/ref/provenance"], query: ["path"] }]);
	assert.ok(Object.isFrozen(LIBRARY_PROVENANCE) && Object.isFrozen(LIBRARY_PROVENANCE.aliases));
	// Library claims nothing of the kernel's file transport.
	for (const r of [...USAGE_ROUTES, ...LIBRARY_ROUTES]) assert.ok(!/^\/(media\/|api\/(file|dir)$)/.test(r.path ?? r.prefix ?? ""), JSON.stringify(r));
	assert.deepEqual(declaredConfigSchemas([usage, library]), {});
	const { reg } = direct([usage, library]);
	assert.deepEqual(reg.names(), ["usage", "library"]);
	assert.deepEqual(reg.failed(), []);
	assert.deepEqual(reg.operations(), LIBRARY_OPERATIONS);
	assert.deepEqual(reg.status().map((s) => [s.name, s.ok, s.kind]), [["usage", true, "standard"], ["library", true, "standard"]]);
	assert.deepEqual(reg.manifests().map((m) => [m.name, m.kind, m.version, m.settings]), [["usage", "standard", "1.0.0", []], ["library", "standard", "1.0.0", []]]);
	for (const p of ["/api/usage", "/api/file", "/media/a.png", "/api/mentions", "/api/library/provenance", "/api/ref/provenance"]) assert.equal(reg.ownsAuth(p), false, p);
});

test("usage /api/q/<name> validates name, day and filters before running the cached query", async () => {
	const calls: Call[] = [];
	const { call } = direct([usagePlugin(usageDeps(calls))]);
	for (const bad of ["/api/q/a%20b", "/api/q/..%2Fx", "/api/q/daily?day=2026-1-2", "/api/q/daily?day=yesterday"]) {
		const r = await call(bad);
		assert.equal(r.handled, true, bad);
		assert.deepEqual(r.sent, { error: "bad name or day" }, bad);
	}
	assert.equal(calls.length, 0);

	const r = await call("/api/q/by-thread?day=2026-01-02&thread=12&from=2026-01-01&to=99&todo=a.b-c&job=run-20260102-030405-abc123&rows=1&evil=1&thread2=3");
	assert.deepEqual(r.sent, { rows: [] });
	assert.deepEqual(calls, [["q",
		["/repo/usage/view.ts", "by-thread", "--api", "--day", "2026-01-02", "--thread", "12", "--from", "2026-01-01", "--to", "99", "--todo", "a.b-c", "--job", "run-20260102-030405-abc123", "--rows"],
		{ day: "2026-01-02", to: "99", home }]]);

	calls.length = 0;
	await call("/api/q/plain?thread=1;rm&todo=" + "x".repeat(81));
	assert.deepEqual(calls[0]![1], ["/repo/usage/view.ts", "plain", "--api"]);
	assert.deepEqual(calls[0]![2], { day: null, to: null, home });
});

test("usage and library fall through on paths they don't own; library builds refTrace only for its own routes", async () => {
	const calls: Call[] = [];
	const { call } = direct([usagePlugin(usageDeps(calls)), libraryPlugin(libraryDeps(calls))]);
	for (const p of ["/api/cost/unknown", "/api/usagex", "/api/quota", "/api/file", "/api/dir", "/media/note.md", "/v1/other", "/api/custodian", "/api/config", "/"]) {
		const r = await call(p);
		assert.equal(r.handled, false, p);
		assert.equal(r.res.status, 0, p);
	}
	assert.deepEqual(calls, []);
	assert.equal((await call("/api/mentions")).handled, true);
	assert.equal((await call("/api/ref/provenance")).handled, true);
	assert.equal((await call("/api/library/provenance")).handled, true);
	assert.deepEqual(calls, [["refTrace:made"]]);
});

// ---- log.ts's chain ----

// log.ts serve's order: the ownAuth owner, frontDoor, the plugins, the kernel's handleFiles. Anything else: 404.
const chain = (reg: ReturnType<typeof createPluginRegistry>) => async (req: IncomingMessage, res: ServerResponse) => {
	const url = new URL(req.url ?? "/", "http://localhost");
	if (await reg.handleOwnAuth(req, res, url, { json, body, send })) return;
	if (frontDoor(req, res, url, TOKEN)) return;
	if (await reg.handleOperation(req, res, url, { json, body, send })) return;
	if (await reg.handle(req, res, url, { json, body, send })) return;
	if (await handleFiles(req, res, url, { media, send, pageOnEmbed: (q, r) => rendersAsPage(q) && (toEmbed(q, r), true) })) return;
	res.writeHead(404).end();
};

type Reply = { status: number; headers: Headers; text: string; body: unknown };
const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));
const listen = async (reg: ReturnType<typeof createPluginRegistry>) => {
	const server = createServer((req, res) => void chain(reg)(req, res).catch((e) => (res.headersSent ? res.end() : res.writeHead(599).end(String(e)))));
	servers.push(server);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return async (path: string, init: RequestInit = {}): Promise<Reply> => {
		const r = await fetch(base + path, { redirect: "manual", ...init });
		const text = await r.text();
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = undefined;
		}
		return { status: r.status, headers: r.headers, text, body: parsed };
	};
};

// What `system.plugins` decides, read the way log.ts does (parsePluginFilter with LOG_PLUGINS unset).
const filterFor = (list: string[] | "default"): PluginFilter => {
	const h = mkdtempSync(join(tmpdir(), "usage-library-conf-"));
	try {
		change({ set: { "system.plugins": list === "default" ? [...SCHEMA["system.plugins"].default] : list } }, "test", h, undefined, { mirror: false });
		return parsePluginFilter(undefined, h);
	} finally {
		rmSync(h, { recursive: true, force: true });
	}
};

const start = async (filter: PluginFilter, extra: LogPlugin[] = [], over: Partial<UsagePluginDeps> = {}) => {
	const calls: Call[] = [];
	const library = libraryPlugin(libraryDeps(calls));
	const reg = createPluginRegistry({ enabled: filter, operationPlugins: [library] }).registerAll([...extra, usagePlugin(usageDeps(calls, over)), library]).start({ home } as any);
	return { reg, calls, fetch: await listen(reg) };
};

const VIEW = () => [...webOrigins()][0]!;
const EVIL = "https://evil.example";
const REFUSED = { error: "not from log's own page (Origin), and no token" };
const GUARDED = ["/api/usage", "/api/usage/overview", "/api/usage/congestion", "/api/usage/quota", "/api/q/daily", "/api/cost/daily", "/api/use", "/api/mentions", "/api/ref/provenance", "/api/library/provenance", "/media/note.md", "/api/file?path=/media/note.md", `/api/dir?path=${encodeURIComponent(media)}`];

let all: Awaited<ReturnType<typeof start>>;
before(async () => {
	assert.equal(filterFor("default").all, true);
	all = await start(filterFor("default"));
});

test("chain: frontDoor refuses another site's, the embed origin's and a tokenless script's writes alike for Usage, Library and /media", async () => {
	const embed = [...embedOrigins()][0]!;
	for (const path of GUARDED) {
		for (const headers of [{ origin: EVIL }, { origin: embed }, { origin: "null" }, {}, { origin: VIEW(), "sec-fetch-site": "cross-site" }, { "x-log-token": "wrong" }] as Record<string, string>[]) {
			for (const method of ["POST", "PUT", "DELETE"]) {
				const r = await all.fetch(path, { method, headers, body: method === "DELETE" ? undefined : "{}" });
				assert.equal(r.status, 403, `${method} ${path} ${JSON.stringify(headers)}`);
				assert.deepEqual(r.body, REFUSED, `${method} ${path}`);
				assert.equal(r.headers.get("cache-control"), "no-store");
			}
		}
	}
	// No handler behind frontDoor ran, and the Library's handler was never built.
	assert.deepEqual(all.calls, []);
});

test("chain: active media and page-rendered files go to the embed origin before any plugin or file handler", async () => {
	for (const path of ["/media/page.html", "/media/x.svg", "/media/a%2", "/api/file?path=/media/page.html", "/api/file?path=/media/x.pdf"]) {
		const r = await all.fetch(path);
		assert.equal(r.status, 302, path);
		assert.equal(r.headers.get("location"), `http://embed.test${path}`, path);
		assert.equal(r.headers.get("cache-control"), "no-store");
	}
	// The view's own fetch of the same file stays on the main port (handleFiles then sends it to the embed origin by
	// the type it serves, pageOnEmbed, only when it would render as a page).
	const own = await all.fetch("/api/file?meta=1&path=/media/page.html", { headers: { "sec-fetch-dest": "empty" } });
	assert.equal(own.status, 200);
	assert.equal((own.body as { name: string }).name, "page.html");
});

test("chain: usage endpoints answer as the inline chain did", async () => {
	const { fetch, calls } = all;
	calls.length = 0;
	const ok = async (path: string, want: unknown) => {
		const r = await fetch(path);
		assert.equal(r.status, 200, path);
		assert.match(r.headers.get("content-type") ?? "", /application\/json/, path);
		assert.deepEqual(r.body, want, path);
	};
	await ok("/api/usage", { report: true });
	await ok("/api/usage/overview?day=2026-01-02", { overview: "2026-01-02" });
	await ok("/api/usage/overview", { overview: null });
	await ok("/api/usage/routing-shadow?thread=42", { shadow: 42 });
	await ok("/api/usage/routing-shadow?thread=4x", { shadow: null });
	await ok("/api/usage/congestion?owner=7&fresh=1", { owner: "7", fresh: true });
	await ok("/api/usage/congestion", { owner: null, fresh: false });
	await ok("/api/usage/quota?since=1000", { since: 1000 });
	await ok("/api/usage/quota?since=nope", { since: null });
	await ok("/api/q/a%20b", { error: "bad name or day" });
	await ok("/api/q/daily?day=yesterday", { error: "bad name or day" });
	await ok("/api/q/daily?day=2026-01-02", { rows: [] });
	await ok("/api/cost/daily", { cost: "daily" });
	assert.deepEqual(calls.map((c) => c[0]), ["report", "overview", "overview", "shadow", "shadow", "congestion", "congestion", "quota", "quota", "q", "cost"]);
	// An /api/cost/* route the cost view doesn't answer falls through the plugins and the files to the 404.
	assert.equal((await fetch("/api/cost/unknown")).status, 404);

	// POST /api/use (use-api.ts): GET is 405; a token-carrying script that isn't the view is 403 (fromView).
	assert.equal((await fetch("/api/use")).status, 405);
	assert.equal((await fetch("/api/use", { method: "POST", headers: { "x-log-token": TOKEN }, body: "x" })).status, 403);
	// OTLP (otel.ts) behind frontDoor: refused without the token, then metrics ack {} and logs want JSON.
	const bare = await fetch("/v1/metrics", { method: "POST", body: "{}" });
	assert.deepEqual([bare.status, bare.body], [403, REFUSED]);
	const metrics = await fetch("/v1/metrics", { method: "POST", headers: { "x-log-token": TOKEN }, body: "{}" });
	assert.deepEqual([metrics.status, metrics.text], [200, "{}"]);
	const logs = await fetch("/v1/logs", { method: "POST", headers: { "x-log-token": TOKEN, "content-type": "text/plain" }, body: "x" });
	assert.deepEqual([logs.status, logs.body], [415, { error: "send OTLP as http/json" }]);
	assert.equal((await fetch("/v1/other", { method: "POST", headers: { "x-log-token": TOKEN }, body: "{}" })).status, 404);
});

test("chain: usage congestion answers 503 with its JSON error when its reader throws", async () => {
	const { fetch } = await start(ALL, [], { congestion: () => { throw new Error("db locked"); } });
	const r = await fetch("/api/usage/congestion");
	assert.equal(r.status, 503);
	assert.equal(r.headers.get("content-type"), "application/json");
	assert.deepEqual(r.body, { error: "congestion unavailable" });
});

test("chain: library endpoints answer with provenance.ts's own errors", async () => {
	for (const path of ["/api/mentions", "/api/ref/provenance", "/api/library/provenance", "/api/mentions?path=a%00b"]) {
		const r = await all.fetch(path);
		assert.deepEqual([r.status, r.text], [400, "path"], path);
	}
	// GET only: another method (with the token, past frontDoor) isn't Library's, and nothing else answers it.
	assert.equal((await all.fetch("/api/mentions?path=x", { method: "POST", headers: { "x-log-token": TOKEN } })).status, 404);
	// The operation owns its paths for every method: an undeclared one is 405, never a fall-through.
	for (const path of ["/api/library/provenance?path=x", "/api/ref/provenance?path=x"]) {
		for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
			const r = await all.fetch(path, { method, headers: { "x-log-token": TOKEN } });
			assert.equal(r.status, 405, `${method} ${path}`);
			assert.equal(r.headers.get("allow"), "GET");
		}
	}
	assert.deepEqual(all.calls.filter((c) => c[0] === "refTrace:made"), [["refTrace:made"]]);
});

test("chain: the kernel serves /media, /api/file and /api/dir with every plugin on", async () => {
	await assertFiles(all.fetch);
});

const assertFiles = async (fetch: Awaited<ReturnType<typeof listen>>) => {
	const m = await fetch("/media/note.md");
	assert.deepEqual([m.status, m.text], [200, "# hi\n"]);
	const f = await fetch("/api/file?path=/media/note.md");
	assert.deepEqual([f.status, f.text], [200, "# hi\n"]);
	const meta = await fetch("/api/file?meta=1&path=/media/note.md");
	assert.equal(meta.status, 200);
	assert.equal((meta.body as { name: string }).name, "note.md");
	const dir = await fetch(`/api/dir?path=${encodeURIComponent(media)}`);
	assert.equal(dir.status, 200);
	assert.deepEqual((dir.body as { entries: { name: string }[] }).entries.map((e) => e.name), ["note.md", "page.html"]);
	assert.deepEqual([(await fetch("/media/missing.png")).status, (await fetch("/media/.env")).status], [404, 404]);
	const none = await fetch("/api/file");
	assert.deepEqual([none.status, none.body], [400, { error: "no path" }]);
	const up = await fetch(`/api/file?path=${encodeURIComponent("/media/../x")}`);
	assert.deepEqual([up.status, up.body], [403, { error: "not viewable" }]);
};

// `system.plugins` lists only the optional plugins (its options), so any narrowed list leaves both usage and library
// off; LOG_PLUGINS, read by the same parsePluginFilter, names any plugin and turns one off alone.
test("chain: a narrowed system.plugins turns usage and library off; chat media and file reads keep working", async () => {
	const filter = filterFor(["tweets"]);
	assert.equal(filter.all, false);
	const { reg, fetch, calls } = await start(filter);
	assert.deepEqual(reg.names(), []);
	await assertFiles(fetch);
	for (const path of ["/api/mentions?path=x", "/api/ref/provenance?path=x", "/api/library/provenance?path=x", "/api/usage", "/api/usage/congestion", "/api/q/daily", "/api/cost/daily"]) {
		assert.equal((await fetch(path)).status, 404, path);
	}
	assert.deepEqual(calls, []);
	// Writes to media are still behind frontDoor with the plugins off.
	assert.deepEqual((await fetch("/media/note.md", { method: "POST", headers: { origin: EVIL } })).body, REFUSED);
});

test("chain: with library off alone, chat media and file reads still work; mentions and provenance are gone", async () => {
	const { reg, fetch, calls } = await start(parsePluginFilter("usage,custodian"));
	assert.deepEqual(reg.names(), ["usage"]);
	await assertFiles(fetch);
	for (const path of ["/api/mentions?path=x", "/api/ref/provenance?path=x", "/api/library/provenance?path=x"]) assert.equal((await fetch(path)).status, 404, path);
	assert.deepEqual((await fetch("/api/usage")).body, { report: true });
	assert.deepEqual(calls, [["report"]]);
});

test("chain: with usage off alone, usage and cost routes are gone; core and library routes continue", async () => {
	const { reg, fetch, calls } = await start(parsePluginFilter("library"));
	assert.deepEqual(reg.names(), ["library"]);
	for (const path of ["/api/usage", "/api/usage/overview", "/api/usage/routing-shadow", "/api/usage/congestion", "/api/usage/quota", "/api/q/daily", "/api/q/a%20b", "/api/cost/daily"]) {
		assert.equal((await fetch(path)).status, 404, path);
	}
	assert.equal((await fetch("/api/use", { method: "POST", headers: { "x-log-token": TOKEN }, body: "x" })).status, 404);
	assert.equal((await fetch("/v1/metrics", { method: "POST", headers: { "x-log-token": TOKEN }, body: "{}" })).status, 404);
	assert.deepEqual(calls.filter((c) => c[0] !== "refTrace:made"), []);
	await assertFiles(fetch);
	assert.deepEqual((await fetch("/api/mentions")).text, "path");
});

test("chain: before frontDoor only the ownAuth owner runs, never another plugin", async () => {
	const seen: string[] = [];
	// Registered first and answers everything: with a whole-registry pass before frontDoor it would take /hook.
	const greedy: LogPlugin = { name: "greedy", setup: () => ({ handle: (_q, res, url) => (seen.push(`greedy ${url.pathname}`), res.writeHead(299).end(), true) }) };
	const hook: LogPlugin = {
		name: "hook",
		setup: () => ({ ownAuth: ["/hook"], handle: (_q, res, url) => url.pathname === "/hook" && (seen.push("hook"), res.writeHead(200).end("hooked"), true) }),
	};
	const { reg, fetch } = await start(ALL, [greedy, hook]);
	assert.deepEqual(reg.names(), ["greedy", "hook", "usage", "library"]);
	// Another site's POST to the owned path reaches its owner only.
	const r = await fetch("/hook", { method: "POST", headers: { origin: EVIL }, body: "x" });
	assert.deepEqual([r.status, r.text], [200, "hooked"]);
	assert.deepEqual(seen, ["hook"]);
	// Another site's POST anywhere else stops at frontDoor: no plugin ran.
	for (const path of ["/api/usage", "/api/mentions", "/media/note.md", "/hook/x", "/HOOK"]) {
		assert.deepEqual((await fetch(path, { method: "POST", headers: { origin: EVIL }, body: "x" })).body, REFUSED, path);
	}
	assert.deepEqual(seen, ["hook"]);
});

test("chain: a colliding ownAuth or route claim is refused at start and the first owner keeps it", async () => {
	const rival: LogPlugin = { name: "rival", routes: [{ method: "GET", path: "/api/mentions" }], setup: () => ({ handle: (_q, res) => (res.writeHead(299).end(), true) }) };
	const thief: LogPlugin = { name: "thief", setup: () => ({ ownAuth: ["/api/usage"], handle: (_q, res) => (res.writeHead(298).end(), true) }) };
	const owner: LogPlugin = { name: "owner", setup: () => ({ ownAuth: ["/api/usage"], handle: () => false }) };
	const library = libraryPlugin(libraryDeps([]));
	const reg = createPluginRegistry({ enabled: ALL, operationPlugins: [library] }).registerAll([owner, thief, usagePlugin(usageDeps([])), library, rival]).start({ home } as any);
	assert.deepEqual(reg.names(), ["owner", "usage", "library"]);
	assert.deepEqual(reg.failed().map((s) => [s.name, s.error]), [
		["thief", "ownAuth /api/usage already claimed by plugin owner"],
		["rival", "route GET /api/mentions already claimed by plugin library"],
	]);
	const fetch = await listen(reg);
	// owner declines its ownAuth path, so the request goes through frontDoor and on to usage.
	assert.deepEqual((await fetch("/api/usage")).body, { report: true });
	assert.deepEqual((await fetch("/api/usage", { method: "POST", headers: { origin: EVIL } })).body, REFUSED);
	assert.deepEqual((await fetch("/api/mentions")).text, "path");
});

// ---- the library.provenance operation (library/operations.ts) through the same real chain ----

const { placePath } = await import("./places.ts");
const libDir = placePath("library", home);
mkdirSync(join(libDir, "reading"), { recursive: true });
writeFileSync(join(libDir, "reading", "op-pilot-note.md"), "# pilot\n");
const NOTE = encodeURIComponent(join(libDir, "reading", "op-pilot-note.md"));

test("chain: canonical /api/library/provenance and alias /api/ref/provenance give the same authorized response from one handler", async () => {
	const { fetch, calls } = await start(ALL);
	const canonical = await fetch(`/api/library/provenance?path=${NOTE}`);
	const alias = await fetch(`/api/ref/provenance?path=${NOTE}`);
	for (const r of [canonical, alias]) {
		assert.equal(r.status, 200);
		assert.match(r.headers.get("content-type") ?? "", /application\/json/);
	}
	assert.equal(alias.text, canonical.text);
	const body = canonical.body as { stem: string; file: { size: number } | null };
	assert.equal(body.stem, "op-pilot-note");
	assert.equal(body.file?.size, 8);
	// One handler, built once, for both paths.
	assert.deepEqual(calls.filter((c) => c[0] === "refTrace:made"), [["refTrace:made"]]);
	// The same, invalid, for both: provenance.ts's own 400, not a fall-through.
	for (const path of ["/api/library/provenance?path=/etc/passwd", "/api/ref/provenance?path=/etc/passwd"]) assert.deepEqual([(await fetch(path)).status], [400], path);
});

test("chain: other origins get the legacy frontDoor treatment on both operation paths", async () => {
	const { fetch, calls } = await start(ALL);
	const embed = [...embedOrigins()][0]!;
	for (const path of [`/api/library/provenance?path=${NOTE}`, `/api/ref/provenance?path=${NOTE}`]) {
		// A read from another site is answered (frontDoor lets reads through) with no CORS grant, so a page there can't
		// read it; exactly what it got before the operation existed.
		const read = await fetch(path, { headers: { origin: EVIL, "sec-fetch-site": "cross-site" } });
		assert.equal(read.status, 200, path);
		assert.equal(read.headers.get("access-control-allow-origin"), null, path);
		// Writes from another site, the embed origin, a sandboxed frame or a tokenless script stop at frontDoor.
		for (const headers of [{ origin: EVIL }, { origin: embed }, { origin: "null" }, {}, { "x-log-token": "wrong" }] as Record<string, string>[]) {
			const r = await fetch(path, { method: "POST", headers, body: "{}" });
			assert.deepEqual([r.status, r.body], [403, REFUSED], `${path} ${JSON.stringify(headers)}`);
		}
	}
	// Only the two reads reached the handler.
	assert.deepEqual(calls.filter((c) => c[0] === "refTrace:made"), [["refTrace:made"]]);
});

test("chain: a catchall plugin registered before library never sees an operation path", async () => {
	const seen: string[] = [];
	const greedy: LogPlugin = { name: "greedy", setup: () => ({ handle: (_q, res, url) => (seen.push(url.pathname), res.writeHead(299).end("greedy"), true) }) };
	const { reg, fetch } = await start(ALL, [greedy]);
	assert.deepEqual(reg.names(), ["greedy", "usage", "library"]);
	for (const path of [`/api/library/provenance?path=${NOTE}`, `/api/ref/provenance?path=${NOTE}`]) assert.equal((await fetch(path)).status, 200, path);
	assert.equal((await fetch("/api/ref/provenance", { method: "PUT", headers: { "x-log-token": TOKEN } })).status, 405);
	assert.deepEqual(seen, []);
	// Anything else still reaches it (legacy order unchanged), including near misses of the operation's paths.
	for (const path of ["/api/mentions", "/api/ref/provenance/", "/api/library/provenancex", "/api/ref"]) assert.equal((await fetch(path)).status, 299, path);
	assert.deepEqual(seen, ["/api/mentions", "/api/ref/provenance/", "/api/library/provenancex", "/api/ref"]);
	// Even called without handleOperation first, the plugin pass declines an operation path.
	const res: any = { writeHead: () => res, end: () => res, headersSent: false };
	assert.equal(await reg.handle({ method: "GET", headers: {} } as any, res, new URL("http://l/api/ref/provenance"), { json, body }), false);
	assert.deepEqual(seen.length, 4);
});

test("chain: library off removes both operation paths and its declaration; core files and media remain", async () => {
	for (const filter of [parsePluginFilter("usage"), filterFor(["tweets"]), parsePluginFilter("none")]) {
		const { reg, fetch } = await start(filter);
		assert.deepEqual(reg.operations(), []);
		for (const path of [`/api/library/provenance?path=${NOTE}`, `/api/ref/provenance?path=${NOTE}`]) {
			assert.equal((await fetch(path)).status, 404, path);
			assert.equal((await fetch(path, { method: "POST", headers: { "x-log-token": TOKEN } })).status, 404, path);
		}
		await assertFiles(fetch);
	}
});

test("chain: only the actual admitted Library instance may own an early operation, not a same-name imposter", async () => {
	let setups = 0;
	const imposter: LogPlugin = {
		name: "library", kind: "standard",
		operations: [{ id: LIBRARY_PROVENANCE.id, method: "GET", path: "/api/file", aliases: ["/api/health", "/api/ref/provenance"], query: [] }],
		setup: () => { setups++; return { operations: { [LIBRARY_PROVENANCE.id]: (_q, res) => (res.writeHead(299).end(), true) } }; },
	};
	const { reg, fetch } = await start(ALL, [imposter]);
	assert.equal(setups, 0);
	assert.deepEqual(reg.failed().map(r => [r.name, r.error]), [["library", "declared operations are not admitted by the Kernel"]]);
	assert.deepEqual(reg.operations(), LIBRARY_OPERATIONS);
	await assertFiles(fetch);
	for (const path of ["/api/library/provenance", "/api/ref/provenance"]) assert.equal((await fetch(path + "?path=" + NOTE)).status, 200);
});
