// Pure PR facts for the server and cached Todos. No configuration or repository access.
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

// Older clients accept an open-ended review status and a boolean ownership flag.
export type ReadablePr = Omit<TodoPr, "review" | "ownershipUnknown"> & {
	review?: Omit<TodoPrReview, "status"> & { status: string };
	ownershipUnknown?: boolean;
};

export const prPhase = (pr: ReadablePr): string => {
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

export const isActivePrObligation = (pr: ReadablePr): boolean =>
	pr.state === "open" || pr.state === "draft" || pr.deployGate?.status === "pending";
