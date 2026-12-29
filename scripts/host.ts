// Public checkout bootstrap. Keep install usable before node_modules exists.
// A supervisor runs the same process as a foreground start. Log owns its lock, token and SQLite lifecycle.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { logHome } from "../server/home.ts";

const root = resolve(import.meta.dirname, "..");
const home = resolve(logHome());
const cli = "bun scripts/host.ts";
const usage = `Usage: ${cli} install [--offline] | configure | run | status | service`;

function install(offline: boolean) {
	const web = join(root, "web");
	for (const cwd of [root, web]) {
		const args = ["install", "--frozen-lockfile", "--ignore-scripts", ...(offline ? ["--offline"] : [])];
		if (spawnSync(process.execPath, args, { cwd, stdio: "inherit" }).status !== 0) throw Error("Dependency installation failed");
	}
	if (spawnSync(process.execPath, ["--bun", "run", "build"], { cwd: web, stdio: "inherit" }).status !== 0)
		throw Error("Web build failed");
	console.log(`Installed. Next run ${cli} configure`);
}

function createOnly(file: string, text: string) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	try {
		writeFileSync(file, text, { flag: "wx", mode: 0o600 });
		return true;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		return false;
	}
}

async function configure() {
	const { configFile, checked } = await import("../server/config.ts");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const file = configFile(home);
	// Let Log import existing installations and reconcile its own generations.
	if (!existsSync(join(home, "log.sqlite")) && !existsSync(file)) {
		const initial = { "nightly.on": false, "backup.on": false };
		for (const [key, value] of Object.entries(initial)) checked(key, value);
		if (createOnly(file, JSON.stringify(initial, null, 2) + "\n"))
			console.log("Created initial settings with nightly jobs and automatic provider switching off.");
	}
	console.log(`Log home: ${home}\nSettings: ${file}\nExisting settings are preserved.`);
	console.log(`To sign in for the default Opus model, run bun scripts/login.ts anthropic. For ChatGPT, run bun scripts/login.ts openai and choose GPT in System.\nStart locally with ${cli} run. Sign-in is optional for inspecting the UI.`);
}

async function status(expectedPid?: number) {
	if (!existsSync(join(home, "log.sqlite"))) throw Error(`No database yet. Start Log with ${cli} run`);
	const db = realpathSync(join(home, "log.sqlite"));
	if (!existsSync(db + ".writer.json")) throw Error(`No writer recorded. Start Log with ${cli} run`);
	const { pid, port } = JSON.parse(readFileSync(db + ".writer.json", "utf8"));
	if (!Number.isSafeInteger(pid) || pid <= 0 || (expectedPid && pid !== expectedPid) ||
		!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid writer metadata");
	const url = `http://127.0.0.1:${port}`;
	const get = (path: string) => fetch(url + path, { redirect: "error", signal: AbortSignal.timeout(5000) })
		.catch(() => { throw Error(`No response from ${url}. Check the service or start it with ${cli} run`); });
	let health = await get("/api/health");
	// The health route may return 503 while startup writes hold the settings DB.
	for (let n = 0; health.status === 503 && n < 5; n++) {
		await health.body?.cancel();
		await new Promise(resolve => setTimeout(resolve, 200));
		health = await get("/api/health");
	}
	if (!health.ok) throw Error("Host health returned HTTP " + health.status);
	const info = await health.json() as { ok: boolean; pid: number; session: string };
	if (!info.ok || info.pid !== pid || info.session !== "ok") throw Error("No healthy writer for this home");
	const ui = await get("/");
	if (!ui.ok || !ui.headers.get("content-type")?.includes("text/html")) throw Error("Web UI unavailable");
	await ui.body?.cancel();
	console.log(`Log session and UI ready at ${url}/ (PID ${pid}). Model access has not been tested.`);
}

const escapeXml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

async function service() {
	if (process.platform !== "darwin") throw Error(`On this OS supervise ${cli} run with your process manager`);
	const { LABELS } = await import("../server/places.ts");
	const label = LABELS.server[0];
	if (!/^[a-zA-Z0-9._-]+$/.test(label)) throw Error("Invalid service label");
	const path = join(homedir(), "Library", "LaunchAgents", label + ".plist");
	// Never serialize the shell environment, provider credentials or grant contents.
	const overrides = ["REXCEL_PORT", "EMBED_PORT", "LOG_CONFIG", "LOG_INSTANCE", "LOG_TOKEN_FILE"].flatMap(key => {
		const value = process.env[key];
		if (!value) return [];
		return [`<key>${key}</key><string>${escapeXml(value)}</string>`];
	});
	const agent = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escapeXml(process.execPath)}</string><string>${escapeXml(join(root, "scripts/host.ts"))}</string><string>run</string></array>
<key>WorkingDirectory</key><string>${escapeXml(root)}</string>
<key>EnvironmentVariables</key><dict>
<key>LOG_HOME</key><string>${escapeXml(home)}</string>
<key>REXCEL_LAUNCHD</key><string>1</string>
<key>LOG_TAILNET</key><string>0</string>
${overrides.join("\n")}
<key>PATH</key><string>${escapeXml(dirname(process.execPath))}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>
</dict></plist>
`;
	if (!createOnly(path, agent) && readFileSync(path, "utf8") !== agent) throw Error(`Existing agent differs. Left untouched: ${path}`);
	console.log(`Log will run at login from this checkout. Stop any foreground copy first.
To start now: launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/${label}.plist"
Check with ${cli} status
To unload: launchctl bootout "gui/$(id -u)/${label}"
To stop automatic startup, move ${path} out of LaunchAgents.`);
}

async function main() {
	const [cmd, ...opts] = process.argv.slice(2);
	if (opts.length && !(cmd === "install" && opts.length === 1 && opts[0] === "--offline")) throw Error(usage);
	if (cmd === "install") return install(opts.length > 0);
	if (cmd === "status") return status();
	if (!["configure", "run", "service"].includes(cmd)) throw Error(usage);
	if (["web/dist/index.html", "web/dist-runtime/ui.js", "node_modules/@earendil-works/pi-durable"].some(file => !existsSync(join(root, file))))
		throw Error(`Run ${cli} install first`);
	process.env.LOG_HOME = home;
	for (const key of ["LOG_CONFIG", "LOG_INSTANCE", "LOG_TOKEN_FILE"]) {
		if (process.env[key]) process.env[key] = resolve(process.env[key]!);
	}
	if (cmd === "configure") return configure();
	if (!existsSync(join(home, "log.sqlite")) && !existsSync(process.env.LOG_CONFIG || join(home, "config.json")))
		throw Error(`Run ${cli} configure first`);
	const { mainPort, embedPort } = await import("../server/origin.ts");
	const ports = [mainPort(), embedPort()];
	if (ports[0] === ports[1] || ports.some(p => !Number.isInteger(p) || p < 1024 || p > 65535))
		throw Error("Choose distinct REXCEL_PORT and EMBED_PORT values from 1024 to 65535");
	if (cmd === "service") return service();
	process.env.LOG_TAILNET = process.env.LOG_TAILNET === "1" ? "1" : "0";
	process.chdir(root);
	await import("../log.ts");
	await status(process.pid);
}
main().catch(e => {
	console.error("Log host:", e.message);
	process.exit(1);
});
