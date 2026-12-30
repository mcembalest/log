// Todos owned outside the organ threads: such a thread gets the todo tool back (files/folders.ts NO_TODO took it) and, through
// sharedList.ownedBy, edits only its own items on the user's list, with no relay through the Todos thread.
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, Tx } from "@earendil-works/pi-durable";
import { restoreTodo } from "../files/folders.ts";
import { MEMBRANE_THREADS, ORGAN_THREADS } from "../server/organs.ts";
import { ownerId, sharedList, type TodoItem } from "./todos.ts";

export const ownersKeepTodos = ({
	root,
	ctx,
	todos,
}: {
	root: Pick<Conversation, "id" | "commit">;
	ctx: Context;
	todos: () => TodoItem[];
}) => {
	const ownerOf = (t: TodoItem) => Number(ownerId(t.owner, root.id));
	sharedList.ownedBy = (id) =>
		MEMBRANE_THREADS.has(Number(id))
			? new Set()
			: new Set(todos().filter((t) => t.status !== "done" && ownerOf(t) === Number(id)).map((t) => t.id));
	const given = new Set<number>();
	return (list: TodoItem[]) => {
		const ids = [...new Set(list.filter((t) => t.status !== "done" && t.owner != null).map(ownerOf))].filter(
			(id) => id && id !== root.id && !ORGAN_THREADS.has(id) && !MEMBRANE_THREADS.has(id) && !given.has(id),
		);
		if (!ids.length) return;
		for (const id of ids) given.add(id);
		root.commit(async (tx: Tx) => { for (const id of ids) await restoreTodo(tx, id); }, ctx).catch((e: unknown) => console.log(`log: todo tool for owners ${ids.join(", ")}: ${e instanceof Error ? e.message : e}`));
	};
};
