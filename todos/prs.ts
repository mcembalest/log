// Canonical PR obligation model, pure reconciliation, and projection helpers for TodoItem.prs.
// Reuses the canonical Todos list (no parallel PR database, no per-turn polls, no automatic merges).
import { conf } from "../server/config.ts";
import { ORGANS } from "../server/organs.ts";
import type { TodoItem, TodoOwner } from "./todos.ts";

export type TodoPrState = "open" | "draft" | "merged" | "closed";
export type TodoPrChecks = "pending" | "pass" | "fail" | "unknown";
export type TodoPrReviewStatus = "none" | "pending" | "approved" | "changes_requested" | "stale";

export type TodoPrReview = {
	status: TodoPrReviewStatus;
	reviewer?: string;
	reviewedHead?: string;
	requestedAt?: number;
};

export type TodoPrDeployGate = {
	status: "pending" | "satisfied";
	summary: string;
	ref?: string;
	updatedAt?: number;
};

export type TodoPr = {
	repo: string;
	number: number;
	head: string;
	branch?: string;
	title?: string;
	url?: string;
	state: TodoPrState;
	mergeSha?: string;
	checks?: TodoPrChecks;
	review?: TodoPrReview;
	mergeCriterion?: string;
	holdReason?: string;
	deadlineAt?: number;
	deployGate?: TodoPrDeployGate;
	ownershipUnknown?: true;
	notifiedKey?: string;
	escalatedAt?: number;
	updatedAt?: number;
};

export type TodoPrInput = {
	repo: string;
	number: number;
	head: string;
	branch?: string | null;
	title?: string | null;
	url?: string | null;
	state?: string;
	mergeSha?: string | null;
	checks?: string | null;
	review?: {
		status?: string;
		reviewer?: string | null;
		reviewedHead?: string | null;
		requestedAt?: number | null;
	} | null;
	mergeCriterion?: string | null;
	holdReason?: string | null;
	deadlineAt?: number | null;
	deployGate?: {
		status?: string;
		summary?: string;
		ref?: string | null;
		updatedAt?: number | null;
	} | null;
	ownershipUnknown?: boolean;
	notifiedKey?: string | null;
	escalatedAt?: number | null;
	updatedAt?: number | null;
};

export type PrObservation = {
	repo: string;
	number: number;
	head: string;
	state: TodoPrState;
	branch?: string;
	title?: string;
	url?: string;
	body?: string;
	commitTrailers?: string[];
	todoId?: string;
	mergeSha?: string;
	checks?: TodoPrChecks;
	review?: Partial<TodoPrReview>;
	mergeCriterion?: string;
	holdReason?: string | null;
	deadlineAt?: number | null;
	deployGate?: TodoPrDeployGate | null;
	// Accepted for convenient mapping from GitHub API payloads, but deliberately never used to infer ownership.
	author?: string;
	source?: "worker" | "github" | "manual";
};

export type PrWhoseMove = "reviewer" | "owner" | "max" | "ci" | "held" | "unknown" | "done";

export type PrProjection = {
	repo: string;
	number: number;
	key: string;
	head: string;
	branch?: string;
	title?: string;
	url?: string;
	state: TodoPrState;
	mergeSha?: string;
	checks?: TodoPrChecks;
	review?: TodoPrReview;
	mergeCriterion?: string;
	holdReason?: string;
	deadlineAt?: number;
	deployGate?: TodoPrDeployGate;
	ownershipUnknown?: true;
	phase: string;
	whoseMove: PrWhoseMove;
	actor?: string;
	nextAction: string;
	overdue: boolean;
	active: boolean;
	updatedAt?: number;
};

export type PrActionKind = "handoff" | "overdue" | "unknown-owner";

export type PrAction = {
	key: string;
	target: TodoOwner;
	todoId?: string;
	repo: string;
	number: number;
	head: string;
	phase: string;
	kind: PrActionKind;
	delivery: "followUp";
	text: string;
};

export type ReconcilePrsOptions = {
	now?: number;
	overdueMs?: number;
	triageTarget?: TodoOwner;
	defaultOwner?: TodoOwner;
	knownUnknownKeys?: ReadonlySet<string>;
	trackUnknownOnTodoId?: string;
};

export type ReconcilePrsResult = {
	items: TodoItem[];
	changed: boolean;
	actions: PrAction[];
	unknownPrs: TodoPr[];
};

export const DEFAULT_PR_OVERDUE_MS = 6 * 3_600_000;
export const prOverdueMs = (home?: string): number => conf("limits.prOverdueHours", home) * 3_600_000;

const PR_STATES: readonly TodoPrState[] = ["open", "draft", "merged", "closed"];
const PR_CHECKS: readonly TodoPrChecks[] = ["pending", "pass", "fail", "unknown"];
const PR_REVIEW_STATUSES: readonly TodoPrReviewStatus[] = ["none", "pending", "approved", "changes_requested", "stale"];
const HEX_SHA = /^[0-9a-f]{7,40}$/i;

const trimOpt = (v: unknown): string | undefined => {
	if (typeof v !== "string") return undefined;
	const s = v.trim();
	return s || undefined;
};

const finitePos = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

export const normalizeRepo = (repo: string): string =>
	String(repo ?? "")
		.trim()
		.replace(/^https?:\/\/github\.com\//i, "")
		.replace(/^github\.com\//i, "")
		.replace(/\.git$/i, "")
		.replace(/^\/+|\/+$/g, "");

export const prKey = (repo: string, number: number): string => `${normalizeRepo(repo).toLowerCase()}#${number}`;

export const shortSha = (sha?: string): string => {
	const s = String(sha ?? "").trim();
	return HEX_SHA.test(s) ? s.slice(0, 7) : s;
};

// Treats a 7+ char prefix of a hex commit SHA as the same commit as its full 40-char SHA.
export const sameHead = (a?: string, b?: string): boolean => {
	const x = String(a ?? "").trim().toLowerCase();
	const y = String(b ?? "").trim().toLowerCase();
	if (!x || !y) return false;
	if (x === y) return true;
	if (HEX_SHA.test(x) && HEX_SHA.test(y)) return x.startsWith(y) || y.startsWith(x);
	return false;
};

const canonicalSha = (incoming: string, prev?: string): string => {
	const a = incoming.trim();
	if (prev && sameHead(prev, a)) return a.length > prev.length ? a : prev;
	return a;
};

const normalizeReview = (
	raw: TodoPrInput["review"] | Partial<TodoPrReview> | undefined,
	prev: TodoPr | undefined,
	head: string,
	now: number,
): TodoPrReview | undefined => {
	if (raw === null) return undefined;
	const headChanged = !!prev && !sameHead(prev.head, head);
	const mergedStatus = raw?.status ?? prev?.review?.status;
	const status: TodoPrReviewStatus | undefined =
		typeof mergedStatus === "string" && (PR_REVIEW_STATUSES as readonly string[]).includes(mergedStatus)
			? (mergedStatus as TodoPrReviewStatus)
			: undefined;
	const reviewer = raw && "reviewer" in raw ? trimOpt(raw.reviewer) : prev?.review?.reviewer;
	const reviewedHead = raw && "reviewedHead" in raw ? trimOpt(raw.reviewedHead) : prev?.review?.reviewedHead;
	const requestedAt = raw && "requestedAt" in raw ? finitePos(raw.requestedAt) : prev?.review?.requestedAt;
	if (!status && !reviewer && !reviewedHead && !requestedAt) return undefined;

	let effective: TodoPrReviewStatus = status ?? (reviewer ? "pending" : "none");
	let effectiveRequestedAt = requestedAt;
	let effectiveReviewedHead = reviewedHead;

	// Any head change invalidates a prior head-specific approval or changes_requested unless the incoming review
	// explicitly names the new head.
	const explicitForNewHead = !!raw?.reviewedHead && sameHead(raw.reviewedHead, head);
	if (effective === "approved" || effective === "changes_requested") {
		const staleByReviewedHead = !!effectiveReviewedHead && !sameHead(effectiveReviewedHead, head);
		const staleByHeadMove = headChanged && !explicitForNewHead;
		if (staleByReviewedHead || staleByHeadMove) {
			effective = "stale";
			effectiveReviewedHead = effectiveReviewedHead ?? prev?.head;
			effectiveRequestedAt = now;
		} else if (!effectiveReviewedHead) {
			effectiveReviewedHead = head;
		}
	} else if (effective === "pending" && headChanged) {
		effectiveRequestedAt = now;
	}

	return {
		status: effective,
		...(reviewer ? { reviewer } : {}),
		...(effectiveReviewedHead ? { reviewedHead: effectiveReviewedHead } : {}),
		...(effectiveRequestedAt ? { requestedAt: effectiveRequestedAt } : {}),
	};
};

const normalizeDeployGate = (raw: TodoPrInput["deployGate"] | TodoPrDeployGate | undefined, prev?: TodoPrDeployGate): TodoPrDeployGate | undefined => {
	if (raw === null) return undefined;
	if (raw === undefined) return prev ? { ...prev } : undefined;
	const summary = trimOpt(raw.summary) ?? prev?.summary;
	if (!summary) return undefined;
	const status = raw.status === "satisfied" ? "satisfied" : "pending";
	const ref = "ref" in raw ? trimOpt(raw.ref) : prev?.ref;
	const updatedAt = "updatedAt" in raw ? finitePos(raw.updatedAt) : prev?.updatedAt;
	return {
		status,
		summary,
		...(ref ? { ref } : {}),
		...(updatedAt ? { updatedAt } : {}),
	};
};

export const prPhase = (pr: TodoPr): string => {
	if (pr.ownershipUnknown) {
		if (pr.state === "merged") return "merged:unknown-owner";
		if (pr.state === "closed") return "closed:unknown-owner";
		return "unknown-owner";
	}
	if (pr.state === "merged") return pr.deployGate?.status === "pending" ? "merged:deploy-gate-pending" : "merged";
	if (pr.state === "closed") return pr.deployGate?.status === "pending" ? "closed:deploy-gate-pending" : "closed";
	if (pr.holdReason) return "held";
	if (pr.state === "draft") return "draft";
	if (pr.checks === "fail") return "checks-fail";
	if (pr.review?.status === "changes_requested") return "changes-requested";
	if (pr.review?.status === "stale") return "review-stale";
	if (pr.review?.status === "approved" && pr.checks === "pass") return "ready-merge";
	if (pr.checks === "pass" && (pr.review?.status === "pending" || pr.review?.reviewer || pr.mergeCriterion)) return "ready-review";
	if (pr.checks === "pass") return "green-open";
	return "open-pending";
};

const normSha = (sha?: string): string => String(sha ?? "").trim().toLowerCase();

export const prTransitionKey = (pr: TodoPr): string => {
	const refSha = pr.state === "merged" && pr.mergeSha ? pr.mergeSha : pr.head;
	return `${prKey(pr.repo, pr.number)}@${normSha(refSha)}:${prPhase(pr)}`;
};

const parseTransitionKey = (key?: string): { prefix: string; sha: string; phase: string } | undefined => {
	if (!key) return undefined;
	const at = key.indexOf("@");
	if (at <= 0) return undefined;
	const colon = key.indexOf(":", at + 1);
	if (colon <= at + 1) return undefined;
	return {
		prefix: key.slice(0, at).toLowerCase(),
		sha: key.slice(at + 1, colon).toLowerCase(),
		phase: key.slice(colon + 1),
	};
};

// Matches two transition keys when repo#number and phase are identical and their SHAs refer to the same commit
// (exact match, or an abbreviated SHA resolved to its full SHA — never collapsing two distinct full SHAs).
export const sameTransitionKey = (a?: string, b?: string): boolean => {
	if (!a || !b) return false;
	if (a === b) return true;
	const pa = parseTransitionKey(a);
	const pb = parseTransitionKey(b);
	if (!pa || !pb) return false;
	return pa.prefix === pb.prefix && pa.phase === pb.phase && sameHead(pa.sha, pb.sha);
};

const hasMatchingTransitionKey = (known: ReadonlySet<string> | undefined, key: string): boolean => {
	if (!known || !known.size) return false;
	if (known.has(key)) return true;
	for (const k of known) if (sameTransitionKey(k, key)) return true;
	return false;
};

export const prOverdueKey = (pr: TodoPr): string => `${prTransitionKey(pr)}:overdue`;

export const isActivePrObligation = (pr: TodoPr): boolean =>
	pr.state === "open" || pr.state === "draft" || pr.deployGate?.status === "pending";

// Actionable phases that warrant emitting a single queued followUp receipt on transition.
const ACTIONABLE_PHASES = new Set<string>([
	"ready-review",
	"review-stale",
	"ready-merge",
	"green-open",
	"checks-fail",
	"changes-requested",
	"merged",
	"merged:deploy-gate-pending",
	"closed",
	"closed:deploy-gate-pending",
]);

// Open phases that can become an overdue orphaned handoff even without an explicit deadlineAt.
const AUTO_OVERDUE_PHASES = new Set<string>([
	"ready-review",
	"review-stale",
	"ready-merge",
	"green-open",
	"changes-requested",
	"checks-fail",
]);

export const prOverdueAt = (pr: TodoPr, overdueMs = prOverdueMs()): number | undefined => {
	if (!isActivePrObligation(pr)) return undefined;
	if (pr.deadlineAt != null) return pr.deadlineAt;
	const phase = prPhase(pr);
	if (!AUTO_OVERDUE_PHASES.has(phase)) return undefined;
	const since = phase === "ready-review" || phase === "review-stale" ? (pr.review?.requestedAt ?? pr.updatedAt) : pr.updatedAt;
	return since != null ? since + overdueMs : undefined;
};

export const projectPr = (pr: TodoPr, now = Date.now(), overdueMs = prOverdueMs()): PrProjection => {
	const phase = prPhase(pr);
	const key = prKey(pr.repo, pr.number);
	const headShort = shortSha(pr.head);
	const mergeShort = pr.mergeSha ? shortSha(pr.mergeSha) : undefined;
	const overdueAt = prOverdueAt(pr, overdueMs);
	const overdue = overdueAt != null && now >= overdueAt;
	const active = isActivePrObligation(pr);

	let whoseMove: PrWhoseMove = "owner";
	let actor: string | undefined;
	let nextAction: string;

	if (pr.ownershipUnknown) {
		whoseMove = "unknown";
		nextAction = `unknown ownership (no Todo: trailer) — assign owner for ${pr.repo}#${pr.number} (${headShort})`;
	} else if (phase === "merged:deploy-gate-pending") {
		whoseMove = "owner";
		nextAction = `source merged (${mergeShort ?? headShort}); deploy gate open: ${pr.deployGate!.summary}`;
	} else if (phase === "merged") {
		whoseMove = "done";
		nextAction = `source merged (${mergeShort ?? headShort})`;
	} else if (phase === "closed:deploy-gate-pending") {
		whoseMove = "owner";
		nextAction = `PR closed without merge; deploy gate open: ${pr.deployGate!.summary}`;
	} else if (phase === "closed") {
		whoseMove = "done";
		nextAction = `PR closed (${headShort})`;
	} else if (phase === "held") {
		whoseMove = "held";
		nextAction = `held: ${pr.holdReason}${pr.checks === "fail" ? " (CI failing)" : ""}`;
	} else if (phase === "draft") {
		whoseMove = "owner";
		nextAction = `draft PR (${headShort}) — finish before review`;
	} else if (phase === "checks-fail") {
		whoseMove = "owner";
		nextAction = `CI failing on ${headShort} — fix checks`;
	} else if (phase === "changes-requested") {
		whoseMove = "owner";
		actor = pr.review?.reviewer;
		nextAction = `changes requested${actor ? ` by ${actor}` : ""} on ${headShort}`;
	} else if (phase === "review-stale") {
		whoseMove = pr.review?.reviewer ? "reviewer" : "owner";
		actor = pr.review?.reviewer;
		const oldHead = pr.review?.reviewedHead ? ` (prior review on ${shortSha(pr.review.reviewedHead)} stale)` : " (prior review stale)";
		nextAction = `${actor ? `${actor} re-review` : "re-review"} needed on ${headShort}${oldHead}`;
	} else if (phase === "ready-merge") {
		whoseMove = "owner";
		nextAction = `approved + CI pass on ${headShort} — merge ${pr.repo}#${pr.number}`;
	} else if (phase === "ready-review") {
		whoseMove = pr.review?.reviewer?.toLowerCase() === "max" ? "max" : "reviewer";
		actor = pr.review?.reviewer;
		nextAction = `CI pass on ${headShort} — waiting on ${actor ?? pr.mergeCriterion ?? "review"}`;
	} else if (phase === "green-open") {
		whoseMove = "owner";
		nextAction = `CI pass on ${headShort} — request review or merge (building != integrating)`;
	} else {
		whoseMove = pr.checks === "pending" ? "ci" : "owner";
		nextAction = pr.checks === "pending" ? `CI pending on ${headShort}` : `open PR (${headShort})`;
	}

	return {
		repo: pr.repo,
		number: pr.number,
		key,
		head: pr.head,
		...(pr.branch ? { branch: pr.branch } : {}),
		...(pr.title ? { title: pr.title } : {}),
		...(pr.url ? { url: pr.url } : {}),
		state: pr.state,
		...(pr.mergeSha ? { mergeSha: pr.mergeSha } : {}),
		...(pr.checks ? { checks: pr.checks } : {}),
		...(pr.review ? { review: pr.review } : {}),
		...(pr.mergeCriterion ? { mergeCriterion: pr.mergeCriterion } : {}),
		...(pr.holdReason ? { holdReason: pr.holdReason } : {}),
		...(pr.deadlineAt ? { deadlineAt: pr.deadlineAt } : {}),
		...(pr.deployGate ? { deployGate: pr.deployGate } : {}),
		...(pr.ownershipUnknown ? { ownershipUnknown: true as const } : {}),
		phase,
		whoseMove,
		...(actor ? { actor } : {}),
		nextAction,
		overdue,
		active,
		...(pr.updatedAt ? { updatedAt: pr.updatedAt } : {}),
	};
};

export const projectTodoPrs = (todo: Pick<TodoItem, "prs">, now = Date.now(), overdueMs = prOverdueMs()): PrProjection[] =>
	(todo.prs ?? []).map((pr) => projectPr(pr, now, overdueMs));

export const normalizeTodoPr = (raw: TodoPrInput, prev: TodoPr | undefined, now: number): TodoPr | undefined => {
	const repo = normalizeRepo(raw.repo);
	const number = Number(raw.number);
	const rawHead = trimOpt(raw.head);
	if (!repo || !Number.isInteger(number) || number <= 0 || !rawHead) return undefined;
	const headChanged = !!prev && !sameHead(prev.head, rawHead);
	const head = canonicalSha(rawHead, prev?.head);
	const state: TodoPrState =
		typeof raw.state === "string" && (PR_STATES as readonly string[]).includes(raw.state)
			? (raw.state as TodoPrState)
			: (prev?.state ?? "open");
	const branch = "branch" in raw ? trimOpt(raw.branch) : prev?.branch;
	const title = "title" in raw ? trimOpt(raw.title) : prev?.title;
	const url = "url" in raw ? trimOpt(raw.url) : prev?.url;
	const rawMergeSha = "mergeSha" in raw ? trimOpt(raw.mergeSha) : prev?.mergeSha;
	const mergeSha = rawMergeSha ? canonicalSha(rawMergeSha, prev?.mergeSha) : undefined;
	// Never carry prior head's checks across a head change unless explicitly bound to the new head.
	const checks: TodoPrChecks | undefined =
		raw.checks === null
			? undefined
			: raw.checks !== undefined
				? typeof raw.checks === "string" && (PR_CHECKS as readonly string[]).includes(raw.checks)
					? (raw.checks as TodoPrChecks)
					: undefined
				: headChanged
					? "unknown"
					: prev?.checks;
	const review = normalizeReview(raw.review, prev, head, now);
	const mergeCriterion = "mergeCriterion" in raw ? trimOpt(raw.mergeCriterion) : prev?.mergeCriterion;
	const holdReason = "holdReason" in raw ? trimOpt(raw.holdReason) : prev?.holdReason;
	const deadlineAt = "deadlineAt" in raw ? finitePos(raw.deadlineAt) : prev?.deadlineAt;
	const deployGate = normalizeDeployGate(raw.deployGate, prev?.deployGate);
	const ownershipUnknown = raw.ownershipUnknown === true || (raw.ownershipUnknown === undefined && prev?.ownershipUnknown === true);

	const built: TodoPr = {
		repo,
		number,
		head,
		state,
		...(branch ? { branch } : {}),
		...(title ? { title } : {}),
		...(url ? { url } : {}),
		...(mergeSha ? { mergeSha } : {}),
		...(checks ? { checks } : {}),
		...(review ? { review } : {}),
		...(mergeCriterion ? { mergeCriterion } : {}),
		...(holdReason ? { holdReason } : {}),
		...(deadlineAt ? { deadlineAt } : {}),
		...(deployGate ? { deployGate } : {}),
		...(ownershipUnknown ? { ownershipUnknown: true as const } : {}),
	};

	const nextKey = prTransitionKey(built);
	const prevKey = prev ? prTransitionKey(prev) : undefined;
	const sameCycle = !!prev && sameTransitionKey(prevKey, nextKey);

	const notifiedKey =
		"notifiedKey" in raw
			? trimOpt(raw.notifiedKey)
			: sameCycle && prev.notifiedKey
				? sameTransitionKey(prev.notifiedKey, nextKey)
					? nextKey
					: prev.notifiedKey
				: undefined;
	const escalatedAt = "escalatedAt" in raw ? finitePos(raw.escalatedAt) : sameCycle ? prev.escalatedAt : undefined;
	const updatedAt = "updatedAt" in raw ? (finitePos(raw.updatedAt) ?? now) : sameCycle ? (prev.updatedAt ?? now) : now;

	return {
		...built,
		...(notifiedKey ? { notifiedKey } : {}),
		...(escalatedAt ? { escalatedAt } : {}),
		updatedAt,
	};
};

// Normalize incoming TodoItem.prs in merge(): omitted preserves prev; null or [] clears; array merges by repo#number.
export const normalizeTodoPrs = (
	incoming: readonly TodoPrInput[] | null | undefined,
	prev: readonly TodoPr[] | undefined,
	now: number,
): TodoPr[] | undefined => {
	if (incoming === null) return undefined;
	if (incoming === undefined) return prev?.length ? prev.map((p) => ({ ...p })) : undefined;
	const prevMap = new Map((prev ?? []).map((p) => [prKey(p.repo, p.number), p]));
	const out: TodoPr[] = [];
	const seen = new Set<string>();
	for (const raw of incoming) {
		if (!raw || typeof raw !== "object") continue;
		const k = prKey(raw.repo, Number(raw.number));
		if (seen.has(k)) continue;
		const item = normalizeTodoPr(raw, prevMap.get(k), now);
		if (!item) continue;
		seen.add(k);
		out.push(item);
	}
	return out.length ? out : undefined;
};

// Extract explicit Todo IDs from PR metadata (explicit todoId, commit trailers, or `Todo: <id>` / `[todo <id>]` in body/title).
// Deliberately never inspects author / GitHub login.
export const extractTodoIdsFromPr = (
	obs: Pick<PrObservation, "todoId" | "body" | "commitTrailers" | "title">,
	knownIds?: ReadonlySet<string>,
): string[] => {
	const out: string[] = [];
	const add = (raw: string) => {
		const id = raw.trim().replace(/[.,;:)\]]+$/, "");
		if (!id) return;
		if (knownIds && !knownIds.has(id)) return;
		if (!out.includes(id)) out.push(id);
	};
	if (obs.todoId) add(obs.todoId);
	for (const tr of obs.commitTrailers ?? []) {
		for (const part of String(tr).split(/[\s,]+/)) add(part);
	}
	for (const text of [obs.body, obs.title]) {
		if (!text) continue;
		for (const m of text.matchAll(/(?:^|\n)\s*todo:\s*([^\n]+)/gi)) {
			for (const part of m[1].split(/[\s,]+/)) add(part);
		}
		for (const m of text.matchAll(/\[todo\s+([A-Za-z0-9][\w.-]*)\]/gi)) {
			add(m[1]);
		}
	}
	return out;
};

const formatHandoffText = (pr: TodoPr, proj: PrProjection, todo?: TodoItem): string => {
	const head = shortSha(pr.state === "merged" && pr.mergeSha ? pr.mergeSha : pr.head);
	const prefix = todo ? `[todo ${todo.id}] PR ${pr.repo}#${pr.number} (${head})` : `PR ${pr.repo}#${pr.number} (${head})`;
	const ownerStr = todo?.owner !== undefined ? ` · owner: ${todo.owner}` : "";
	const moveStr = proj.actor ? `${proj.whoseMove} (${proj.actor})` : proj.whoseMove;
	return `${prefix} [${proj.phase}] — ${proj.nextAction}${ownerStr} · move: ${moveStr}`;
};

const formatOverdueText = (pr: TodoPr, proj: PrProjection, todo?: TodoItem): string => {
	const head = shortSha(pr.head);
	const prefix = todo ? `[todo ${todo.id}] Overdue PR handoff ${pr.repo}#${pr.number} (${head})` : `Overdue PR handoff ${pr.repo}#${pr.number} (${head})`;
	const moveStr = proj.actor ? `${proj.whoseMove} (${proj.actor})` : proj.whoseMove;
	return `${prefix} [${proj.phase}] — ${proj.nextAction} · move: ${moveStr} (single bounded escalation)`;
};

const formatUnknownOwnerText = (pr: TodoPr): string =>
	`External PR ${pr.repo}#${pr.number} (${shortSha(pr.head)}, ${pr.state}) has unknown ownership (no Todo: trailer or linked todo; not guessed from GitHub login)${pr.title ? ` — ${pr.title}` : ""}. Link to a todo or assign an owner.`;

const canonicalPr = (pr: TodoPr): TodoPr => ({
	repo: pr.repo,
	number: pr.number,
	head: pr.head,
	...(pr.branch ? { branch: pr.branch } : {}),
	...(pr.title ? { title: pr.title } : {}),
	...(pr.url ? { url: pr.url } : {}),
	state: pr.state,
	...(pr.mergeSha ? { mergeSha: pr.mergeSha } : {}),
	...(pr.checks ? { checks: pr.checks } : {}),
	...(pr.review
		? {
				review: {
					status: pr.review.status,
					...(pr.review.reviewer ? { reviewer: pr.review.reviewer } : {}),
					...(pr.review.reviewedHead ? { reviewedHead: pr.review.reviewedHead } : {}),
					...(pr.review.requestedAt ? { requestedAt: pr.review.requestedAt } : {}),
				},
			}
		: {}),
	...(pr.mergeCriterion ? { mergeCriterion: pr.mergeCriterion } : {}),
	...(pr.holdReason ? { holdReason: pr.holdReason } : {}),
	...(pr.deadlineAt ? { deadlineAt: pr.deadlineAt } : {}),
	...(pr.deployGate
		? {
				deployGate: {
					status: pr.deployGate.status,
					summary: pr.deployGate.summary,
					...(pr.deployGate.ref ? { ref: pr.deployGate.ref } : {}),
					...(pr.deployGate.updatedAt ? { updatedAt: pr.deployGate.updatedAt } : {}),
				},
			}
		: {}),
	...(pr.ownershipUnknown ? { ownershipUnknown: true as const } : {}),
	...(pr.notifiedKey ? { notifiedKey: pr.notifiedKey } : {}),
	...(pr.escalatedAt ? { escalatedAt: pr.escalatedAt } : {}),
	...(pr.updatedAt ? { updatedAt: pr.updatedAt } : {}),
});

const samePr = (a: TodoPr | undefined, b: TodoPr | undefined): boolean =>
	(!a && !b) || (!!a && !!b && JSON.stringify(canonicalPr(a)) === JSON.stringify(canonicalPr(b)));

const applyObservation = (obs: PrObservation, prev: TodoPr | undefined, now: number, ownershipUnknown = false): TodoPr => {
	const repo = normalizeRepo(obs.repo);
	const headChanged = !!prev && !sameHead(prev.head, obs.head);
	const head = canonicalSha(obs.head, prev?.head);
	const state = obs.state;
	const branch = obs.branch !== undefined ? trimOpt(obs.branch) : prev?.branch;
	const title = obs.title !== undefined ? trimOpt(obs.title) : prev?.title;
	const url = obs.url !== undefined ? trimOpt(obs.url) : prev?.url;
	const rawMergeSha = obs.mergeSha !== undefined ? trimOpt(obs.mergeSha) : prev?.mergeSha;
	const mergeSha = rawMergeSha ? canonicalSha(rawMergeSha, prev?.mergeSha) : undefined;
	// Never carry prior head's checks across a head change unless explicitly bound to the new head.
	const checks: TodoPrChecks | undefined = obs.checks !== undefined ? obs.checks : headChanged ? "unknown" : prev?.checks;
	const review = normalizeReview(obs.review, prev, head, now);
	const mergeCriterion = obs.mergeCriterion !== undefined ? trimOpt(obs.mergeCriterion) : prev?.mergeCriterion;
	const holdReason = obs.holdReason === undefined ? prev?.holdReason : trimOpt(obs.holdReason);
	const deadlineAt = obs.deadlineAt === undefined ? prev?.deadlineAt : finitePos(obs.deadlineAt);
	const deployGate = normalizeDeployGate(obs.deployGate, prev?.deployGate);
	const unknown = ownershipUnknown;

	const built: TodoPr = {
		repo,
		number: obs.number,
		head,
		state,
		...(branch ? { branch } : {}),
		...(title ? { title } : {}),
		...(url ? { url } : {}),
		...(mergeSha ? { mergeSha } : {}),
		...(checks ? { checks } : {}),
		...(review ? { review } : {}),
		...(mergeCriterion ? { mergeCriterion } : {}),
		...(holdReason ? { holdReason } : {}),
		...(deadlineAt ? { deadlineAt } : {}),
		...(deployGate ? { deployGate } : {}),
		...(unknown ? { ownershipUnknown: true as const } : {}),
	};

	const nextKey = prTransitionKey(built);
	const prevKey = prev ? prTransitionKey(prev) : undefined;
	const sameCycle = !!prev && sameTransitionKey(prevKey, nextKey);
	const upgradedNotifiedKey =
		sameCycle && prev.notifiedKey
			? sameTransitionKey(prev.notifiedKey, nextKey)
				? nextKey
				: prev.notifiedKey
			: undefined;
	return canonicalPr({
		...built,
		...(upgradedNotifiedKey ? { notifiedKey: upgradedNotifiedKey } : {}),
		...(sameCycle && prev.escalatedAt ? { escalatedAt: prev.escalatedAt } : {}),
		updatedAt: sameCycle ? (prev.updatedAt ?? now) : now,
	});
};

// Pure PR reconciliation seam:
// - Matches observations to existing todos strictly by existing repo#number link or explicit Todo: trailer (never GitHub login).
// - Invalidates head-specific reviews on head change; preserves holdReason and deployGate across GitHub reconciliations.
// - Authoritative merged/closed updates PR state + mergeSha only (never fabricates todo done or clears open deployGate).
// - Emits at most one idempotent followUp action per state transition and at most one bounded overdue escalation.
export const reconcilePrs = (
	items: TodoItem[],
	obs: readonly PrObservation[],
	optsOrNow: number | ReconcilePrsOptions = {},
): ReconcilePrsResult => {
	const opts: ReconcilePrsOptions = typeof optsOrNow === "number" ? { now: optsOrNow } : optsOrNow;
	const now = opts.now ?? Date.now();
	const overdueMs = opts.overdueMs ?? prOverdueMs();
	const defaultOwner: TodoOwner = opts.defaultOwner ?? "main";
	const triageTarget: TodoOwner = opts.triageTarget ?? (ORGANS.todos ?? "main");

	const nextItems: TodoItem[] = items.map((t) => ({
		...t,
		...(t.prs ? { prs: t.prs.map((p) => ({ ...p, ...(p.review ? { review: { ...p.review } } : {}), ...(p.deployGate ? { deployGate: { ...p.deployGate } } : {}) })) } : {}),
	}));
	const byId = new Map(nextItems.map((t) => [t.id, t]));
	const allIds = new Set(byId.keys());
	const actions: PrAction[] = [];
	const unknownPrs: TodoPr[] = [];
	const emittedThisRun = new Set<string>();
	let changed = false;

	const resolveTarget = (
		key: string,
		o: PrObservation,
	): { targetTodo?: TodoItem; migratedFrom?: TodoItem; prevPr?: TodoPr; ownershipUnknown: boolean } => {
		const linked = nextItems.filter((t) => (t.prs ?? []).some((p) => prKey(p.repo, p.number) === key));
		const knownLinked = linked.filter((t) => (t.prs ?? []).some((p) => prKey(p.repo, p.number) === key && !p.ownershipUnknown));
		const unknownLinked = linked.filter((t) => (t.prs ?? []).some((p) => prKey(p.repo, p.number) === key && p.ownershipUnknown));

		// 1. Existing verified (non-unknown) PR link wins (prefer open todo).
		if (knownLinked.length) {
			const targetTodo = knownLinked.find((t) => t.status !== "done") ?? knownLinked[0];
			const prevPr = targetTodo.prs?.find((p) => prKey(p.repo, p.number) === key);
			return { targetTodo, prevPr, ownershipUnknown: false };
		}

		// 2. Explicit verified Todo: trailer / todoId (never author login).
		// If the PR was previously held on an unknown-owner triage todo, atomically migrate it with provenance intact.
		const ids = extractTodoIdsFromPr(o, allIds);
		const matched = ids.map((id) => byId.get(id)).filter((t): t is TodoItem => !!t);
		if (matched.length) {
			const targetTodo = matched.find((t) => t.status !== "done") ?? matched[0];
			const triageTodo = unknownLinked.find((t) => t.status !== "done") ?? unknownLinked[0];
			const prevPr =
				targetTodo.prs?.find((p) => prKey(p.repo, p.number) === key) ??
				triageTodo?.prs?.find((p) => prKey(p.repo, p.number) === key);
			return {
				targetTodo,
				...(triageTodo && triageTodo.id !== targetTodo.id ? { migratedFrom: triageTodo } : {}),
				prevPr,
				ownershipUnknown: false,
			};
		}

		// 3. Still tracked on an unknown-owner triage todo with no verified explicit assignment.
		if (unknownLinked.length) {
			const triageTodo = unknownLinked.find((t) => t.status !== "done") ?? unknownLinked[0];
			const prevPr = triageTodo.prs?.find((p) => prKey(p.repo, p.number) === key);
			return { targetTodo: triageTodo, prevPr, ownershipUnknown: true };
		}

		return { ownershipUnknown: true };
	};

	// Step 1: Apply incoming observations.
	for (const o of obs) {
		const repo = normalizeRepo(o.repo);
		if (!repo || !Number.isInteger(o.number) || o.number <= 0 || !o.head?.trim()) continue;
		const key = prKey(repo, o.number);
		const { targetTodo, migratedFrom, prevPr, ownershipUnknown } = resolveTarget(key, o);

		if (!targetTodo) {
			// Unlinked external PR: never guess owner from GitHub login.
			const trackTodo = opts.trackUnknownOnTodoId ? byId.get(opts.trackUnknownOnTodoId) : undefined;
			const prevTracked = trackTodo?.prs?.find((p) => prKey(p.repo, p.number) === key);
			const pr = applyObservation(o, prevTracked, now, true);
			const tKey = prTransitionKey(pr);
			const active = isActivePrObligation(pr);

			if (trackTodo && (active || prevTracked)) {
				const alreadyNotified = sameTransitionKey(prevTracked?.notifiedKey, tKey);
				if (active && !alreadyNotified && !hasMatchingTransitionKey(opts.knownUnknownKeys, tKey)) {
					pr.notifiedKey = tKey;
					emittedThisRun.add(key);
					actions.push({
						key: tKey,
						target: triageTarget,
						todoId: trackTodo.id,
						repo: pr.repo,
						number: pr.number,
						head: pr.head,
						phase: prPhase(pr),
						kind: "unknown-owner",
						delivery: "followUp",
						text: formatUnknownOwnerText(pr),
					});
				}
				const prevList = trackTodo.prs ?? [];
				const idx = prevList.findIndex((p) => prKey(p.repo, p.number) === key);
				const prevEntry = idx >= 0 ? prevList[idx] : undefined;
				const nextEntry = canonicalPr(pr);
				if (!samePr(prevEntry, nextEntry)) {
					trackTodo.prs = idx >= 0 ? prevList.map((p, i) => (i === idx ? nextEntry : p)) : [...prevList, nextEntry];
					trackTodo.touched = now;
					changed = true;
				}
			} else if (active) {
				if (!hasMatchingTransitionKey(opts.knownUnknownKeys, tKey)) {
					pr.notifiedKey = tKey;
					actions.push({
						key: tKey,
						target: triageTarget,
						repo: pr.repo,
						number: pr.number,
						head: pr.head,
						phase: prPhase(pr),
						kind: "unknown-owner",
						delivery: "followUp",
						text: formatUnknownOwnerText(pr),
					});
				}
			}
			if (active || prevTracked) unknownPrs.push(pr);
			continue;
		}

		// Atomic migration: remove PR from the unknown-owner triage todo before attaching to verified owner todo.
		if (migratedFrom?.prs) {
			const remaining = migratedFrom.prs.filter((p) => prKey(p.repo, p.number) !== key);
			if (remaining.length !== migratedFrom.prs.length) {
				if (remaining.length) migratedFrom.prs = remaining;
				else delete migratedFrom.prs;
				migratedFrom.touched = now;
				changed = true;
			}
		}

		const prevList = targetTodo.prs ?? [];
		const idx = prevList.findIndex((p) => prKey(p.repo, p.number) === key);
		const mergedPr = applyObservation(o, prevPr, now, ownershipUnknown);
		const phase = prPhase(mergedPr);
		const tKey = prTransitionKey(mergedPr);
		const proj = projectPr(mergedPr, now, overdueMs);

		if (mergedPr.ownershipUnknown) {
			if (isActivePrObligation(mergedPr) && !sameTransitionKey(prevPr?.notifiedKey, tKey)) {
				mergedPr.notifiedKey = tKey;
				emittedThisRun.add(key);
				actions.push({
					key: tKey,
					target: targetTodo.owner ?? triageTarget,
					todoId: targetTodo.id,
					repo: mergedPr.repo,
					number: mergedPr.number,
					head: mergedPr.head,
					phase,
					kind: "unknown-owner",
					delivery: "followUp",
					text: formatUnknownOwnerText(mergedPr),
				});
			}
		} else if (ACTIONABLE_PHASES.has(phase) && (migratedFrom || !sameTransitionKey(prevPr?.notifiedKey, tKey))) {
			mergedPr.notifiedKey = tKey;
			emittedThisRun.add(key);
			actions.push({
				key: tKey,
				target: targetTodo.owner ?? defaultOwner,
				todoId: targetTodo.id,
				repo: mergedPr.repo,
				number: mergedPr.number,
				head: mergedPr.head,
				phase,
				kind: "handoff",
				delivery: "followUp",
				text: formatHandoffText(mergedPr, proj, targetTodo),
			});
		}

		const nextEntry = canonicalPr(mergedPr);
		const existingEntry = idx >= 0 ? prevList[idx] : undefined;
		if (!samePr(existingEntry, nextEntry)) {
			targetTodo.prs = idx >= 0 ? prevList.map((p, i) => (i === idx ? nextEntry : p)) : [...prevList, nextEntry];
			if (!targetTodo.next && isActivePrObligation(nextEntry)) {
				targetTodo.next = `PR ${nextEntry.repo}#${nextEntry.number}: ${proj.nextAction}`;
			}
			targetTodo.touched = now;
			changed = true;
		}
	}

	// Step 2: Check existing tracked open PR obligations for a single bounded overdue escalation.
	for (const todo of nextItems) {
		if (todo.status === "done" || !todo.prs?.length) continue;
		let todoChanged = false;
		const updatedPrs = todo.prs.map((pr) => {
			const key = prKey(pr.repo, pr.number);
			if (emittedThisRun.has(key)) return pr;
			if (pr.escalatedAt != null || pr.ownershipUnknown) return pr;
			const overdueAt = prOverdueAt(pr, overdueMs);
			if (overdueAt == null || now < overdueAt) return pr;
			const proj = projectPr(pr, now, overdueMs);
			actions.push({
				key: prOverdueKey(pr),
				target: todo.owner ?? defaultOwner,
				todoId: todo.id,
				repo: pr.repo,
				number: pr.number,
				head: pr.head,
				phase: proj.phase,
				kind: "overdue",
				delivery: "followUp",
				text: formatOverdueText(pr, proj, todo),
			});
			todoChanged = true;
			return { ...pr, escalatedAt: now };
		});
		if (todoChanged) {
			todo.prs = updatedPrs;
			todo.touched = now;
			changed = true;
		}
	}

	return {
		items: changed ? nextItems : items,
		changed,
		actions,
		unknownPrs,
	};
};
