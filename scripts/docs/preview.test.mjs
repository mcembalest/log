import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { httpRoutes, renderRouteIndex } from "./http-index.ts";
import { GENERATED_DOCS } from "./inputs.ts";

// Run the same extractor over synthetic modules without loading any handler.
function routes(body) {
	const files = new Map([
		["log.ts", "function serve(req, res, url) {" + body + "}"],
		["unmounted.ts", 'function serve(req,res,url){ if(url.pathname === "/api/unmounted") return true; }'],
	]);
	// This fixture declares no operations. Production generation uses the default registry.
	return httpRoutes(files, [...files.keys()].map(path => ({ path, declarations: [], imports: [], reexports: [] })), new Map());
}

test("HTTP index preserves method/path pairs and ignores comments, clients, values and detached modules", () => {
	const result = routes(`
		const p = url.pathname;
		// if (p === "/api/comment") return true;
		fetch("/api/client");
		if ((p === "/api/a" && req.method === "GET") || (p === "/api/b" && req.method === "POST")) return true;
		if (p === "/api/c") {
			const before = url.searchParams.get("before") ?? "canary";
			const auth = url.searchParams.get("token");
			return res.end("canary");
		}
		if (p !== "/api/d" || req.method !== "PUT") return false;
		return true;
	`);
	assert.deepEqual(result.map(r => [r.method, r.path, r.conventional, r.query]), [
		["GET", "/api/a", false, []], ["POST", "/api/b", false, []],
		["GET", "/api/c", true, ["before"]], ["PUT", "/api/d", false, []],
	]);
	assert.throws(() => renderRouteIndex(result, new Map([["POST /api/a", "made-up"]])), /No handler/);
});

test("HTTP index fails closed on unsupported routes or contradictory registrations", () => {
	for (const body of [
		'if (url.pathname === "/api/a" && req.method === method) return true;',
		'if (url.pathname === "/api/a?value=canary") return true;',
		'if (url.pathname.startsWith("/api/unknown/")) return true;',
		'if (url.pathname === "/api/a") return true; if (url.pathname === "/api/a") return true;',
		String.raw`const m = url.pathname.match(/^\/api\/q\/(.*)$/); if (m) return true;`,
	]) assert.throws(() => routes(body), /HTTP|route/);
});

test("HTTP index requires its declared operations to have reachable source", () => {
	const file = "fixture/operations.ts";
	const op = { id: "fixture.read", method: "GET", path: "/api/fixture", aliases: ["/api/fixture-alias"], query: ["path"] };
	const files = new Map([["log.ts", ""], [file, `defineOperation(${JSON.stringify(op)})`]]);
	const ref = (path, imports = []) => ({ path, declarations: [], imports, reexports: [] });
	const refs = [ref("log.ts", [file]), ref(file)];
	const operations = new Map([[file, [op]]]);
	// Supplying independent fixture declarations never turns off the reachability check.
	assert.deepEqual(httpRoutes(files, refs, operations).map(r => [r.method, r.path, r.query]), [
		["GET", "/api/fixture", ["path"]], ["GET", "/api/fixture-alias", ["path"]],
	]);
	assert.throws(() => httpRoutes(files, [ref("log.ts"), ref(file)], operations), /not served from log.ts/);
	assert.throws(() => httpRoutes(new Map([["log.ts", ""]]), refs, operations), /not served from log.ts/);
	// Production defaults remain fail-closed when their declaration module is missing.
	assert.throws(() => httpRoutes(files, refs), /not served from log.ts: library\/operations.ts/);
});

// Two cold snapshots each type-check public declarations twice for determinism.
test("docs preview returns distinct verified snapshots without writing tracked outputs", { timeout: 120_000 }, (t) => {
	const cwd = resolve(import.meta.dirname, "../..");
	const dir = mkdtempSync(join(tmpdir(), "log preview "));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const run = (...args) => spawnSync("bun", ["scripts/build-docs.ts", "--preview", ...args], {
		cwd, encoding: "utf8", env: { ...process.env, TMPDIR: dir },
	});
	const tracked = () => GENERATED_DOCS.map(name => {
		const file = join(cwd, name);
		// The time too: a rewrite with the same bytes is still a write.
		return { bytes: readFileSync(file), written: statSync(file).mtimeMs };
	});
	const original = tracked();
	function snapshot() {
		const result = run();
		assert.equal(result.status, 0, result.stderr);
		const { url, sha256, started, ready } = JSON.parse(result.stdout);
		assert.ok(Date.parse(ready) >= Date.parse(started));
		assert.ok(fileURLToPath(url).startsWith(join(dir, "log-docs-")));
		const page = readFileSync(new URL(url));
		assert.equal(createHash("sha256").update(page).digest("hex"), sha256);
		assert.deepEqual(readFileSync(new URL("llms.txt", url)), readFileSync(join(cwd, "docs/llms.txt")));
		// The generated pictures sit beside the page, and the page embeds the same diagram.
		const diagram = readFileSync(new URL("thread-map.svg", url));
		assert.ok(page.includes(diagram.toString("base64")));
		// The Code Mode detail sits beside the page in literal colors, and the page draws it inline in its own roles
		const codemodeMap = readFileSync(new URL("codemode-map.svg", url));
		assert.ok(codemodeMap.length);
		assert.ok(!page.includes(codemodeMap.toString("base64")));
		assert.match(page.toString(), /<figure class="hero-figure" data-diagram="codemode-map" data-roles="diagram"><svg [^>]*data-view="detail"/);
		const overview = readFileSync(new URL("thread-overview.svg", url));
		assert.ok(page.includes(overview.toString("base64")));
		assert.equal((page.toString().match(/<figure class="hero-figure" data-diagram="thread-overview"/g) ?? []).length, 1);
		assert.equal((page.toString().match(/<figure class="hero-figure" data-diagram="codemode-map"/g) ?? []).length, 1);
		const text = page.toString("utf8");
		assert.ok(text.includes('href="#http-reference"'));
		const http = text.split('<section id="http-reference"')[1]?.split("</section>")[0];
		assert.ok(http);
		for (const word of ["GET /api/mesh/snapshot", "GET /api/mesh/stream", "mesh:snapshot", "mesh:event", "lastEntryId: number", "live?: boolean", "entryId?: number", "MeshClientGrant"])
			assert.ok(http.includes(word), word);
		for (const word of ["GET /api/config</a>", "GET /api/config/file", "GET /api/config/evidence", "?all=1", "?ir=0", "?days=7", "ir: ConfigSourceMeta", "pendingRestart: Path[]", "drift: Change[]", "windowDays: number"])
			assert.ok(http.includes(word), word);
		for (const word of ["GET /api/artifacts/by-path", "GET /api/artifacts/{id}/versions", "GET /api/artifacts/{id}</a>", "?version=1", "thread_id: number", "versions: FileVersion[]", "writer?: ArtifactWriter", "who: string", "source: string"])
			assert.ok(http.includes(word), word);
		const table = http.split('<table data-group="http">')[1]?.split("</table>")[0];
		assert.ok(table);
		const pairs = [...table.matchAll(/<tr id="([^"]+)"><td><a href="#\1"><code>([^<]+)<\/code>/g)].map(m => m[2]);
		assert.ok(pairs.length >= 150, "review any reduction in the audited core surface");
		assert.equal(new Set(pairs).size, pairs.length);
		assert.equal((table.match(/>Contract<\/a>/g) ?? []).length, 8);
		for (const pair of ["HEAD /api/file", "GET /api/config", "POST /api/config", "PUT /api/view", "DELETE /api/secrets/{name}",
			"POST /api/artifacts/{id}/queue/mode", "POST /api/cel/{block}/write", "GET /api/why/{repo}/{commit}",
			"POST /api/runs/reply", "GET /api/explorer/weave/minutes", "GET /api/todos/boundary/room/{id}"])
			assert.ok(pairs.includes(pair), pair);
		assert.match(table, /id="http-get-jobs".*Query keys.*<code>from<\/code>.*<code>to<\/code>/);
		assert.doesNotMatch(table, /api\/reading|POST \/api\/health|GET \/api\/stop/);
		assert.doesNotMatch(http, /\[(type omitted|unresolved)\]/);
		const modules = new Map([...text.matchAll(/<script type="application\/json" data-module="([^"]+)">([^<]*)<\/script>/g)].map(m => [m[1], JSON.parse(m[2])]));
		const aliases = JSON.parse(text.match(/<script type="application\/json" id="module-aliases">([^<]*)<\/script>/)[1]);
		assert.equal(aliases["artifacts/rooms.ts"], "files/folders.ts");
		assert.equal(aliases["explorer/atlas.ts"], "explorer/threads.ts");
		for (const [old, current] of Object.entries(aliases)) {
			assert.ok(current.startsWith("mod-") ? text.includes(`<section id="${current}"`) : modules.has(current), old);
			assert.ok(!modules.has(old), old);
		}
		for (const [path, [entries, imports, reexports]] of modules) {
			assert.ok(text.includes('href="#' + path + '"'), path);
			for (const edge of [...imports, ...reexports]) assert.ok(modules.has(edge), path + " -> " + edge);
			for (const entry of entries) if (entry[7]) assert.ok(modules.has(entry[7]), entry[7]);
		}
		for (const path of ["log.ts", "usage/audit/lib.ts", "web/src/App.tsx", "web/file-runtime/ui.ts", "web/src/design-kit/PanelHeader.tsx"]) assert.ok(modules.has(path), path);
		assert.ok(modules.get("web/src/design-kit/PanelHeader.tsx")[0].some(([name,,,,kind,,members]) =>
			name === "PanelHeader" && kind === "component" && members.some(([prop]) => prop === "title")));
		assert.ok(![...modules.keys()].some(path => path.startsWith("instance/") || path.includes(".test.")));
		return { url, sha256 };
	}
	const first = snapshot(), second = snapshot();
	assert.notEqual(first.url, second.url);
	assert.equal(first.sha256, second.sha256);
	const conflict = run("--check");
	assert.notEqual(conflict.status, 0);
	assert.equal(conflict.stdout, "");
	assert.deepEqual(tracked(), original);
});
