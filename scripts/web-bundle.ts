// Optional bootstrap only. The release pipeline continues to build locally.
// The trust anchor is the official immutable release plus its locked lightweight
// Git tag, queried independently of the bytes. No tokens or repo-configured URLs.
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { gzipSync, gunzipSync } from "node:zlib";
import { clientManifest } from "./client-manifest.ts";
import { sha256Bytes, sha256File } from "../server/release.ts";

const repo = "mcembalest/log";
const asset = "log-web.json.gz";
const trees = ["dist", "dist-runtime"];
const MiB = 1024 * 1024;
const maxDownload = 12 * MiB;
const maxJson = 36 * MiB;
const maxFiles = 1024;
type File = [string, string];

function check(ok: unknown): asserts ok {
	if (!ok) throw Error("UI bundle verification failed");
}

function source(root: string) {
	const git = (...args: string[]) => execFileSync("git", ["--no-optional-locks", "--no-replace-objects", ...args],
		{ cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }).trim();
	check(!Object.keys(process.env).some(k => k.startsWith("VITE_") || ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"].includes(k)));
	check(!process.env.NODE_ENV || process.env.NODE_ENV === "production");
	check(!lstatSync(join(root, "web")).isSymbolicLink());
	// Even ignored local inputs (e.g. .env.local) and partial/sparse trees disable reuse.
	const status = git("status", "--porcelain", "--ignored=matching", "--untracked-files=normal");
	check(!status || status.split("\n").every(line => /^!! (node_modules|web\/(node_modules|dist|dist-runtime))\/$/.test(line)));
	check(git("ls-files", "-v").split("\n").every(line => line.startsWith("H ")));
	const sha = git("rev-parse", "HEAD");
	const rootLockSha256 = sha256File(join(root, "bun.lock"));
	const webLockSha256 = sha256File(join(root, "web/bun.lock"));
	check(/^[0-9a-f]{40}$/.test(sha) && rootLockSha256 && webLockSha256);
	return { sha, rootLockSha256, webLockSha256, bun: process.versions.bun ?? null };
}

function valid(path: string) {
	check(typeof path === "string" && path.length <= 240 && /^(dist|dist-runtime)(\/[A-Za-z0-9_][A-Za-z0-9._-]*){1,8}$/.test(path));
	check(path.split("/").every(part => !part.endsWith(".")));
}

function manifest(web: string) {
	check(lstatSync(join(web, "dist-runtime/ui.js")).isFile());
	const entry = readFileSync(join(web, "dist/index.html"), "utf8").match(/assets\/(index-[^"]+\.js)/)?.[1];
	check(entry && /^index-[\w.-]+\.js$/.test(entry));
	return clientManifest(web);
}

// Only regular files have a representation. No tar/zip extraction, link targets,
// ownership, permissions or executable hooks. Build from a pristine CI checkout.
export function packWeb(root: string) {
	const inputs = source(root);
	const web = join(root, "web");
	const files: File[] = [];
	let bytes = 0;
	function visit(path: string) {
		const full = join(web, path);
		const st = lstatSync(full);
		if (st.isDirectory()) {
			for (const name of readdirSync(full).sort()) {
				valid(path + "/" + name);
				visit(path + "/" + name);
			}
		} else {
			check(st.isFile() && st.nlink === 1 && files.length < maxFiles && (bytes += st.size) <= 24 * MiB);
			files.push([path, readFileSync(full).toString("base64")]);
		}
	}
	trees.forEach(visit);
	const json = Buffer.from(JSON.stringify({ inputs, client: manifest(web), files }));
	check(json.length <= maxJson);
	const packed = gzipSync(json);
	check(packed.length <= maxDownload);
	return packed;
}

async function responseBytes(res: Response, limit: number) {
	check(res.status === 200 && res.body && Number(res.headers.get("content-length") ?? 0) <= limit);
	let size = 0;
	const chunks: Uint8Array[] = [];
	for await (const chunk of res.body) {
		check((size += chunk.length) <= limit);
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

async function download(sha: string, get: typeof fetch) {
	check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0");
	const tag = "web-" + sha;
	const api = "https://api.github.com/repos/" + repo;
	const opts = {
		redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(12_000),
		headers: { "User-Agent": "log-host" },
	} as const;
	const metadata = async (path: string) => {
		const headers = { ...opts.headers, "X-GitHub-Api-Version": "2026-03-10" };
		return JSON.parse((await responseBytes(await get(api + path, { ...opts, headers }), MiB)).toString());
	};
	const release = await metadata("/releases/tags/" + tag);
	check(release.immutable === true && release.draft === false && release.prerelease === false && release.tag_name === tag);
	const ref = await metadata("/git/ref/tags/" + tag);
	check(ref.ref === "refs/tags/" + tag && ref.object.type === "commit" && ref.object.sha === sha);
	const matches = release.assets.filter((a: { name: string }) => a.name === asset);
	const [item] = matches;
	check(matches.length === 1 && item.state === "uploaded" && /^sha256:[a-f0-9]{64}$/.test(item.digest));
	check(Number.isSafeInteger(item.size) && item.size > 0 && item.size <= maxDownload);
	const url = "https://github.com/" + repo + "/releases/download/" + tag + "/" + asset;
	check(item.browser_download_url === url);
	let res = await get(url, opts);
	if (res.status === 302) {
		const cdn = new URL(res.headers.get("location") ?? "");
		check(cdn.origin === "https://release-assets.githubusercontent.com" && !cdn.username && !cdn.password);
		res = await get(cdn.href, opts);
	}
	const bytes = await responseBytes(res, item.size);
	check(bytes.length === item.size && "sha256:" + sha256Bytes(bytes) === item.digest);
	return bytes;
}

// Fresh outputs only. Validate both complete trees before exposing either.
// Publish the UI last, so an interrupted first setup cannot pass the host check.
export async function installWeb(root: string, get = fetch) {
	const web = join(root, "web");
	const empty = () => trees.every(name => !lstatSync(join(web, name), { throwIfNoEntry: false }));
	check(empty());
	const inputs = source(root);
	const bytes = await download(inputs.sha, get);
	const bundle = JSON.parse(gunzipSync(bytes, { maxOutputLength: maxJson }).toString());
	check(isDeepStrictEqual(bundle.inputs, inputs) && Array.isArray(bundle.files) && bundle.files.length <= maxFiles);
	check(isDeepStrictEqual(source(root), inputs) && empty());
	const stage = mkdtempSync(join(web, ".log-ui-"));
	try {
		const seen = new Set<string>();
		let size = 0;
		for (const file of bundle.files) {
			check(Array.isArray(file) && file.length === 2);
			const [path, content] = file;
			valid(path);
			check(!seen.has(path.toLowerCase()) && typeof content === "string");
			seen.add(path.toLowerCase());
			const data = Buffer.from(content, "base64");
			check(data.toString("base64") === content && (size += data.length) <= 24 * MiB);
			const target = join(stage, path);
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, data, { flag: "wx" });
		}
		check(isDeepStrictEqual(manifest(stage), bundle.client) && empty());
		renameSync(join(stage, "dist-runtime"), join(web, "dist-runtime"));
		try {
			renameSync(join(stage, "dist"), join(web, "dist"));
		} catch (error) {
			renameSync(join(web, "dist-runtime"), join(stage, "dist-runtime"));
			throw error;
		}
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const root = join(import.meta.dirname, "..");
	const before = source(root);
	check(trees.every(name => !lstatSync(join(root, "web", name), { throwIfNoEntry: false })));
	execFileSync(process.execPath, ["scripts/host.ts", "install"], { cwd: root, stdio: "inherit" });
	check(isDeepStrictEqual(source(root), before));
	const bytes = packWeb(root);
	writeFileSync(join(process.argv[2] ?? ".", asset), bytes, { flag: "wx" });
	console.log(asset, bytes.length, sha256Bytes(bytes));
}
