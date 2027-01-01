import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { libraryPlugin, type LibraryPluginDeps } from "./library-plugin.ts";
import { createPluginRegistry, declaredConfigSchemas, type PluginHelpers } from "./plugins.ts";
import { usagePlugin, type UsagePluginDeps } from "./usage-plugin.ts";

type Call = [string, ...unknown[]];

const fakeRes = () => {
	const r: any = { status: 0, headers: {} as Record<string, unknown>, bodyText: "", headersSent: false };
	r.writeHead = (status: number, headers?: Record<string, unknown>) => ((r.status = status), (r.headers = headers ?? {}), (r.headersSent = true), r);
	r.setHeader = (k: string, v: unknown) => void (r.headers[k.toLowerCase()] = v);
	r.end = (b?: unknown) => ((r.bodyText = b === undefined ? "" : String(b)), r);
	return r;
};

const usageDeps = (calls: Call[], over: Partial<UsagePluginDeps> = {}): UsagePluginDeps => ({
	home: "/home-x",
	dir: "/repo",
	overview: (day) => (calls.push(["overview", day]), { overview: day ?? null }),
	routingShadow: (threadId) => (calls.push(["shadow", threadId]), { shadow: threadId ?? null }),
	congestion: (owner, fresh) => (calls.push(["congestion", owner, fresh]), { owner, fresh }),
	quota: (since) => (calls.push(["quota", since]), { since: since ?? null }),
	report: async () => (calls.push(["report"]), { report: true }),
	cost: { handle: async (_req, res, url, { json }) => (url.pathname === "/api/cost/daily" ? (json(_req, res, { cost: "daily" }), true) : false) },
	use: async (_req, res, url) => (url.pathname === "/api/use" ? (calls.push(["use"]), res.writeHead(204).end(), true) : false),
	otel: async (_req, res, url) => (url.pathname === "/v1/logs" ? (calls.push(["otel"]), res.writeHead(200).end(), true) : false),
	q: async (args, opts) => (calls.push(["q", args, opts]), { rows: [] }) as any,
	...over,
});

const libraryDeps = (calls: Call[], over: Partial<LibraryPluginDeps> = {}): LibraryPluginDeps => ({
	media: "/media-dir",
	refTrace: () => {
		calls.push(["refTrace:made"]);
		return async (req, res, url, { json }) => (url.pathname === "/api/mentions" ? (json(req, res, { mentions: url.searchParams.get("id") }), true) : false);
	},
	...over,
});

const harness = (plugins: ReturnType<typeof usagePlugin>[]) => {
	const reg = createPluginRegistry({ enabled: { all: true, names: new Set() } }).registerAll(plugins).start({ home: "/home-x" } as any);
	let sent: unknown;
	const helpers: PluginHelpers = { json: (_req, _res, v) => void (sent = v), body: async () => "" };
	const call = async (path: string, method = "GET") => {
		sent = undefined;
		const res = fakeRes();
		const handled = await reg.handle({ method, headers: {} } as any, res, new URL(path, "http://localhost"), helpers);
		return { handled, sent, res };
	};
	return { reg, call };
};

test("usage and library are standard plugins with public manifests and load cleanly", () => {
	const usage = usagePlugin(usageDeps([])), library = libraryPlugin(libraryDeps([]));
	for (const [p, name] of [[usage, "usage"], [library, "library"]] as const) {
		assert.equal(p.name, name);
		assert.equal(p.kind, "standard");
		assert.equal(p.version, "1.0.0");
		assert.ok(p.description && p.description.length > 10);
		assert.equal(p.required, undefined);
	}
	// No settings of their own: nothing for config.ts to register.
	assert.deepEqual(declaredConfigSchemas([usage, library]), {});
	const { reg } = harness([usage, library]);
	assert.deepEqual(reg.names(), ["usage", "library"]);
	assert.deepEqual(reg.failed(), []);
	assert.deepEqual(reg.status().map((s) => [s.name, s.ok, s.kind]), [["usage", true, "standard"], ["library", true, "standard"]]);
	assert.deepEqual(reg.manifests().map((m) => [m.name, m.kind, m.version, m.settings]), [["usage", "standard", "1.0.0", []], ["library", "standard", "1.0.0", []]]);
	assert.equal(reg.ownsAuth("/api/usage"), false);
	assert.equal(reg.ownsAuth("/api/file"), false);
});

test("a narrowed plugin filter leaves usage and library out, like any plugin", () => {
	const reg = createPluginRegistry({ enabled: { all: false, names: new Set(["usage"]) } })
		.registerAll([usagePlugin(usageDeps([])), libraryPlugin(libraryDeps([]))]).start({ home: "/h" } as any);
	assert.deepEqual(reg.names(), ["usage"]);
});

test("usage routes dispatch to their callbacks with the inline chain's parsing", async () => {
	const calls: Call[] = [];
	const { call } = harness([usagePlugin(usageDeps(calls))]);

	assert.deepEqual(await call("/api/usage").then((r) => [r.handled, r.sent]), [true, { report: true }]);
	assert.deepEqual((await call("/api/usage/overview?day=2026-01-02")).sent, { overview: "2026-01-02" });
	assert.deepEqual((await call("/api/usage/overview")).sent, { overview: null });
	assert.deepEqual((await call("/api/usage/routing-shadow?thread=42")).sent, { shadow: 42 });
	assert.deepEqual((await call("/api/usage/routing-shadow?thread=4x")).sent, { shadow: null });
	assert.deepEqual((await call("/api/usage/congestion?owner=7&fresh=1")).sent, { owner: "7", fresh: true });
	assert.deepEqual((await call("/api/usage/congestion")).sent, { owner: null, fresh: false });
	assert.deepEqual((await call("/api/usage/quota?since=1000")).sent, { since: 1000 });
	assert.deepEqual((await call("/api/usage/quota?since=nope")).sent, { since: null });
	assert.deepEqual((await call("/api/cost/daily")).sent, { cost: "daily" });

	const use = await call("/api/use", "POST");
	assert.equal(use.handled, true);
	assert.equal(use.res.status, 204);
	const otel = await call("/v1/logs", "POST");
	assert.equal(otel.handled, true);
	assert.equal(otel.res.status, 200);
	assert.deepEqual(calls.filter((c) => c[0] === "use" || c[0] === "otel").map((c) => c[0]), ["use", "otel"]);
});

test("usage congestion answers 503 when its reader throws", async () => {
	const { call } = harness([usagePlugin(usageDeps([], { congestion: () => { throw new Error("db locked"); } }))]);
	const r = await call("/api/usage/congestion");
	assert.equal(r.handled, true);
	assert.equal(r.sent, undefined);
	assert.equal(r.res.status, 503);
	assert.equal(r.res.headers["content-type"], "application/json");
	assert.deepEqual(JSON.parse(r.res.bodyText), { error: "congestion unavailable" });
});

test("usage /api/q/<name> validates name, day and filters before running the cached query", async () => {
	const calls: Call[] = [];
	const { call } = harness([usagePlugin(usageDeps(calls))]);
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
		{ day: "2026-01-02", to: "99", home: "/home-x" }]]);

	calls.length = 0;
	await call("/api/q/plain?thread=1;rm&todo=" + "x".repeat(81));
	assert.deepEqual(calls[0][1], ["/repo/usage/view.ts", "plain", "--api"]);
	assert.deepEqual(calls[0][2], { day: null, to: null, home: "/home-x" });
});

test("usage falls through on paths it doesn't own, including unknown /api/cost/*", async () => {
	const calls: Call[] = [];
	const { call } = harness([usagePlugin(usageDeps(calls))]);
	for (const p of ["/api/cost/unknown", "/api/usagex", "/api/quota", "/api/file", "/v1/other", "/api/mentions", "/"]) {
		const r = await call(p);
		assert.equal(r.handled, false, p);
		assert.equal(r.res.status, 0, p);
	}
	assert.deepEqual(calls, []);
});

test("library serves /api/file through library/files.ts with the media folder and falls through elsewhere", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "library-plugin-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const file = join(root, "note.md");
	writeFileSync(file, "# hi\n");
	const calls: Call[] = [];
	const { call } = harness([libraryPlugin(libraryDeps(calls, { media: root }))]);

	const missing = await call("/api/file");
	assert.equal(missing.handled, true);
	assert.equal(missing.res.status, 400);
	const traversal = await call(`/api/file?path=${encodeURIComponent(root + "/../x")}`);
	assert.equal(traversal.res.status, 403);
	// /media/<name> resolves into the plugin's media folder; a temp folder sits outside files.ts's viewable roots, so
	// the real check refuses it (the roots live under the real home, which tests don't touch).
	const media = await call(`/api/file?meta=1&path=${encodeURIComponent("/media/note.md")}`);
	assert.equal(media.handled, true);
	assert.equal(media.res.status, 403);
	assert.deepEqual(JSON.parse(media.res.bodyText), { error: "not viewable", path: file });
	// No refTrace built for file routes.
	assert.deepEqual(calls, []);

	const other = await call("/api/usage");
	assert.equal(other.handled, false);
});

test("library passes its file options through and builds refTrace once, on first use", async () => {
	const calls: Call[] = [];
	const seen: unknown[] = [];
	const pageOnEmbed = () => false;
	const send = () => {};
	const { call } = harness([libraryPlugin(libraryDeps(calls, {
		media: "/m", send, pageOnEmbed,
		files: async (_req, _res, url, opts) => (seen.push(opts), url.pathname === "/media/a.png"),
	}))]);

	assert.equal((await call("/media/a.png")).handled, true);
	assert.deepEqual(seen, [{ media: "/m", send, pageOnEmbed }]);
	assert.deepEqual(calls, []);

	const m = await call("/api/mentions?id=5");
	assert.deepEqual([m.handled, m.sent], [true, { mentions: "5" }]);
	await call("/api/mentions?id=6");
	assert.equal((await call("/api/nothing")).handled, false);
	assert.deepEqual(calls, [["refTrace:made"]]);
});

test("usage and library together leave other routes to the rest of the chain", async () => {
	const { call } = harness([usagePlugin(usageDeps([])), libraryPlugin(libraryDeps([], { files: async () => false }))]);
	for (const p of ["/api/custodian", "/api/config", "/api/health", "/api/todos", "/"]) assert.equal((await call(p)).handled, false, p);
	assert.equal((await call("/api/usage")).handled, true);
	assert.equal((await call("/api/mentions")).handled, true);
});
