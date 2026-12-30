// Global activity control: declarative room/thread muting (`activity.mutedRooms`, `activity.mutedThreads` in
// server/config.ts) plus the unified hierarchical snapshot of every scheduled watcher, plugin and nightly job.
// Muting a room cascades to every descendant subroom and artifact's scheduled listeners without touching individual
// listener rows or blocking manual messages / explicit wakes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { allPluginsListed, conf, PLUGIN_OPTIONS } from "./config.ts";
import type { PluginKind, PluginManifest } from "./plugins.ts";
import { logHome } from "./home.ts";
import { uiPrefs } from "./installation.ts";

export interface RoomRef {
	id: number;
	title: string;
	home?: number | null;
}
export interface ArtifactRef {
	id: number;
	title: string;
	home?: number | null;
	type?: string;
}
export interface WorkspaceTree {
	root: number;
	rooms: RoomRef[];
	artifacts: ArtifactRef[];
}
export interface WatcherRef {
	id: number;
	thread: number;
	name: string;
	source: string;
	every: number;
	cap: number;
	paused: number;
	last_run: number | null;
}
export interface ActivityWatcher {
	id: number;
	thread: number;
	name: string;
	source: string;
	every: number;
	cap: number;
	on: boolean;
	effective: boolean;
	capped: boolean;
	last: number | null;
	runs7d: number;
}
export interface ActivityNode {
	id: number;
	title: string;
	kind: "main" | "room" | "artifact";
	parent: number | null;
	mutedSelf: boolean;
	mutedBy: number | null;
	mutedByTitle: string | null;
	watchers: ActivityWatcher[];
	activeWatchers: number;
	totalWatchers: number;
	runs7d: number;
	children: ActivityNode[];
}
// One plugin as the activity view shows it. `kind` and `required` appear when it comes from a registered manifest.
export interface ActivityPlugin {
	id: string;
	label: string;
	on: boolean;
	kind?: PluginKind;
	required?: boolean;
}
export interface ActivitySnapshot {
	mutedRooms: number[];
	mutedThreads: number[];
	focusRooms: string[];
	activeWatchers: number;
	totalWatchers: number;
	runs7d: number;
	plugins: ActivityPlugin[];
	nightly: { on: boolean; time: string; model: string; account: string; jobs: string[] };
	tree: ActivityNode[];
}

const WEEK_MS = 7 * 86_400_000;

const parentMap = (tree: WorkspaceTree) => {
	const map = new Map<number, { id: number; title: string; parent: number | null; kind: "main" | "room" | "artifact" }>();
	map.set(tree.root, { id: tree.root, title: "Main chat", parent: null, kind: "main" });
	for (const r of tree.rooms) {
		if (r.id === tree.root) continue;
		map.set(r.id, { id: r.id, title: r.title, parent: r.home ?? tree.root, kind: "room" });
	}
	for (const a of tree.artifacts) {
		map.set(a.id, { id: a.id, title: a.title, parent: a.home ?? tree.root, kind: "artifact" });
	}
	return map;
};

// All ancestor IDs of `id` starting with `id` itself up to root (cycle-safe).
export const ancestorsOf = (id: number, tree: WorkspaceTree): number[] => {
	const nodes = parentMap(tree);
	const out: number[] = [];
	const seen = new Set<number>();
	let cur: number | null | undefined = id;
	while (cur != null && !seen.has(cur)) {
		seen.add(cur);
		out.push(cur);
		cur = nodes.get(cur)?.parent ?? null;
	}
	return out;
};

export interface MuteState {
	muted: boolean;
	by?: "room" | "thread";
	roomId?: number;
}

export const isThreadMuted = (threadId: number, tree: WorkspaceTree, home = logHome()): MuteState => {
	const mutedThreads = conf("activity.mutedThreads", home);
	if (mutedThreads.includes(threadId)) return { muted: true, by: "thread" };
	const mutedRooms = new Set(conf("activity.mutedRooms", home));
	if (!mutedRooms.size) return { muted: false };
	for (const anc of ancestorsOf(threadId, tree)) {
		if (mutedRooms.has(anc)) return { muted: true, by: "room", roomId: anc };
	}
	return { muted: false };
};

const readRuns7d = (home: string, now = Date.now()): Map<number, number> => {
	const out = new Map<number, number>();
	const p = join(home, "log.sqlite");
	if (!existsSync(p)) return out;
	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(p, { readOnly: true });
		const rows = db.prepare("SELECT listener, COUNT(*) AS n FROM listener_runs WHERE matched = 1 AND at >= ? GROUP BY listener").all(now - WEEK_MS) as { listener: number; n: number }[];
		for (const r of rows) out.set(Number(r.listener), Number(r.n));
	} catch {
		// Fresh or test DB without listener_runs yet.
	} finally {
		db?.close();
	}
	return out;
};

export const buildActivitySnapshot = ({
	home = logHome(),
	tree,
	watchers,
	plugins,
	now = Date.now(),
}: {
	home?: string;
	tree: WorkspaceTree;
	watchers: WatcherRef[];
	// The registered plugins (plugins.ts manifests()); without any, the bundled PLUGIN_OPTIONS stand in.
	plugins?: readonly PluginManifest[];
	now?: number;
}): ActivitySnapshot => {
	const mutedRooms = conf("activity.mutedRooms", home);
	const mutedThreads = conf("activity.mutedThreads", home);
	const mutedRoomSet = new Set(mutedRooms);
	const mutedThreadSet = new Set(mutedThreads);
	const runsByListener = readRuns7d(home, now);
	const meta = parentMap(tree);

	// Group watchers by thread ID.
	const byThread = new Map<number, WatcherRef[]>();
	for (const w of watchers) {
		const list = byThread.get(w.thread);
		if (list) list.push(w);
		else byThread.set(w.thread, [w]);
	}

	// Keep every room, plus main, plus every artifact that has a watcher or is explicitly muted.
	const keep = new Set<number>([tree.root]);
	for (const r of tree.rooms) keep.add(r.id);
	for (const id of [...byThread.keys(), ...mutedRooms, ...mutedThreads]) {
		for (const anc of ancestorsOf(id, tree)) keep.add(anc);
	}

	// Build node map & child links.
	const nodes = new Map<number, ActivityNode>();
	for (const id of keep) {
		const info = meta.get(id) ?? { id, title: `Thread ${id}`, parent: tree.root, kind: "artifact" as const };
		const ancs = ancestorsOf(id, tree);
		const inhRoom = ancs.slice(1).find((a) => mutedRoomSet.has(a)) ?? null;
		const mutedSelf = info.kind === "room" ? mutedRoomSet.has(id) : mutedThreadSet.has(id);
		const effectivelyMuted = mutedSelf || inhRoom !== null;
		const ownWatchers: ActivityWatcher[] = (byThread.get(id) ?? []).map((w) => ({
			id: w.id,
			thread: w.thread,
			name: w.name,
			source: w.source,
			every: w.every,
			cap: w.cap,
			on: !w.paused,
			effective: !w.paused && !effectivelyMuted,
			capped: w.paused === 2,
			last: w.last_run,
			runs7d: runsByListener.get(w.id) ?? 0,
		}));
		nodes.set(id, {
			id,
			title: info.title,
			kind: info.kind,
			parent: info.parent,
			mutedSelf,
			mutedBy: inhRoom,
			mutedByTitle: inhRoom != null ? (meta.get(inhRoom)?.title ?? `Room ${inhRoom}`) : null,
			watchers: ownWatchers,
			activeWatchers: 0,
			totalWatchers: 0,
			runs7d: 0,
			children: [],
		});
	}

	const roots: ActivityNode[] = [];
	for (const n of nodes.values()) {
		if (n.id === tree.root || n.parent === tree.root || n.parent == null || !nodes.has(n.parent)) {
			// Put top-level rooms and Main chat side-by-side at root of the Activity tree.
			if (n.id === tree.root || n.kind === "room") roots.push(n);
			else nodes.get(tree.root)?.children.push(n);
		} else {
			nodes.get(n.parent)!.children.push(n);
		}
	}

	const roll = (n: ActivityNode): void => {
		for (const c of n.children) roll(c);
		n.children.sort((a, b) => Number(a.kind !== "room") - Number(b.kind !== "room") || b.totalWatchers - a.totalWatchers || a.title.localeCompare(b.title));
		n.activeWatchers = n.watchers.filter((w) => w.effective).length + n.children.reduce((s, c) => s + c.activeWatchers, 0);
		n.totalWatchers = n.watchers.length + n.children.reduce((s, c) => s + c.totalWatchers, 0);
		n.runs7d = n.watchers.reduce((s, w) => s + w.runs7d, 0) + n.children.reduce((s, c) => s + c.runs7d, 0);
	};
	for (const r of roots) roll(r);
	roots.sort((a, b) => Number(a.kind !== "main") - Number(b.kind !== "main") || b.activeWatchers - a.activeWatchers || b.totalWatchers - a.totalWatchers || a.title.localeCompare(b.title));

	const listed = conf("system.plugins", home);
	const enabledPlugins = new Set(listed.map((s) => String(s).trim().toLowerCase()));
	const everyPlugin = allPluginsListed(listed);
	return {
		mutedRooms,
		mutedThreads,
		focusRooms: [...uiPrefs.focusRooms],
		activeWatchers: roots.reduce((s, r) => s + r.activeWatchers, 0),
		totalWatchers: roots.reduce((s, r) => s + r.totalWatchers, 0),
		runs7d: roots.reduce((s, r) => s + r.runs7d, 0),
		plugins: plugins?.length
			? plugins.map((m) => ({
				id: m.name,
				label: m.ui?.label ?? m.name,
				on: m.required || everyPlugin || enabledPlugins.has(m.name.toLowerCase()),
				...(m.kind !== undefined && { kind: m.kind }),
				required: !!m.required,
			}))
			: Object.entries(PLUGIN_OPTIONS).map(([id, label]) => ({ id, label, on: enabledPlugins.has(id) })),
		nightly: {
			on: conf("nightly.on", home),
			time: conf("nightly.time", home),
			model: conf("nightly.model", home),
			account: conf("nightly.account", home),
			jobs: conf("nightly.jobs", home),
		},
		tree: roots,
	};
};
