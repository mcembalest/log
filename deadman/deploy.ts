// bun deadman/deploy.ts [--test]: deploys the off-mini dead-man check (worker.ts) with cf: a KV
// namespace for its state, the Worker with Log's VAPID key and the current push subscriptions as secrets, a cron every
// 5 minutes, and its workers.dev address, saved in wiring.deadman for server/watchdog.ts. Rerun it when a
// device subscribes, so the Worker pushes to it too. --test asks the Worker to push one line now.
// The beat token lives in the Keychain (log-deadman-token), never printed. API token: Keychain log-cloudflare-token.
import { installation } from "../server/installation.ts";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keychainSet } from "../server/secrets.ts";
import { change, conf } from "../server/config.ts";
import { getDoc } from "../server/state.ts";
import { vapidKeys } from "../server/push.ts";

const NAME = "log-deadman";
const keychain = (s: string, a?: string) => {
	try {
		return execFileSync("/usr/bin/security", ["find-generic-password", "-s", s, ...(a ? ["-a", a] : []), "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "";
	}
};
const CF = keychain(installation.cloudflareItem);
const api = async (path: string, init: RequestInit = {}) => {
	const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, { ...init, headers: { authorization: `Bearer ${CF}`, ...((init.headers as Record<string, string>) ?? {}) } });
	const j = (await r.json().catch(() => ({}))) as { success?: boolean; result?: any; errors?: unknown };
	if (!j.success) throw new Error(`${init.method ?? "GET"} ${path}: ${JSON.stringify(j.errors ?? r.status)}`);
	return j.result;
};
// cf (JSON on stdout, optionally after a result_info: line) covers accounts, KV and the deploy; cf 1.1 has no command
// for the account's workers.dev subdomain, so that one read stays on api().
const CF_BIN = process.env.CF_BIN ?? join(process.env.HOME ?? "", ".bun/bin/cf");
const cf = (...args: string[]) => {
	const out = execFileSync(CF_BIN, args, { encoding: "utf8", env: { ...process.env, CLOUDFLARE_API_TOKEN: CF }, stdio: ["ignore", "pipe", "inherit"] });
	return JSON.parse(out.replace(/^result_info:.*\n/, ""));
};

let token = keychain("log-deadman-token");
if (!token) (token = randomBytes(24).toString("base64url")), await keychainSet("log-deadman-token", token);

if (process.argv.includes("--test")) {
	const url = conf("wiring.deadman");
	console.log(await (await fetch(`${url}/test`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).text());
	process.exit(0);
}

const account = cf("accounts", "list")[0].id;
const spaces = cf("kv", "namespaces", "list", "--per-page", "100");
const ns = spaces.find((n: { title: string }) => n.title === NAME)?.id ?? cf("kv", "namespaces", "create", "--title", NAME).id;

const d = keychain("rexcel-vapid", "log");
if (!d) throw new Error("no VAPID key in the Keychain (rexcel-vapid): start the server once, it makes one");
const subs = getDoc("push", []);
// The Worker goes up with cf deploy --prebuilt from a Build Output (.cloudflare/output/v1, the format cf build writes):
// worker.config.json carries the KV binding, the cron and workers.dev; the secrets file names the keys only, and cf
// takes their values from this process's env, so none touch the disk. --force: this script is the Worker's only writer.
const dir = mkdtempSync(join(tmpdir(), "deadman-"));
const out = join(dir, ".cloudflare/output/v1"), w = join(out, "workers/default");
mkdirSync(join(w, "bundle"), { recursive: true });
writeFileSync(join(out, "config.json"), JSON.stringify({ producer: { name: "log", version: "1" }, buildContext: { isPreview: false } }));
const BunTranspiler = (globalThis as { Bun?: { Transpiler: new (o: { loader: string }) => { transformSync(s: string): string } } }).Bun?.Transpiler;
if (!BunTranspiler) throw new Error("deadman/deploy.ts must run under Bun");
writeFileSync(join(w, "bundle/worker.js"), new BunTranspiler({ loader: "ts" }).transformSync(readFileSync(join(import.meta.dirname, "worker.ts"), "utf8")));
const secret = { type: "secret" };
writeFileSync(join(w, "worker.config.json"), JSON.stringify({
	name: NAME,
	compatibilityDate: "2026-11-01",
	workersDev: true,
	triggers: [{ type: "scheduled", schedule: "*/5 * * * *" }],
	env: { STATE: { type: "kv", id: ns }, TOKEN: secret, VAPID_D: secret, VAPID_PUB: secret, SUBS: secret },
	manifest: { type: "complete", mainModule: "worker.js", modules: { "worker.js": { type: "esm" } } },
}));
writeFileSync(join(dir, "secrets.env"), "TOKEN=\nVAPID_D=\nVAPID_PUB=\nSUBS=\n");
const secrets = { TOKEN: token, VAPID_D: d, VAPID_PUB: Buffer.from(vapidKeys(d).publicKey).toString("base64url"), SUBS: JSON.stringify(subs) };
try {
	execFileSync(CF_BIN, ["deploy", "--prebuilt", "--force", "--secrets-file", "secrets.env", "--message", "deadman/deploy.ts"], { cwd: dir, env: { ...process.env, ...secrets, CLOUDFLARE_API_TOKEN: CF }, stdio: ["ignore", "ignore", "inherit"] });
} finally {
	rmSync(dir, { recursive: true, force: true });
}
const sub = (await api(`/accounts/${account}/workers/subdomain`)).subdomain;
const url = `https://${NAME}.${sub}.workers.dev`;
change({ set: { "wiring.deadman": url } }, "deadman/deploy");
console.log(`deadman ok: ${url} (${subs.length} devices; cron every 5 min; beat token in Keychain log-deadman-token)`);
