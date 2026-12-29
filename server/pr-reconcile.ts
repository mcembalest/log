// Lifecycle & worker-receipt PR reconciliation wired to Todos' canonical reconcilePrs() seam
// and listeners.ts's durable pending-intent journal (listener_runs, listener = 0).
// Strictly read-only on GitHub, TTL-cached, zero new periodic watchers, zero auto-merge,
// and every routine handoff uses whenBusy: "followUp" (never "steer").
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { conf } from "./config.ts";
import {
	normalizeRepo,
	prKey,
	prOverdueMs,
	prTransitionKey,
	reconcilePrs,
	type PrAction,
	type PrActionKind,
	type PrObservation,
	type ReconcilePrsOptions,
	type TodoItem,
	type TodoOwner,
	type TodoPrChecks,
	type TodoPrReview,
	type TodoPrState,
} from "../todos/todos.ts";
import {
	isPendingDelivery,
	listenerRequestId,
	retryBusy,
	type ListenerDeliverMeta,
	type ListenerStore,
} from "./listeners.ts";

const execFileAsync = promisify(execFile);

// Reserved synthetic listener id in listener_runs (listeners.id is AUTOINCREMENT >= 1, so 0 never collides
// and is never polled by startListeners()). Reuses atomic matched=2 pending-intent staging & recovery.
export const PR_INTENT_LISTENER_ID = 0;

const GH_LIST_FIELDS = "number,headRefOid,headRefName,title,url,body,state,isDraft,mergeCommit,statusCheckRollup,reviewDecision,reviews,commits";
const DEFAULT_GH_MIN_FORCE_MS = 15_000;
const DEFAULT_GH_TIMEOUT_MS = 8_000;
const DEFAULT_GH_LIMIT = 30;
const HEX_SHA = /\b([0-9a-f]{7,40})\b/gi;
const PR_URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/gi;
const PR_NUM_RE = /\bPR\s*#(\d+)\b/gi;
const TODO_TRAILER_RE = /(?:^|\n)\s*todo:\s*([^\n]+)/gi;

export interface JobPrReceipt {
	id?: string;
	name?: string;
	outcome?: string;
	result?: string;
	todo?: string;
	repo?: string;
	branch?: string;
	commit?: string;
}

export interface ParsedJobPrHint {
	repo: string;
	number: number;
	head?: string;
	url?: string;
	branch?: string;
	todoId?: string;
	state: TodoPrState;
	checks?: TodoPrChecks;
}

export interface GhPrCheckNode {
	name?: string;
	context?: string;
	status?: string;
	conclusion?: string;
	state?: string;
	headSha?: string;
}

export interface GhPrReviewNode {
	state?: string;
	author?: { login?: string } | null;
	commit?: { oid?: string } | null;
	submittedAt?: string;
}

export interface GhPrCommitNode {
	messageHeadline?: string;
	messageBody?: string;
}

export interface GhPrPayload {
	number: number;
	headRefOid?: string;
	headRefName?: string;
	title?: string;
	url?: string;
	body?: string;
	state?: string;
	isDraft?: boolean;
	mergeCommit?: { oid?: string } | null;
	statusCheckRollup?: GhPrCheckNode[] | null;
	reviewDecision?: string | null;
	reviews?: GhPrReviewNode[] | null;
	commits?: GhPrCommitNode[] | null;
	author?: { login?: string } | null;
}

export type ExecCommand = (file: string, args: string[], opts: { timeout: number }) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: ExecCommand = async (file, args, opts) => {
	const r = await execFileAsync(file, args, { encoding: "utf8", timeout: opts.timeout, maxBuffer: 2 * 1024 * 1024 });
	return { stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};

export const repoSlugFromRemote = (remoteUrl?: string | null): string | undefined => {
	if (!remoteUrl) return undefined;
	const s = remoteUrl.trim();
	const ssh = s.match(/^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?$/i);
	if (ssh) return normalizeRepo(ssh[1]);
	const https = s.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
	if (https) return normalizeRepo(https[1]);
	return undefined;
};

const originSlugCache = new Map<string, string | null>();
export const gitOriginRepoSlug = async (repoDir?: string, exec: ExecCommand = defaultExec): Promise<string | undefined> => {
	if (!repoDir) return undefined;
	if (originSlugCache.has(repoDir)) return originSlugCache.get(repoDir) ?? undefined;
	try {
		const { stdout } = await exec("git", ["-C", repoDir, "remote", "get-url", "origin"], { timeout: 2_000 });
		const slug = repoSlugFromRemote(stdout) ?? null;
		originSlugCache.set(repoDir, slug);
		return slug ?? undefined;
	} catch {
		originSlugCache.set(repoDir, null);
		return undefined;
	}
};

const validSha = (s?: string): string | undefined => {
	const t = s?.trim();
	return t && /^[0-9a-f]{7,40}$/i.test(t) && !/^\d+$/.test(t) ? t : undefined;
};

const inferReceiptChecks = (text: string): TodoPrChecks | undefined => {
	if (/\b(?:ci|checks?)\s+(?:is\s+|are\s+)?(?:red|fail(?:ed|ing)?)\b/i.test(text)) return "fail";
	if (/\b(?:ci|checks?)\s+(?:is\s+|are\s+)?(?:green|pass(?:ed|ing)?)\b/i.test(text)) return "pass";
	return undefined;
};

const inferHeadNear = (text: string, atIndex: number, fallbackCommit?: string): string | undefined => {
	const window = text.slice(Math.max(0, atIndex - 40), Math.min(text.length, atIndex + 120));
	for (const m of window.matchAll(HEX_SHA)) {
		const candidate = validSha(m[1]);
		if (candidate) return candidate;
	}
	return validSha(fallbackCommit);
};

// Pure worker-receipt parser: extracts reported PR hints from a settled job without ever guessing ownership from logins.
export const parsePrHintsFromJob = (job: JobPrReceipt, fallbackRepoSlug?: string): ParsedJobPrHint[] => {
	const text = [job.result ?? "", job.name ?? ""].filter(Boolean).join("\n");
	if (!text.trim()) return [];
	const seen = new Map<string, ParsedJobPrHint>();
	const checks = inferReceiptChecks(text);
	const state: TodoPrState = /\bdraft\s+pr\b/i.test(text) ? "draft" : "open";
	const todoId = job.todo?.trim() || undefined;
	const branch = job.branch?.trim() || undefined;

	const record = (repo: string, num: number, idx: number, url?: string) => {
		const norm = normalizeRepo(repo);
		if (!norm || !Number.isInteger(num) || num <= 0) return;
		const key = prKey(norm, num);
		const head = inferHeadNear(text, idx, job.commit);
		const prev = seen.get(key);
		if (prev) {
			if (!prev.url && url) prev.url = url;
			if (!prev.head && head) prev.head = head;
			return;
		}
		seen.set(key, {
			repo: norm,
			number: num,
			...(head ? { head } : {}),
			...(url ? { url } : {}),
			...(branch ? { branch } : {}),
			...(todoId ? { todoId } : {}),
			state,
			...(checks ? { checks } : {}),
		});
	};

	for (const m of text.matchAll(PR_URL_RE)) {
		record(m[1], Number(m[2]), m.index ?? 0, m[0]);
	}
	if (fallbackRepoSlug) {
		for (const m of text.matchAll(PR_NUM_RE)) {
			record(fallbackRepoSlug, Number(m[1]), m.index ?? 0);
		}
	}
	return [...seen.values()];
};

export interface MapGhChecksOpts {
	expectedHead?: string;
	requiredChecks?: string[];
}

export const mapGhChecks = (rollup?: GhPrCheckNode[] | null, opts?: MapGhChecksOpts): TodoPrChecks => {
	if (!Array.isArray(rollup) || rollup.length === 0) return "unknown";
	const expectedHead = opts?.expectedHead ? validSha(opts.expectedHead)?.toLowerCase() : undefined;
	const passedNames = new Set<string>();
	let hasPending = false;
	let hasNonSuccess = false;
	let successCount = 0;
	for (const c of rollup) {
		const st = String(c.status ?? c.state ?? "").toUpperCase();
		const conc = String(c.conclusion ?? "").toUpperCase();
		const checkHead = c.headSha ? validSha(c.headSha)?.toLowerCase() : undefined;
		if (expectedHead && checkHead && checkHead !== expectedHead) {
			// Stale check bound to a different commit SHA can never certify the candidate head.
			hasNonSuccess = true;
			continue;
		}
		if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(conc) || ["FAILURE", "ERROR"].includes(st)) {
			return "fail";
		}
		if (["PENDING", "IN_PROGRESS", "QUEUED", "EXPECTED", "WAITING", "REQUESTED"].includes(st) || (!conc && st && st !== "COMPLETED" && st !== "SUCCESS")) {
			hasPending = true;
			continue;
		}
		// Strict explicit success only: SKIPPED, NEUTRAL, empty, or unknown conclusions never map to "pass".
		const isExplicitSuccess =
			(st === "COMPLETED" && conc === "SUCCESS") ||
			(st === "SUCCESS" && (!conc || conc === "SUCCESS")) ||
			(!st && conc === "SUCCESS");
		if (isExplicitSuccess) {
			successCount++;
			const label = String(c.name ?? c.context ?? "").trim();
			if (label) passedNames.add(label);
		} else {
			hasNonSuccess = true;
		}
	}
	if (hasPending) return "pending";
	if (hasNonSuccess || successCount === 0) return "unknown";
	if (opts?.requiredChecks?.length) {
		for (const req of opts.requiredChecks) {
			if (!passedNames.has(req)) return "unknown";
		}
	}
	return "pass";
};

export const mapGhReview = (decision?: string | null, reviews?: GhPrReviewNode[] | null): Partial<TodoPrReview> | undefined => {
	const d = String(decision ?? "").toUpperCase();
	const list = Array.isArray(reviews) ? reviews : [];
	const latest = [...list].reverse().find((r) => ["APPROVED", "CHANGES_REQUESTED"].includes(String(r.state ?? "").toUpperCase()));
	const reviewer = latest?.author?.login?.trim() || undefined;
	const reviewedHead = validSha(latest?.commit?.oid ?? undefined);
	if (d === "APPROVED") return { status: "approved", ...(reviewer ? { reviewer } : {}), ...(reviewedHead ? { reviewedHead } : {}) };
	if (d === "CHANGES_REQUESTED") return { status: "changes_requested", ...(reviewer ? { reviewer } : {}), ...(reviewedHead ? { reviewedHead } : {}) };
	if (d === "REVIEW_REQUIRED") return { status: "pending" };
	if (latest) {
		const st = String(latest.state ?? "").toUpperCase();
		if (st === "APPROVED") return { status: "approved", ...(reviewer ? { reviewer } : {}), ...(reviewedHead ? { reviewedHead } : {}) };
		if (st === "CHANGES_REQUESTED") return { status: "changes_requested", ...(reviewer ? { reviewer } : {}), ...(reviewedHead ? { reviewedHead } : {}) };
	}
	return undefined;
};

const extractCommitTrailers = (commits?: GhPrCommitNode[] | null): string[] => {
	if (!Array.isArray(commits) || !commits.length) return [];
	const out: string[] = [];
	for (const c of commits) {
		for (const text of [c.messageHeadline, c.messageBody]) {
			if (!text) continue;
			for (const m of text.matchAll(TODO_TRAILER_RE)) {
				const raw = m[1].trim();
				if (raw && !out.includes(raw)) out.push(raw);
			}
		}
	}
	return out;
};

// Pure GitHub payload mapper: author is deliberately ignored (never used to infer Todo ownership).
export const mapGhPrJson = (repo: string, raw: GhPrPayload): PrObservation | undefined => {
	const norm = normalizeRepo(repo);
	const head = validSha(raw.headRefOid);
	if (!norm || !Number.isInteger(raw.number) || raw.number <= 0 || !head) return undefined;
	const ghState = String(raw.state ?? "OPEN").toUpperCase();
	const state: TodoPrState =
		ghState === "MERGED" ? "merged" : ghState === "CLOSED" ? "closed" : raw.isDraft ? "draft" : "open";
	const mergeSha = validSha(raw.mergeCommit?.oid ?? undefined);
	const checks = mapGhChecks(raw.statusCheckRollup, { expectedHead: head });
	const review = mapGhReview(raw.reviewDecision, raw.reviews);
	const commitTrailers = extractCommitTrailers(raw.commits);
	return {
		repo: norm,
		number: raw.number,
		head,
		state,
		...(raw.headRefName ? { branch: raw.headRefName } : {}),
		...(raw.title ? { title: raw.title } : {}),
		...(raw.url ? { url: raw.url } : {}),
		...(raw.body ? { body: raw.body } : {}),
		...(commitTrailers.length ? { commitTrailers } : {}),
		...(mergeSha ? { mergeSha } : {}),
		checks,
		...(review ? { review } : {}),
		source: "github",
	};
};

export interface GithubPrReader {
	fetchOpen: (repos: readonly string[], trackedOpen: readonly { repo: string; number: number }[], opts?: { force?: boolean }) => Promise<PrObservation[]>;
	fetchOne: (repo: string, number: number) => Promise<PrObservation | undefined>;
}

export const createGithubPrReader = ({
	ttlMs = conf("system.prSyncTtlMin") * 60_000,
	minForceMs = DEFAULT_GH_MIN_FORCE_MS,
	timeoutMs = DEFAULT_GH_TIMEOUT_MS,
	limit = DEFAULT_GH_LIMIT,
	now = Date.now,
	exec = defaultExec,
	log = (s: string) => console.log(s),
}: {
	ttlMs?: number;
	minForceMs?: number;
	timeoutMs?: number;
	limit?: number;
	now?: () => number;
	exec?: ExecCommand;
	log?: (s: string) => void;
} = {}): GithubPrReader => {
	// Cache tracks only last successful fetch timestamp per repo (throttle only).
	// Never caches or replays stale observations on TTL hits or failed refreshes so newer worker/manual/merge state can never be reverted.
	const lastFetchedAt = new Map<string, number>();

	const fetchOne = async (repo: string, number: number): Promise<PrObservation | undefined> => {
		const norm = normalizeRepo(repo);
		if (!norm || !Number.isInteger(number) || number <= 0) return undefined;
		try {
			const { stdout } = await exec("gh", ["pr", "view", String(number), "--repo", norm, "--json", GH_LIST_FIELDS], { timeout: timeoutMs });
			const parsed = JSON.parse(stdout) as GhPrPayload;
			return mapGhPrJson(norm, parsed);
		} catch (e) {
			log(`log: pr-reconcile gh pr view ${norm}#${number} skipped (${e instanceof Error ? e.message : String(e)})`);
			return undefined;
		}
	};

	const fetchOpen = async (
		repos: readonly string[],
		trackedOpen: readonly { repo: string; number: number }[],
		{ force = false }: { force?: boolean } = {},
	): Promise<PrObservation[]> => {
		const t = now();
		const uniqueRepos = [...new Set(repos.map(normalizeRepo).filter(Boolean))];
		const out: PrObservation[] = [];
		const seenKeys = new Set<string>();

		for (const repo of uniqueRepos) {
			const prevAt = lastFetchedAt.get(repo);
			const fresh = prevAt !== undefined && t - prevAt < (force ? minForceMs : ttlMs);
			if (fresh) continue;
			try {
				const { stdout } = await exec(
					"gh",
					["pr", "list", "--repo", repo, "--state", "open", "--limit", String(limit), "--json", GH_LIST_FIELDS],
					{ timeout: timeoutMs },
				);
				const list = JSON.parse(stdout) as GhPrPayload[];
				const mapped = Array.isArray(list) ? list.map((p) => mapGhPrJson(repo, p)).filter((o): o is PrObservation => !!o) : [];
				const openKeys = new Set(mapped.map((o) => prKey(o.repo, o.number)));
				// For tracked open PRs missing from the open list, query gh pr view once to capture authoritative merged/closed + mergeSha.
				const missingTracked = trackedOpen.filter((p) => normalizeRepo(p.repo) === repo && !openKeys.has(prKey(p.repo, p.number)));
				for (const m of missingTracked) {
					const closed = await fetchOne(repo, m.number);
					if (closed) mapped.push(closed);
				}
				lastFetchedAt.set(repo, t);
				for (const o of mapped) {
					const k = prKey(o.repo, o.number);
					if (!seenKeys.has(k)) {
						seenKeys.add(k);
						out.push(o);
					}
				}
			} catch (e) {
				log(`log: pr-reconcile gh pr list ${repo} skipped (${e instanceof Error ? e.message : String(e)})`);
			}
		}
		return out;
	};

	return { fetchOpen, fetchOne };
};

// ---- Durable pending-intent handoff delivery (reuses listener_runs with listener = 0) ----

export const prTargetThread = (target: TodoOwner, rootId: number): number =>
	target === "main" ? rootId : target;

// Key durable pending intents by full SHA + transition (never truncated shortSha) so two distinct full SHAs
// sharing a 7-char prefix cannot collide and replay across crashes stays exact.
export const prIntentEventId = (action: Pick<PrAction, "repo" | "number" | "head" | "phase" | "kind">): string => {
	const base = `${normalizeRepo(action.repo).toLowerCase()}#${action.number}@${action.head.trim().toLowerCase()}:${action.phase}`;
	return action.kind === "overdue" ? `${base}:overdue` : base;
};

const PR_KEY_USES_FULL_SHA = prTransitionKey({
	repo: "a/b",
	number: 1,
	head: "0123456789abcdef",
	state: "open",
}).includes("0123456789abcdef");

const toKnownUnknownKeys = (eventIds: ReadonlySet<string>): Set<string> => {
	const out = new Set<string>(eventIds);
	if (!PR_KEY_USES_FULL_SHA) {
		for (const id of eventIds) {
			const m = /^([^#]+#\d+)@([0-9a-f]{8,40})(:.*)$/i.exec(id);
			if (m) out.add(`${m[1]}@${m[2].slice(0, 7).toLowerCase()}${m[3]}`);
		}
	}
	return out;
};

export interface PrIntentNoteMeta {
	todoId?: string;
	prKey?: string;
	transitionKey?: string;
	kind?: PrActionKind;
}

export const encodePrIntentNote = (target: number, text: string, meta?: PrIntentNoteMeta): string =>
	JSON.stringify({
		target,
		text,
		...(meta?.todoId ? { todoId: meta.todoId } : {}),
		...(meta?.prKey ? { prKey: meta.prKey } : {}),
		...(meta?.transitionKey ? { transitionKey: meta.transitionKey } : {}),
		...(meta?.kind ? { kind: meta.kind } : {}),
	});

export const decodePrIntentNote = (
	raw: string | null,
	fallbackTarget: number,
): { target: number; text: string } & PrIntentNoteMeta => {
	if (!raw) return { target: fallbackTarget, text: "" };
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (typeof parsed.target === "number" && typeof parsed.text === "string") {
			return {
				target: parsed.target,
				text: parsed.text,
				...(typeof parsed.todoId === "string" ? { todoId: parsed.todoId } : {}),
				...(typeof parsed.prKey === "string" ? { prKey: parsed.prKey } : {}),
				...(typeof parsed.transitionKey === "string" ? { transitionKey: parsed.transitionKey } : {}),
				...(parsed.kind === "handoff" || parsed.kind === "overdue" || parsed.kind === "unknown-owner"
					? { kind: parsed.kind }
					: {}),
			};
		}
	} catch {}
	return { target: fallbackTarget, text: raw };
};

export const stagePrActions = async (
	store: ListenerStore,
	actions: readonly PrAction[],
	rootId: number,
	now = Date.now(),
): Promise<number> => {
	let staged = 0;
	for (const a of actions) {
		const target = prTargetThread(a.target, rootId);
		const eventId = prIntentEventId(a);
		const already = await retryBusy(() => store.seen(PR_INTENT_LISTENER_ID, eventId));
		if (already) continue;
		const reqId = listenerRequestId(PR_INTENT_LISTENER_ID, target, eventId);
		const note = encodePrIntentNote(target, `[event · pr] ${a.text}`, {
			todoId: a.todoId,
			prKey: prKey(a.repo, a.number),
			transitionKey: a.key,
			kind: a.kind,
		});
		await retryBusy(() => store.stage(PR_INTENT_LISTENER_ID, eventId, now, note, reqId));
		staged++;
	}
	return staged;
};

// Reconcile any leftover two-phase prepared intents (matched = 3) from a prior crash:
// - If Todos committed the corresponding notifiedKey / escalatedAt, promote 3 -> 2 for durable delivery.
// - Otherwise (crash before commit or aborted CAS), cancel/delete the prepared row so zero stale delivery occurs.
export const reconcilePreparedPrIntents = async (
	store: ListenerStore,
	rootId: number,
	readTodos: () => TodoItem[],
): Promise<{ promoted: number; cancelled: number }> => {
	const prepared = await retryBusy(() => store.prepared(PR_INTENT_LISTENER_ID));
	if (!prepared.length) return { promoted: 0, cancelled: 0 };
	const items = readTodos();
	const byId = new Map(items.map((t) => [t.id, t]));
	let promoted = 0;
	let cancelled = 0;
	for (const item of prepared) {
		const decoded = decodePrIntentNote(item.note, rootId);
		const todo = decoded.todoId ? byId.get(decoded.todoId) : undefined;
		const pr = todo?.prs?.find((p) => prKey(p.repo, p.number) === decoded.prKey);
		const committed = Boolean(
			pr &&
				(decoded.kind === "overdue"
					? pr.escalatedAt != null
					: decoded.transitionKey !== undefined && pr.notifiedKey === decoded.transitionKey),
		);
		if (committed) {
			await retryBusy(() => store.promote(PR_INTENT_LISTENER_ID, item.event_id));
			promoted++;
		} else {
			await retryBusy(() => store.cancel(PR_INTENT_LISTENER_ID, item.event_id));
			cancelled++;
		}
	}
	return { promoted, cancelled };
};

export const deliverPendingPrIntents = async (
	store: ListenerStore,
	rootId: number,
	deliver: (thread: number, text: string, meta: ListenerDeliverMeta) => Promise<unknown>,
	log: (s: string) => void = (s) => console.log(s),
): Promise<{ delivered: number; pending: number; failed: number }> => {
	const queued = await retryBusy(() => store.pending(PR_INTENT_LISTENER_ID));
	let delivered = 0;
	let pending = 0;
	let failed = 0;
	for (const item of queued) {
		const { target, text } = decodePrIntentNote(item.note, rootId);
		const requestId = item.request_id || listenerRequestId(PR_INTENT_LISTENER_ID, target, item.event_id);
		try {
			const res = await deliver(target, text, {
				requestId,
				listenerId: PR_INTENT_LISTENER_ID,
				eventId: item.event_id,
			});
			if (isPendingDelivery(res)) {
				pending++;
				continue;
			}
			await retryBusy(() => store.confirm(PR_INTENT_LISTENER_ID, item.event_id));
			delivered++;
		} catch (e) {
			if ((e as { pending?: unknown } | null)?.pending === true) {
				pending++;
				continue;
			}
			await retryBusy(() => store.fail(PR_INTENT_LISTENER_ID, item.event_id));
			log(`log: pr-reconcile delivery failed for ${item.event_id} (${e instanceof Error ? e.message : String(e)})`);
			failed++;
		}
	}
	return { delivered, pending, failed };
};

// ---- Coordinator wired into existing lifecycle/review points ----

export interface PrReconciler {
	drainPending: () => Promise<{ delivered: number; pending: number; failed: number }>;
	/** `quiet`: the sender asked for no wake. The Todo still records the PR, but this receipt itself notifies nobody. */
	onJobDone: (job: JobPrReceipt, opts?: { quiet?: boolean }) => Promise<{ changed: boolean; actions: PrAction[] }>;
	reconcile: (opts?: { includeGithub?: boolean; forceGithub?: boolean; repos?: readonly string[]; observations?: readonly PrObservation[] }) => Promise<{ changed: boolean; actions: PrAction[] }>;
}

export const createPrReconciler = ({
	store,
	rootId,
	readTodos,
	commitTodos,
	deliver,
	github,
	defaultRepos = () => [],
	repoSlugOf = (dir?: string) => gitOriginRepoSlug(dir),
	now = Date.now,
	overdueMs = prOverdueMs(),
	triageTarget,
	log = (s: string) => console.log(s),
}: {
	store: ListenerStore;
	rootId: number;
	readTodos: () => TodoItem[];
	commitTodos: (fn: (items: TodoItem[]) => { items: TodoItem[]; changed: boolean; changedIds: string[] }) => Promise<void>;
	deliver: (thread: number, text: string, meta: ListenerDeliverMeta) => Promise<unknown>;
	github?: GithubPrReader;
	defaultRepos?: () => readonly string[] | Promise<readonly string[]>;
	repoSlugOf?: (repoDir?: string) => Promise<string | undefined> | string | undefined;
	now?: () => number;
	overdueMs?: number;
	triageTarget?: TodoOwner;
	log?: (s: string) => void;
}): PrReconciler => {
	let busy = false;

	const MAX_CAS_ATTEMPTS = 4;

	const applyAndDeliver = async (observations: readonly PrObservation[], quiet = false): Promise<{ changed: boolean; actions: PrAction[] }> => {
		// Quiet covers only the PRs observed here. An overdue escalation, or another PR's news, still goes out.
		const observed = new Set(observations.map((o) => prKey(normalizeRepo(o.repo), o.number)));
		const silent = (a: PrAction) => quiet && a.kind !== "overdue" && observed.has(prKey(a.repo, a.number));
		const t = now();
		// Resolve any leftover prepared intents from an earlier crash before reconciling new transitions.
		await reconcilePreparedPrIntents(store, rootId, readTodos);
		const knownUnknownKeys = toKnownUnknownKeys(await retryBusy(() => store.knownEvents(PR_INTENT_LISTENER_ID)));
		const opts: ReconcilePrsOptions = {
			now: t,
			overdueMs,
			knownUnknownKeys,
			...(triageTarget !== undefined ? { triageTarget } : {}),
		};

		let snapshot = readTodos();
		let committedActions: PrAction[] = [];
		let changed = false;

		for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
			// Phase 1: Preview against current snapshot and prepare todo-linked intents (matched = 3, NOT deliverable yet)
			// bound to the exact expected (eventId, targetThread, text).
			const preview = reconcilePrs(snapshot, observations, opts);
			const preparedMap = new Map<string, { target: number; text: string; newlyPrepared: boolean }>();
			for (const a of preview.actions) {
				if (!a.todoId) continue;
				const eventId = prIntentEventId(a);
				const target = prTargetThread(a.target, rootId);
				const text = `[event · pr] ${a.text}`;
				const reqId = listenerRequestId(PR_INTENT_LISTENER_ID, target, eventId);
				const note = encodePrIntentNote(target, text, {
					todoId: a.todoId,
					prKey: prKey(a.repo, a.number),
					transitionKey: a.key,
					kind: a.kind,
				});
				const newlyPrepared = await retryBusy(() => store.prepare(PR_INTENT_LISTENER_ID, eventId, t, note, reqId));
				preparedMap.set(eventId, { target, text, newlyPrepared });
			}

			// Phase 2: CAS-guarded commit into Todos. If any todo-linked action's owner/target, text, or eventId
			// diverged from Phase 1's prepared intent (e.g. owner reassigned concurrently), abort commit without
			// consuming notifiedKey/escalatedAt, cancel the stale prepared rows, and retry against the fresh snapshot.
			let casMismatch = false;
			let attemptActions: PrAction[] = [];
			let attemptChanged = false;
			let latestSnapshot = snapshot;

			await commitTodos((current) => {
				latestSnapshot = current;
				const r = reconcilePrs(current, observations, opts);
				for (const a of r.actions) {
					if (!a.todoId) continue;
					const eventId = prIntentEventId(a);
					const expected = preparedMap.get(eventId);
					const target = prTargetThread(a.target, rootId);
					const text = `[event · pr] ${a.text}`;
					if (!expected || expected.target !== target || expected.text !== text) {
						casMismatch = true;
						return { items: current, changed: false, changedIds: [] };
					}
				}
				attemptActions = r.actions;
				attemptChanged = r.changed;
				const prevMap = new Map(current.map((item) => [item.id, JSON.stringify(item)]));
				const changedIds = r.changed
					? r.items.filter((item) => prevMap.get(item.id) !== JSON.stringify(item)).map((item) => item.id)
					: [];
				return { items: r.items, changed: r.changed, changedIds };
			});

			if (casMismatch) {
				for (const [eventId, info] of preparedMap) {
					if (info.newlyPrepared) await retryBusy(() => store.cancel(PR_INTENT_LISTENER_ID, eventId));
				}
				snapshot = latestSnapshot;
				continue;
			}

			// Phase 3: Commit succeeded — promote committed todo-linked intents (3 -> 2), cancel any unused preview rows,
			// and stage unlinked (non-Todo-mutating) unknown-owner actions directly at matched = 2.
			const committedLinkedIds = new Set<string>();
			const unlinkedActions: PrAction[] = [];
			for (const a of attemptActions) {
				if (a.todoId) {
					const eventId = prIntentEventId(a);
					committedLinkedIds.add(eventId);
					await retryBusy(() => store.promote(PR_INTENT_LISTENER_ID, eventId));
					if (silent(a)) await retryBusy(() => store.confirm(PR_INTENT_LISTENER_ID, eventId));
				} else if (!silent(a)) {
					// A silent one isn't staged, so the periodic GitHub check can still raise an unowned PR.
					unlinkedActions.push(a);
				}
			}
			for (const [eventId, info] of preparedMap) {
				if (info.newlyPrepared && !committedLinkedIds.has(eventId)) {
					await retryBusy(() => store.cancel(PR_INTENT_LISTENER_ID, eventId));
				}
			}
			if (unlinkedActions.length) {
				await stagePrActions(store, unlinkedActions, rootId, t);
			}
			committedActions = attemptActions;
			changed = attemptChanged;
			break;
		}

		await deliverPendingPrIntents(store, rootId, deliver, log);
		return { changed, actions: committedActions };
	};

	const drainPending = async () => {
		await reconcilePreparedPrIntents(store, rootId, readTodos);
		return deliverPendingPrIntents(store, rootId, deliver, log);
	};

	const onJobDone = async (job: JobPrReceipt, { quiet = false }: { quiet?: boolean } = {}): Promise<{ changed: boolean; actions: PrAction[] }> => {
		if (job.outcome && job.outcome !== "DONE") return { changed: false, actions: [] };
		const fallbackSlug = await repoSlugOf(job.repo);
		const hints = parsePrHintsFromJob(job, fallbackSlug);
		if (!hints.length) return { changed: false, actions: [] };
		const obs: PrObservation[] = [];
		for (const h of hints) {
			if (h.head) {
				obs.push({
					repo: h.repo,
					number: h.number,
					head: h.head,
					state: h.state,
					...(h.url ? { url: h.url } : {}),
					...(h.branch ? { branch: h.branch } : {}),
					...(h.todoId ? { todoId: h.todoId } : {}),
					...(h.checks ? { checks: h.checks } : {}),
					source: "worker",
				});
			} else if (github) {
				const enriched = await github.fetchOne(h.repo, h.number);
				if (enriched) {
					obs.push({
						...enriched,
						...(h.todoId && !enriched.todoId ? { todoId: h.todoId } : {}),
						source: "worker",
					});
				}
			}
		}
		if (!obs.length) return { changed: false, actions: [] };
		return applyAndDeliver(obs, quiet);
	};

	const reconcile: PrReconciler["reconcile"] = async ({
		includeGithub = false,
		forceGithub = false,
		repos,
		observations = [],
	} = {}) => {
		if (busy) return { changed: false, actions: [] };
		busy = true;
		try {
			const allObs: PrObservation[] = [...observations];
			if (includeGithub && github) {
				const current = readTodos();
				const trackedOpen: Array<{ repo: string; number: number }> = [];
				const trackedRepos = new Set<string>();
				for (const item of current) {
					for (const pr of item.prs ?? []) {
						if (pr.state === "open" || pr.state === "draft") {
							trackedOpen.push({ repo: pr.repo, number: pr.number });
							trackedRepos.add(normalizeRepo(pr.repo));
						}
					}
				}
				const baseRepos = repos ?? (await defaultRepos());
				for (const r of baseRepos) {
					const norm = normalizeRepo(r);
					if (norm) trackedRepos.add(norm);
				}
				if (trackedRepos.size) {
					const ghObs = await github.fetchOpen([...trackedRepos], trackedOpen, { force: forceGithub });
					allObs.push(...ghObs);
				}
			}
			return await applyAndDeliver(allObs);
		} finally {
			busy = false;
		}
	};

	return { drainPending, onJobDone, reconcile };
};
