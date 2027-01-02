// Strictly read-only summary of unread queued mail in log_state (store = 'mail').
// Authorization happens before SQL: a scoped caller (allowedThreads) only ever reads the exact
// canonical keys it was granted, and an empty grant never touches SQLite.
// Each row is capped at MAX_MAIL_ROW_BYTES before JSON parsing, all rows together at
// MAX_MAIL_TOTAL_BYTES (the scan stops before exceeding it and reports truncated/partial),
// and returned mailbox entries are bounded by limit.
// Mailbox keys are canonical positive base-10 integers ("7", never "007", "+7", "0", "7 ").
// Never initializes or mutates SQLite, never includes raw letter body text or secrets, and a
// scoped summary never names or titles threads outside its grant.
import type { DatabaseSync } from "node:sqlite";

export const MAX_MAIL_ROW_BYTES = 262_144;
export const MAX_MAIL_TOTAL_BYTES = 1_048_576;
const MAX_KEYS_PER_QUERY = 500;
const CANONICAL_ID_RE = /^[1-9][0-9]*$/;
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
	/** The cumulative byte budget stopped the scan; totals cover only what was read. */
	truncated: boolean;
	/** Some in-scope rows were skipped (malformed, oversized) or the scan was truncated. */
	partial: boolean;
};

export type ReadMailSummaryOptions = {
	now?: number;
	limit?: number;
	/** null/undefined = unscoped. Otherwise only these canonical positive integer ids are read. */
	allowedThreads?: Iterable<number | string> | null;
	/** Cumulative byte budget over all row bodies read; clamped to MAX_MAIL_TOTAL_BYTES. */
	maxTotalBytes?: number;
	resolveTitle?: (id: number) => string | null;
	note?: MailNote;
};

/** Canonical positive safe integer thread id, or null. Strings must already be canonical. */
export function canonicalThreadId(v: unknown): number | null {
	if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
	if (typeof v !== "string" || !CANONICAL_ID_RE.test(v)) return null;
	const n = Number(v);
	return Number.isSafeInteger(n) && String(n) === v ? n : null;
}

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

// In scoped mode only granted numeric thread ids survive: free-text labels may carry the
// name/title/address of an ungranted thread, and ungranted ids reveal that thread exists.
function extractSender(letter: Record<string, unknown>, allowed: ReadonlySet<number> | null): string | null {
	const data = letter.data && typeof letter.data === "object" ? (letter.data as Record<string, unknown>) : null;
	const raw =
		typeof letter.by === "string" && letter.by.trim()
			? letter.by
			: typeof data?.by === "string" && data.by.trim()
				? data.by
				: data?.from;
	const id = canonicalThreadId(raw);
	if (id !== null) return !allowed || allowed.has(id) ? String(id) : null;
	return allowed ? null : sanitizeLabel(raw);
}

function emptySummary(): MailSummary {
	return {
		totalUnread: 0,
		totalMailboxes: 0,
		totalAsks: 0,
		oldestAt: null,
		oldestAgeMs: null,
		mailboxes: [],
		truncated: false,
		partial: false,
	};
}

type MailRow = { key: unknown; len: unknown; body: unknown };

export function readMailSummary(db: DatabaseSync, opts: ReadMailSummaryOptions = {}): MailSummary {
	const now = opts.now ?? Date.now();
	const limit = Math.max(0, Math.min(MAX_LIMIT, Math.trunc(opts.limit ?? DEFAULT_LIMIT)));
	const budget = Math.max(0, Math.min(MAX_MAIL_TOTAL_BYTES, Math.trunc(opts.maxTotalBytes ?? MAX_MAIL_TOTAL_BYTES)));
	const note = opts.note;

	// Authorize first: canonicalize the grant, drop anything non-canonical (it never widens scope).
	let allowed: Set<number> | null = null;
	if (opts.allowedThreads != null) {
		allowed = new Set<number>();
		for (const v of opts.allowedThreads) {
			const id = canonicalThreadId(v);
			if (id !== null) allowed.add(id);
		}
		if (allowed.size === 0) return emptySummary();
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
	let usedBytes = 0;
	let truncated = false;
	let skipped = false;
	const skip = () => {
		skipped = true;
		note?.("mail");
	};

	// Returns false once the cumulative budget would be exceeded: stop reading further rows.
	const consume = (row: MailRow): boolean => {
		const rawKey = typeof row.key === "string" ? row.key : null;
		const threadId = canonicalThreadId(rawKey);
		if (threadId === null) {
			// Only reachable unscoped; scoped queries match exact canonical keys.
			skip();
			return true;
		}
		if (allowed && !allowed.has(threadId)) return true;

		const len = typeof row.len === "number" ? row.len : Number(row.len);
		if (!Number.isFinite(len) || len > MAX_MAIL_ROW_BYTES || typeof row.body !== "string") {
			skip();
			return true;
		}
		if (usedBytes + len > budget) {
			truncated = true;
			return false;
		}
		usedBytes += len;

		let parsed: unknown;
		try {
			parsed = JSON.parse(row.body);
		} catch {
			skip();
			return true;
		}
		if (!Array.isArray(parsed)) {
			skip();
			return true;
		}
		if (parsed.length === 0) return true;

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
				const sender = extractSender(letter, allowed);
				if (sender) senderSet.add(sender);
			}
		}

		if (hasMalformedItem) skip();
		if (validCount === 0) return true;

		totalUnread += validCount;
		totalAsks += asks;
		collected.push({
			thread: threadId,
			count: validCount,
			asks,
			reports,
			fyis,
			oldestAgeMs: boxOldestAtMs === null ? null : Math.max(0, now - boxOldestAtMs),
			senders: [...senderSet],
		});
		return true;
	};

	// The body is only materialized for rows within the per-row cap, and rows are stepped
	// lazily so nothing past the cumulative budget is read.
	const select = `SELECT key, octet_length(value) AS len,
		CASE WHEN octet_length(value) <= ${MAX_MAIL_ROW_BYTES} THEN value END AS body
		FROM log_state WHERE store = 'mail'`;
	try {
		const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='log_state'").get();
		if (!hasTable) return emptySummary();

		if (allowed) {
			const keys = [...allowed].sort((a, b) => a - b).map(String);
			scan: for (let i = 0; i < keys.length; i += MAX_KEYS_PER_QUERY) {
				const chunk = keys.slice(i, i + MAX_KEYS_PER_QUERY);
				const stmt = db.prepare(
					`${select} AND key IN (${chunk.map(() => "?").join(",")}) ORDER BY key`,
				);
				for (const row of stmt.iterate(...chunk)) {
					if (!consume(row as MailRow)) break scan;
				}
			}
		} else {
			const stmt = db.prepare(`${select} ORDER BY key`);
			for (const row of stmt.iterate()) {
				if (!consume(row as MailRow)) break;
			}
		}
	} catch {
		note?.("mail");
		return { ...emptySummary(), partial: true };
	}
	if (truncated) note?.("mail");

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
		if (opts.resolveTitle && (!allowed || allowed.has(box.thread))) {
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
		truncated,
		partial: truncated || skipped,
	};
}
