import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildReviewPacket,
	checkMomentsReviewDaily,
	compactMomentsReview,
	evaluateMomentsReview,
	markMomentsReviewed,
	readMomentsMeta,
	shocksFromDays,
	type DayTotal,
} from "./moments-review.ts";

const atNoon = (ymd: string): number => new Date(`${ymd}T12:00:00Z`).getTime();

const mkTempHome = (): { home: string; cleanup: () => void } => {
	const home = mkdtempSync(join(tmpdir(), "log-moments-review-"));
	return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
};

describe("moments daily & weekly freshness review", () => {
	it("reports fresh when moments cover recent shocks and daily + weekly reviews are current", () => {
		const now = atNoon("2026-12-27");
		const days = [
			{ date: "2026-12-25", total: 40 },
			{ date: "2026-12-26", total: 140 },
			{ date: "2026-12-27", total: 50 },
		];
		const shocks = [{ date: "2026-12-26", total: 140, median: 40, ratio: 3.5 }];
		const moments = [{ date: "2026-12-26", title: "Big launch", kind: "build" }];
		const meta = { lastDailyReview: "2026-12-27", lastWeeklyReview: "2026-12-25" };

		const s = evaluateMomentsReview({ days, shocks, moments, meta, now });
		assert.equal(s.status, "fresh");
		assert.equal(s.dailyDue, false);
		assert.equal(s.weeklyDue, false);
		assert.equal(s.unlabelledShockCount, 0);
		assert.deepEqual(s.reasons, []);
	});

	it("flags unlabelled recent shocks, deduplicates unchanged daily alerts, and clears on review", () => {
		const { home, cleanup } = mkTempHome();
		try {
			const now = atNoon("2026-12-27");
			const days = [
				{ date: "2026-12-24", total: 30 },
				{ date: "2026-12-25", total: 120 },
				{ date: "2026-12-26", total: 145 },
				{ date: "2026-12-27", total: 45 },
			];
			const shocks = [
				{ date: "2026-12-25", total: 120, median: 30, ratio: 4.0 },
				{ date: "2026-12-26", total: 145, median: 30, ratio: 4.8 },
			];
			const moments = [{ date: "2026-12-20", title: "Older event", kind: "build" }];

			const first = checkMomentsReviewDaily({ days, shocks, moments, home, now });
			assert.equal(first.summary.status, "stale");
			assert.equal(first.summary.dailyDue, true);
			assert.equal(first.summary.weeklyDue, true);
			assert.equal(first.summary.unlabelledShockCount, 2);
			assert.equal(first.deduplicated, false);
			assert.ok(first.note && first.note.includes("2026-12-25") && first.note.includes("2026-12-26"));

			// Second run with no new evidence deduplicates instead of looping.
			const second = checkMomentsReviewDaily({ days, shocks, moments, home, now });
			assert.equal(second.deduplicated, true);
			assert.equal(second.note, null);

			// Stamping weekly+daily review clears both daily and weekly due flags.
			markMomentsReviewed({ weekly: true, now, home });
			const meta = readMomentsMeta(home);
			assert.equal(meta.lastDailyReview, "2026-12-27");
			assert.equal(meta.lastWeeklyReview, "2026-12-27");

			const third = checkMomentsReviewDaily({ days, shocks, moments, home, now });
			assert.equal(third.summary.status, "fresh");
			assert.equal(third.summary.dailyDue, false);
			assert.equal(third.summary.weeklyDue, false);
			assert.equal(third.note, null);
		} finally {
			cleanup();
		}
	});

	it("fires weekly consolidation review after 7 days and detects crowded weeks", () => {
		const { home, cleanup } = mkTempHome();
		try {
			markMomentsReviewed({ weekly: true, now: atNoon("2026-12-20"), home });
			// Mark daily reviewed on Dec 27 without stamping weekly.
			markMomentsReviewed({ weekly: false, now: atNoon("2026-12-27"), home });

			const moments = [
				{ date: "2026-12-21", title: "M1" },
				{ date: "2026-12-22", title: "M2" },
				{ date: "2026-12-23", title: "M3" },
				{ date: "2026-12-24", title: "M4" },
				{ date: "2026-12-25", title: "M5" },
				{ date: "2026-12-27", title: "M6" },
			];
			const days = [{ date: "2026-12-27", total: 20 }];
			const res = checkMomentsReviewDaily({ days, shocks: [], moments, home, now: atNoon("2026-12-27") });
			assert.equal(res.summary.dailyDue, false);
			assert.equal(res.summary.weeklyDue, true);
			assert.equal(res.summary.status, "weekly-due");
			assert.equal(res.summary.crowdedWeeks.length, 1);
			assert.equal(res.summary.crowdedWeeks[0].week, "2026-12-21");
			assert.equal(res.summary.crowdedWeeks[0].count, 6);
			assert.ok(res.note && res.note.includes("Crowded weeks") && res.note.includes("--weekly"));
		} finally {
			cleanup();
		}
	});

	it("computes shocksFromDays and compact review packet cleanly", () => {
		const { home, cleanup } = mkTempHome();
		try {
			const days: DayTotal[] = [
				{ date: "2026-12-20", total: 20, threads: { "1": 15, "2": 5 } },
				{ date: "2026-12-21", total: 22, threads: { "1": 22 } },
				{ date: "2026-12-22", total: 18, threads: { "1": 18 } },
				{ date: "2026-12-23", total: 95, claudeCode: { total: 12 }, threads: { "1": 60, "3": 35 } },
			];
			const shocks = shocksFromDays(days);
			assert.equal(shocks.length, 1);
			assert.equal(shocks[0].date, "2026-12-23");
			assert.ok(shocks[0].ratio >= 4.5);

			const packet = buildReviewPacket({
				days,
				shocks,
				titles: { "1": "main", "3": "Usage" },
				moments: [{ date: "2026-12-20", title: "Start" }],
				home,
				now: atNoon("2026-12-23"),
				windowDays: 7,
			});
			assert.equal(packet.recentDays.length, 4);
			const shockDay = packet.recentDays.find((d) => d.date === "2026-12-23");
			assert.equal(shockDay?.isShock, true);
			assert.equal(shockDay?.hasMoment, false);
			assert.equal(shockDay?.totalUsd, 107);
			assert.equal(shockDay?.topThreads[0].title, "main");

			const compact = compactMomentsReview(packet.summary);
			assert.equal(compact.unlabelledShockCount, 1);
			assert.equal(compact.dailyDue, true);
		} finally {
			cleanup();
		}
	});
});
