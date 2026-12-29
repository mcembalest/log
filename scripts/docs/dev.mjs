// Loopback preview for the same generated file checked by CI. A fresh process
// picks up changes to imported TypeScript modules as well as plain text inputs.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { matchesDocsInput, WATCH_SPECS } from "./inputs.ts";

export { matchesDocsInput, WATCH_SPECS };

const root = resolve(import.meta.dirname, "../..");

function startDevServer() {
	const port = Number(process.env.DOCS_PORT ?? 4173);
	const clients = new Set();
	let html = "";
	let error = "";
	let version = Date.now();
	let building = false;
	let pendingTrigger = null;

	function publish() {
		const event = "data: " + JSON.stringify({ version, error }) + "\n\n";
		for (const client of clients) client.write(event);
	}

	function rebuild(trigger = "initial") {
		if (building) {
			pendingTrigger = trigger;
			return;
		}
		building = true;
		const start = performance.now();
		try {
			const result = spawnSync(process.execPath, ["scripts/build-docs.ts"], { cwd: root, encoding: "utf8" });
			const elapsedMs = Math.round(performance.now() - start);
			if (result.status !== 0) {
				error = result.error?.message || result.stderr || "Docs build failed";
				console.error(`[docs:dev] ${trigger} failed (${elapsedMs} ms):\n${error}`);
				publish();
				return;
			}
			const next = readFileSync(resolve(root, "docs/index.html"), "utf8");
			if (next !== html || error) version++;
			html = next;
			error = "";
			console.log(result.stdout.trim(), `[${trigger}] (${elapsedMs} ms)`);
			publish();
		} finally {
			building = false;
			if (pendingTrigger !== null) {
				const nextTrigger = pendingTrigger;
				pendingTrigger = null;
				rebuild(nextTrigger);
			}
		}
	}

	let timer;
	let lastTrigger = "change";
	function observe(directory, filter, recursive = false) {
		const abs = resolve(root, directory);
		if (!existsSync(abs)) return;
		watch(abs, { recursive }, (_, name) => {
			if (name && !filter.test(name)) return;
			lastTrigger = name ? `${directory === "." ? "" : `${directory}/`}${name}` : directory;
			clearTimeout(timer);
			timer = setTimeout(() => rebuild(lastTrigger), 60);
		});
	}

	for (const spec of WATCH_SPECS) observe(spec.dir, spec.filter, spec.recursive);
	rebuild("initial");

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
		if (path === "/codemode-map.svg") {
			const file = resolve(root, "docs/codemode-map.svg");
			if (!existsSync(file)) return res.writeHead(404).end();
			res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" }).end(readFileSync(file));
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
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) startDevServer();
