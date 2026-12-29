// The todo agent tool, its detailed namespace instructions, list rendering, and optimistic revision conflict checks.
import { defineTool, type ConversationId, type ToolNamespace } from "@earendil-works/pi-durable";
import { MAIN, ORGANS } from "../server/organs.ts";
import {
	gateConfig,
	gateCount,
	listOwner,
	merge,
	privatePlan,
	projectTodoPrs,
	same,
	sharedList,
	shortSha,
	strayCopy,
	strayGates,
	Todos,
	type TodoInput,
	type TodoItem,
	type TodoPatch,
	type TodosDoc,
	type TodoStatus,
} from "./todos.ts";

const STATUS = ["pending", "active", "done"] as const;
const WHO: readonly string[] = ["max", "log"];

const formatPrTags = (t: TodoItem): string => {
	const active = projectTodoPrs(t).filter((p) => p.active);
	if (!active.length) return "";
	return active
		.map((p) => {
			const sha = shortSha(p.mergeSha ?? p.head);
			const who = p.actor ? `: ${p.actor}` : p.ownershipUnknown ? ": unknown owner" : "";
			const gate = p.deployGate?.status === "pending" ? ` · deploy gate: ${p.deployGate.summary}` : "";
			const hold = p.holdReason ? ` · hold: ${p.holdReason}` : "";
			return ` (PR ${p.repo}#${p.number}@${sha} ${p.phase}${who}${gate}${hold})`;
		})
		.join("");
};

// A todo list as the tool answers it: the changed items first, then the open ones, then a count of the done ones left out
// (all = true shows every item as the whole list). Dropped ids (changed but gone) are named in one line.
const renderList = (items: TodoItem[], changed: string[], all?: boolean): string => {
	const mark: Record<TodoStatus, string> = { pending: "[ ]", active: "[>]", done: "[x]" };
	const line = (t: TodoItem) => `${mark[t.status]} ${t.id}. ${t.text}${t.disposition === "wont_do" ? " (won't do)" : ""}${t.who === "max" ? " (the user's)" : ""}${t.organ != null ? ` (organ ${t.organ})` : ""}${t.due ? ` (due ${t.due})` : ""}${t.priority ? " (priority)" : ""}${t.boundary === "pinned" ? " (pinned)" : t.boundary === "interior" ? " (interior)" : ""}${t.someday ? " (someday)" : ""}${t.cap ? ` (cap $${t.cap})` : ""}${t.waits ? ` (waits on ${t.waits})` : ""}${t.retry ? ` (try ${t.retry.n}: ${t.retry.why})` : ""}${formatPrTags(t)}${t.gate ? ` (gate: ${t.gate}${t.choices ? `: ${t.choices.join(" / ")}` : ""})` : ""}`;
	if (all) return items.map(line).join("\n") || "Todo list cleared.";
	const ids = new Set(changed);
	const byId = new Map(items.map((t) => [t.id, t]));
	const head = changed.filter((id) => byId.has(id)).map((id) => line(byId.get(id)!));
	const gone = changed.filter((id) => !byId.has(id));
	const open = items.filter((t) => t.status !== "done" && !ids.has(t.id)).map(line);
	const hidden = items.filter((t) => t.status === "done" && !ids.has(t.id)).length;
	const parts: string[] = [];
	if (head.length) parts.push(`changed:\n${head.join("\n")}`);
	if (gone.length) parts.push(`dropped: ${gone.join(", ")}`);
	// A write answers with what it changed; the open list only on a bare read, so each write isn't a copy of the list.
	if (open.length) parts.push(changed.length ? `${open.length} other open items not shown` : open.join("\n"));
	if (hidden) parts.push(`${hidden} done items not shown`);
	return parts.join("\n") || "Todo list cleared.";
};

export const TODO_INSTRUCTIONS =
	"Optional per-item fields:\n" +
	"- parent: parent todo id; next: short next step; worker: worker cel name; waits: todo id this waits on (skips stall timer).\n" +
	"- owner: thread id or 'main' (defaults to creator; tell the owner—never gate or set jobs for a todo you don't own). Own routine work yourself: owner = you, and launch workers directly.\n" +
	"- organ: the related organ view (thread id or role, e.g. 'ui', 'usage'; null clears). A passive link so that view shows the todo; it never makes the organ thread the owner or coordinator. Organ threads (Log, UI, Todos, Usage, Artifacts, Workers, Library, Memory) and the Log room are views/specs/memos: don't bounce work to them.\n" +
	"- A thread that owns todos on the user's list may add its own: set: [{id: <new id>, text, status, organ?}] (owner is always the caller).\n" +
	"- gate: approval needed from the user; choices: e.g. ['Keep', 'Discard'] (each becomes a button); detail: markdown context (what is decided and why now, choices and where they lead, your pick, where to read more; kept until replaced).\n" +
	"- Blocked user items (standing rule e395344): any blocked item that actually needs the user (from Usage, Workers, PRs, or any thread) must open a Todo gate (gate + choices + detail) on the owner's todo (your own, created if needed) — never leave a user blocker stranded in another modal or thread.\n" +
	"- outcome: one plain sentence when done/progressing (what was done and where, e.g. commit hash); who: 'max' | 'log'; due: YYYY-MM-DD; someday: true (folded under Quiet); priority: true (the user's tap only, preserve it); disposition: 'done' | 'wont_do' (on done items); boundary: 'pinned' | 'interior' (user boundary override; null clears).\n" +
	"- Weekly review: reviewed: true (stamps time, skips next 7d); review: [ids] on weekly review gate (the user answers keep/someday/drop).\n" +
	"- Cost gate ($100 auto-opened by server as 'Still worth it?' Keep going / Cap at $N / Stop): Keep going -> drop gate; Cap -> drop gate + cap: N (0 clears); Stop -> stop work and close with outcome.\n" +
	"- retry: { n, why } only after a refused/failed/spent approval (retry: null clears stale); #ERR worker items should become a gate like ['Retry', 'Rewrite the brief', 'Drop'].\n" +
	"- prs: [{ repo, number, head, state ('open'|'draft'|'merged'|'closed'), branch?, title?, url?, mergeSha?, checks? ('pending'|'pass'|'fail'|'unknown'), review?: { status, reviewer?, reviewedHead?, requestedAt? }, mergeCriterion?, holdReason?, deadlineAt?, deployGate?: { status ('pending'|'satisfied'), summary, ref? }, ownershipUnknown? }] (prs: null clears). PR open/CI green is not done integrating; source merge closes source only and preserves any open deployGate; new head invalidates prior head-specific review; never guess external PR ownership from GitHub login.\n" +
	"- Commits for a todo end with trailer 'Todo: <id>'. Pass revision as base on writes; with set, base is optional and refuses only if a named item changed. With items, omitted open items are removed (done kept).";

export const todoNamespace: ToolNamespace = {
	name: "log_todos",
	description: "Detailed todo fields, gates, cost caps, weekly review, retry and conflict rules",
	instructions: TODO_INSTRUCTIONS,
};

type TodoToolArgs = {
	set?: TodoPatch[];
	drop?: string[];
	done?: boolean;
	base?: number;
	items?: TodoInput[];
};

// Ids whose item differs between two lists (changed, added or dropped).
const changedIds = (old: TodoItem[], next: TodoItem[]): string[] => {
	const a = new Map(old.map((t) => [t.id, t]));
	const b = new Map(next.map((t) => [t.id, t]));
	return [...new Set([...a.keys(), ...b.keys()])].filter((id) => !same(a.get(id), b.get(id)));
};

// ---- Two writers, one list ----
// The main chat and the Todos thread each send the whole list. The doc keeps its own revision, `rev` (bumped by each
// todo write), and `revs` ({ id: rev it last changed or was dropped at }); durable keeps only the latest revision, so
// this is what says what changed since a writer's copy. A write with `base` older than rev that changes or drops an
// item changed since base is refused; a write without base goes through as before.
export const staleIds = (doc: Partial<TodosDoc>, next: TodoItem[], base?: number): string[] => {
	if (base == null || !(Number(base) < (doc.rev ?? 0))) return [];
	const since = new Set(Object.entries(doc.revs ?? {}).filter(([, r]) => r > Number(base)).map(([id]) => id));
	return changedIds(doc.items ?? [], next).filter((id) => since.has(id));
};

// Open gates a write takes away (the item kept but its gate gone, or the item dropped), for the result to name.
export const droppedGates = (old: TodoItem[], next: TodoItem[]): TodoItem[] => {
	const after = new Map(next.map((t) => [t.id, t]));
	return old.filter((t) => t.gate && t.status !== "done" && !after.get(t.id)?.gate && after.get(t.id)?.status !== "done");
};

export const todoTool = defineTool({
	name: "todo",
	subject: (rawArgs): Record<string, string | number | string[]> => {
		const args = (rawArgs ?? {}) as TodoToolArgs;
		if (Array.isArray(args.set)) return { action: "set", ids: args.set.map((x) => String(x?.id ?? "")).filter(Boolean).slice(0, 8) };
		if (Array.isArray(args.drop)) return { action: "drop", ids: args.drop.map(String).slice(0, 8) };
		if (Array.isArray(args.items)) return { action: "replace", count: args.items.length };
		return { action: args.done ? "list-all" : "list" };
	},
	description:
		"Read or patch the todo list shown at the top of Log (use for 3+ step work). Bare call lists open items + done count (done: true shows all). " +
		"Prefer patches: set: [{id, ...fields}] (null removes a field; unknown id appends with text+status) and drop: [ids]; pass base revision to avoid races. " +
		"Key fields: status (pending|active|done), next, owner (default you: own routine work and launch workers directly), organ (related passive organ view, never the owner), gate, choices, detail (with every gate), outcome, who (max|log), due (YYYY-MM-DD), parent, waits, someday. " +
		"Commits for a todo end with trailer 'Todo: <id>'. For full field/cost-gate/review/retry rules, call describeNamespace('log_todos') in codemode.",
	parameters: {
		type: "object",
		properties: {
			set: { type: "array", description: "Patch: [{id, ...fields}]; only the named items and fields change; null removes a field", items: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: true } },
			drop: { type: "array", items: { type: "string" }, description: "Ids of items to remove" },
			done: { type: "boolean", description: "true: show done items too (a write or a bare read lists open items and what changed)" },
			base: { type: "number", description: "The revision your copy of the list is from (the last todo result's \"revision N\")" },
			items: {
				type: "array",
				items: {
					type: "object",
					required: ["text", "status"],
					properties: {
						id: { type: "string", description: "Keep an item's id across updates" },
						text: { type: "string" },
						status: { anyOf: STATUS.map((s) => ({ type: "string", const: s })) },
						parent: { type: "string" },
						next: { type: "string" },
						worker: { type: "string" },
						gate: { type: "string" },
						waits: { type: "string", description: "id of another todo this one waits on; the stall timer skips it while that todo is open" },
						retry: {
							anyOf: [
								{ type: "object", properties: { why: { type: "string" }, n: { type: "integer" } }, required: ["why", "n"] },
								{ type: "null" },
							],
							description: "a re-request after a failed try: n = which try this is, why = what went wrong last time (one short line, e.g. 'bench failed: chat-parity 54/56'). Set retry only after a refused, failed or spent approval; send retry: null to clear a stale one. A request superseded by our own choice is not a retry: keep n as is, or drop retry.",
						},
						choices: { type: "array", items: { type: "string" } },
						outcome: { type: "string" },
						detail: { type: "string" },
						who: { anyOf: WHO.map((w) => ({ type: "string", const: w })) },
						scope: { type: "string", enum: ["goal", "system"], description: "goal: user/research/life/project goal; system: internal Log maintenance plumbing" },
						due: { type: "string", description: "YYYY-MM-DD" },
						someday: { type: "boolean" },
						priority: { type: "boolean", description: "true: the user starred this as high priority (floats to Today / top of Log's move; cleared when done)" },
						reviewed: { type: "boolean", description: "true: the weekly review covered it just now" },
						review: { type: "array", items: { type: "string" }, description: "On the weekly review gate: the ids it asks keep / someday / drop about" },
						organ: { anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }], description: "The related organ view (thread id or role like \"ui\"): a passive link, never the owner or coordinator; null clears" },
						owner: { type: "string", description: "The thread that answers for this todo: a thread id, or \"main\" for the main chat. Defaults to the thread that creates it. Tell the owner; don't gate or set jobs for a todo you don't own." },
						cap: { type: "number", description: "Dollars: after the user's \"Cap at $N\" on a cost gate, N; 0 clears it" },
						prs: {
							anyOf: [
								{
									type: "array",
									items: {
										type: "object",
										required: ["repo", "number", "head"],
										properties: {
											repo: { type: "string" },
											number: { type: "integer" },
											head: { type: "string" },
											state: { type: "string", enum: ["open", "draft", "merged", "closed"] },
											branch: { type: "string" },
											title: { type: "string" },
											url: { type: "string" },
											mergeSha: { type: "string" },
											checks: { type: "string", enum: ["pending", "pass", "fail", "unknown"] },
											review: {
												type: "object",
												properties: {
													status: { type: "string", enum: ["none", "pending", "approved", "changes_requested", "stale"] },
													reviewer: { type: "string" },
													reviewedHead: { type: "string" },
													requestedAt: { type: "number" },
												},
											},
											mergeCriterion: { type: "string" },
											holdReason: { type: "string" },
											deadlineAt: { type: "number" },
											deployGate: {
												type: "object",
												properties: {
													status: { type: "string", enum: ["pending", "satisfied"] },
													summary: { type: "string" },
													ref: { type: "string" },
												},
												required: ["status", "summary"],
											},
											ownershipUnknown: { type: "boolean" },
										},
									},
								},
								{ type: "null" },
							],
							description: "Canonical PR obligations keyed by repo#number; null clears",
						},
					},
				},
			},
		},
	},
	replay: "safe",
	execute: async (rawArgs, api, context) => {
		const args = (rawArgs ?? {}) as TodoToolArgs;
		const patch = args.items == null && (args.set || args.drop);
		// Any other thread that owns todos on the user's list edits those, and only those, in place (set / drop by id).
		const owner = privatePlan(api.conversationId) && sharedList.ownedBy(api.conversationId);
		if (owner) {
			// A new id (not on the user's list) with text and status is a todo this thread creates for itself.
			const shared = sharedList.ids();
			const fresh = new Set((args.set ?? []).filter((t) => t && !shared.has(String(t.id ?? "")) && String(t.text ?? "").trim() && t.status).map((t) => String(t.id)));
			const named = [...(args.set ?? []).map((t) => String(t?.id ?? "")), ...(args.drop ?? []).map(String)];
			const not = named.filter((id) => !owner.has(id) && !(fresh.has(id) && !(args.drop ?? []).map(String).includes(id)));
			if (args.items != null || not.length)
				return { output: [{ type: "text", text: `Refused: this thread changes only the todos it owns on the user's list (${[...owner].join(", ") || "none"}), by set or drop. ${not.length ? `${not.join(", ")} ${not.length > 1 ? "aren't" : "isn't"} yours: tell the owner, or add your own with a new id (set: [{id, text, status, organ?}]).` : "Send set: [{id, ...fields}]."}` }] };
			const caller = Number(api.conversationId);
			const elsewhere = (args.set ?? []).filter((t) => fresh.has(String(t.id)) && t.owner != null && String(t.owner) !== String(caller));
			if (elsewhere.length)
				return { output: [{ type: "text", text: `Refused: a todo this thread adds is its own (${elsewhere.map((t) => String(t.id)).join(", ")}): drop owner, or tell that thread to add it. Link a related organ view with organ.` }] };
			args.set = (args.set ?? []).map((t) => (fresh.has(String(t.id)) ? { ...t, owner: caller } : t));
		}
		const listOf = (): ConversationId => (owner && sharedList.root !== undefined ? sharedList.root : listOwner(api.conversationId));
		if (args.items == null && !patch) {
			if (args.base != null) return { output: [{ type: "text", text: "Refused: send items (the whole list), or set / drop." }] };
			// A bare call reads: the open items, a count of the done ones, the revision.
			let cur: TodoItem[] = [];
			let crev = 0;
			await api.commit(async (tx) => {
				const doc = await tx.doc(Todos, listOf());
				cur = (JSON.parse(JSON.stringify(doc.items ?? [])) as TodoItem[]).filter((t) => !owner || owner.has(t.id));
				crev = doc.rev ?? 0;
			}, context);
			return { output: [{ type: "text", text: `${renderList(cur, [], args.done)}\nrevision ${crev}` }] };
		}
		const sets = patch ? (args.set ?? []) : [];
		const drops = new Set((args.drop ?? []).map(String));
		const touchedItems = patch ? sets : (args.items ?? []);
		const stray = owner ? [] : strayCopy(api.conversationId, touchedItems);
		if (stray.length >= 3)
			return {
				output: [{ type: "text", text: `Refused: this thread's todo tool keeps only its own plan, not the user's list (${stray.slice(0, 5).join(", ")}${stray.length > 5 ? ", ..." : ""} are on the user's list). To change the user's list, tell the todo's owner or the main chat (artifact tell {id: ${MAIN}, text}); the Todos thread (${ORGANS.todos ?? MAIN}) is a passive view.` }],
			};
		if (!owner && strayGates(api.conversationId, touchedItems).length)
			return {
				output: [{ type: "text", text: `Refused: gates and the user's moves go on the user's list, which this thread can't write. Put the gate on a todo you own, or tell the main chat (artifact tell {id: ${MAIN}, text}) with the gate, choices and detail; the Todos thread (${ORGANS.todos ?? MAIN}) is a passive view.` }],
			};
		let items: TodoItem[] = [];
		let changed: string[] = [];
		let before = 0;
		let rev = 0;
		let stale: string[] = [];
		let gone: TodoItem[] = [];
		let bad: string | undefined;
		let taken: string | undefined;
		await api.commit(async (tx) => {
			const doc = await tx.doc(Todos, listOf());
			const old: TodoItem[] = doc.items ?? [];
			let next: TodoItem[];
			let named: Set<string> | undefined;
			if (patch) {
				// Only the named items change: each is its old self plus the fields given (null removes one), merged alone.
				const byId = new Map(old.map((t) => [t.id, t]));
				named = new Set([...sets.map((p) => String(p.id)), ...drops]);
				const built: TodoInput[] = [];
				for (const p of sets) {
					const id = String(p.id);
					const { id: _id, ...fields } = p;
					const item: Record<string, unknown> = { ...(byId.get(id) ?? {}), ...fields, id };
					for (const k of Object.keys(item)) if (item[k] === null) delete item[k];
					// Explicit null for carried fields must reach merge() as null rather than undefined (which carries prev).
					if (fields.prs === null) item.prs = null;
					if (fields.disposition === null) item.disposition = null;
					if (fields.boundary === null) item.boundary = null;
					if (fields.scope === null) item.scope = null;
					if (fields.organ === null) item.organ = null;
					if (fields.reviewDismissedAt === null) item.reviewDismissedAt = null;
					// Clearing a gate in patch mode drops the old gate's detail (matching merge's whole-list rule) unless a new detail was explicitly sent.
					if ((fields.gate === null || fields.gate === "") && !("detail" in fields)) delete item.detail;
					if (!byId.has(id) && (!String(item.text ?? "").trim() || !item.status)) return void (bad = id);
					// An owner thread's new id that turned out to be taken (someone else's item) is refused, not merged.
					if (owner && byId.has(id) && !owner.has(id)) return void (taken = id);
					built.push(item as TodoInput);
				}
				const done = new Map(merge(old, built, Date.now(), api.conversationId).map((t) => [t.id, t]));
				next = old.filter((t) => !drops.has(t.id)).map((t) => done.get(t.id) ?? t);
				for (const [id, t] of done) if (!byId.has(id)) next.push(t);
			} else {
				next = merge(old, args.items ?? [], Date.now(), api.conversationId);
				// Done items left out of a whole-list write are kept (a shorter answer hides them), unless named in drop.
				const sent = new Set(next.map((t) => t.id));
				for (const t of old) if (t.status === "done" && !sent.has(t.id) && !drops.has(t.id)) next.push(t);
			}
			rev = doc.rev ?? 0;
			stale = staleIds(doc, next, args.base).filter((id) => !named || named.has(id));
			if (stale.length) return;
			before = gateCount(old);
			gone = JSON.parse(JSON.stringify(droppedGates(old, next))) as TodoItem[]; // plain copies: these are overlay items, unusable after the commit settles
			const revs: Record<string, number> = { ...(doc.revs ?? {}) };
			rev += 1;
			changed = changedIds(old, next);
			for (const id of changed) revs[id] = rev;
			// Keep the last 200 revisions' worth; an older base than that is refused only by rev, never wrongly passed.
			for (const id of Object.keys(revs)) if (revs[id] <= rev - 200) delete revs[id];
			doc.items = next;
			items = JSON.parse(JSON.stringify(next)) as TodoItem[]; // plain copies: next holds overlay items, unusable after the commit settles
			doc.rev = rev;
			doc.revs = revs;
		}, context);
		if (taken) return { output: [{ type: "text", text: `Refused: ${taken} is already on the user's list and isn't yours; pick a new id.` }] };
		if (bad) return { output: [{ type: "text", text: `Refused: ${bad} is not on the list; a new item needs text and status.` }] };
		if (stale.length)
			return {
				output: [{ type: "text", text: `Refused: the list is at revision ${rev}, your copy is from ${args.base}, and since then ${stale.join(", ")} changed. Read the list again and send it with base ${rev}.` }],
			};
		// Over the cap the write still stands; the result says so (Little: more open gates only means longer waits).
		const { cap } = gateConfig();
		const count = gateCount(items);
		const list = renderList(owner ? items.filter((t) => owner.has(t.id) || changed.includes(t.id)) : items, changed, args.done);
		const over = count > cap && count > before ? `\nover the gate cap (${count}/${cap}): fold new questions into an existing gate` : "";
		const removed = gone.map((t) => `\ngate removed on ${t.id}: ${t.gate}`).join("");
		return { output: [{ type: "text", text: (list || "Todo list cleared.") + over + removed + `\nrevision ${rev}` }] };
	},
});
