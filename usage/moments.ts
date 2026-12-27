// The Lifetime chart's moments are records (log_state store "moments", one per date; costhistory.ts reads them), so the
// Usage thread edits them here, not in a file. Usage:
//   bun usage/moments.ts add <date> <title> [--kind life|build|tool|shock] [--note <text>]   (refuses a date that is there)
//   bun usage/moments.ts set <date> <title> [--kind ...] [--note ...]                        (add or replace)
//   bun usage/moments.ts rm <date>
//   bun usage/moments.ts list
//   bun usage/moments.ts review [--days 14] [--json]                                         (daily/weekly freshness packet)
//   bun usage/moments.ts reviewed [--weekly]                                                 (stamp daily or weekly review)
// <date> is ISO (YYYY-MM-DD, or with a time: 2030-01-02T20:50) and is the record's key. LOG_HOME picks the home.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logHome } from "../server/places.ts";
import { entries, get, set, stateDb } from "../server/state.ts";
import { dailyCost } from "./costhistory.ts";
import { buildReviewPacket, markMomentsReviewed } from "./moments-review.ts";

type Moment = { date: string; title: string; kind?: string; note?: string };
const KINDS = ["life", "build", "tool", "shock"];
const args = process.argv.slice(2);
const has = (k: string): boolean => {
	const i = args.indexOf(k);
	if (i < 0) return false;
	args.splice(i, 1);
	return true;
};
const opt = (k: string): string | undefined => {
	const i = args.indexOf(k);
	return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const kind = opt("--kind");
const note = opt("--note");
const daysOpt = opt("--days");
const weekly = has("--weekly");
const asJson = has("--json");
const [cmd, date, title] = args;
const die = (m: string): never => {
	console.error(`moments: ${m}`);
	process.exit(2);
};

if (cmd === "list") {
	for (const [, m] of entries("moments") as Array<[string, Moment]>) console.log(`${m.date}  ${m.kind ?? "-"}  ${m.title}`);
} else if ((cmd === "add" || cmd === "set") && date && title) {
	if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(date)) die(`date must be YYYY-MM-DD or YYYY-MM-DDTHH:MM, got ${date}`);
	if (kind && !KINDS.includes(kind)) die(`kind must be one of ${KINDS.join("|")}`);
	if (cmd === "add" && get("moments", date, undefined) !== undefined) die(`${date} is already a moment; use set to replace it`);
	set("moments", date, { date, title, ...(kind ? { kind } : {}), ...(note ? { note } : {}) });
	markMomentsReviewed({ weekly: false });
	console.log(`moments: ${cmd} ${date} ${title}`);
} else if (cmd === "rm" && date) {
	const r = stateDb().prepare("DELETE FROM log_state WHERE store = 'moments' AND key = ?").run(date);
	if (!r.changes) die(`no moment at ${date}`);
	markMomentsReviewed({ weekly: false });
	console.log(`moments: rm ${date}`);
} else if (cmd === "reviewed") {
	const meta = markMomentsReviewed({ weekly });
	console.log(`moments: reviewed ${weekly ? "weekly+daily" : "daily"} (${meta.lastDailyReview})`);
} else if (cmd === "review") {
	const home = logHome();
	const repoDir = join(dirname(fileURLToPath(import.meta.url)), "..");
	const windowDays = Math.max(1, Math.min(90, Number(daysOpt ?? 14) || 14));
	const moments = (entries("moments", home) as Array<[string, Moment]>).map(([, m]) => m);
	const life = dailyCost({
		dbPath: `${home}/log.sqlite`,
		telemetryPath: `${home}/telemetry.sqlite`,
		jobsDir: `${home}/jobs`,
		moments,
		configHome: home,
		by: "day",
	});
	const packet = buildReviewPacket({
		days: life.days,
		shocks: life.shocks,
		titles: life.titles,
		moments,
		home,
		repoDir,
		windowDays,
	});
	if (asJson) {
		console.log(JSON.stringify(packet, null, 2));
	} else {
		const { summary, recentDays } = packet;
		console.log(`Moments review: ${summary.status} (today ${summary.today})`);
		console.log(
			`  latest moment: ${summary.latestMoment ?? "none"}${summary.daysSinceMoment !== null ? ` (${summary.daysSinceMoment}d ago)` : ""} · daily reviewed: ${summary.lastDailyReview ?? "never"} · weekly reviewed: ${summary.lastWeeklyReview ?? "never"}`,
		);
		if (summary.reasons.length) {
			for (const r of summary.reasons) console.log(`  - ${r}`);
		} else {
			console.log("  - up to date");
		}
		if (summary.crowdedWeeks.length) {
			console.log(`  crowded weeks: ${summary.crowdedWeeks.map((w) => `${w.week} (${w.count})`).join(", ")}`);
		}
		console.log(`\nLast ${recentDays.length} days:`);
		for (const d of recentDays) {
			const flags = [d.isShock ? "SHOCK" : "", d.hasMoment ? "moment" : ""].filter(Boolean).join(",");
			const top = d.topThreads.map((t) => `${t.title} $${t.usd}`).join(", ");
			console.log(`  ${d.date}  $${d.totalUsd.toFixed(0).padStart(3)} (th $${d.threadsUsd.toFixed(0)}, cc $${d.ccUsd.toFixed(0)})  ${String(d.commitCount).padStart(2)} commits  [${flags || "-"}]  ${top}`);
		}
	}
} else {
	die("usage: bun usage/moments.ts add|set <date> <title> [--kind k] [--note n] | rm <date> | list | review [--days N] [--json] | reviewed [--weekly]");
}
