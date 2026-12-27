// How the user uses the view, for the Usage system
// beside cost and telemetry. POST /api/use { events: [...] } (web/src/lib/use.ts) appends one line per event to
// log_state "use" (state.ts), stamped with the sending device the way /api/send tells them apart. Nothing else reads or
// sends it: usage/use.ts summarizes it for the Usage thread, and it leaves the mini only inside the encrypted
// R2 backup (backup.ts, inside log.sqlite).
//
// Only the live view records. A POST whose Origin (else Referer) is not log's own port on localhost (4747) or Tailscale
// serve's https://<host>.ts.net is refused (403, nothing written), so a Vite preview (:4878, proxying /api here) or a
// script with no Origin never lands in the record (use.ts also skips automated browsers).
//
// An event is { t, ev, target?, where?, id?, ms?, seen? } and nothing more: no text. The whole batch is refused (400,
// nothing written) if any event has another key, a wrong type or a value over its cap, or the body is over 64 KB.
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { appendAll, lastKey } from "../server/state.ts";
export { handleOtel } from "./otel.ts"; // served beside it in log.ts

const BODY_MAX = 64 * 1024;
const LINE_MAX = 4096;
const EVENTS_MAX = 200;
const ROWS_MAX = 300_000; // past this, events are dropped (the reader only needs weeks)
const DAY = 86_400_000;
const EVS = new Set(["open", "close", "tap", "notif", "visible", "hidden", "seen", "media"]);
const MEDIA_KINDS = new Set(["video", "audio"]);
const MEDIA_ACTIONS = new Set(["play", "pause", "ended", "seek", "heartbeat"]);
const str = (max: number) => (v: unknown): boolean => typeof v === "string" && v.length <= max;
const mediaField = (v: unknown): boolean => {
	if (!v || typeof v !== "object" || Array.isArray(v)) return false;
	const m = v as Record<string, unknown>;
	if (typeof m.kind !== "string" || !MEDIA_KINDS.has(m.kind)) return false;
	if (typeof m.action !== "string" || !MEDIA_ACTIONS.has(m.action)) return false;
	for (const [k, x] of Object.entries(m)) {
		if (k === "kind" || k === "action") continue;
		if (k === "pos" || k === "dur") {
			if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 7 * 86_400) return false;
		} else if (k === "rate") {
			if (typeof x !== "number" || !Number.isFinite(x) || x < 0.1 || x > 16) return false;
		} else if (k === "muted") {
			if (typeof x !== "boolean") return false;
		} else {
			return false;
		}
	}
	return true;
};
const FIELDS: Record<string, (v: unknown) => boolean> = {
	t: (v) => typeof v === "number" && Number.isInteger(v),
	ev: (v) => typeof v === "string" && EVS.has(v),
	target: str(200),
	where: str(40),
	id: str(200),
	ms: (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 7 * DAY,
	seen: (v) => Array.isArray(v) && v.length <= 60 && v.every(str(40)),
	media: mediaField,
};

export type UseEventLine = {
	t: number;
	dev: string;
	ev: string;
	target?: string;
	where?: string;
	id?: string;
	ms?: number;
	seen?: string[];
	media?: {
		kind: "video" | "audio";
		action: "play" | "pause" | "ended" | "seek" | "heartbeat";
		pos?: number;
		dur?: number;
		rate?: number;
		muted?: boolean;
	};
};

// The events as records to append, or undefined if any is malformed.
export const linesOf = (raw: string, device: string, now = Date.now()): UseEventLine[] | undefined => {
	let v: unknown;
	try {
		v = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
	const rec = v as Record<string, unknown>;
	const events = rec.events;
	if (!Array.isArray(events) || !events.length || events.length > EVENTS_MAX || Object.keys(rec).length !== 1) return undefined;
	const lines: UseEventLine[] = [];
	for (const e of events) {
		if (!e || typeof e !== "object" || Array.isArray(e)) return undefined;
		const obj = e as Record<string, unknown>;
		if (!FIELDS.t(obj.t) || !FIELDS.ev(obj.ev)) return undefined;
		if (Math.abs((obj.t as number) - now) > DAY) return undefined;
		for (const [k, x] of Object.entries(obj)) if (!FIELDS[k]?.(x)) return undefined;
		const line = { t: obj.t as number, dev: device, ...obj } as UseEventLine;
		if (JSON.stringify(line).length > LINE_MAX) return undefined;
		lines.push(line);
	}
	return lines;
};

// A body up to max bytes, else undefined (the rest is not read).
const capped = (req: IncomingMessage, max: number): Promise<string | undefined> =>
	new Promise((resolve) => {
		let s = "";
		let n = 0;
		let over = false;
		req.on("data", (d: Buffer | string) => {
			if (over) return;
			n += d.length;
			if (n > max) {
				over = true;
				resolve(undefined);
				req.resume();
				return;
			}
			s += d;
		});
		req.on("end", () => !over && resolve(s));
		req.on("error", () => resolve(undefined));
	});

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Whether a request comes from the live view: its Origin, else its Referer, is log itself or the tailnet name.
export const fromView = (headers: IncomingHttpHeaders, port: number): boolean => {
	const ref = headers.origin ?? headers.referer;
	if (!ref) return false;
	let u: URL;
	try {
		u = new URL(ref);
	} catch {
		return false;
	}
	if (u.protocol === "http:" && LOCAL.has(u.hostname)) return u.port === String(port);
	return u.protocol === "https:" && u.hostname.endsWith(".ts.net") && !u.port;
};

// log.ts: if (await handleUse(req, res, url, { home, sender })) return;
export async function handleUse(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	{ home, sender, port = Number(process.env.REXCEL_PORT) || 4747 }: { home?: string; sender: (req: IncomingMessage) => Promise<string> | string; port?: number },
): Promise<boolean> {
	if (url.pathname !== "/api/use") return false;
	if (req.method !== "POST") return res.writeHead(405).end(), true;
	if (!fromView(req.headers, port)) return req.resume(), res.writeHead(403).end(), true;
	const raw = await capped(req, BODY_MAX);
	const lines = raw === undefined ? undefined : linesOf(raw, await sender(req));
	if (!lines) return res.writeHead(raw === undefined ? 413 : 400).end(), true;
	try {
		if (lastKey("use", home) < ROWS_MAX) appendAll("use", lines, home);
	} catch (e: unknown) {
		console.log("log: use append failed", e instanceof Error ? e.message : String(e));
	}
	return res.writeHead(204).end(), true;
}
