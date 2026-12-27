// Which thread plays each organ's part in this instance, from the config (organs.* in server/config.ts). A role
// with 0 / unset is undefined, and what would go to it goes to the main chat (MAIN) or nowhere, as each caller says.
//   log        the design memo's thread       workers   job notes and the sheet      todos   the shared list, gate answers
//   artifacts  artifacts and rooms            ref       the library                  usage   cost and flow
//   ui         the view, diagrams, explorer   memory    memory topics                mesh    membrane (external <-> threads)
//   room       the organs' room (organization)
// TZ: the instance's time zone, for day boundaries and stamps: LOG_TZ, else config system.tz, else the machine's.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bootstrapConfig, conf } from "./config.ts";
import { logHome, tilde } from "./places.ts";

export const MAIN = 1;
export const ROLES = ["log", "workers", "todos", "artifacts", "ref", "usage", "ui", "memory", "mesh", "room"] as const;
export type OrganRole = (typeof ROLES)[number];
// Explicit allowlist of organ roles granted shared todo write access (HAS_TODO / sharedList.threads).
// Any new organ added to ROLES starts with zero auto-granted tools by default (fail-closed) unless explicitly added here;
// non-allowlisted organs (e.g. mesh) and MCP send-allowlisted threads stay excluded and actively stripped via NO_TODO.
export const TODO_ORGAN_ROLES = new Set<OrganRole>([
	"log",
	"workers",
	"todos",
	"artifacts",
	"ref",
	"usage",
	"ui",
	"memory",
	"room",
]);
export const readOrgans = (home = logHome()): Record<string, number> => {
	bootstrapConfig(home);
	const out: Record<string, number> = {};
	for (const r of ROLES) {
		const id = conf(`organs.${r}` as const, home);
		if (Number.isInteger(id) && id > 0) out[r] = id;
	}
	return out;
};
const ROLE_LABELS: Record<string, string> = { log: "Log", ui: "UI", room: "Log room", ref: "Library", mesh: "Mesh" };
export const organNamesFor = (organs: Record<string, number>): Record<number, string> => ({
	[MAIN]: "main",
	...Object.fromEntries(
		ROLES.filter((r) => organs[r]).map((r) => [organs[r], ROLE_LABELS[r] ?? r[0].toUpperCase() + r.slice(1)]),
	),
});
// Non-main thread IDs listed in any external MCP client's send allowlist (<home>/mcp-grants.json).
export const readMcpSendThreads = (home = logHome()): Set<number> => {
	const out = new Set<number>();
	const file = join(home, "mcp-grants.json");
	if (!existsSync(file)) return out;
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
		const rows: unknown[] = Array.isArray(parsed)
			? parsed
			: parsed && typeof parsed === "object" && Array.isArray((parsed as { grants?: unknown }).grants)
				? (parsed as { grants: unknown[] }).grants
				: parsed && typeof parsed === "object"
					? Object.values(parsed as Record<string, unknown>)
					: [];
		for (const row of rows) {
			if (!row || typeof row !== "object") continue;
			const send = (row as { send?: unknown }).send;
			if (!Array.isArray(send)) continue;
			for (const id of send) {
				const n = Number(id);
				if (Number.isInteger(n) && n > 0 && n !== MAIN) out.add(n);
			}
		}
	} catch {}
	return out;
};
export const membraneThreadsFor = (organs: Record<string, number>, mcpSend?: ReadonlySet<number>): Set<number> => {
	const out = new Set<number>();
	for (const [r, id] of Object.entries(organs)) {
		if (!TODO_ORGAN_ROLES.has(r as OrganRole) && Number.isInteger(id) && id > 0 && id !== MAIN) out.add(id);
	}
	if (mcpSend) for (const id of mcpSend) if (Number.isInteger(id) && id > 0 && id !== MAIN) out.add(id);
	return out;
};
export const todoOrganThreadsFor = (organs: Record<string, number>, blocked?: ReadonlySet<number>): Set<number> => {
	const excluded = blocked ?? membraneThreadsFor(organs);
	const out = new Set<number>();
	for (const r of TODO_ORGAN_ROLES) {
		const id = organs[r];
		if (id !== undefined && Number.isInteger(id) && id > 0 && !excluded.has(id)) out.add(id);
	}
	return out;
};
export const ORGANS = readOrgans(logHome());
export const ORGAN_THREADS = new Set(ROLES.map((r) => ORGANS[r]).filter((id) => id !== undefined));
export const MEMBRANE_THREADS = membraneThreadsFor(ORGANS, readMcpSendThreads(logHome()));
export const TODO_ORGAN_THREADS = todoOrganThreadsFor(ORGANS, MEMBRANE_THREADS);
// Each organ thread's name, by id (the main chat too), for reports.
export const ORGAN_NAMES: Record<number, string> = organNamesFor(ORGANS);
export const TZ = process.env.LOG_TZ || conf("system.tz") || Intl.DateTimeFormat().resolvedOptions().timeZone;
// SQLite's 'localtime' (usage/views.sql) and Date's local methods follow the process's zone, so it is the instance's.
process.env.TZ = TZ;
// The instance's day: YYYY-MM-DD for a time, and the ms its midnight starts (daylight saving included).
export const localDay = (t = Date.now()) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
export const dayStartMs = (day: string): number => {
	const [y, m, d] = day.split("-").map(Number), guess = Date.UTC(y, m - 1, d);
	const off = (t: number) => t - Date.parse(new Date(t).toLocaleString("en-US", { timeZone: TZ, hourCycle: "h23" }) + " UTC");
	return guess + off(guess + off(guess));
};
// The view's copy, put into index.html as window.__log before the app runs.
export const instanceScript = () => `<script>window.__log=${JSON.stringify({ organs: ORGANS, tz: TZ, places: { library: tilde("library"), ref: tilde("library"), artifacts: tilde("artifacts") } })}</script>`;
