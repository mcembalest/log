// Give log a secret without it entering the conversation. The view's "Give log a secret…"
// form POSTs {name, value}; the value goes straight into the macOS Keychain (service=<name>, account=log) and nowhere
// else: not log.sqlite, not a journal, not the usage events, not a log line, not argv (`security -i` takes the command on
// stdin, the value as hex, so no quoting can go wrong and `ps` never shows it). log_state "secrets" (state.ts) keeps
// the names and dates only. No endpoint returns a value. Read one with `security find-generic-password -s <name> -w`, which never raises an allow dialog (/usr/bin/security wrote it and is trusted)
// (a value containing a newline comes back from -w as hex).
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { sameOrigin } from "./origin.ts";
import { getDoc, setDoc } from "./state.ts";

export const NAME = /^[a-z0-9-]{1,40}$/;
const ACCOUNT = "log";
const MAX_BODY = 16 * 1024;
const SECURITY = "/usr/bin/security";
const execFileAsync = promisify(execFile);

type SecretEntry = { name: string; at: number };
export type SecretReadOpts = {
	account?: string;
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
};

const envToken = (s: string): string => s.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();

export const secretEnvName = (service: string, account?: string): string =>
	account ? `LOG_SECRET_${envToken(service)}_${envToken(account)}` : `LOG_SECRET_${envToken(service)}`;

const fromEnv = (service: string, account?: string, env: NodeJS.ProcessEnv = process.env): string | undefined => {
	if (account) {
		const scoped = env[secretEnvName(service, account)]?.trim();
		if (scoped) return scoped;
	}
	const direct = env[secretEnvName(service)]?.trim();
	return direct || undefined;
};

const safeArg = (v: string, label: string): string => {
	if (!v || /[\r\n\0]/.test(v)) throw new Error(`invalid ${label}`);
	return v;
};

// Unified secret lookup: checks LOG_SECRET_<NAME> env overrides first (works on Linux/CI/containers), then macOS
// Keychain when running on darwin. Non-darwin hosts never spawn /usr/bin/security.
export const readSecretSync = (service: string, opts: string | SecretReadOpts = {}): string | undefined => {
	const { account, platform = process.platform, env = process.env } = typeof opts === "string" ? { account: opts } : opts;
	const hit = fromEnv(service, account, env);
	if (hit) return hit;
	if (platform !== "darwin") return undefined;
	try {
		const args = ["find-generic-password", "-s", service, ...(account ? ["-a", account] : []), "-w"];
		return execFileSync(SECURITY, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
	} catch {
		return undefined;
	}
};

export const readSecret = async (service: string, opts: string | SecretReadOpts = {}): Promise<string | undefined> => {
	const { account, platform = process.platform, env = process.env, timeoutMs = 2500 } = typeof opts === "string" ? { account: opts } : opts;
	const hit = fromEnv(service, account, env);
	if (hit) return hit;
	if (platform !== "darwin") return undefined;
	try {
		const args = ["find-generic-password", "-s", service, ...(account ? ["-a", account] : []), "-w"];
		const { stdout } = await execFileAsync(SECURITY, args, { timeout: timeoutMs });
		return stdout.trim() || undefined;
	} catch {
		return undefined;
	}
};

export const hasSecretSync = (service: string, opts: string | SecretReadOpts = {}): boolean => {
	const { account, platform = process.platform, env = process.env } = typeof opts === "string" ? { account: opts } : opts;
	if (fromEnv(service, account, env)) return true;
	if (platform !== "darwin") return false;
	const args = ["find-generic-password", "-s", service, ...(account ? ["-a", account] : [])];
	return spawnSync(SECURITY, args, { stdio: "ignore" }).status === 0;
};

const addScript = (name: string, value: string, account = ACCOUNT, label?: string): string => {
	safeArg(name, "secret name");
	safeArg(account, "secret account");
	const l = label ? ` -l ${JSON.stringify(safeArg(label, "secret label"))}` : "";
	return `add-generic-password -U -s ${name} -a ${account}${l} -T ${SECURITY} -X ${Buffer.from(value, "utf8").toString("hex")}\n`;
};

const security = (script: string, platform: NodeJS.Platform = process.platform): Promise<void> =>
	new Promise((resolve, reject) => {
		if (platform !== "darwin") return reject(new Error("macOS Keychain is unavailable on this platform"));
		const p = spawn(SECURITY, ["-i"], { stdio: ["pipe", "ignore", "pipe"] });
		let err = "";
		p.stderr.on("data", (d: Buffer | string) => (err += d));
		p.on("error", reject);
		p.on("close", (code) => (code === 0 && !/error|SecKeychain/i.test(err) ? resolve() : reject(new Error(`security failed (${code})`))));
		p.stdin.end(script);
	});

export const writeSecretSync = (name: string, value: string, opts: { account?: string; label?: string; platform?: NodeJS.Platform } = {}): void => {
	const { account = ACCOUNT, label, platform = process.platform } = opts;
	if (platform !== "darwin") throw new Error("macOS Keychain is unavailable on this platform");
	const r = spawnSync(SECURITY, ["-i"], { input: addScript(name, value, account, label), encoding: "utf8" });
	if (r.status !== 0 || /error|SecKeychain/i.test(r.stderr ?? "")) throw new Error(`security: ${(r.stderr ?? "").trim() || `exit ${r.status}`}`);
};

export const keychainSet = (name: string, value: string, opts: { account?: string; label?: string } = {}): Promise<void> =>
	security(addScript(name, value, opts.account ?? ACCOUNT, opts.label));
export const keychainDelete = (name: string, account = ACCOUNT): Promise<void> =>
	security(`delete-generic-password -s ${safeArg(name, "secret name")} -a ${safeArg(account, "secret account")}\n`);

// The request is from the page itself: a custom header (a cross-site form can't send one) and sameOrigin (origin.ts:
// Origin exactly one of the web view's own origins; log.ts checks that for every state-changing request too).
export const fromPage = (req: IncomingMessage): boolean => req.headers["x-log-secret"] === "1" && sameOrigin(req);

export function secrets(home: string, { onStored }: { onStored?: (name: string) => unknown | Promise<unknown> } = {}) {
	const read = async (): Promise<SecretEntry[]> => {
		try {
			const l = getDoc("secrets", [], home);
			return Array.isArray(l) ? (l as SecretEntry[]) : [];
		} catch {
			return [];
		}
	};
	const write = async (list: SecretEntry[]): Promise<void> => setDoc("secrets", list, home);
	const read1 = (req: IncomingMessage): Promise<string> =>
		new Promise((resolve, reject) => {
			let s = "";
			req.on("data", (d: Buffer | string) => {
				s += d;
				if (s.length > MAX_BODY) (reject(new Error("too large")), req.destroy());
			});
			req.on("end", () => resolve(s));
			req.on("error", reject);
		});
	let chain: Promise<unknown> = Promise.resolve(); // one ledger write at a time
	const serial = (f: () => Promise<unknown>) => (chain = chain.then(f, f));

	// True when it answered.
	return async function handle(
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
		{ json }: { json: (req: IncomingMessage, res: ServerResponse, value: unknown) => void },
	): Promise<boolean> {
		if (url.pathname !== "/api/secrets" && !url.pathname.startsWith("/api/secrets/")) return false;
		const fail = (code: number, msg: string) => (res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify({ error: msg })), true);
		if (req.method === "GET" && url.pathname === "/api/secrets") return json(req, res, { secrets: await read() }), true;
		if (!fromPage(req)) return fail(403, "not from the page");
		if (req.method === "POST" && url.pathname === "/api/secrets") {
			let name: unknown, value: unknown;
			try {
				({ name, value } = JSON.parse(await read1(req)));
			} catch {
				return fail(400, "bad request");
			}
			if (typeof name !== "string" || !NAME.test(name)) return fail(400, "name: a-z, 0-9 and - only, up to 40");
			const trimmed = typeof value === "string" ? value.trim() : "";
			if (!trimmed) return fail(400, "empty value");
			try {
				await keychainSet(name, trimmed);
			} catch (e: unknown) {
				return fail(500, e instanceof Error ? e.message : String(e)); // never the value
			}
			const at = Date.now();
			await serial(async () => write([...(await read()).filter((s) => s.name !== name), { name, at }].sort((a, b) => a.name.localeCompare(b.name))));
			await onStored?.(name);
			return res.writeHead(204).end(), true;
		}
		if (req.method === "DELETE" && url.pathname.startsWith("/api/secrets/")) {
			const name = decodeURIComponent(url.pathname.slice("/api/secrets/".length));
			if (!NAME.test(name)) return fail(400, "bad name");
			if (!(await read()).some((s) => s.name === name)) return fail(404, "not stored by log");
			await keychainDelete(name).catch(() => {}); // already gone from Keychain: still drop the entry
			await serial(async () => write((await read()).filter((s) => s.name !== name)));
			return res.writeHead(204).end(), true;
		}
		return fail(405, "method");
	};
}
