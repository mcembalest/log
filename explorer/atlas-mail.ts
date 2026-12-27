/** Stored sender labels are attribution, never authority. */
export function atlasMailSource(by: string, root: number): number | undefined {
	const id = /^(?:artifact|room) (\d+)/.exec(by)?.[1];
	return id ? Number(id) : by.startsWith("log (main chat)") ? root : undefined;
}
