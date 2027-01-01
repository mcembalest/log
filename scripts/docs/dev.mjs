// Loopback preview for the same generated file checked by CI. A fresh process
// picks up changes to imported TypeScript modules as well as plain text inputs.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { existsSync, lstatSync, readFileSync, realpathSync, watch } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { matchesDocsInput, WATCH_SPECS } from "./inputs.ts";

export { matchesDocsInput, WATCH_SPECS };

const root = realpathSync(resolve(import.meta.dirname, "../.."));
const run = promisify(execFile);

// A watch event can arrive after the generator exits, or be dropped entirely.
// Compare the tracked inputs at both ends of a build before publishing it.
async function fingerprint() {
	const { stdout } = await run("git", ["ls-files", "--cached", "-z"], { cwd: root });
	const hash = createHash("sha256");
	for (const name of stdout.split("\0")) {
		if (!name || !matchesDocsInput(name)) continue;
		const path = resolve(root, name);
		const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		if (!stat) continue;
		if (!stat.isFile() || realpathSync(path) !== path) throw Error("Unsafe or unwatched module: " + name);
		const bytes = readFileSync(path);
		// Include file identity and change time for a save immediately undone.
		hash.update(name).update("\0").update(`${stat.ino}:${stat.ctimeNs}:${bytes.length}:`).update(bytes);
	}
	return hash.digest("hex");
}

export function startDevServer(watchDirectory = watch) {
	const port = Number(process.env.DOCS_PORT ?? 4173);
	const clients = new Set();
	let html = "";
	let diagram = "";
	let error = "";
	let version = Date.now();
	let building = false;
	let revision = 0;
	let projection = null;
	let active;
	process.once("exit", () => active?.kill());
	async function stop(code) {
		const child = active;
		if (child) {
			child.kill();
			await child.exited;
		}
		process.exit(code);
	}
	process.once("SIGINT", () => stop(130));
	process.once("SIGTERM", () => stop(143));

	function publish() {
		const event = "data: " + JSON.stringify({ version, error }) + "\n\n";
		for (const client of clients) client.write(event);
	}

	// Keep serving the complete last successful pair. Only the newest save can
	// publish, even when an earlier child finishes inside the debounce window.
	async function rebuild() {
		if (building) return;
		building = true;
		const request = revision;
		const start = performance.now();
		try {
			const before = await fingerprint();
			if (request !== revision) return;
			let nextProjection = projection;
			const child = Bun.spawn([process.execPath, "scripts/build-docs.ts", "--dev"], {
				cwd: root, stdout: "pipe", stderr: "pipe",
				ipc(message) { nextProjection = message; },
			});
			active = child;
			child.send(projection);
			const [status, stdout, stderr] = await Promise.all([
				child.exited, child.stdout.text(), child.stderr.text(),
			]);
			active = undefined;
			if (request !== revision) return;
			const after = await fingerprint();
			if (request !== revision) return;
			if (before !== after) {
				revision++;
				return;
			}
			if (status !== 0) throw Error(stderr || "Docs build failed");
			const next = readFileSync(resolve(root, "docs/index.html"), "utf8");
			const svg = readFileSync(resolve(root, "docs/codemode-map.svg"), "utf8");
			if (next !== html || svg !== diagram || error) version++;
			projection = nextProjection;
			html = next;
			diagram = svg;
			error = "";
			console.log(stdout.trim(), `[${lastTrigger}] (${Math.round(performance.now() - start)} ms)`);
		} catch (err) {
			if (request !== revision) return;
			error = err.message;
			console.error(`[docs:dev] ${lastTrigger} failed:\n${error}`);
		} finally {
			active?.kill();
			active = undefined;
			building = false;
			if (request !== revision && !timer) void rebuild();
		}
		publish();
	}

	let timer;
	let lastTrigger = "initial";
	function observe(directory, filter, recursive = false) {
		const abs = resolve(root, directory);
		if (!existsSync(abs)) return;
		watchDirectory(abs, { recursive }, (_, name) => {
			if (name && !filter.test(name)) return;
			lastTrigger = name ? `${directory === "." ? "" : `${directory}/`}${name}` : directory;
			revision++;
			clearTimeout(timer);
			timer = setTimeout(() => { timer = undefined; void rebuild(); }, 25);
		});
	}

	for (const spec of WATCH_SPECS) observe(spec.dir, spec.filter, spec.recursive);
	void rebuild();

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
			if (!diagram) return res.writeHead(404).end();
			res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" }).end(diagram);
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
