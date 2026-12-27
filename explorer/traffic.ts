/** Count activity from the caller's selected records. Never infer access from a sender label. */
export function threadTraffic(root: number, ids: number[]) {
	const threads = new Map(ids.map(id => [id, { said: 0, turns: 0, lastAt: null as number | null }]));
	const edges = new Map<string, { from: number; to: number; n: number }>();
	function assistant(id: number, at: number) {
		const row = threads.get(id);
		if (!row) return;
		row.turns++;
		row.lastAt = Math.max(row.lastAt ?? at, at);
	}
	function input(to: number, kind: unknown, by: unknown) {
		const row = threads.get(to);
		if (!row) return;
		if (kind === "log.user") row.said++;
		if (kind !== "log.third" || typeof by !== "string") return;
		const sender = /^(?:artifact|room) (\d+)/.exec(by)?.[1];
		const from = sender ? Number(sender) : by.startsWith("log (main chat)") ? root : undefined;
		if (from === undefined || from === to || !threads.has(from)) return;
		const key = from + ">" + to;
		const edge = edges.get(key) ?? { from, to, n: 0 };
		edge.n++;
		edges.set(key, edge);
	}
	return { threads, edges, assistant, input };
}
