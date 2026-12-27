// How the user used the view, the last N days: the Usage thread runs this in its daily routine, from the
// events web/src/lib/use.ts records and use.ts appends to log_state "use" .
// What was opened and for how long, which controls were tapped, and which were on screen but never tapped, with the
// counts that back a proposal ("Pause/Drop/Split: 0 taps in 7 days, on screen in 14 todo opens").
// Usage: bun usage/use.ts [days, default 7] [--now ms]   (LOG_HOME picks the home)
import { lines } from "../server/state.ts";

type UseEvent = {
	t: number;
	dev?: string;
	ev: string;
	target?: string;
	where?: string;
	id?: string;
	ms?: number;
	seen?: string[];
	media?: {
		kind: "video" | "audio";
		action: "play" | "pause" | "ended" | "seek" | "heartbeat";
		pos?: number;
		dur?: number;
		rate?: number;
		muted?: boolean;
	};
};

const args = process.argv.slice(2);
const opt = (k: string): string | undefined => {
	const i = args.indexOf(k);
	return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const now = Number(opt("--now") ?? Date.now());
const days = Number(args[0] ?? 7);
const since = now - days * 86_400_000;

// Written within a day of its own time (use.ts refuses one further off), so `at` narrows the read.
const events = (lines("use", undefined, { after: since - 86_400_000 }) as UseEvent[]).filter((e) => e.t >= since && e.t <= now);
events.sort((a, b) => a.t - b.t);

const pad = (n: number): string => String(n).padStart(2, "0");
const ymd = (t: number): string => {
	const d = new Date(t);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const dur = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3_600_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const median = (xs: number[]): number | undefined => {
	const s = [...xs].sort((a, b) => a - b);
	return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : undefined;
};
const count = <T>(xs: T[], key: (x: T) => string): Array<[string, number]> => {
	const m = new Map<string, number>();
	for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
	return [...m].sort((a, b) => b[1] - a[1]);
};
const list = (pairs: Array<[string, number]>, n = 8): string =>
	pairs.slice(0, n).map(([k, v]) => `${k} ${v}`).join(", ") + (pairs.length > n ? `, and ${pairs.length - n} more` : "");
// Labels that carry a count ("Todos: 1 waiting on you") are grouped as one.
const norm = (l = ""): string => l.replace(/\d+/g, "N");
const kind = (target = ""): string => target.split("/")[0] || "?";

const out: string[] = [];
const of = (ev: string): UseEvent[] => events.filter((e) => e.ev === ev);
out.push(`# How the user used the view, ${ymd(since)} to ${ymd(now)} (${days} days): ${events.length} events`);
if (!events.length) {
	console.log(out.join("\n"));
	process.exit(0);
}
out.push(`Devices: ${list(count(events, (e) => e.dev ?? "?"))}. View shown: ${list(count(of("visible"), (e) => e.dev ?? "?"))} times.`);

// Opened, by kind, with time open (from the close events, which carry visible time).
out.push("", "## Opened (times · median open · total open)");
const opens = of("open");
const closes = of("close");
for (const [k, n] of count(opens, (e) => kind(e.target))) {
	const ms = closes.filter((e) => kind(e.target) === k).map((e) => e.ms ?? 0);
	const which = count(opens.filter((e) => kind(e.target) === k && Boolean(e.target?.includes("/"))), (e) => e.target ?? "?");
	const med = median(ms);
	const time = ms.length && med !== undefined ? ` · ${dur(med)} · ${dur(ms.reduce((a, b) => a + b, 0))}` : " · not closed yet";
	out.push(`${k.padEnd(10)} ${String(n).padStart(4)}${time}${which.length ? `  (${list(which, 5)})` : ""}`);
}
const notif = of("notif");
out.push(`Notifications opened: ${notif.length}${notif.length ? ` (${list(count(notif, (e) => e.target ?? "?"), 5)})` : ""}.`);

// Taps, by place.
const taps = of("tap");
out.push("", `## Tapped (${taps.length} taps)`);
for (const [where, n] of count(taps, (e) => e.where ?? "?")) {
	out.push(`${where.padEnd(10)} ${String(n).padStart(4)}: ${list(count(taps.filter((e) => (e.where ?? "?") === where), (e) => norm(e.target)), 10)}`);
}

// On screen, never tapped: each (place, label) a seen list had, against the taps on it.
const seen = new Map<string, number>();
for (const e of of("seen"))
	for (const l of e.seen ?? []) {
		const k = `${e.where}\u0000${norm(l)}`;
		seen.set(k, (seen.get(k) ?? 0) + 1);
	}
const tapped = new Set(taps.map((e) => `${e.where}\u0000${norm(e.target)}`));
const never = new Map<string, Array<[string, number]>>();
for (const [k, n] of seen) {
	if (tapped.has(k)) continue;
	const [where, label] = k.split("\u0000");
	let arr = never.get(where);
	if (!arr) {
		arr = [];
		never.set(where, arr);
	}
	arr.push([label, n]);
}
out.push("", `## On screen, never tapped in ${days} days (label: times it was on screen)`);
if (!never.size) out.push("Every control seen on screen was tapped at least once.");
for (const [where, ls] of [...never].sort((a, b) => Math.max(...b[1].map((x) => x[1])) - Math.max(...a[1].map((x) => x[1])))) {
	ls.sort((a, b) => b[1] - a[1]);
	out.push(`${where}: 0 taps for ${list(ls, 12)}`);
}

const mediaEvents = of("media");
if (mediaEvents.length) {
	const byTarget = new Map<string, { kind: string; plays: number; completes: number; ms: number; maxPct: number }>();
	for (const e of mediaEvents) {
		const target = e.target ?? "(media)";
		const kind = e.media?.kind ?? "video";
		const cur = byTarget.get(target) ?? { kind, plays: 0, completes: 0, ms: 0, maxPct: 0 };
		if (e.media?.action === "play") cur.plays += 1;
		if (e.media?.action === "ended") {
			cur.completes += 1;
			cur.maxPct = 100;
		}
		cur.ms += e.ms ?? 0;
		if (e.media?.dur && e.media.dur > 0 && e.media.pos !== undefined) {
			cur.maxPct = Math.max(cur.maxPct, Math.min(100, Math.round((100 * e.media.pos) / e.media.dur)));
		}
		byTarget.set(target, cur);
	}
	const totalMs = [...byTarget.values()].reduce((a, b) => a + b.ms, 0);
	const totalPlays = [...byTarget.values()].reduce((a, b) => a + b.plays, 0);
	out.push("", `## Media watched (${totalPlays} plays · ${dur(totalMs)} active playback across ${byTarget.size} items)`);
	for (const [target, m] of [...byTarget].sort((a, b) => b[1].ms - a[1].ms || b[1].plays - a[1].plays).slice(0, 12)) {
		out.push(`${m.kind.padEnd(6)} ${dur(m.ms).padStart(8)} · ${m.plays} plays · ${m.completes} done · max ${m.maxPct}%  ${target}`);
	}
}
console.log(out.join("\n"));
