// Owner-only MCP policy. Admission and the bounded receipt projection belong to the worker.
import { z } from "zod";
import { directJobOrigin, jobId, jobKey, jobSubmit, logWorkspace, mcpVia, receiptOf, type JobReceipt, type JobsGrant } from "../workers/job-submit.ts";
import type { RunRecord } from "../workers/runner.ts";
import { findKeyedRun, readRun } from "./runs.ts";

/** The owner's capabilities follow the owner tier, not the client name or a second opt-in.
 * The workspace is an installation-owned named place, never a caller-supplied path.
 * Payer choice remains explicit per job; the runner checks credentials, limits and containment. */
export function ownerJobsGrant(): JobsGrant {
	return { workspaces: { log: logWorkspace() }, accounts: ["ap", "personal"] };
}

export const jobReceiptInput = z.strictObject({ nonce: jobSubmit.input.shape.nonce.optional(), id: jobId.optional() })
	.refine((a) => (a.nonce === undefined) !== (a.id === undefined));

export function readReceipt(home: string, app: string, a: z.output<typeof jobReceiptInput>): JobReceipt {
	const job = (a.nonce !== undefined ? findKeyedRun(jobKey(app, a.nonce), home) : readRun(a.id!, home)?.record) as RunRecord | undefined;
	// Only exact IDs cross origin boundaries. A nonce still belongs to the submitting app.
	if (!job || !directJobOrigin(job, a.id ?? job.id) ||
		(a.nonce !== undefined && job.via !== mcpVia(app))) throw Error("denied: unknown_job");
	return receiptOf(job, home, { ...(a.nonce && { nonce: a.nonce }) });
}
