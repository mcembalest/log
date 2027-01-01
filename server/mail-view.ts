// Strictly read-only summary of unread queued mail in log_state (store = 'mail').
// Each SQLite row is capped at MAX_MAIL_ROW_BYTES (256 KiB per row) before JSON parsing,
// and returned mailbox entries are bounded by limit.
// Never initializes or mutates SQLite, never includes raw letter body text or secrets.
import type { DatabaseSync } from "node:sqlite";

export const MAX_MAIL_ROW_BYTES = 262_144;
const MAX_SAFE_DATE_MS = 8.64e15;
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 50;
const MAX_SENDERS = 4;
const MAX_LABEL_LEN = 48;

const SECRET_LIKE_RE =
	/secret|token|password|passwd|bearer|apikey|api_key|credential|sk-|gh[pousr]_|github_pat_|AKIA|ASIA|xox[baprs]-|AIza|-----BEGIN|:\/\/|@|[\x00-\x1f\x7f]/i;

export type MailNote = (reason: string) => void;

export type MailboxSummary = {
	thread: number;
	title: string | null;
	count: number;
	asks: number;
	reports: number;
	fyis: number;
	oldestAgeMs: number | null;
	senders: string[];
};

export type MailSummary = {
	totalUnread: number;
	totalMailboxes: number;
	totalAsks: number;
	oldestAt: string | null;
	oldestAgeMs: number | null;
	mailboxes: MailboxSummary[];
};

export type ReadMailSummaryOptions = {
	now?: number;
	limit?: number;
	allowedThreads?: Set<number> | null;
	resolveTitle?: (id: number) => string | null;
	note?: MailNote;
};

function sanitizeLabel(v: unknown): string | null {
	if (typeof v !== "string") return null;
	const trimmed = v.trim();
	if (!trimmed || SECRET_LIKE_RE.test(trimmed)) return null;
	return trimmed.slice(0, MAX_LABEL_LEN);
}

function parseTimestamp(v: unknown): number | null {
	if (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_SAFE_DATE_MS) {
		return Number.isFinite(new Date(v).getTime()) ? v : null;
	}
	if (typeof v === "string" && v.trim()) {
		const parsed = Date.parse(v);
		if (Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_SAFE_DATE_MS) return parsed;
	}
	return null;
}

function extractSender(letter: Record<string, unknown>): string | null {
	const data = letter.data && typeof letter.data === "object" ? (letter.data as Record<string, unknown>) : null;
	const raw =
		typeof letter.by === "string" && letter.by.trim()
			? letter.by
			: typeof data?.by === "string" && data.by.trim()
				? data.by
				: data?.from;
	if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) {
		return String(raw);
	}
	return sanitizeLabel(raw);
}

function emptySummary(): MailSummary {
	return {
		totalUnread: 0,
		totalMailboxes: 0,
		totalAsks: 0,
		oldestAt: null,
		oldestAgeMs: null,
		mailboxes: [],
	};
}

export function readMailSummary(db: DatabaseSync, opts: ReadMailSummaryOptions = {}): MailSummary {
	const now = opts.now ?? Date.now();
	const limit = Math.max(0, Math.min(MAX_LIMIT, Math.trunc(opts.limit ?? DEFAULT_LIMIT)));
	const allowedThreads = opts.allowedThreads ?? null;
	const note = opts.note;

	if (allowedThreads && allowedThreads.size === 0) {
		return emptySummary();
	}

	let rows: Array<{ key: unknown; body: unknown }>;
	try {
		const hasTable = db
			.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='log_state'")
			.get();
		if (!hasTable) return emptySummary();

		rows = db
			.prepare(
				`SELECT key, CASE WHEN octet_length(value) <= ${MAX_MAIL_ROW_BYTES} THEN value END AS body
				 FROM log_state
				 WHERE store = 'mail'`,
			)
			.all() as Array<{ key: unknown; body: unknown }>;
	} catch {
		note?.("mail");
		return emptySummary();
	}

	type RawMailbox = {
		thread: number;
		count: number;
		asks: number;
		reports: number;
		fyis: number;
		oldestAgeMs: number | null;
		senders: string[];
	};

	const collected: RawMailbox[] = [];
	let totalUnread = 0;
	let totalAsks = 0;
	let globalOldestAtMs: number | null = null;

	for (const row of rows) {
		const rawKey = String(row.key ?? "").trim();
		if (!/^\d+$/.test(rawKey)) {
			if (!allowedThreads) note?.("mail");
			continue;
		}
		const threadId = Number(rawKey);
		if (!Number.isSafeInteger(threadId) || threadId <= 0) {
			if (!allowedThreads) note?.("mail");
			continue;
		}
		if (allowedThreads && !allowedThreads.has(threadId)) {
			continue;
		}

		if (typeof row.body !== "string") {
			note?.("mail");
			continue;
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(row.body);
		} catch {
			note?.("mail");
			continue;
		}

		if (!Array.isArray(parsed)) {
			note?.("mail");
			continue;
		}

		if (parsed.length === 0) continue;

		let validCount = 0;
		let hasMalformedItem = false;
		let asks = 0;
		let reports = 0;
		let fyis = 0;
		let boxOldestAtMs: number | null = null;
		const senderSet = new Set<string>();

		for (const item of parsed) {
			if (!item || typeof item !== "object" || Array.isArray(item)) {
				hasMalformedItem = true;
				continue;
			}
			validCount++;
			const letter = item as Record<string, unknown>;
			const data = letter.data && typeof letter.data === "object" ? (letter.data as Record<string, unknown>) : null;

			const kind = typeof data?.kind === "string" ? data.kind.trim().toLowerCase() : null;
			if (kind === "ask") asks++;
			else if (kind === "report") reports++;
			else if (kind === "fyi") fyis++;

			const at = parseTimestamp(letter.at) ?? parseTimestamp(data?.at);
			if (at !== null) {
				if (boxOldestAtMs === null || at < boxOldestAtMs) boxOldestAtMs = at;
				if (globalOldestAtMs === null || at < globalOldestAtMs) globalOldestAtMs = at;
			}

			if (senderSet.size < MAX_SENDERS) {
				const sender = extractSender(letter);
				if (sender) senderSet.add(sender);
			}
		}

		if (hasMalformedItem) note?.("mail");
		if (validCount === 0) continue;

		const count = validCount;
		totalUnread += count;
		totalAsks += asks;
		collected.push({
			thread: threadId,
			count,
			asks,
			reports,
			fyis,
			oldestAgeMs: boxOldestAtMs === null ? null : Math.max(0, now - boxOldestAtMs),
			senders: [...senderSet],
		});
	}

	collected.sort((a, b) => {
		if (b.asks !== a.asks) return b.asks - a.asks;
		if (b.count !== a.count) return b.count - a.count;
		const ageA = a.oldestAgeMs ?? -1;
		const ageB = b.oldestAgeMs ?? -1;
		if (ageB !== ageA) return ageB - ageA;
		return a.thread - b.thread;
	});

	const mailboxes: MailboxSummary[] = collected.slice(0, limit).map((box) => {
		let title: string | null = null;
		if (opts.resolveTitle) {
			try {
				title = sanitizeLabel(opts.resolveTitle(box.thread));
			} catch {
				title = null;
			}
		}
		return {
			thread: box.thread,
			title,
			count: box.count,
			asks: box.asks,
			reports: box.reports,
			fyis: box.fyis,
			oldestAgeMs: box.oldestAgeMs,
			senders: box.senders,
		};
	});

	return {
		totalUnread,
		totalMailboxes: collected.length,
		totalAsks,
		oldestAt: globalOldestAtMs === null ? null : new Date(globalOldestAtMs).toISOString(),
		oldestAgeMs: globalOldestAtMs === null ? null : Math.max(0, now - globalOldestAtMs),
		mailboxes,
	};
}
