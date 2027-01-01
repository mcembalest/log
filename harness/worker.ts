import { defineTool } from "@earendil-works/pi-durable";
import { z } from "zod";
import { jobSubmit, logWorkspace, type JobContext } from "../workers/job-submit.ts";
import { sharedList, Todos } from "../todos/todos.ts";
import { workerSelection } from "./drivers.ts";

// The thread supplies intent, never a destination, host, path, grant or parallel override.
// Native jobs return to their owner by default, just like rexcel run.
const fields = jobSubmit.input.shape;
const input = z.strictObject({
	nonce: fields.nonce, todo: fields.todo.unwrap(), base: fields.base.unwrap(),
	ifLatestJob: fields.ifLatestJob,
	task: fields.task, model: fields.model, account: fields.account,
	notify: fields.notify.removeDefault().default("wake"),
});
const { $schema, ...parameters } = z.toJSONSchema(input, { io: "input" });

export type WorkerOptions = Pick<JobContext, "start" | "kick"> & { live: (id: number) => boolean };

export function workerTool(home: string, { live, start, kick }: WorkerOptions) {
	return defineTool({
		name: jobSubmit.toolName,
		replay: "safe",
		description: "Delegate one authorized engineering task on this thread’s open Todo to a contained Log worker. " +
			"Use the Todo revision as base and the configured worker model and account. This can incur cost. " +
			"Reuse the nonce and arguments to recover the receipt. Wake returns the result to this thread by default, " +
			"passive records it silently, fail wakes for non-routine outcomes, waiter resumes a waiting script or wakes this thread.",
		parameters,
		structuredOutputSchema: { type: "object", additionalProperties: true },
		execute: async (raw, api, context) => {
			const parsed = input.safeParse(raw);
			if (!parsed.success) throw Error("denied: invalid_worker_request");
			const thread = Number(api.conversationId);
			const root = sharedList.root;
			const tools = new Set((await api.agent(context)).callable.map(t => t.name));
			if (!root || !tools.has("bash") || !tools.has("todo") || !tools.has(jobSubmit.toolName)) throw Error("denied: worker_unavailable");
			const request = jobSubmit.input.parse({ ...parsed.data, thread, workspace: "log" });
			const receipt = await jobSubmit.execute({
				home, root, nativeThread: thread,
				authorize: () => {
					context.abortSignal?.throwIfAborted();
					if (sharedList.root !== root || !live(thread)) throw Error("denied: unknown_thread");
					const worker = workerSelection(home);
					return {
						jobs: { workspaces: { log: logWorkspace() }, accounts: [worker.account] }, live,
						checkAdmission: () => {
							if (request.account !== worker.account || request.model !== worker.model) throw Error("denied: worker_selection_changed");
						},
					};
				},
				todos: () => api.snapshot(Todos, root, context),
				start, kick,
			}, request);
			const text = JSON.stringify(receipt);
			return { structuredOutput: JSON.parse(text), output: [{ type: "text", text }] };
		},
	});
}
