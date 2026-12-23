// Give log a secret without it entering the conversation. The view's "Give log a secret…"
// form POSTs {name, value}; the value goes straight into the macOS Keychain (service=<name>, account=log) and nowhere
// else: not log.sqlite, not a journal, not the usage events, not a log line, not argv (`security -i` takes the command on
// stdin, the value as hex, so no quoting can go wrong and `ps` never shows it). log_state "secrets" (state.ts) keeps
// the names and dates only. No endpoint returns a value. Read one with `security find-generic-password -s <name> -w`, which never raises an allow dialog (/usr/bin/security wrote it and is trusted)
// (a value containing a newline comes back from -w as hex).
import { spawn } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { sameOrigin } from "./origin.ts";
import { getDoc, setDoc } from "./state.ts";

export const NAME = /^[a-z0-9-]{1,40}$/;
const ACCOUNT = "log";
const MAX_BODY = 16 * 1024;

type SecretEntry = { name: string; at: number };

const security = (script: string): Promise<void> =>
	new Promise((resolve, reject) => {
		const p = spawn("security", ["-i"], { stdio: ["pipe", "ignore", "pipe"] });
		let err = "";
		p.stderr.on("data", (d: Buffer | string) => (err += d));
		p.on("error", reject);
		p.on("close", (code) => (code === 0 && !/error|SecKeychain/i.test(err) ? resolve() : reject(new Error(`security failed (${code})`))));
		p.stdin.end(script);
	});

export const keychainSet = (name: string, value: string): Promise<void> =>
	security(`add-generic-password -U -s ${name} -a ${ACCOUNT} -T /usr/bin/security -X ${Buffer.from(value, "utf8").toString("hex")}\n`);
export const keychainDelete = (name: string): Promise<void> =>
	security(`delete-generic-password -s ${name} -a ${ACCOUNT}\n`);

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
