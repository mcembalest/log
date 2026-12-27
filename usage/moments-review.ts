// Daily and weekly freshness review for the Lifetime timeline's named moments.
// Pure evaluator + log_state ("moments-meta") tracking so Usage detects unlabelled
// spend jumps and weekly consolidation windows without looping identical reminders.
import { execFileSync } from "node:child_process";
import { dayStartMs, localDay } from "../server/organs.ts";
import { logHome } from "../server/places.ts";
import { entries, get, set } from "../server/state.ts";

const DAY_MS = 86_400_000;
const RECENT_SHOCK_WINDOW_DAYS = 14;
const DAILY_GAP_DAYS = 2;
const STALE_GAP_DAYS = 4;
const WEEKLY_REVIEW_DAYS = 7;
const CROWDED_WEEK_THRESHOLD = 5;
const SHOCK_RATIO = 2.5;
const MIN_SHOCK_USD = 1;

const median = (xs: number[]): number => {
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const shocksFromDays = (days: readonly DayTotal[], windowDays = 14): ShockDay[] => {
	const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
	const shocks: ShockDay[] = [];
	sorted.forEach((d, i) => {
		const before = sorted
			.slice(Math.max(0, i - windowDays), i)
			.map((x) => x.total ?? 0)
			.filter((x) => x > 0);
		if (!before.length || (d.total ?? 0) < MIN_SHOCK_USD) return;
		const m = median(before);
		if (m > 0 && d.total > SHOCK_RATIO * m) {
			shocks.push({
				date: d.date.slice(0, 10),
				total: Math.round(d.total * 100) / 100,
				median: Math.round(m * 100) / 100,
				ratio: Math.round((d.total / m) * 10) / 10,
			});
		}
	});
	return shocks;
};

export interface MomentEntry {
	date: string;
	title: string;
	kind?: string;
	note?: string;
}

export interface DayTotal {
	date: string;
	total: number;
	claudeCode?: { total?: number };
	threads?: Record<string, number>;
}

export interface ShockDay {
	date: string;
	total: number;
	median: number;
	ratio: number;
}

export interface MomentsReviewMeta {
	lastDailyReview?: string;
	lastWeeklyReview?: string;
	lastDailyAt?: number;
	lastWeeklyAt?: number;
	lastSignalDigest?: string;
	lastSignalAt?: number;
}

export type MomentsReviewStatus = "fresh" | "daily-due" | "weekly-due" | "stale";

export interface CrowdedWeek {
	week: string;
	count: number;
	dates: string[];
}

export interface MomentsReviewSummary {
	status: MomentsReviewStatus;
	today: string;
	latestMoment: string | null;
	daysSinceMoment: number | null;
	unlabelledShocks: ShockDay[];
	recentUnlabelledShocks: ShockDay[];
	unlabelledShockCount: number;
	crowdedWeeks: CrowdedWeek[];
	lastDailyReview: string | null;
	lastWeeklyReview: string | null;
	daysSinceDailyReview: number | null;
	daysSinceWeeklyReview: number | null;
	dailyDue: boolean;
	weeklyDue: boolean;
	reasons: string[];
	digest: string;
}

export interface CompactMomentsReview {
	status: MomentsReviewStatus;
	latestMoment: string | null;
	daysSinceMoment: number | null;
	unlabelledShockCount: number;
	lastDailyReview: string | null;
	lastWeeklyReview: string | null;
	dailyDue: boolean;
	weeklyDue: boolean;
}

const dayNumber = (ymd: string): number => {
	const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
	return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / DAY_MS);
};

const dayDiff = (fromYmd: string, toYmd: string): number => dayNumber(toYmd) - dayNumber(fromYmd);

const weekStartYmd = (ymd: string): string => {
	const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
	const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
	const dow = (dt.getUTCDay() + 6) % 7; // Monday = 0
	dt.setUTCDate(dt.getUTCDate() - dow);
	return dt.toISOString().slice(0, 10);
};

const dayCombinedTotal = (d: DayTotal): number => (d.total ?? 0) + (d.claudeCode?.total ?? 0);

export const evaluateMomentsReview = ({
	days,
	shocks,
	moments,
	meta,
	now = Date.now(),
}: {
	days: readonly DayTotal[];
	shocks: readonly ShockDay[];
	moments: readonly MomentEntry[];
	meta?: MomentsReviewMeta | null;
	now?: number;
}): MomentsReviewSummary => {
	const today = localDay(now);
	const momentDays = new Set<string>();
	const weekBuckets = new Map<string, string[]>();
	let latestMoment: string | null = null;

	for (const m of moments) {
		if (!m || typeof m.date !== "string" || m.date.length < 10) continue;
		const day = m.date.slice(0, 10);
		momentDays.add(day);
		if (latestMoment === null || day > latestMoment) latestMoment = day;
		const wk = weekStartYmd(day);
		const list = weekBuckets.get(wk);
		if (list) list.push(day);
		else weekBuckets.set(wk, [day]);
	}

	const unlabelledShocks = shocks
		.filter((s) => s && typeof s.date === "string" && !momentDays.has(s.date.slice(0, 10)))
		.sort((a, b) => a.date.localeCompare(b.date));

	const recentUnlabelledShocks = unlabelledShocks.filter((s) => {
		const age = dayDiff(s.date.slice(0, 10), today);
		return age >= 0 && age <= RECENT_SHOCK_WINDOW_DAYS;
	});

	const crowdedWeeks: CrowdedWeek[] = [...weekBuckets.entries()]
		.filter(([, dates]) => dates.length >= CROWDED_WEEK_THRESHOLD)
		.map(([week, dates]) => ({ week, count: dates.length, dates: [...dates].sort() }))
		.sort((a, b) => a.week.localeCompare(b.week));

	const lastDailyReview = meta?.lastDailyReview ?? null;
	const lastWeeklyReview = meta?.lastWeeklyReview ?? null;
	const daysSinceMoment = latestMoment ? Math.max(0, dayDiff(latestMoment, today)) : null;
	const daysSinceDailyReview = lastDailyReview ? Math.max(0, dayDiff(lastDailyReview, today)) : null;
	const daysSinceWeeklyReview = lastWeeklyReview ? Math.max(0, dayDiff(lastWeeklyReview, today)) : null;

	// Count active days after the latest moment so completely quiet stretches don't trigger noise.
	const activeDaysAfterLatest = days.filter((d) => {
		const day = d.date.slice(0, 10);
		if (latestMoment && day <= latestMoment) return false;
		return dayCombinedTotal(d) > 0;
	}).length;

	// Once today's daily review is recorded, only a shock newer than that review re-opens dailyDue today.
	const unreviewedRecentShocks = recentUnlabelledShocks.filter(
		(s) => !lastDailyReview || s.date.slice(0, 10) > lastDailyReview,
	);
	const reviewedToday = daysSinceDailyReview === 0;
	const dailyGapTripped =
		!reviewedToday &&
		activeDaysAfterLatest > 0 &&
		(daysSinceMoment === null || daysSinceMoment >= DAILY_GAP_DAYS);
	const dailyDue = unreviewedRecentShocks.length > 0 || dailyGapTripped;
	const weeklyDue = daysSinceWeeklyReview === null || daysSinceWeeklyReview >= WEEKLY_REVIEW_DAYS;

	const reasons: string[] = [];
	if (unreviewedRecentShocks.length > 0) {
		const list = unreviewedRecentShocks.map((s) => `${s.date} ($${Math.round(s.total)}, ${s.ratio}×)`).join(", ");
		reasons.push(`${unreviewedRecentShocks.length} unlabelled recent spike${unreviewedRecentShocks.length === 1 ? "" : "s"}: ${list}`);
	}
	if (dailyGapTripped) {
		reasons.push(
			latestMoment
				? `newest moment is ${latestMoment} (${daysSinceMoment}d ago across ${activeDaysAfterLatest} active day${activeDaysAfterLatest === 1 ? "" : "s"})`
				: "no moments recorded yet",
		);
	}
	if (weeklyDue) {
		reasons.push(
			lastWeeklyReview
				? `weekly timeline review due (last ${lastWeeklyReview}, ${daysSinceWeeklyReview}d ago)`
				: "weekly timeline review has never been stamped",
		);
	}

	let status: MomentsReviewStatus = "fresh";
	if (unreviewedRecentShocks.length >= 2 || (dailyGapTripped && (daysSinceMoment ?? STALE_GAP_DAYS) >= STALE_GAP_DAYS)) {
		status = "stale";
	} else if (dailyDue) {
		status = "daily-due";
	} else if (weeklyDue) {
		status = "weekly-due";
	}

	const digest = JSON.stringify({
		dailyDue,
		weeklyDue,
		shocks: unreviewedRecentShocks.map((s) => s.date),
		latestMoment,
		weeklyStamp: lastWeeklyReview ?? "never",
		activeGap: dailyGapTripped ? activeDaysAfterLatest : 0,
	});

	return {
		status,
		today,
		latestMoment,
		daysSinceMoment,
		unlabelledShocks,
		recentUnlabelledShocks: unreviewedRecentShocks,
		unlabelledShockCount: unreviewedRecentShocks.length,
		crowdedWeeks,
		lastDailyReview,
		lastWeeklyReview,
		daysSinceDailyReview,
		daysSinceWeeklyReview,
		dailyDue,
		weeklyDue,
		reasons,
		digest,
	};
};

export const compactMomentsReview = (summary: MomentsReviewSummary): CompactMomentsReview => ({
	status: summary.status,
	latestMoment: summary.latestMoment,
	daysSinceMoment: summary.daysSinceMoment,
	unlabelledShockCount: summary.unlabelledShockCount,
	lastDailyReview: summary.lastDailyReview,
	lastWeeklyReview: summary.lastWeeklyReview,
	dailyDue: summary.dailyDue,
	weeklyDue: summary.weeklyDue,
});

export const readMomentsMeta = (home = logHome()): MomentsReviewMeta =>
	(get("moments-meta", "status", {}, home) as MomentsReviewMeta | undefined) ?? {};

export const markMomentsReviewed = ({
	weekly = false,
	now = Date.now(),
	home = logHome(),
}: {
	weekly?: boolean;
	now?: number;
	home?: string;
} = {}): MomentsReviewMeta => {
	const today = localDay(now);
	const prev = readMomentsMeta(home);
	const next: MomentsReviewMeta = {
		...prev,
		lastDailyReview: today,
		lastDailyAt: now,
		...(weekly ? { lastWeeklyReview: today, lastWeeklyAt: now } : {}),
	};
	delete next.lastSignalDigest;
	delete next.lastSignalAt;
	set("moments-meta", "status", next, home);
	return next;
};

export const recordMomentsSignal = ({
	digest,
	now = Date.now(),
	home = logHome(),
}: {
	digest: string;
	now?: number;
	home?: string;
}): MomentsReviewMeta => {
	const prev = readMomentsMeta(home);
	const next: MomentsReviewMeta = {
		...prev,
		lastSignalDigest: digest,
		lastSignalAt: now,
	};
	set("moments-meta", "status", next, home);
	return next;
};

export const formatMomentsReviewNote = (summary: MomentsReviewSummary): string | null => {
	if (!summary.dailyDue && !summary.weeklyDue) return null;
	const parts: string[] = [];
	const cadence = summary.dailyDue && summary.weeklyDue ? "daily + weekly" : summary.weeklyDue ? "weekly" : "daily";
	parts.push(`Moments ${cadence} review due (${summary.reasons.join("; ")}).`);
	if (summary.weeklyDue && summary.crowdedWeeks.length) {
		const dense = summary.crowdedWeeks.map((w) => `${w.week} (${w.count})`).join(", ");
		parts.push(`Crowded weeks to consider consolidating: ${dense}.`);
	}
	parts.push(
		summary.weeklyDue
			? "Run `bun usage/moments.ts review` to refresh/prune the timeline, then `bun usage/moments.ts reviewed --weekly`."
			: "Run `bun usage/moments.ts review` to annotate jumps or `bun usage/moments.ts reviewed` if no new event is needed.",
	);
	return parts.join(" ");
};

const readMomentsList = (home = logHome()): MomentEntry[] =>
	(entries("moments", home) as Array<[string, MomentEntry]>).map(([, m]) => m);

const gitCommitsByDay = (repoDir: string, sinceYmd: string): Map<string, string[]> => {
	const out = new Map<string, string[]>();
	try {
		const raw = execFileSync(
			"git",
			["-C", repoDir, "log", `--since=${sinceYmd} 00:00:00`, "--date=short", "--format=%ad\t%s"],
			{ encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] },
		);
		for (const line of raw.split("\n")) {
			if (!line) continue;
			const tab = line.indexOf("\t");
			if (tab < 0) continue;
			const day = line.slice(0, tab);
			const subject = line.slice(tab + 1);
			const list = out.get(day);
			if (list) list.push(subject);
			else out.set(day, [subject]);
		}
	} catch {
		// Non-git or unavailable repo: omit commit hints cleanly.
	}
	return out;
};

export const checkMomentsReviewDaily = ({
	days,
	shocks,
	moments,
	home = logHome(),
	now = Date.now(),
	dry = false,
}: {
	days: readonly DayTotal[];
	shocks: readonly ShockDay[];
	moments?: readonly MomentEntry[];
	home?: string;
	now?: number;
	dry?: boolean;
}): { summary: MomentsReviewSummary; note: string | null; deduplicated: boolean } => {
	const meta = readMomentsMeta(home);
	const summary = evaluateMomentsReview({
		days,
		shocks,
		moments: moments ?? readMomentsList(home),
		meta,
		now,
	});
	const rawNote = formatMomentsReviewNote(summary);
	if (!rawNote) return { summary, note: null, deduplicated: false };
	if (meta.lastSignalDigest === summary.digest) {
		return { summary, note: null, deduplicated: true };
	}
	if (!dry) recordMomentsSignal({ digest: summary.digest, now, home });
	return { summary, note: rawNote, deduplicated: false };
};

export interface ReviewDayPacket {
	date: string;
	threadsUsd: number;
	ccUsd: number;
	totalUsd: number;
	isShock: boolean;
	hasMoment: boolean;
	topThreads: Array<{ title: string; usd: number }>;
	commitCount: number;
	sampleCommits: string[];
}

export const buildReviewPacket = ({
	days,
	shocks,
	titles = {},
	moments,
	home = logHome(),
	repoDir,
	windowDays = 14,
	now = Date.now(),
}: {
	days: readonly DayTotal[];
	shocks: readonly ShockDay[];
	titles?: Record<string, string>;
	moments?: readonly MomentEntry[];
	home?: string;
	repoDir?: string;
	windowDays?: number;
	now?: number;
}): { summary: MomentsReviewSummary; recentDays: ReviewDayPacket[] } => {
	const list = moments ?? readMomentsList(home);
	const meta = readMomentsMeta(home);
	const summary = evaluateMomentsReview({ days, shocks, moments: list, meta, now });
	const momentDays = new Set(list.map((m) => m.date.slice(0, 10)));
	const shockDays = new Set(shocks.map((s) => s.date.slice(0, 10)));
	const sinceMs = dayStartMs(localDay(now)) - Math.max(1, windowDays - 1) * DAY_MS;
	const sinceYmd = localDay(sinceMs);
	const commits = repoDir ? gitCommitsByDay(repoDir, sinceYmd) : new Map<string, string[]>();

	const recentDays: ReviewDayPacket[] = days
		.filter((d) => d.date.slice(0, 10) >= sinceYmd)
		.map((d) => {
			const date = d.date.slice(0, 10);
			const threadsUsd = Math.round((d.total ?? 0) * 100) / 100;
			const ccUsd = Math.round((d.claudeCode?.total ?? 0) * 100) / 100;
			const topThreads = Object.entries(d.threads ?? {})
				.sort((a, b) => b[1] - a[1])
				.slice(0, 3)
				.map(([id, usd]) => ({ title: titles[id] ?? id, usd: Math.round(usd * 100) / 100 }));
			const dayCommits = commits.get(date) ?? [];
			return {
				date,
				threadsUsd,
				ccUsd,
				totalUsd: Math.round((threadsUsd + ccUsd) * 100) / 100,
				isShock: shockDays.has(date),
				hasMoment: momentDays.has(date),
				topThreads,
				commitCount: dayCommits.length,
				sampleCommits: dayCommits.slice(0, 4),
			};
		});

	return { summary, recentDays };
};
