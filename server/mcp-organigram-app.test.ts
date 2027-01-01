// Organigram MCP App against a synthetic Log: no real home, credentials, models or network. Covers the metadata a host
// reads (tools/list _meta.ui, resources/list and resources/read), both negotiation eras (2025-11-25 initialize and
// 2026-07-28 per-request _meta), the data-only refresh (since/unchanged), revocation on every call, and that nothing
// outside the grant (message text, devices, accounts, grants, hidden threads) reaches the result.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { Script } from "node:vm";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { listener } from "./scoped-mcp.ts";
import { APP_MIME, AUTO_FALLBACK_BUDGET, ORGANIGRAM_TOOL, ORGANIGRAM_URI, organigramAppHtml, registerOrganigramApp } from "./mcp-organigram-app.ts";
import { organigramScene, organigramTopos } from "./mcp-organigram.ts";
import { FIXTURE_ORGANS, fixtureDb, fixtureTree } from "./organigram-app/fixture.ts";
// @ts-ignore: plain ESM shared with the iframe
import * as app from "./organigram-app/app.js";
// @ts-ignore: plain ESM shared with the iframe
import { renderOrganigramSvg } from "./organigram-app/render.js";

const ORGANS = FIXTURE_ORGANS;
const tree = fixtureTree;
const synthDb = () => fixtureDb();
const permittedAll = (ids: number[]) => new Map(ids.map(id => [id, { id, title: [...tree().rooms, ...tree().artifacts].find(t => t.id === id)?.title ?? "Main", kind: "room" }]));
const LEAKS = /SECRET-MESSAGE|hidden-|iphone|sha256|Log web|Model Host|dev-|"device"|"account"|log-web|model-host/;

test("projection keeps granted nodes and edges only, on the native layout", () => {
	const db = synthDb();
	const full = organigramTopos({ tree: tree(), permitted: permittedAll([1, 2, 3, 4, 5, 9, 10, 20, 30, 31]), db, organs: ORGANS, now: 5 });
	assert.equal(full.topos.sources.length, 0);
	const scene = organigramScene(full.topos, ORGANS);
	assert.ok(scene.nodes.some(n => n.zone === "core") && scene.nodes.some(n => n.zone === "organ") && scene.nodes.some(n => n.zone === "room"));
	assert.ok(!scene.nodes.some(n => ["web", "device", "host", "external", "unconnected"].includes(n.zone)));
	assert.ok(!scene.nodes.some(n => n.id === "mesh" || n.id === "log-enclosure"));
	const ids = new Set(scene.nodes.map(n => n.id));
	for (const l of scene.links) assert.ok(ids.has(l.from) && ids.has(l.to), l.id);

	// A narrower grant: no hidden room, no memory organ. Neither appears, nor does any edge to them.
	const part = organigramTopos({ tree: tree(), permitted: permittedAll([1, 2, 3, 5, 9, 10, 20]), db, organs: ORGANS, now: 5 });
	assert.equal(part.lastEntry, 9);
	const s2 = organigramScene(part.topos, ORGANS);
	assert.doesNotMatch(JSON.stringify([part.topos, s2]), LEAKS);
	assert.ok(!s2.nodes.some(n => n.cid === 4 || n.cid === 30 || n.cid === 31));
	assert.equal(s2.nodes.find(n => n.cid === 9)?.label.includes("<"), true); // raw in data, escaped in SVG
	const svg = renderOrganigramSvg(s2, { selected: "9" });
	assert.doesNotMatch(svg, /<b>/);
	assert.match(svg, /Project &lt;b&gt;&amp;&quot;/);
	assert.match(svg, /data-id="9"[^>]*aria-pressed="true"/);
	const noRoot = organigramTopos({ tree: tree(), permitted: permittedAll([2, 3, 5, 9, 10, 20]), db, organs: ORGANS, now: 5 });
	assert.ok(!organigramScene(noRoot.topos, ORGANS).nodes.some(n => n.cid === 1));
	db.close();
});

test("phone viewports: every node inside the stage at 320 and 390 wide, portrait and landscape", () => {
	const db = synthDb();
	const { topos } = organigramTopos({ tree: tree(), permitted: permittedAll([1, 2, 3, 4, 5, 9, 10, 20]), db, organs: ORGANS });
	for (const [w, h] of [[320, 568], [390, 844], [568, 320], [844, 390]]) {
		const s = organigramScene(topos, ORGANS, { w, h });
		assert.equal(s.width, w);
		for (const n of s.nodes) {
			const hw = (n.w ?? 2 * n.r) / 2, hh = (n.h ?? 2 * n.r) / 2;
			assert.ok(n.x - hw >= -1 && n.x + hw <= w + 1 && n.y - hh >= -1 && n.y + hh <= h + 1, `${n.id} at ${w}x${h}`);
		}
		const v = app.fitView(s, w, h);
		assert.ok(v.k > 0 && v.x >= -0.5 && v.y >= -0.5);
	}
	db.close();
});

test("app helpers: pan/zoom, keyboard selection, and selection surviving refresh", () => {
	const v = app.zoomAt({ x: 10, y: 20, k: 1 }, 2, 100, 100);
	assert.deepEqual(v, { x: -80, y: -60, k: 2 }); // the point under (100,100) stays put
	assert.equal(app.zoomAt(v, 100, 0, 0).k, app.K_MAX);
	assert.deepEqual(app.panBy(v, 5, -5), { x: -75, y: -65, k: 2 });
	const scene = { width: 100, height: 100, nodes: [{ id: "a", x: 50, y: 50 }, { id: "b", x: 90, y: 52 }, { id: "c", x: 50, y: 10 }], links: [] };
	assert.equal(app.nextNode(scene, null, "ArrowRight"), "a");
	assert.equal(app.nextNode(scene, "a", "ArrowRight"), "b");
	assert.equal(app.nextNode(scene, "a", "ArrowUp"), "c");
	assert.equal(app.nextNode(scene, "b", "ArrowRight"), "b");
	assert.equal(app.nextNode(scene, "b", "End"), "c");

	const view = { x: 3, y: 4, k: 1.5 };
	const r = (rev: string, nodes: object[], extra = {}) => ({ structuredContent: { revision: rev, asOf: 1, scene: { ...scene, nodes }, ...extra } });
	let s = app.applyResult({ scene: null, selected: null, view }, r("r1", scene.nodes));
	assert.equal(s.fresh, true);
	s = { ...s, fresh: false, selected: "b" };
	const s2 = app.applyResult(s, r("r2", scene.nodes.slice(1)));
	assert.equal(s2.selected, "b");
	assert.deepEqual(s2.view, view);
	assert.equal(s2.fresh, false);
	assert.equal(app.applyResult(s2, r("r3", [scene.nodes[0]])).selected, null);
	const same = app.applyResult(s2, { structuredContent: { revision: "r2", asOf: 9, unchanged: true } });
	assert.equal(same.scene, s2.scene);
	assert.equal(same.asOf, 9);
	const err = app.applyResult(s2, { isError: true, content: [] });
	assert.equal(err.scene, null);
	assert.equal(err.selected, null);
	assert.equal(err.status, "unavailable");
});

test("app bridge: JSON-RPC requests, host requests answered, only the allowed methods leave the iframe", async () => {
	const sent: any[] = [];
	const seen: string[] = [];
	const b = app.createBridge((m: any) => sent.push(m), (method: string) => (seen.push(method), method === "ui/resource-teardown" ? {} : undefined));
	const p = b.request("ui/initialize", { protocolVersion: app.APP_PROTOCOL });
	b.handle({ jsonrpc: "2.0", id: sent[0].id, result: { hostCapabilities: { serverTools: {} } } });
	assert.deepEqual(await p, { hostCapabilities: { serverTools: {} } });
	const q = b.request("tools/call", { name: app.TOOL });
	b.handle({ jsonrpc: "2.0", id: sent[1].id, error: { code: -32000, message: "no" } });
	await assert.rejects(q);
	b.handle({ jsonrpc: "2.0", id: 77, method: "ui/resource-teardown", params: {} });
	b.handle({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: {} });
	b.handle({ not: "rpc" });
	await new Promise(r => setImmediate(r));
	assert.deepEqual(sent.at(-1), { jsonrpc: "2.0", id: 77, result: {} });
	assert.deepEqual(seen, ["ui/resource-teardown", "ui/notifications/tool-result"]);

	// The shipped document: one self-contained page, script parses, no model wake, polling, storage or network.
	const html = organigramAppHtml();
	const script = html.match(/<script>([\s\S]*)<\/script>/)![1];
	new Script(script);
	const code = script.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	assert.doesNotMatch(code, /ui\/message|update-model-context|open-link|fetch\(|XMLHttpRequest|WebSocket|EventSource|setInterval|localStorage|sessionStorage|indexedDB|navigator\.|import\(/);
	for (const m of code.matchAll(/(?:request|notify)\("([^"]+)"/g)) assert.ok(app.SENT_METHODS.includes(m[1]), m[1]);
	assert.doesNotMatch(html, /\b(?:src|href)=|url\(|@import|https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
	assert.match(html, /default-src 'none'/);
	assert.match(html, /--mesh-ink:/);
	assert.match(html, /--accent:/);
});

test("in-memory server: owner-only registration, PNG fallback when a rasterizer exists, recheck after awaits", async () => {
	const db = synthDb();
	let grant = { app: "owner", tier: "principal-admin" };
	let onOrgans = () => {};
	let rasterCalls = 0;
	let large = false;
	const server = new McpServer({ name: "log", version: "1" });
	registerOrganigramApp(server, {
		owner: "owner", auth: () => grant, permitted: () => permittedAll([1, 2, 3, 4, 5, 9, 10, 20]), tree, db,
		organs: () => (onOrgans(), ORGANS), rasterize: async svg => { rasterCalls++; return large ? new Uint8Array(150_000) : new TextEncoder().encode("PNG" + svg.length); }, now: () => 42,
	});
	const [st, client] = InMemoryTransport.createLinkedPair();
	await server.connect(st);
	await client.start();
	let id = 0;
	const rpc = (method: string, params: object) => new Promise<any>((resolve) => {
		const my = ++id;
		client.onmessage = (m: any) => { if (m.id === my) resolve(m); };
		void client.send({ jsonrpc: "2.0", id: my, method, params } as any);
	});
	await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } });
	const res = (await rpc("tools/call", { name: ORGANIGRAM_TOOL, arguments: {} })).result;
	assert.equal(res.content[1].type, "image");
	assert.equal(res.content[1].mimeType, "image/png");
	assert.equal(res.content[2].resource.mimeType, "image/svg+xml");
	assert.match(res.content[2].resource.text, /^<svg /);
	assert.doesNotMatch(res.content[2].resource.text, /var\(--/); // static paint for non-CSS renderers
	assert.equal(res.structuredContent.asOf, 42);
	large = true;
	const lean = (await rpc("tools/call", { name: ORGANIGRAM_TOOL, arguments: { format: "scene" } })).result;
	assert.equal(rasterCalls, 1);
	assert.deepEqual(lean.structuredContent.scene, res.structuredContent.scene);
	assert.deepEqual(lean.content.map((c: any) => c.type), ["text"]);
	const bounded = (await rpc("tools/call", { name: ORGANIGRAM_TOOL, arguments: {} })).result;
	assert.equal(rasterCalls, 2);
	assert.deepEqual(bounded.content.map((c: any) => c.type), ["text", "resource"]);
	assert.ok(Buffer.byteLength(JSON.stringify(bounded)) < AUTO_FALLBACK_BUDGET);
	assert.deepEqual(bounded.structuredContent.scene, res.structuredContent.scene);
	const exported = (await rpc("tools/call", { name: ORGANIGRAM_TOOL, arguments: { format: "png" } })).result;
	assert.equal(rasterCalls, 3);
	assert.deepEqual(exported.content.map((c: any) => c.type), ["text", "image"]);
	assert.equal(Buffer.from(exported.content[1].data, "base64").length, 150_000);
	const svgOnly = (await rpc("tools/call", { name: ORGANIGRAM_TOOL, arguments: { format: "svg" } })).result;
	assert.equal(rasterCalls, 3);
	assert.deepEqual(svgOnly.content.map((c: any) => c.type), ["text", "resource"]);
	onOrgans = () => { grant = { app: "owner", tier: "scoped" }; };
	assert.equal((await rpc("tools/call", { name: ORGANIGRAM_TOOL, arguments: {} })).result.isError, true);
	assert.equal((await rpc("resources/read", { uri: ORGANIGRAM_URI })).error !== undefined, true);
	await server.close(); await client.close(); db.close();
});

test("loopback listener: metadata, both eras, data-only refresh, revocation, no model or worker access", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-app-");
	const db = synthDb();
	const ownerKey = randomBytes(32).toString("hex"), scopedKey = randomBytes(32).toString("hex");
	const hash = (k: string) => createHash("sha256").update(k).digest("hex");
	const grants = (list: object[]) => writeFileSync(home + "/mcp-grants.json", JSON.stringify(list));
	const owner = { app: "owner", tier: "principal-admin", sha256: hash(ownerKey) };
	const scoped = { app: "reader", sha256: hash(scopedKey), threads: [1, 9, 10] };
	grants([owner, scoped]);
	const forbidden = () => { throw new Error("organigram must not reach models, workers or messages"); };
	const ctx = { home, organigramOrgans: () => ORGANS, harness: new Proxy({}, { get: forbidden }), submitUser: forbidden, note: forbidden, thirdInput: forbidden };
	const old = process.env.LOG_MCP_APPS;
	process.env.LOG_MCP_APPS = "1";
	const http = listener(ctx as any, tree, db);
	t.after(() => {
		http.close(); db.close(); rmSync(home, { recursive: true });
		if (old === undefined) delete process.env.LOG_MCP_APPS; else process.env.LOG_MCP_APPS = old;
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp";
	const modernMeta = {
		"io.modelcontextprotocol/protocolVersion": "2026-07-28",
		"io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [APP_MIME] } } },
		"io.modelcontextprotocol/clientInfo": { name: "synthetic-host", version: "1" },
	};
	const post = async (key: string, method: string, params: Record<string, unknown>, modern: boolean) => {
		const headers: Record<string, string> = { authorization: "Bearer " + key, accept: "application/json, text/event-stream", "content-type": "application/json" };
		if (modern) {
			headers["MCP-Protocol-Version"] = "2026-07-28";
			headers["Mcp-Method"] = method;
			if (method === "tools/call") headers["Mcp-Name"] = String(params.name);
			if (method === "resources/read") headers["Mcp-Name"] = String(params.uri);
		}
		const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: modern ? { ...params, _meta: modernMeta } : params }) });
		const raw = await res.text();
		return { status: res.status, raw, body: raw ? JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw) : undefined };
	};
	for (const modern of [false, true]) {
		const era = modern ? "modern" : "legacy";
		if (!modern) assert.ok((await post(ownerKey, "initialize", { protocolVersion: "2025-11-25", capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [APP_MIME] } } }, clientInfo: { name: "legacy-host", version: "1" } }, false)).body.result);
		else assert.ok((await post(ownerKey, "server/discover", {}, true)).body.result.supportedVersions.includes("2026-07-28"));

		// Metadata: the tool points at the ui:// resource; the resource is an MCP App HTML document.
		const tools = (await post(ownerKey, "tools/list", {}, modern)).body.result.tools;
		const tool = tools.find((x: any) => x.name === ORGANIGRAM_TOOL);
		assert.ok(tool, era);
		assert.equal(tool._meta.ui.resourceUri, ORGANIGRAM_URI);
		assert.deepEqual(tool._meta.ui.visibility, ["model", "app"]);
		assert.equal(tool._meta["ui/resourceUri"], ORGANIGRAM_URI);
		assert.equal(tool.annotations.readOnlyHint, true);
		const listed = (await post(ownerKey, "resources/list", {}, modern)).body.result.resources;
		assert.deepEqual(listed.map((r: any) => [r.uri, r.mimeType]), [[ORGANIGRAM_URI, APP_MIME]], era);
		assert.deepEqual(listed[0]._meta.ui.csp.connectDomains, []);
		const read = (await post(ownerKey, "resources/read", { uri: ORGANIGRAM_URI }, modern)).body.result.contents[0];
		assert.equal(read.mimeType, APP_MIME, era);
		assert.match(read.text, /^<!doctype html>/);
		assert.deepEqual(read._meta.ui.csp.resourceDomains, []);

		// Scoped grants see neither the tool nor the resource.
		assert.ok(!(await post(scopedKey, "tools/list", {}, modern)).body.result.tools.some((x: any) => x.name === ORGANIGRAM_TOOL), era);
		assert.ok((await post(scopedKey, "resources/read", { uri: ORGANIGRAM_URI }, modern)).body.error, era);

		// Render data, then a data-only refresh.
		const first = (await post(ownerKey, "tools/call", { name: ORGANIGRAM_TOOL, arguments: { width: 390, height: 844 } }, modern));
		const sc = first.body.result.structuredContent;
		assert.match(sc.revision, /^e\d+-[0-9a-f]{12}@390x844$/, era);
		assert.equal(sc.scene.width, 390);
		assert.ok(sc.scene.nodes.some((n: any) => n.cid === 9 && n.sub === "1 thread")); // thread 10 sits in its folder
		assert.doesNotMatch(first.raw, /SECRET-MESSAGE|iphone|sha256|log-web|model-host|dev-host/, era);
		assert.equal(first.body.result.content[0].type, "text");
		if (modern) assert.deepEqual(first.body.result.content.map((c: any) => c.type), ["text"], "advertised Apps need no duplicate static image");
		const again = (await post(ownerKey, "tools/call", { name: ORGANIGRAM_TOOL, arguments: { since: sc.revision, width: 390, height: 844 } }, modern)).body.result;
		assert.deepEqual([again.structuredContent.unchanged, again.structuredContent.scene], [true, undefined], era);
	}

	// A new entry in a granted thread moves the revision.
	const before = (await post(ownerKey, "tools/call", { name: ORGANIGRAM_TOOL, arguments: {} }, false)).body.result.structuredContent.revision;
	db.prepare("INSERT INTO entries(conversation_id, commit_seq, record) VALUES (10, 2, '{}')").run();
	const moved = (await post(ownerKey, "tools/call", { name: ORGANIGRAM_TOOL, arguments: { since: before } }, false)).body.result.structuredContent;
	assert.notEqual(moved.revision, before);
	assert.ok(moved.scene);

	// Revocation and downgrade take effect on the very next refresh.
	grants([{ ...owner, tier: "scoped", threads: "*" }, scoped]);
	const downgraded = await post(ownerKey, "tools/call", { name: ORGANIGRAM_TOOL, arguments: {} }, false);
	assert.ok(downgraded.body.error || downgraded.body.result?.isError);
	grants([scoped]);
	assert.equal((await post(ownerKey, "tools/call", { name: ORGANIGRAM_TOOL, arguments: {} }, false)).status, 401);
	assert.equal((await post(ownerKey, "resources/read", { uri: ORGANIGRAM_URI }, true)).status, 401);
});

test("flag off: no app surface even for the owner", async t => {
	const home = mkdtempSync(tmpdir() + "/log-mcp-app-");
	const db = synthDb();
	const key = randomBytes(32).toString("hex");
	writeFileSync(home + "/mcp-grants.json", JSON.stringify([{ app: "owner", tier: "principal-admin", sha256: createHash("sha256").update(key).digest("hex") }]));
	const old = process.env.LOG_MCP_APPS;
	delete process.env.LOG_MCP_APPS;
	const http = listener({ home } as any, tree, db);
	t.after(() => { http.close(); db.close(); rmSync(home, { recursive: true }); if (old !== undefined) process.env.LOG_MCP_APPS = old; });
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const res = await fetch("http://127.0.0.1:" + (http.address() as { port: number }).port + "/mcp", {
		method: "POST", headers: { authorization: "Bearer " + key, accept: "application/json, text/event-stream", "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
	});
	const raw = await res.text();
	assert.doesNotMatch(raw, /organigram_view|ui:\/\/log/);
});

test("shipped script in a fake host: init, render, keyboard selection and view survive a data-only refresh", async () => {
	const script = organigramAppHtml().match(/<script>([\s\S]*)<\/script>/)![1];
	const sent: any[] = [];
	const listeners: Record<string, ((e: any) => void)[]> = {};
	const on = (bag: Record<string, ((e: any) => void)[]>) => (t: string, f: (e: any) => void) => { (bag[t] ??= []).push(f); };
	const fire = (bag: Record<string, ((e: any) => void)[]>, t: string, e: any) => { for (const f of bag[t] ?? []) f(e); };
	const stub = () => ({ setAttribute() {}, getAttribute: () => null, focus() {}, querySelector: () => stub(), closest: () => null });
	const el = (extra: object = {}) => {
		const bag: Record<string, ((e: any) => void)[]> = {};
		return { bag, textContent: "", disabled: false, title: "", clientWidth: 390, clientHeight: 700, innerHTML: "", addEventListener: on(bag),
			get firstElementChild() { return stub(); }, querySelector: () => stub(), setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }), ...extra };
	};
	const els: Record<string, any> = { "#stage": el(), "#status": el(), "#inspect": el(), "#refresh": el(), "#zin": el(), "#zout": el(), "#fit": el() };
	const docBag: Record<string, ((e: any) => void)[]> = {};
	const parent = { postMessage: (m: any) => sent.push(structuredClone(m)) };
	const win: any = {
		parent, addEventListener: on(listeners), ResizeObserver: class { observe() {} },
		document: { querySelector: (s: string) => els[s], addEventListener: on(docBag), documentElement: { dataset: {} as Record<string, string> }, elementFromPoint: () => null },
	};
	const context = { window: win, CSS: { escape: (s: string) => s }, setTimeout, clearTimeout, Promise, Math, JSON, Date, Map, Number, String, Object, Array, Error, Infinity };
	new Script(script).runInNewContext(context);
	const fromHost = (data: any) => fire(listeners, "message", { source: parent, data });
	const tick = () => new Promise(r => setImmediate(r));

	assert.equal(sent[0].method, "ui/initialize");
	fromHost({ jsonrpc: "2.0", id: sent[0].id, result: { protocolVersion: "2026-01-26", hostCapabilities: { serverTools: {} }, hostContext: { theme: "dark" } } });
	await tick();
	assert.equal(sent[1].method, "ui/notifications/initialized");
	assert.equal(win.document.documentElement.dataset.theme, "dark");
	assert.equal(els["#refresh"].disabled, false);
	// A message from anything but the parent frame is ignored.
	fire(listeners, "message", { source: {}, data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: {} } });

	const db = synthDb();
	const { topos } = organigramTopos({ tree: tree(), permitted: permittedAll([1, 2, 3, 4, 5, 9, 10, 20]), db, organs: ORGANS });
	const scene = organigramScene(topos, ORGANS, { w: 390, h: 700 });
	fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { revision: "r1", asOf: 1, scene } } });
	assert.match(els["#stage"].innerHTML, /^<svg /);
	assert.match(els["#status"].textContent, /Revision r1/);
	fire(docBag, "keydown", { key: "Home", preventDefault() {} });
	fire(docBag, "keydown", { key: "ArrowRight", preventDefault() {} });
	const selected = /data-id="([^"]+)"[^>]*aria-pressed="true"/.exec(els["#stage"].innerHTML)![1];
	fire(docBag, "keydown", { key: "+", preventDefault() {} });
	const viewBefore = /class="og-viewport" transform="([^"]+)"/.exec(els["#stage"].innerHTML)![1];

	fire(docBag, "keydown", { key: "r", preventDefault() {} });
	const call = sent.at(-1);
	assert.equal(call.method, "tools/call");
	assert.deepEqual(call.params, { name: ORGANIGRAM_TOOL, arguments: { format: "scene", since: "r1", width: 390, height: 700 } });
	const moved = { ...scene, nodes: scene.nodes.map(n => n.id === selected ? { ...n, sub: "changed" } : n) };
	fromHost({ jsonrpc: "2.0", id: call.id, result: { structuredContent: { revision: "r2", asOf: 2, scene: moved } } });
	await tick();
	assert.match(els["#stage"].innerHTML, new RegExp(`data-id="${selected}"[^>]*aria-pressed="true"`));
	assert.match(els["#stage"].innerHTML, /changed/);
	assert.equal(/class="og-viewport" transform="([^"]+)"/.exec(els["#stage"].innerHTML)![1], viewBefore);
	assert.match(els["#status"].textContent, /Revision r2/);

	fromHost({ jsonrpc: "2.0", id: 99, method: "ui/resource-teardown", params: {} });
	await tick();
	assert.deepEqual(sent.at(-1), { jsonrpc: "2.0", id: 99, result: {} });
	assert.deepEqual([...new Set(sent.filter(m => m.method).map(m => m.method))].sort(), ["tools/call", "ui/initialize", "ui/notifications/initialized"]);
	db.close();
});
