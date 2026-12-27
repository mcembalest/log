// Loopback preview for the same generated file checked by CI. A fresh process
// picks up changes to imported TypeScript modules as well as plain text inputs.
import { spawnSync } from "node:child_process";
import { readFileSync, watch } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const port = Number(process.env.DOCS_PORT ?? 4173);
const clients = new Set();
let html = "", error = "", version = Date.now();
function publish() {
	const event = "data: " + JSON.stringify({ version, error }) + "\n\n";
	for (const client of clients) client.write(event);
}
function rebuild(assetChanged = false) {
	const start = performance.now();
	const result = spawnSync(process.execPath, ["scripts/build-docs.ts"], { cwd: root, encoding: "utf8" });
	if (result.status !== 0) {
		error = result.error?.message || result.stderr || "Docs build failed";
		console.error(error);
		publish();
		return;
	}
	const next = readFileSync(resolve(root, "docs/index.html"), "utf8");
	if (next !== html || assetChanged || error) version++;
	html = next;
	error = "";
	console.log(result.stdout.trim(), "·", Math.round(performance.now() - start), "ms");
	publish();
}

// Only watch input directories, including file replacements by editors. Never
// watch the generated index, installed packages or a user's Log state.
let timer, refreshAsset = false;
function observe(directory, filter) {
	watch(resolve(root, directory), (_, name) => {
		if (name && !filter.test(name)) return;
		refreshAsset ||= directory === "docs/shots";
		clearTimeout(timer);
		timer = setTimeout(() => {
			rebuild(refreshAsset);
			refreshAsset = false;
		}, 60);
	});
}
for (const dir of ["server", "harness", "workers", "artifacts", "memory", "todos", "usage"]) {
	observe(dir, /\.(ts|mjs)$/);
}
observe(".", /^README\.md$/);
observe("docs", /^Log\.md$/);
observe("docs/shots", /^wiring\.png$/);
observe("scripts", /^build-docs\.ts$/);
observe("scripts/docs", /\.(ts|js|css)$/);
observe("web/public", /^log\.svg$/);
observe("web/src/components/teach", /^(thread-map\.svg|graphs\.ts|scene\.ts|layout\.json)$/);
observe("web/src/lib", /^(js-dataflow[\w-]*|dataflow-layout|circuit-geometry|sql-plan|js-ast)\.ts$/);
observe("web/src/components", /^circuit-styles\.css$/);
rebuild();

const server = createServer((req, res) => {
	res.setHeader("Cache-Control", "no-store");
	const addr = server.address();
	if (req.headers.host !== "127.0.0.1:" + addr.port || req.method !== "GET") {
		res.writeHead(403).end();
		return;
	}
	const path = req.url.split("?")[0];
	if (path === "/events") {
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		clients.add(res);
		res.on("close", () => clients.delete(res));
		publish();
		return;
	}
	if (path === "/shots/wiring.png") {
		try {
			const png = readFileSync(resolve(root, "docs/shots/wiring.png"));
			res.writeHead(200, { "Content-Type": "image/png" }).end(png);
		} catch { res.writeHead(404).end(); }
		return;
	}
	if (path !== "/" && path !== "/index.html") return res.writeHead(404).end();
	const preview = `<script>
		(() => {
			const events = new EventSource("/events");
			const problem = document.createElement("pre");
			problem.style.cssText = "position:fixed;bottom:0;left:0;right:0;z-index:10;max-height:40vh;overflow:auto;white-space:pre-wrap;background:#351415;color:white;padding:16px;margin:0";
			problem.setAttribute("role", "alert");
			events.onmessage = ({data}) => {
				const state = JSON.parse(data);
				if (state.error) {
					problem.textContent = state.error;
					document.body.append(problem);
				} else if (state.version !== ${version}) {
					events.close();
					sessionStorage.setItem("docs-preview-scroll", JSON.stringify([location.hash, scrollY]));
					location.reload();
				}
			};
			const saved = sessionStorage.getItem("docs-preview-scroll");
			sessionStorage.removeItem("docs-preview-scroll");
			if (saved) {
				const [hash, y] = JSON.parse(saved);
				if (hash === location.hash) window.addEventListener("load", () => scrollTo(0, y));
			}
		})();
	</script>`;
	const page = html || "<!doctype html><title>Log docs preview</title><body></body>";
	res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page.replace("</body>", preview + "</body>"));
});
server.listen(port, "127.0.0.1", () => console.log("Log docs at http://127.0.0.1:" + server.address().port + "/"));
