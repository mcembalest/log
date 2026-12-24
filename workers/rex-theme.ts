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
