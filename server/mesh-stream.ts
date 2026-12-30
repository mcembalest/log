// Live Mesh intranet stream: GET /api/mesh/snapshot and GET /api/mesh/stream (SSE).
// Read-only view over log.sqlite + public grant metadata (client names & thread ids only; never tokens or hashes)
// plus live streaming thinking deltas forwarded from Main and open artifact threads.
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { meshHttp } from "./mesh-http.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { organNamesFor, readOrgans } from "./organs.ts";

export type MeshPacketKind = "mcp" | "ask" | "report" | "fyi" | "worker";

export type MeshPacket = {
	type: "packet";
	entryId?: number;
	from: string;
	to: string;
	kind: MeshPacketKind;
	text: string;
	t: string;
	at: number;
};

export type MeshThought = {
	type: "think";
	entryId?: number;
	live?: boolean;
	node: string;
	headline: string;
	text: string;
	tool?: string;
	t: string;
	at: number;
};

export type MeshEvent = MeshPacket | MeshThought;

export interface MeshClientGrant {
	id: string;
	threads: number[];
	send: number[];
	readOnly: boolean;
	tier?: "scoped" | "principal-admin";
	allThreads?: boolean;
	allSend?: boolean;
}

export interface MeshAccountSpec {
	id: string;
	label: string;
	sub?: string;
	clientId?: string;
	target?: string;
	kind?: "mcp" | "host" | "unconnected";
	role?: string;
}

export interface MeshDeviceLink {
	to: string;
	kind: "device" | "pwa" | "direct";
}

export interface MeshDeviceSpec {
	id: string;
	label: string;
	sub?: string;
	role?: string;
	links: MeshDeviceLink[];
}

export interface MeshSnapshot {
	at: number;
	lastEntryId: number;
	organs: Record<string, number>;
	organNames: Record<string, string>;
	labels: Record<string, string>;
	accounts?: MeshAccountSpec[];
	devices?: MeshDeviceSpec[];
	clients: MeshClientGrant[];
	events: MeshEvent[];
}

type JsonHelper = (req: IncomingMessage, res: ServerResponse, data: unknown) => void;

const POLL_MS = 750;
const LIVE_THROTTLE_MS = 250;
const MAX_PACKET_TEXT = 800;
const MAX_THINK_TEXT = 3200;

const fmtTime = (ms: number): string => {
	try {
		return new Date(ms).toLocaleTimeString("en-US", {
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
			timeZone: process.env.LOG_TZ || undefined,
		});
	} catch {
		return new Date(ms).toISOString().slice(11, 16);
	}
};

const clipLine = (s: string, max: number): string => {
	const clean = s.replace(/\s+/g, " ").trim();
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

// Preserve line breaks for live thinking and packet bodies (normalize CRLF and collapse 3+ blank lines only).
// When keepTail is true (live thinking), truncate from the oldest prefix with a leading ellipsis so streaming cards
// keep growing and always show the newest tail past 240 chars.
const formatBody = (s: string, max: number, { keepTail = false }: { keepTail?: boolean } = {}): string => {
	const clean = s
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	if (clean.length <= max) return clean;
	return keepTail ? `…${clean.slice(clean.length - (max - 1))}` : `${clean.slice(0, max - 1)}…`;
};

export const parseThinking = (raw: string): { headline: string; text: string } => {
	const trimmed = raw.trim();
	const bold = /^\*\*([^*]{2,90})\*\*\s*([\s\S]*)$/.exec(trimmed);
	if (bold) {
		const headline = clipLine(bold[1], 64);
		const rest = formatBody(bold[2] || bold[1], MAX_THINK_TEXT, { keepTail: true });
		return { headline, text: rest };
	}
	const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? "";
	const headline = clipLine(firstLine.replace(/^#+\s*/, "") || "Thinking", 64);
	return { headline, text: formatBody(trimmed, MAX_THINK_TEXT, { keepTail: true }) };
};

export const parseThirdSender = (
	fromRaw: unknown,
	byRaw: unknown,
	mailKindRaw: unknown,
): { from: string; kind: MeshPacketKind } => {
	const by = typeof byRaw === "string" ? byRaw : "";
	const mcp = /^MCP app\s+([^\s/]+)/i.exec(by);
	if (mcp) return { from: mcp[1], kind: "mcp" };

	let from = typeof fromRaw === "number" || typeof fromRaw === "string" ? String(fromRaw) : "";
	if (!from) {
		const art = /^(?:artifact|room)\s+(\d+)/i.exec(by);
		if (art) from = art[1];
		else if (/^log \(main chat\)/i.test(by)) from = "1";
		else if (/rexcel|jobs/i.test(by)) from = "rexcel";
		else from = "1";
	}

	const mk = typeof mailKindRaw === "string" ? mailKindRaw.toLowerCase() : "";
	const kind: MeshPacketKind =
		mk === "ask" || mk === "report" || mk === "fyi"
			? mk
			: from === "rexcel"
				? "worker"
				: "fyi";
	return { from, kind };
};

// Optional private instance topology (<home>/instance/mesh.json), kept out of the public repo:
// strictly sanitized public display metadata (accounts & devices); never reads or exposes tokens/secrets.
const optText = (v: unknown, max = 120): string | undefined => {
	if (typeof v !== "string") return undefined;
	const s = v.replace(/\s+/g, " ").trim();
	return s ? (s.length > max ? s.slice(0, max) : s) : undefined;
};

export const readInstanceMesh = (home: string): { accounts?: MeshAccountSpec[]; devices?: MeshDeviceSpec[] } => {
	const file = join(home, "instance", "mesh.json");
	if (!existsSync(file)) return {};
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		if (!raw || typeof raw !== "object") return {};
		const accounts: MeshAccountSpec[] = [];
		if (Array.isArray(raw.accounts)) {
			for (const item of raw.accounts) {
				if (!item || typeof item !== "object") continue;
				const a = item as Record<string, unknown>;
				const id = optText(a.id, 64);
				const label = optText(a.label, 80);
				if (!id || !label) continue;
				const sub = optText(a.sub, 120);
				const clientId = optText(a.clientId, 64);
				const target = optText(a.target, 64);
				const role = optText(a.role, 64);
				const kind = a.kind === "mcp" || a.kind === "host" || a.kind === "unconnected" ? a.kind : undefined;
				accounts.push({
					id,
					label,
					...(sub ? { sub } : {}),
					...(clientId ? { clientId } : {}),
					...(target ? { target } : {}),
					...(kind ? { kind } : {}),
					...(role ? { role } : {}),
				});
			}
		}
		const devices: MeshDeviceSpec[] = [];
		if (Array.isArray(raw.devices)) {
			for (const item of raw.devices) {
				if (!item || typeof item !== "object") continue;
				const d = item as Record<string, unknown>;
				const id = optText(d.id, 64);
				const label = optText(d.label, 80);
				if (!id || !label) continue;
				const sub = optText(d.sub, 120);
				const role = optText(d.role, 64);
				const links: MeshDeviceLink[] = [];
				if (Array.isArray(d.links)) {
					for (const lk of d.links) {
						if (!lk || typeof lk !== "object") continue;
						const l = lk as Record<string, unknown>;
						const to = optText(l.to, 64);
						const kind = l.kind === "device" || l.kind === "pwa" || l.kind === "direct" ? l.kind : undefined;
						if (to && kind) links.push({ to, kind });
					}
				}
				devices.push({
					id,
					label,
					...(sub ? { sub } : {}),
					...(role ? { role } : {}),
					links,
				});
			}
		}
		return {
			...(accounts.length ? { accounts } : {}),
			...(devices.length ? { devices } : {}),
		};
	} catch {
		return {};
	}
};

// Public-metadata-only read of mcp-grants.json: never reads or exposes tokens, hashes, or secrets.
export const readMcpClients = (home: string): MeshClientGrant[] => {
	const file = join(home, "mcp-grants.json");
	if (!existsSync(file)) return [];
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
		const rows: unknown[] = Array.isArray(parsed)
			? parsed
			: parsed && typeof parsed === "object" && Array.isArray((parsed as { grants?: unknown }).grants)
				? (parsed as { grants: unknown[] }).grants
				: parsed && typeof parsed === "object"
					? Object.entries(parsed as Record<string, unknown>).map(([k, v]) =>
							v && typeof v === "object" ? { id: k, ...(v as Record<string, unknown>) } : { id: k },
						)
					: [];
		const out: MeshClientGrant[] = [];
		for (const row of rows) {
			if (!row || typeof row !== "object") continue;
			const r = row as Record<string, unknown>;
			const id = String(r.principal ?? r.app ?? r.client ?? r.name ?? r.id ?? "").trim();
			if (!id) continue;
			const tier = r.tier === "principal-admin" ? "principal-admin" : "scoped";
			const allThreads = tier === "principal-admin" || r.threads === "*";
			const allSend = tier === "principal-admin" || r.send === "*";
			const threads = Array.isArray(r.threads) ? r.threads.map(Number).filter(Number.isInteger) : [];
			const send = Array.isArray(r.send) ? r.send.map(Number).filter(Number.isInteger) : [];
			out.push({
				id,
				threads,
				send,
				readOnly: !allSend && send.length === 0,
				...(tier === "principal-admin" ? { tier } : {}),
				...(allThreads ? { allThreads: true } : {}),
				...(allSend ? { allSend: true } : {}),
			});
		}
		return out;
	} catch {
		return [];
	}
};

export const entryToMeshEvent = (row: { id: number; conversation_id: number; record: string }): MeshEvent | null => {
	let rec: any;
	try {
		rec = JSON.parse(row.record);
	} catch {
		return null;
	}
	if (rec?.kind === "log.third") {
		const data = rec.data ?? {};
		const text = typeof data.text === "string" ? formatBody(data.text, MAX_PACKET_TEXT) : "";
		if (!text) return null;
		const at = typeof data.at === "number" && data.at > 0 ? data.at : Date.now();
		const { from, kind } = parseThirdSender(data.from, data.by, data.kind);
		return {
			type: "packet",
			entryId: row.id,
			from,
			to: String(row.conversation_id),
			kind,
			text,
			t: fmtTime(at),
			at,
		};
	}
	if (rec?.kind === "pi.assistant") {
		const msg = rec.model?.[0];
		const content: any[] = Array.isArray(msg?.content) ? msg.content : [];
		const thinkBlock = content.find((c) => c?.type === "thinking" && typeof c.thinking === "string" && c.thinking.trim());
		if (!thinkBlock) return null;
		const toolBlock = content.find((c) => c?.type === "toolCall" && typeof c.name === "string");
		const at = typeof msg?.timestamp === "number" && msg.timestamp > 0 ? msg.timestamp : Date.now();
		const { headline, text } = parseThinking(thinkBlock.thinking);
		return {
			type: "think",
			entryId: row.id,
			node: String(row.conversation_id),
			headline,
			text,
			...(toolBlock?.name ? { tool: String(toolBlock.name) } : {}),
			t: fmtTime(at),
			at,
		};
	}
	return null;
};

export const createMeshStream = ({ home, pollMs = POLL_MS }: { home: string; rootId?: number; pollMs?: number }) => {
	let db: DatabaseSync | undefined;
	// Map each active SSE subscriber to its own last delivered entry watermark so snapshot() or a new subscriber
	// can never advance the broadcast poller past an existing subscriber's cursor (nor duplicate entries to a new one).
	const clients = new Map<ServerResponse, number>();
	let pollTimer: ReturnType<typeof setInterval> | undefined;
	let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
	let pollCursor: number | null = null;
	const liveThrottle = new Map<number, { at: number; lastLen: number }>();

	const getDb = (): DatabaseSync | undefined => {
		if (db) return db;
		const path = join(home, "log.sqlite");
		if (!existsSync(path)) return undefined;
		try {
			db = new DatabaseSync(path, { readOnly: true, timeout: 2000 });
		} catch {
			db = undefined;
		}
		return db;
	};

	const dropClient = (res: ServerResponse): void => {
		clients.delete(res);
		if (!clients.size) {
			stopTimers();
			pollCursor = null;
		}
	};

	const broadcast = (payload: { type: typeof meshHttp.update; event: MeshEvent }, entryId?: number): void => {
		if (!clients.size) return;
		const frame = `data: ${JSON.stringify(payload)}\n\n`;
		for (const [res, seenId] of clients) {
			if (entryId !== undefined && seenId >= entryId) continue;
			try {
				res.write(frame);
				if (entryId !== undefined) clients.set(res, entryId);
			} catch {
				clients.delete(res);
			}
		}
		if (!clients.size) {
			stopTimers();
			pollCursor = null;
		}
	};

	// Pure read-only snapshot: computes its own maxId watermark without ever mutating the SSE poller's pollCursor.
	const snapshot = (limit: number = meshHttp.recent): MeshSnapshot => {
		const conn = getDb();
		const events: MeshEvent[] = [];
		let maxId = 0;
		if (conn) {
			try {
				const maxRow = conn.prepare("SELECT MAX(id) AS id FROM entries").get() as { id?: number } | undefined;
				if (typeof maxRow?.id === "number") maxId = maxRow.id;
				const rows = conn
					.prepare(
						`SELECT id, conversation_id, record
						 FROM entries
						 WHERE json_extract(record, '$.kind') IN ('log.third', 'pi.assistant')
						 ORDER BY id DESC
						 LIMIT ?`,
					)
					.all(limit * 4) as Array<{ id: number; conversation_id: number; record: string }>;
				for (const row of rows) {
					const ev = entryToMeshEvent(row);
					if (ev) events.push(ev);
					if (events.length >= limit) break;
				}
				events.reverse();
			} catch {
				// Return partial snapshot if sqlite is momentarily unavailable.
			}
		}
		const organs = readOrgans(home);
		const organNames = Object.fromEntries(Object.entries(organNamesFor(organs)).map(([id, name]) => [String(id), name]));
		const inst = readInstanceMesh(home);
		return {
			at: Date.now(),
			lastEntryId: maxId,
			organs,
			organNames,
			labels: organNames,
			...(inst.accounts ? { accounts: inst.accounts } : {}),
			...(inst.devices ? { devices: inst.devices } : {}),
			clients: readMcpClients(home),
			events,
		};
	};

	const poll = (): void => {
		if (!clients.size) {
			stopTimers();
			pollCursor = null;
			return;
		}
		const conn = getDb();
		if (!conn) return;
		const cursor = pollCursor ?? 0;
		try {
			const rows = conn
				.prepare(
					`SELECT id, conversation_id, record
					 FROM entries
					 WHERE id > ?
					   AND json_extract(record, '$.kind') IN ('log.third', 'pi.assistant')
					 ORDER BY id ASC
					 LIMIT 64`,
				)
				.all(cursor) as Array<{ id: number; conversation_id: number; record: string }>;
			for (const row of rows) {
				if (pollCursor === null || row.id > pollCursor) pollCursor = row.id;
				const ev = entryToMeshEvent(row);
				if (ev) broadcast({ type: meshHttp.update, event: ev }, row.id);
			}
		} catch {
			// Ignore transient SQLite busy errors; next tick resumes from pollCursor.
		}
	};

	const startTimers = (): void => {
		if (!pollTimer) {
			pollTimer = setInterval(poll, pollMs);
			pollTimer.unref?.();
		}
		if (!heartbeatTimer) {
			heartbeatTimer = setInterval(() => {
				for (const res of clients.keys()) {
					try {
						res.write(": keepalive\n\n");
					} catch {
						clients.delete(res);
					}
				}
				if (!clients.size) {
					stopTimers();
					pollCursor = null;
				}
			}, meshHttp.heartbeatMs);
			heartbeatTimer.unref?.();
		}
	};

	const stopTimers = (): void => {
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = undefined;
		}
		if (heartbeatTimer) {
			clearInterval(heartbeatTimer);
			heartbeatTimer = undefined;
		}
	};

	const pushThinking = (cid: number, thinking: string, busy: boolean): void => {
		if (!clients.size || !busy || !thinking.trim()) return;
		const now = Date.now();
		const prev = liveThrottle.get(cid);
		if (prev && now - prev.at < LIVE_THROTTLE_MS && Math.abs(thinking.length - prev.lastLen) < 40) return;
		liveThrottle.set(cid, { at: now, lastLen: thinking.length });
		const { headline, text } = parseThinking(thinking);
		broadcast({
			type: meshHttp.update,
			event: {
				type: "think",
				live: true,
				node: String(cid),
				headline,
				text,
				t: fmtTime(now),
				at: now,
			} satisfies MeshEvent,
		});
	};

	const handle = (req: IncomingMessage, res: ServerResponse, url: URL, { json }: { json: JsonHelper }): boolean => {
		if (req.method !== meshHttp.method) return false;
		if (url.pathname === meshHttp.snapshot) {
			json(req, res, snapshot());
			return true;
		}
		if (url.pathname === meshHttp.stream) {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
			});
			const snap = snapshot();
			res.write(`data: ${JSON.stringify({ type: meshHttp.initial, ...snap })}\n\n`);
			const wasEmpty = clients.size === 0;
			clients.set(res, snap.lastEntryId);
			if (wasEmpty) pollCursor = snap.lastEntryId;
			startTimers();
			req.on("close", () => dropClient(res));
			return true;
		}
		return false;
	};

	const close = (): void => {
		stopTimers();
		clients.clear();
		pollCursor = null;
		try {
			db?.close();
		} catch {}
		db = undefined;
	};

	return { snapshot, pushThinking, handle, poll, close, clientCount: () => clients.size };
};
