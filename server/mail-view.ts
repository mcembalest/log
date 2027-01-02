// Strictly read-only summary of unread queued mail in log_state (store = 'mail').
// Authorization happens before SQL: a scoped caller (allowedThreads) only ever reads the exact
// canonical keys it was granted, and an empty grant never touches SQLite.
// Reads are two-phase: a metadata-only scan (key, byte length; never the value) authorizes,
// validates and size-checks each row, and only then is that one body fetched with a SQL-side
// length guard. Body bytes are capped at MAX_MAIL_ROW_BYTES per row and MAX_MAIL_TOTAL_BYTES
// cumulatively (the scan stops before exceeding it and reports truncated/partial), so
// non-canonical, ungranted, oversized or over-budget rows never have their body read.
// Returned mailbox entries are bounded by limit.
// Mailbox keys are canonical positive base-10 integers ("7", never "007", "+7", "0", "7 ").
// Never initializes or mutates SQLite, never includes raw letter body text or secrets, and a
// scoped summary never names or titles threads outside its grant.
import type { DatabaseSync, StatementSync } from "node:sqlite";

export const MAX_MAIL_ROW_BYTES = 262_144;
export const MAX_MAIL_TOTAL_BYTES = 1_048_576;
const MAX_KEYS_PER_QUERY = 500;
const META_PAGE_ROWS = 500;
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
	/** Cumulative byte budget over all row bodies read; clamped to [0, MAX_MAIL_TOTAL_BYTES]. Non-finite throws RangeError. */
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

type MetaRow = { key: string; len: number };

function asMeta(row: Record<string, unknown>): MetaRow | null {
	return typeof row.key === "string" ? { key: row.key, len: Number(row.len) } : null;
}

export function readMailSummary(db: DatabaseSync, opts: ReadMailSummaryOptions = {}): MailSummary {
	// Validate before touching SQLite: NaN would silently disable every budget comparison.
	if (opts.maxTotalBytes !== undefined && !Number.isFinite(opts.maxTotalBytes)) {
		throw new RangeError("maxTotalBytes must be a finite number");
	}
	if (opts.limit !== undefined && !Number.isFinite(opts.limit)) {
		throw new RangeError("limit must be a finite number");
	}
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

	// Parses one already-fetched, already-budgeted mailbox body into a summary entry.
	const consume = (threadId: number, body: string): void => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(body);
		} catch {
			skip();
			return;
		}
		if (!Array.isArray(parsed)) {
			skip();
			return;
		}
		if (parsed.length === 0) return;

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
		if (validCount === 0) return;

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
	};

	// Phase 2 statement: one exact key, value only if it still fits what the budget allows.
	let fetchBody: StatementSync | null = null;

	// Returns false to stop the scan (budget reached). No body is read unless the metadata
	// row is canonical, granted, within the row cap and within the remaining budget.
	const visit = (meta: MetaRow): boolean => {
		const threadId = canonicalThreadId(meta.key);
		if (threadId === null) {
			skip(); // Only reachable unscoped; scoped queries match exact canonical keys.
			return true;
		}
		if (allowed && !allowed.has(threadId)) return true;
		if (!Number.isFinite(meta.len) || meta.len < 0 || meta.len > MAX_MAIL_ROW_BYTES) {
			skip();
			return true;
		}
		const remaining = budget - usedBytes;
		if (meta.len > remaining) {
			truncated = true;
			return false;
		}

		fetchBody ??= db.prepare(
			`SELECT key, octet_length(value) AS len, CASE WHEN octet_length(value) <= ? THEN value END AS body
			 FROM log_state WHERE store = 'mail' AND key = ?`,
		);
		const fetched = fetchBody.get(Math.min(MAX_MAIL_ROW_BYTES, remaining), meta.key);
		if (!fetched) return true; // Deleted between phases.
		const actualLen = Number(fetched.len);
		if (!Number.isFinite(actualLen) || actualLen < 0 || actualLen > MAX_MAIL_ROW_BYTES) {
			skip();
			return true;
		}
		if (actualLen > remaining || typeof fetched.body !== "string") {
			truncated = true; // Grew past the budget between phases; SQL withheld the body.
			return false;
		}
		usedBytes += actualLen;
		consume(threadId, fetched.body);
		return true;
	};

	// Phase 1 reads metadata in bounded pages (.all(), so no statement is left open while
	// bodies are fetched). Ordered by the (store, key) primary-key index: no sort, no value.
	const meta = "SELECT key, octet_length(value) AS len FROM log_state WHERE store = 'mail'";
	try {
		const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='log_state'").get();
		if (!hasTable) return emptySummary();

		if (allowed) {
			const keys = [...allowed].sort((a, b) => a - b).map(String);
			scan: for (let i = 0; i < keys.length; i += MAX_KEYS_PER_QUERY) {
				const chunk = keys.slice(i, i + MAX_KEYS_PER_QUERY);
				const rows = db.prepare(`${meta} AND key IN (${chunk.map(() => "?").join(",")}) ORDER BY key`).all(...chunk);
				for (const row of rows) {
					const m = asMeta(row);
					if (m && !visit(m)) break scan;
				}
			}
		} else {
			const page = db.prepare(`${meta} AND key > ? ORDER BY key LIMIT ${META_PAGE_ROWS}`);
			let after = "";
			let first = true;
			scan: for (;;) {
				// "" is itself a possible key, so the first page must include it.
				const rows = first
					? db.prepare(`${meta} ORDER BY key LIMIT ${META_PAGE_ROWS}`).all()
					: page.all(after);
				first = false;
				const before = after;
				for (const row of rows) {
					const m = asMeta(row);
					if (!m) {
						skip();
						continue;
					}
					after = m.key;
					if (!visit(m)) break scan;
				}
				if (rows.length < META_PAGE_ROWS) break;
				if (after === before) {
					skip(); // A full page of non-text keys: cannot advance, stop rather than spin.
					break;
				}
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
