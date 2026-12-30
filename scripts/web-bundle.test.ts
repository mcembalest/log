import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { sha256Bytes } from "../server/release.ts";
import { installWeb, packWeb } from "./web-bundle.ts";

function fixture() {
	const env = process.env.NODE_ENV;
	process.env.NODE_ENV = "production";
	const root = mkdtempSync(join(tmpdir(), "log-bundle-"));
	const web = join(root, "web");
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
		{ cwd: root, encoding: "utf8" }).trim();
	mkdirSync(join(web, "dist/assets"), { recursive: true });
	mkdirSync(join(web, "dist-runtime"));
	writeFileSync(join(root, ".gitignore"), "web/dist/\nweb/dist-runtime/\n*.local\n");
	writeFileSync(join(root, "bun.lock"), "root");
	writeFileSync(join(web, "bun.lock"), "web");
	git("init", "-q");
	git("add", ".");
	git("commit", "-qm", "test");
	const tag = "web-" + git("rev-parse", "HEAD");
	writeFileSync(join(web, "dist/index.html"), '<script src="/assets/index-x.js"></script>');
	for (const file of ["index-x.js", "b.js", "c.js", "d.js", "e.css"]) writeFileSync(join(web, "dist/assets", file), file);
	writeFileSync(join(web, "dist-runtime/ui.js"), "fixture");
	const bytes = packWeb(root);
	assert.deepEqual(packWeb(root), bytes);
	const clear = () => {
		for (const name of ["dist", "dist-runtime"]) rmSync(join(web, name), { recursive: true, force: true });
	};
	clear();
	return { root, web, tag, bytes, clear, cleanup() {
		if (env === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = env;
		rmSync(root, { recursive: true, force: true });
	} };
}

// No network. Model the HTTPS API, including the redirect to the asset host.
function mock(tag: string, bytes: Buffer, change?: (meta: any) => void) {
	const url = "https://github.com/mcembalest/log/releases/download/" + tag + "/log-web.json.gz";
	const cdn = "https://release-assets.githubusercontent.com/test";
	const entry = { name: "log-web.json.gz", state: "uploaded", browser_download_url: url,
		size: bytes.length, digest: "sha256:" + sha256Bytes(bytes) };
	const meta = {
		release: { tag_name: tag, immutable: true, draft: false, prerelease: false, assets: [entry] },
		ref: { ref: "refs/tags/" + tag, object: { type: "commit", sha: tag.slice(4) } },
		entry, location: cdn,
	};
	change?.(meta);
	const api = "https://api.github.com/repos/mcembalest/log";
	return (async (request: string, init: RequestInit) => {
		assert.equal(init.redirect, "manual");
		assert.equal(init.credentials, "omit");
		if (request === api + "/releases/tags/" + tag) return Response.json(meta.release);
		if (request === api + "/git/ref/tags/" + tag) return Response.json(meta.ref);
		if (request === url) return Response.redirect(meta.location, 302);
		if (request === cdn) return new Response(new Uint8Array(bytes));
		throw Error("unexpected URL");
	}) as unknown as typeof fetch;
}

test("immutable web bundle restores both trees once and rejects local customization or links", async t => {
	const f = fixture();
	t.after(f.cleanup);
	const get = mock(f.tag, f.bytes);
	await installWeb(f.root, get);
	assert.equal(readFileSync(join(f.web, "dist-runtime/ui.js"), "utf8"), "fixture");
	assert.equal(readFileSync(join(f.web, "dist/assets/index-x.js"), "utf8"), "index-x.js");
	await assert.rejects(installWeb(f.root, get));
	symlinkSync(join(f.root, "bun.lock"), join(f.web, "dist/link"));
	assert.throws(() => packWeb(f.root));
	f.clear();
	symlinkSync(f.root, join(f.web, "dist"));
	await assert.rejects(installWeb(f.root, get));
	f.clear();
	writeFileSync(join(f.web, ".env.local"), "VITE_TEST=1");
	await assert.rejects(installWeb(f.root, get));
	rmSync(join(f.web, ".env.local"));
	writeFileSync(join(f.web, "bun.lock"), "different");
	await assert.rejects(installWeb(f.root, get));
});

test("rejects missing release, mutable or wrong Git tag, untrusted redirect, size and hash failures", async t => {
	const f = fixture();
	t.after(f.cleanup);
	await assert.rejects(installWeb(f.root, (async () => new Response(null, { status: 404 })) as typeof fetch));
	for (const change of [
		(m: any) => m.release.immutable = false, (m: any) => m.release.draft = true,
		(m: any) => m.release.tag_name = "other", (m: any) => m.ref.object.sha = "0".repeat(40),
		(m: any) => m.ref.object.type = "tag", (m: any) => m.release.assets.push(m.entry),
		(m: any) => m.location = "https://example.invalid/file", (m: any) => m.entry.size--,
		(m: any) => m.entry.size = 13 * 1024 * 1024, (m: any) => m.entry.digest = "sha256:" + "0".repeat(64),
	]) await assert.rejects(installWeb(f.root, mock(f.tag, f.bytes, change)));
	assert.deepEqual(readdirSync(f.web), ["bun.lock"]);
});

test("even a digest-matched package cannot escape staging or mix source, locks or client trees", async t => {
	const f = fixture();
	t.after(f.cleanup);
	for (const change of [
		(b: any) => b.inputs.sha = "wrong", (b: any) => b.inputs.webLockSha256 = "wrong",
		(b: any) => b.inputs.rootLockSha256 = "wrong", (b: any) => b.inputs.bun = "wrong",
		(b: any) => b.client.runtimeSha256 = "wrong", (b: any) => b.files[0][1] = "YQ==",
		(b: any) => b.files.pop(), (b: any) => b.files.push(b.files[0]),
		(b: any) => b.files.push(["dist/path", "", "link"]), (b: any) => b.files.length = 1025,
		...["dist/../../outside", "/etc/test", "dist/../node_modules/a", "dist/x\\y", "dist/.hidden", "dist/a\0b", "dist/INDEX.html"]
			.map(path => (b: any) => b.files.push([path, ""])),
	]) {
		const bundle = JSON.parse(gunzipSync(f.bytes).toString());
		change(bundle);
		await assert.rejects(installWeb(f.root, mock(f.tag, gzipSync(JSON.stringify(bundle)))));
		assert.deepEqual(readdirSync(f.web), ["bun.lock"]);
		assert(!existsSync(join(f.root, "outside")));
	}
	await assert.rejects(installWeb(f.root, mock(f.tag, gzipSync(Buffer.alloc(37 * 1024 * 1024)))));
});
