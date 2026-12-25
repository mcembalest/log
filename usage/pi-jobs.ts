// Non-Claude-Code worker jobs (Gemini Helium/Neon via pi) write no Claude Code transcript under ~/.claude/projects,
// so cc-call never sees them. Read their recorded job usage directly so costhistory, overview and SQL views stay whole.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { geminiWorkerModelId, isGeminiWorkerModel } from "../harness/drivers.ts";

export interface PiWorkerJob {
	id: string;
	name: string;
	at: number;
	model: string;
	account: "ap" | "personal";
	calls: number;
	cost: number;
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
	thread: number | null;
	cwd: string;
}

export const isPiWorkerJob = (j: any): boolean => Boolean(j && isGeminiWorkerModel(j.model));

export const piWorkerJobAt = (j: any): number => Number(j?.end || j?.start || j?.set || 0);

export const readPiWorkerJobs = (
	jobsDir: string,
	{ from = -Infinity, to = Infinity }: { from?: number; to?: number } = {},
): PiWorkerJob[] => {
	if (!jobsDir || !existsSync(jobsDir)) return [];
	let files: string[];
	try {
		files = readdirSync(jobsDir).filter((f) => f.endsWith(".json"));
	} catch {
		return [];
	}
	const out: PiWorkerJob[] = [];
	for (const f of files) {
		let j: any;
		try {
			j = JSON.parse(readFileSync(`${jobsDir}/${f}`, "utf8"));
		} catch {
			continue;
		}
		if (!isPiWorkerJob(j)) continue;
		const cost = Number(j.usage?.cost ?? j.progress?.cost ?? 0);
		if (!(cost > 0)) continue;
		const at = piWorkerJobAt(j);
		if (!(at >= from && at < to)) continue;
		out.push({
			id: String(j.id ?? f.replace(/\.json$/, "")),
			name: String(j.name ?? j.brief ?? j.id ?? f),
			at,
			model: geminiWorkerModelId(j.model),
			account: j.account === "personal" ? "personal" : "ap",
			calls: Math.max(1, Number(j.usage?.calls ?? j.progress?.turns ?? 1)),
			cost,
			tokens: {
				input: Number(j.usage?.input ?? 0),
				output: Number(j.usage?.output ?? 0),
				cacheRead: Number(j.usage?.cacheRead ?? 0),
				cacheWrite: Number(j.usage?.cacheWrite ?? 0),
			},
			thread: j.from ? Number(j.from) || null : null,
			cwd: String(j.cwd ?? ""),
		});
	}
	return out.sort((a, b) => a.at - b.at);
};
