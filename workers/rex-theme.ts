// Live Rex terminal theming by cel state via com.superlogical.terminal.set_theme.
// Applies subtle background + cursor tints on working/blocked/failed, and resets to
// Rex's built-in colors ({}) when idle/done. Caches last-applied state per block so
// set_theme is only sent on transitions. Set REXCEL_THEME=0 to disable.
export type CelThemeState = "working" | "blocked" | "failed" | "idle";

export const THEMES: Record<CelThemeState, Record<string, string>> = {
	working: { background: "#111622", cursor: "#60a5fa", scheme: "dark" },
	blocked: { background: "#261417", cursor: "#f87171", scheme: "dark" },
	failed: { background: "#211214", cursor: "#ef4444", scheme: "dark" },
	idle: {},
};

export function mapStatusToTheme(state?: string): CelThemeState | undefined {
	if (state === "working") return "working";
	if (state === "blocked") return "blocked";
	if (state === "error" || state === "FAILED" || state === "lease expired") return "failed";
	if (state === "idle" || state === "done" || state === "DONE" || state === "VERIFIED") return "idle";
	return undefined;
}

const applied = new Map<string, CelThemeState>();

export function clearThemeCache(block?: string): void {
	if (block) applied.delete(block);
}

export function applyTheme(
	session: string,
	block: string | undefined,
	rawState: string | undefined,
	run: (args: string[]) => Promise<unknown>,
): void {
	if (!block || process.env.REXCEL_THEME === "0") return;
	const next = mapStatusToTheme(rawState);
	if (!next || applied.get(block) === next) return;
	applied.set(block, next);
	const payload = JSON.stringify({ block_id: block, args: THEMES[next] });
	void run(["api", "call", "-s", session, "com.superlogical.terminal.set_theme", payload]).catch(() => {});
}
