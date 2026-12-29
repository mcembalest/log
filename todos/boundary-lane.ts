// Global Todos lane selection. Callers supply evidence, time and presentation separately.
import { isActivePrObligation, prPhase, type ReadablePr } from "./pr-phase.ts";

export const DEFAULT_MOTION_DECAY_MS = 6 * 3_600_000; // 6h: quiet work decays back into interior
export const DEFAULT_REVIEW_WINDOW_MS = 48 * 3_600_000; // 48h: freshly landed deliverables stay reviewable

export type BoundaryLane = "your_move" | "in_motion" | "ready_for_review" | "interior";
const READY_REVIEW_RE = /\bready for (?:(?:max(?:'s)?|your|the user(?:'s)?)\s+)?(?:review|feedback|eyes)\b/i;

export type LaneTodo = {
	id: string;
	text: string;
	status: "pending" | "active" | "done";
	disposition?: "done" | "wont_do";
	boundary?: "pinned" | "interior";
	reviewDismissedAt?: number;
	parent?: string;
	next?: string;
	outcome?: string;
	gate?: string;
	parked?: boolean;
	pending?: { text: string; at: number };
	who?: "max" | "log";
	someday?: boolean;
	priority?: boolean;
	created?: number;
	done?: number;
	touched?: number;
};

type Line = { live: boolean; state?: string; recipient?: string; at?: number };
type BoardPr = ReadablePr & { phase?: string; whoseMove?: string; active?: boolean };

export const isUserBlocked = (line: Line | undefined): boolean =>
	line?.state === "blocked" && line.recipient === "user";

export const hasReadyReviewSignal = (t: LaneTodo, activePrs: readonly BoardPr[]): boolean => {
	if (activePrs.some((p) =>
		(p.phase ?? prPhase(p)) === "ready-review" && (p.whoseMove ?? p.review?.reviewer?.toLowerCase()) === "max"
	)) return true;
	if (!t.next && !t.outcome) return READY_REVIEW_RE.test(t.text);
	const hay = `${t.text} ${t.next ?? ""} ${t.outcome ?? ""}`;
	return READY_REVIEW_RE.test(hay);
};

type Evidence = {
	now: number;
	line?: Line;
	prs: readonly BoardPr[];
	hasOpenParent: boolean;
	dedicatedActive?: boolean;
	decayMs?: number;
	reviewWindowMs?: number;
};

// A missing lane means the item stays in history or under its parent.
export function projectTodoLane(t: LaneTodo, evidence: Evidence): BoundaryLane | undefined {
	const { now, line, prs, hasOpenParent, dedicatedActive } = evidence;
	const { decayMs = DEFAULT_MOTION_DECAY_MS, reviewWindowMs = DEFAULT_REVIEW_WINDOW_MS } = evidence;
	if (t.status === "done") {
		if (t.disposition === "wont_do") return "interior";
		const at = t.done ?? t.touched ?? 0;
		// A title describes the task. Only a delivered outcome or merged PR merits review.
		const fresh = at > 0 && now - at <= reviewWindowMs;
		if (!fresh || (t.reviewDismissedAt && t.reviewDismissedAt >= at)) return;
		return t.outcome?.trim() || prs.some((p) => p.state === "merged") ? "ready_for_review" : undefined;
	}

	const quiet = t.boundary === "interior";
	const needsUser = (t.gate && !t.pending && (!t.parked || !quiet)) || isUserBlocked(line) ||
		(t.who === "max" && !t.someday && !quiet);
	if (needsUser) return "your_move";

	const active = prs.length ? prs.filter((p) => p.active ?? isActivePrObligation(p)) : prs;
	// Passive children stay folded. A pin surfaces work without implying a live worker.
	const surfaced = Boolean(line?.live || active.length || t.pending || t.priority || t.boundary === "pinned");
	if (hasOpenParent && !surfaced) return;
	if (quiet) return "interior";
	const reviewAt = Math.max(t.touched ?? 0, t.created ?? 0);
	const dismissed = t.reviewDismissedAt && t.reviewDismissedAt >= reviewAt;
	if (!dismissed && hasReadyReviewSignal(t, active)) return "ready_for_review";
	const recent = (t.touched ?? 0) >= now - decayMs ||
		(typeof line?.at === "number" && line.at >= now - decayMs && line.state !== "idle");
	return surfaced || (t.status === "active" && !t.someday && (recent || dedicatedActive)) ? "in_motion" : "interior";
}
