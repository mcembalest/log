// Unified non-secret policy read model (for GET /api/config) and cybernetic evidence hook
// (GET /api/config/evidence + POST /api/config/evidence/viewport) linking real viewport telemetry,
// recent usage/stall signals, host custodian vitals (custodian.ts), and concrete reviewable config.json diff proposals.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readQuotaPressure } from "../workers/capacity.ts";
import { readSnapshots, usageReport } from "../usage/cost.ts";
import { conf, type Group, type Path } from "./config.ts";
import { custodianEvidenceSnapshot, type CustodianEvidence } from "./custodian.ts";
import { configHttp } from "./config-http.ts";
import { readMcpClients } from "./mesh-stream.ts";
import { getDoc, setDoc } from "./state.ts";

export type PolicyWatcherRow = {
	id: number;
	thread: number;
	name: string;
	source: string;
	every: number;
	cap: number;
	paused: number;
	last_run: number | null;
};

export type McpPolicyClient = {
	id: string;
	tier: "principal-admin" | "scoped";
	allThreads: boolean;
	allSend: boolean;
	threadCount: number;
	sendCount: number;
	readOnly: boolean;
	threads: number[];
	send: number[];
};

export type PolicyReadModel = {
	mcp: {
		file: string;
		exists: boolean;
		counts: { total: number; principalAdmin: number; scoped: number; readOnly: number };
		clients: McpPolicyClient[];
	};
	listeners: {
		counts: { total: number; active: number; paused: number; capped: number };
		caps: { perThread: number; dailyDefault: number; keepDays: number };
		bySource: Record<string, number>;
		schedules: Array<{
			id: number;
			thread: number;
			title?: string;
			name: string;
			source: string;
			everySec: number;
			cap: number;
			status: "active" | "paused" | "capped";
			lastRun: number | null;
		}>;
	};
};

// Strictly non-secret read model of external policy stores (mcp-grants.json + listeners table).
// Reuses mesh-stream's redacting reader: never reads or emits tokens, hashes, or webhook secrets.
export const buildPolicySummary = ({
	home,
	watchers,
	threadTitle,
}: {
	home: string;
	watchers: readonly PolicyWatcherRow[];
	threadTitle?: (id: number) => string | undefined;
}): PolicyReadModel => {
	const mcpFile = join(home, "mcp-grants.json");
	const mcpExists = existsSync(mcpFile);
	const rawClients = readMcpClients(home);
	const clients: McpPolicyClient[] = rawClients.map((c) => {
		const tier = c.tier === "principal-admin" ? "principal-admin" : "scoped";
		const allThreads = Boolean(c.allThreads);
		const allSend = Boolean(c.allSend);
		return {
			id: c.id,
			tier,
			allThreads,
			allSend,
			threadCount: allThreads ? -1 : c.threads.length,
			sendCount: allSend ? -1 : c.send.length,
			readOnly: Boolean(c.readOnly),
			threads: allThreads ? [] : [...c.threads],
			send: allSend ? [] : [...c.send],
		};
	});

	let active = 0;
	let paused = 0;
	let capped = 0;
	const bySource: Record<string, number> = {};
	const schedules = watchers.map((w) => {
		const status: "active" | "paused" | "capped" = w.paused === 2 ? "capped" : w.paused ? "paused" : "active";
		if (status === "active") active++;
		else if (status === "capped") capped++;
		else paused++;
		bySource[w.source] = (bySource[w.source] ?? 0) + 1;
		const title = threadTitle?.(w.thread);
		return {
			id: w.id,
			thread: w.thread,
			...(title ? { title } : {}),
			name: w.name,
			source: w.source,
			everySec: w.every,
			cap: w.cap,
			status,
			lastRun: w.last_run,
		};
	});

	return {
		mcp: {
			file: mcpFile,
			exists: mcpExists,
			counts: {
				total: clients.length,
				principalAdmin: clients.filter((c) => c.tier === "principal-admin").length,
				scoped: clients.filter((c) => c.tier === "scoped").length,
				readOnly: clients.filter((c) => c.readOnly).length,
			},
			clients,
		},
		listeners: {
			counts: { total: watchers.length, active, paused, capped },
			caps: {
				perThread: conf("limits.listenersPerThread", home),
				dailyDefault: conf("limits.listenerDailyCap", home),
				keepDays: conf("limits.listenerKeepDays", home),
			},
			bySource,
			schedules,
		},
	};
};

// ---- Viewport telemetry ring buffer (stored in log_state, zero PII) ----

const VIEWPORT_STATE_KEY = "config.evidence.viewports";
const MAX_VIEWPORT_SAMPLES = 200;
const COALESCE_WINDOW_MS = 60_000;
const SURFACE_RE = /^[a-z0-9_-]{1,32}$/i;

export type ViewportSample = {
	at: number;
	w: number;
	h: number;
	dpr?: number;
	surface?: string;
	mobile?: boolean;
};

export type Quantiles = { min: number; p10: number; p50: number; p90: number; max: number };

const clampInt = (v: unknown, min: number, max: number): number | undefined => {
	if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
	const n = Math.round(v);
	return n >= min && n <= max ? n : undefined;
};

export const normalizeViewportSample = (raw: unknown, now = Date.now()): ViewportSample | undefined => {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const w = clampInt(r.w, 200, 8000);
	const h = clampInt(r.h, 200, 8000);
	if (w === undefined || h === undefined) return undefined;
	const dprRaw = typeof r.dpr === "number" && Number.isFinite(r.dpr) ? Math.round(r.dpr * 100) / 100 : undefined;
	const dpr = dprRaw !== undefined && dprRaw >= 0.5 && dprRaw <= 6 ? dprRaw : undefined;
	const surface = typeof r.surface === "string" && SURFACE_RE.test(r.surface.trim()) ? r.surface.trim().toLowerCase() : undefined;
	const mobile = typeof r.mobile === "boolean" ? r.mobile : w < 640;
	const at = typeof r.at === "number" && Number.isFinite(r.at) && r.at > 0 ? Math.min(Math.round(r.at), now + 60_000) : now;
	return { at, w, h, ...(dpr !== undefined && { dpr }), ...(surface && { surface }), mobile };
};

export const readViewportSamples = (home: string): ViewportSample[] => {
	try {
		const raw = getDoc(VIEWPORT_STATE_KEY, [], home);
		if (!Array.isArray(raw)) return [];
		return raw.filter((s): s is ViewportSample => Boolean(s && typeof s === "object" && typeof (s as ViewportSample).w === "number" && typeof (s as ViewportSample).h === "number"));
	} catch {
		return [];
	}
};

export const recordViewportSample = (
	home: string,
	raw: unknown,
	now = Date.now(),
): { ok: true; recorded: boolean; total: number } | { ok: false; error: string } => {
	const sample = normalizeViewportSample(raw, now);
	if (!sample) return { ok: false, error: "viewport sample requires finite w (200..8000) and h (200..8000)" };
	const existing = readViewportSamples(home);
	const last = existing.at(-1);
	if (
		last &&
		last.w === sample.w &&
		last.h === sample.h &&
		(last.surface ?? "") === (sample.surface ?? "") &&
		Math.abs(sample.at - last.at) < COALESCE_WINDOW_MS
	) {
		return { ok: true, recorded: false, total: existing.length };
	}
	const next = [...existing, sample].slice(-MAX_VIEWPORT_SAMPLES);
	setDoc(VIEWPORT_STATE_KEY, next, home);
	return { ok: true, recorded: true, total: next.length };
};

const quantiles = (xs: readonly number[]): Quantiles | null => {
	if (!xs.length) return null;
	const sorted = [...xs].sort((a, b) => a - b);
	const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
	return { min: sorted[0], p10: at(0.1), p50: at(0.5), p90: at(0.9), max: sorted[sorted.length - 1] };
};

const median = (xs: readonly number[]): number | null => {
	if (!xs.length) return null;
	const s = [...xs].sort((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

// ---- Cybernetic evidence snapshot + config diff proposals ----

export type EvidenceUsageInput = {
	totalUsd?: number | null;
	avgDailyUsd?: number | null;
	todayUsd?: number | null;
	medianDailyUsd?: number | null;
	spikeRatio?: number | null;
};

export type EvidenceStallsInput = {
	openTodos: number;
	openGates: number;
	stalledGoals: number;
	overduePrs: number;
};

export type ConfigProposal = {
	id: string;
	group: Group;
	title: string;
	reason: string;
	evidence: Record<string, number | string>;
	set: Partial<Record<Path, unknown>>;
};

// A non-mutating observation that needs no config change (proposals are for config diffs): it names what was seen and
// what would act on it, and nothing here acts.
export type EvidenceDiagnostic = {
	id: string;
	severity: "info" | "warn" | "critical";
	title: string;
	reason: string;
	evidence: Record<string, number | string>;
};

export type ConfigEvidenceSnapshot = {
	at: number;
	windowDays: number;
	viewport: {
		samples: number;
		classes: { phone: number; tablet: number; desktop: number; wide: number };
		widths: Quantiles | null;
		heights: Quantiles | null;
		surfaces: Record<string, { samples: number; p50W: number; p50H: number }>;
		recent: ViewportSample[];
	};
	usage: {
		windowDays: number;
		totalUsd: number | null;
		avgDailyUsd: number | null;
		todayUsd: number | null;
		medianDailyUsd: number | null;
		spikeRatio: number | null;
		alertUsd: number;
		compactAt: number;
		maxQuotaUtilPct: number;
		hotQuotaProviders: string[];
	};
	stalls: {
		openTodos: number;
		openGates: number;
		gateLimit: number;
		stalledGoals: number;
		overduePrs: number;
		policy: {
			motionDecayHours: number;
			reviewWindowHours: number;
			stallHours: number;
			prOverdueHours: number;
		};
	};
	current: {
		visual: {
			preset: string;
			density: string;
			scale: number;
			radius: number;
			hairline: number;
			geometry: {
				minLaneW: number;
				laneGap: number;
				maxBoardW: number;
				maxChatW: number;
				railW: number;
				composerPad: number;
			};
		};
	};
	/** Host custodian vitals (counts only), or null when they couldn't be sampled. */
	custodian: CustodianEvidence | null;
	diagnostics: EvidenceDiagnostic[];
	proposals: ConfigProposal[];
};

const safeCustodian = (home: string, now: number): CustodianEvidence | null => {
	try {
		return custodianEvidenceSnapshot(home, { now });
	} catch {
		return null;
	}
};

export const custodianDiagnostics = (c: CustodianEvidence | null): EvidenceDiagnostic[] => {
	if (!c) return [];
	const out: EvidenceDiagnostic[] = [];
	if (c.pressure === "shedding" || c.pressure === "critical") {
		out.push({
			id: "custodian-pressure",
			severity: c.pressure === "critical" ? "critical" : "warn",
			title: `Host is ${c.pressure}: daily background rounds are deferred`,
			reason: `${c.shedReason ?? `host ${c.pressure}`}. Listeners hold due daily rounds until pressure drops; nothing is changed.`,
			evidence: { pressure: c.pressure, loadPerCore: c.loadPerCore, ...(c.diskFreePct !== null ? { diskFreePct: c.diskFreePct } : {}) },
		});
	}
	if (c.orphanCount > 0) {
		out.push({
			id: "custodian-orphans",
			severity: "warn",
			title: `${c.orphanCount} orphaned Log test runner${c.orphanCount === 1 ? "" : "s"} on the host`,
			reason: "PPID-1 workers/runner.ts exec processes whose temp home is gone or stale. The watchdog's custodian reaps them on its next minute; this read reaps nothing.",
			evidence: { orphanCount: c.orphanCount, scratchSpillCount: c.scratchSpillCount, reapedPids24h: c.reapedLast24h.pids },
		});
	}
	return out;
};

const deriveUsageFromSnapshots = (home: string, windowDays: number, now: number): EvidenceUsageInput => {
	try {
		const snaps = readSnapshots(home);
		if (snaps.length < 2) return {};
		const latest = snaps.at(-1)!;
		const rep = usageReport(snaps.slice(0, -1), latest.models, now);
		const cutoff = now - windowDays * 86_400_000;
		const recentDays = rep.days.filter((d) => Date.parse(`${d.date}T12:00:00Z`) >= cutoff);
		if (!recentDays.length) return {};
		const totals = recentDays.map((d) => (typeof d.cost === "number" ? d.cost : Number((d.cost as { total?: number })?.total ?? 0)));
		const totalUsd = round2(totals.reduce((a, b) => a + b, 0));
		const avgDailyUsd = round2(totalUsd / totals.length);
		const todayUsd = round2(totals.at(-1) ?? 0);
		const baseline = totals.length > 1 ? totals.slice(0, -1) : totals;
		const med = median(baseline);
		const medianDailyUsd = med !== null ? round2(med) : null;
		const spikeRatio = med !== null && med > 0.01 ? round2(todayUsd / med) : null;
		return { totalUsd, avgDailyUsd, todayUsd, medianDailyUsd, spikeRatio };
	} catch {
		return {};
	}
};

export const buildConfigEvidence = ({
	home,
	days = configHttp.window.default,
	now = Date.now(),
	usage,
	stalls,
	custodian,
}: {
	home: string;
	days?: number;
	now?: number;
	usage?: EvidenceUsageInput;
	stalls?: EvidenceStallsInput;
	custodian?: CustodianEvidence | null;
}): ConfigEvidenceSnapshot => {
	const windowDays = Math.max(1, Math.min(configHttp.window.max, Math.round(days)));
	const cutoff = now - windowDays * 86_400_000;

	// 1. Viewport telemetry summary
	const samples = readViewportSamples(home).filter((s) => s.at >= cutoff);
	const classes = { phone: 0, tablet: 0, desktop: 0, wide: 0 };
	const bySurface = new Map<string, { ws: number[]; hs: number[] }>();
	for (const s of samples) {
		if (s.w < 640) classes.phone++;
		else if (s.w < 1024) classes.tablet++;
		else if (s.w < 1600) classes.desktop++;
		else classes.wide++;
		const surf = s.surface ?? "unknown";
		let entry = bySurface.get(surf);
		if (!entry) bySurface.set(surf, (entry = { ws: [], hs: [] }));
		entry.ws.push(s.w);
		entry.hs.push(s.h);
	}
	const widths = quantiles(samples.map((s) => s.w));
	const heights = quantiles(samples.map((s) => s.h));
	const surfaces: Record<string, { samples: number; p50W: number; p50H: number }> = {};
	for (const [k, v] of bySurface) {
		surfaces[k] = {
			samples: v.ws.length,
			p50W: Math.round(median(v.ws) ?? 0),
			p50H: Math.round(median(v.hs) ?? 0),
		};
	}

	// 2. Usage + quota signals
	const u = usage ?? deriveUsageFromSnapshots(home, windowDays, now);
	const hotQuotaProviders = Object.keys(readQuotaPressure(home, now));

	// 3. Stalls + todo policy signals
	const st: EvidenceStallsInput = stalls ?? { openTodos: 0, openGates: 0, stalledGoals: 0, overduePrs: 0 };
	const gateLimit = conf("limits.gates", home);
	const parkDays = conf("limits.parkDays", home);
	const alertUsd = conf("limits.alertUsd", home);
	const compactAt = conf("threads.compactAt", home);
	const maxQuotaUtilPct = conf("workers.maxQuotaUtilPct", home);

	const currentVisual = {
		preset: conf("visual.preset", home),
		density: conf("visual.density", home),
		scale: conf("visual.scale", home),
		radius: conf("visual.radius", home),
		hairline: conf("visual.hairline", home),
		geometry: {
			minLaneW: conf("visual.geometry.minLaneW", home),
			laneGap: conf("visual.geometry.laneGap", home),
			maxBoardW: conf("visual.geometry.maxBoardW", home),
			maxChatW: conf("visual.geometry.maxChatW", home),
			railW: conf("visual.geometry.railW", home),
			composerPad: conf("visual.geometry.composerPad", home),
		},
	};

	// 4. Deterministic reviewable config diff proposals (read-only; never auto-applied)
	const proposals: ConfigProposal[] = [];
	if (samples.length >= 5 && widths) {
		const wideShare = classes.wide / samples.length;
		const phoneShare = classes.phone / samples.length;
		const effBoardW = currentVisual.geometry.maxBoardW || 1440;
		if (wideShare >= 0.4 && widths.p90 >= 1720 && effBoardW <= 1440) {
			const targetBoardW = Math.min(2000, Math.round((widths.p90 - 120) / 40) * 40);
			if (targetBoardW > effBoardW) {
				proposals.push({
					id: "visual-widen-board",
					group: "visual",
					title: `Widen #todos/#topos board to ${targetBoardW}px for wide displays`,
					reason: `${Math.round(wideShare * 100)}% of recent sessions are >=1600px wide (p90=${widths.p90}px), while maxBoardW is capped at ${effBoardW}px.`,
					evidence: { samples: samples.length, wideSharePct: Math.round(wideShare * 100), p90W: widths.p90, currentMaxBoardW: effBoardW },
					set: { "visual.geometry.maxBoardW": targetBoardW },
				});
			}
		}
		if (phoneShare >= 0.45 && currentVisual.density === "spacious") {
			proposals.push({
				id: "visual-compact-mobile",
				group: "visual",
				title: "Tighten density to comfortable for high mobile share",
				reason: `${Math.round(phoneShare * 100)}% of recent sessions are phone-width (<640px) while visual.density is spacious.`,
				evidence: { samples: samples.length, phoneSharePct: Math.round(phoneShare * 100), p50W: widths.p50 },
				set: { "visual.density": "comfortable" },
			});
		}
	}
	if (st.openGates >= gateLimit && st.stalledGoals > 0) {
		proposals.push({
			id: "limits-gates-saturated",
			group: "limits",
			title: "Gate queue is saturated while goals are stalled",
			reason: `${st.openGates}/${gateLimit} decision gates are open alongside ${st.stalledGoals} stalled goal(s); shorter park window surfaces stale asks sooner.`,
			evidence: { openGates: st.openGates, gateLimit, stalledGoals: st.stalledGoals, parkDays },
			set: { "limits.parkDays": Math.max(3, Math.min(parkDays, 5)) },
		});
	}
	if (u.avgDailyUsd != null && u.avgDailyUsd > alertUsd && compactAt > 250_000) {
		proposals.push({
			id: "threads-compact-tighter",
			group: "threads",
			title: "Lower compaction threshold to curb daily spend",
			reason: `Average daily spend ($${u.avgDailyUsd}) exceeds alertUsd ($${alertUsd}) with compactAt=${compactAt}.`,
			evidence: { avgDailyUsd: u.avgDailyUsd, alertUsd, compactAt },
			set: { "threads.compactAt": Math.max(200_000, compactAt - 100_000) },
		});
	}

	// 5. Host custodian vitals + non-mutating diagnostics
	const cust = custodian !== undefined ? custodian : safeCustodian(home, now);

	return {
		at: now,
		windowDays,
		viewport: {
			samples: samples.length,
			classes,
			widths,
			heights,
			surfaces,
			recent: samples.slice(-12),
		},
		usage: {
			windowDays,
			totalUsd: u.totalUsd ?? null,
			avgDailyUsd: u.avgDailyUsd ?? null,
			todayUsd: u.todayUsd ?? null,
			medianDailyUsd: u.medianDailyUsd ?? null,
			spikeRatio: u.spikeRatio ?? null,
			alertUsd,
			compactAt,
			maxQuotaUtilPct,
			hotQuotaProviders,
		},
		stalls: {
			openTodos: st.openTodos,
			openGates: st.openGates,
			gateLimit,
			stalledGoals: st.stalledGoals,
			overduePrs: st.overduePrs,
			policy: {
				motionDecayHours: conf("limits.todoMotionDecayHours", home),
				reviewWindowHours: conf("limits.todoReviewWindowHours", home),
				stallHours: conf("limits.todoStallHours", home),
				prOverdueHours: conf("limits.prOverdueHours", home),
			},
		},
		current: { visual: currentVisual },
		custodian: cust,
		diagnostics: custodianDiagnostics(cust),
		proposals,
	};
};
