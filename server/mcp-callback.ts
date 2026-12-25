import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { isIP } from "node:net";
import { nodeWebhookSender } from "@modelcontextprotocol/server/ext/events/node";
import { EventsError, type WebhookSender, type WebhookSendOutcome } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";

export const callbackUrl = z.string().max(2048).refine(raw => {
	try {
		const u = new URL(raw);
		return raw === u.href && u.protocol === "https:" && !u.username && !u.password && !raw.includes("#") &&
			!u.port && !isIP(u.hostname) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) &&
			!/(^|\.)(localhost|local|internal)$/.test(u.hostname);
	} catch { return false; }
});
const safePrefixPath = (pathname: string) =>
	!/%(?:2e|2f|5c|00)/i.test(pathname) && !pathname.includes("\\") &&
	!pathname.split("/").some(s => s === "." || s === "..");

export const callbackUrlPrefix = callbackUrl.refine(raw => {
	const u = new URL(raw);
	return !u.search && !raw.includes("?") && u.pathname.length > 1 && u.pathname.endsWith("/") && safePrefixPath(u.pathname);
});
export function matchesCallbackPrefix(url: string, prefix: string): boolean {
	if (!callbackUrl.safeParse(url).success || !callbackUrlPrefix.safeParse(prefix).success) return false;
	try {
		const u = new URL(url);
		const p = new URL(prefix);
		return u.origin === p.origin && safePrefixPath(u.pathname) && u.pathname.startsWith(p.pathname);
	} catch { return false; }
}
export const signingSecret = z.string().max(94).regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/).refine(s => {
	const key = Buffer.from(s.slice(6), "base64");
	return key.length >= 24 && key.length <= 64 && key.toString("base64") === s.slice(6);
});

export type Destination = { id: string; url: string; secret: string; previous?: { secret: string; until: number } };
export function signed(to: Destination, id: string, body: string, now: number) {
	const timestamp = String(Math.floor(now / 1000));
	const secrets = [to.secret];
	if (to.previous && to.previous.until > now) secrets.push(to.previous.secret);
	const signatures = secrets.map(s => "v1," + createHmac("sha256", Buffer.from(s.slice(6), "base64"))
		.update(id + "." + timestamp + "." + body).digest("base64"));
	return { url: to.url, body, trusted: false, headers: {
		"content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp,
		"webhook-signature": signatures.join(" "), "x-mcp-subscription-id": to.id,
	} };
}

// The SDK pins DNS through node:https's custom lookup. Never assume Bun implements
// this hook. Use a trusted absolute Node executable with a clean environment and
// feed only a signed POST over stdin. No signing key, token or callback on argv.
export function transport(): WebhookSender {
	if (!process.versions.bun) return nodeWebhookSender();
	const node = process.env.LOG_MCP_WEBHOOK_NODE;
	if (!node || !isAbsolute(node)) throw Error("Webhook delivery requires an absolute Node path");
	const source = `import { nodeWebhookSender } from "@modelcontextprotocol/server/ext/events/node";
		let input = ""; for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
		const r = await nodeWebhookSender()({...JSON.parse(input), trusted:false, signal:AbortSignal.timeout(5500)});
		process.stdout.write(JSON.stringify(r));`;
	return ({ signal, ...request }) => new Promise<WebhookSendOutcome>(resolve => {
		const fail = () => resolve({ error: "connection_refused" });
		const child = execFile(node, ["--input-type=module", "-e", source], {
			cwd: new URL("../", import.meta.url), env: {}, signal, timeout: 7000, maxBuffer: 512 * 1024,
		}, (error, stdout) => {
			if (error) return fail();
			try { resolve(JSON.parse(stdout)); } catch { fail(); }
		});
		child.stdin?.on("error", fail);
		child.stdin?.end(JSON.stringify(request));
	});
}

export async function challenge(to: Destination, send: WebhookSender, signal: AbortSignal) {
	const nonce = randomBytes(32).toString("base64url");
	const body = JSON.stringify({ type: "verification", challenge: nonce });
	const result = await send({ ...signed(to, "msg_verification_" + randomBytes(20).toString("hex"), body, Date.now()), signal });
	if ("status" in result && result.status >= 200 && result.status < 300 && !signal.aborted) {
		try {
			const echo = JSON.parse(result.body).challenge;
			if (typeof echo === "string" && Buffer.byteLength(echo) === nonce.length &&
				timingSafeEqual(Buffer.from(echo), Buffer.from(nonce))) return;
		} catch { /* Never forward a callback's response. */ }
	}
	throw new EventsError("callbackEndpointError", "Verification failed", {
		reason: "error" in result ? result.error : "challenge_failed",
	});
}
