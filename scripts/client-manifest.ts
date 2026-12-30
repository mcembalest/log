import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ClientManifest, hashTree } from "../server/release.ts";

// Shared by release staging and the first-run UI bundle.
export const clientManifest = (webDir: string, minAssets = 5): ClientManifest => {
	const distDir = join(webDir, "dist");
	const runtimeDir = join(webDir, "dist-runtime");
	const indexPath = join(distDir, "index.html");
	if (!existsSync(indexPath)) throw new Error("frontend build produced no web/dist/index.html");
	const html = readFileSync(indexPath, "utf8");
	const buildId = html.match(/assets\/(index-[^"]+\.js)/)?.[1];
	if (!buildId) throw new Error("web/dist/index.html does not reference assets/index-*.js");
	const assetsDir = join(distDir, "assets");
	if (!existsSync(join(assetsDir, buildId))) throw new Error(`referenced client entry assets/${buildId} missing from web/dist`);
	const assetCount = existsSync(assetsDir) ? readdirSync(assetsDir).filter((n) => !n.startsWith(".")).length : 0;
	if (assetCount < minAssets) throw new Error(`frontend build produced only ${assetCount} assets in web/dist/assets (min ${minAssets})`);
	if (!existsSync(runtimeDir)) throw new Error("frontend build produced no web/dist-runtime");
	const distTree = hashTree(distDir);
	const runtimeTree = hashTree(runtimeDir);
	if (runtimeTree.count === 0) throw new Error("frontend build produced empty web/dist-runtime");
	const runtimeProbe = runtimeTree.files.includes("ui.js")
		? "ui.js"
		: runtimeTree.files.find((f) => f.endsWith(".js")) ?? runtimeTree.files[0];
	return {
		buildId,
		distCount: distTree.count,
		assetCount,
		distSha256: distTree.sha256,
		runtimeCount: runtimeTree.count,
		runtimeSha256: runtimeTree.sha256,
		runtimeProbe,
	};
};
