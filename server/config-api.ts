// The config over HTTP, for the contact card (web/src/components/settings) and anyone with the local token:
//   GET  /api/config       groups, every setting (its value, default, and who last changed it), newest generations, activity tree, and config.json mirror
//   GET  /api/config/file  standalone declarative JSON config (?all=1 includes defaults)
//   GET  /api/activity     hierarchical room/thread activity tree, 7d wakes, plugins and nightly routine
//   POST /api/config       {set: {path: value}} (null: back to default), {replace: {...}} (declarative file apply), or {to: n} (rollback)
//   POST /api/watchers     {id, on}  pauses or resumes one thread's watcher (listeners.ts), which is that thread's, not config
// Most settings are read where they are used, so a change needs nothing more; `effects` are the few that must also act.
import type { IncomingMessage, ServerResponse } from "node:http";
import { planChanged } from "../harness/agy.ts";
import { set as setState } from "./state.ts";
import { buildActivitySnapshot, type WorkspaceTree } from "./activity.ts";
import { type Ask, change, changesOf, config, configFile, exportConfig, GROUPS, generations, type Path, plan, SCHEMA, syncFile } from "./config.ts";

type Watcher = { id: number; thread: number; name: string; source: string; every: number; cap: number; paused: number; last_run: number | null };
type Options = {
	home: string;
	json: (req: IncomingMessage, res: ServerResponse, value: unknown) => void;
	body: (req: IncomingMessage) => Promise<string>;
	sender: (req: IncomingMessage) => Promise<string | undefined>;
	refuse: (set: Partial<Record<Path, unknown>>) => string | undefined; // why these can't be used yet
	effects: (paths: string[]) => Promise<void>; // the settings that changed, and the ones asked for
	picks: () => Promise<unknown>; // the models threads, workers and the night can run on (harness/drivers.ts)
	watchers: { all: () => Watcher[]; setPaused: (id: number, p: number) => unknown };
	threadTitle: (id: number) => string | undefined;
	tree?: () => WorkspaceTree;
};
const started = Date.now();
const SHOWN = 30;

export const configView = ({ home, watchers, threadTitle, tree }: Pick<Options, "home" | "watchers" | "threadTitle" | "tree">) => {
	const synced = syncFile(home);
	if (synced.error) console.log(`log: config sync skipped: ${synced.error}`);
	const gens = generations(home, 1000), values = config(home);
	const log = gens.map((g, i) => ({ n: g.n, at: g.at, by: g.by, why: g.why, changes: changesOf(g, gens[i + 1]) }));
	const allWatchers = watchers.all();
	return {
		file: configFile(home),
		declarative: exportConfig(home),
		groups: Object.entries(GROUPS).map(([id, g]) => ({ id, ...g })),
		settings: (Object.keys(SCHEMA) as Path[]).map((path) => {
			const { match: _, ...f } = SCHEMA[path] as (typeof SCHEMA)[Path] & { match?: RegExp };
			const last = log.find((g) => g.changes.some((c) => c.path === path));
			return { path, ...f, value: values[path], ...(last && { last: { n: last.n, at: last.at, by: last.by } }), ...("applies" in f && last && last.n > 1 && last.at > started && { waiting: true }) };
		}),
		generations: log.slice(0, SHOWN),
		watchers: allWatchers.map((w) => ({ id: w.id, thread: w.thread, title: threadTitle(w.thread), name: w.name, source: w.source, every: w.every, cap: w.cap, on: !w.paused, capped: w.paused === 2, last: w.last_run })),
		...(tree && { activity: buildActivitySnapshot({ home, tree: tree(), watchers: allWatchers }) }),
	};
};

export const configRoutes = (o: Options) => async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
	const no = (why: string) => (res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: why })), true);
	if (url.pathname === "/api/config/file" && req.method === "GET") {
		syncFile(o.home);
		return o.json(req, res, exportConfig(o.home, { full: url.searchParams.get("all") === "1" })), true;
	}
	if (url.pathname === "/api/activity" && req.method === "GET") {
		const tree = o.tree?.() ?? { root: 1, rooms: [], artifacts: [] };
		return o.json(req, res, buildActivitySnapshot({ home: o.home, tree, watchers: o.watchers.all() })), true;
	}
	if (url.pathname === "/api/config" && req.method === "GET") return o.json(req, res, { ...configView(o), picks: await o.picks() }), true;
	if (url.pathname === "/api/config" && req.method === "POST") {
		try {
			const { set, replace, to, why } = JSON.parse(await o.body(req));
			const ask: Ask = to !== undefined ? { to: Number(to) } : replace !== undefined ? { replace } : { set: set ?? {} };
			// Only what would change is vetted: a setting already on an account that signed out stays as it is.
			const refused = o.refuse(Object.fromEntries(plan(ask, o.home).changes.map((c) => [c.path, c.to])));
			if (refused) return no(refused);
			const changes = change(ask, (await o.sender(req)) ?? "a script", o.home, typeof why === "string" ? why.slice(0, 200) : undefined);
			for (const c of changes) console.log(`log: config ${c.path}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`);
			for (const c of changes) {
				// The cost views tell whose plan paid by these two records of when it switched.
				if (c.path === "threads.account") setState("anthropic", `switch:${Date.now()}`, { at: Date.now(), from: c.from, to: c.to }, o.home);
				if (c.path === "threads.neonPlan") planChanged(o.home, String(c.from), String(c.to));
			}
			await o.effects([...changes.map((c) => c.path), ...Object.keys(ask.set ?? {})]);
		} catch (e) {
			return no(e instanceof Error ? e.message : String(e));
		}
		return o.json(req, res, { ...configView(o), picks: await o.picks() }), true;
	}
	if (url.pathname === "/api/watchers" && req.method === "POST") {
		const { id, on } = JSON.parse(await o.body(req));
		if (!o.watchers.all().some((w) => w.id === id) || typeof on !== "boolean") return no("no such watcher");
		o.watchers.setPaused(id, on ? 0 : 1);
		console.log(`log: watcher ${id} ${on ? "resumed" : "paused"} from the contact card`);
		return o.json(req, res, { ...configView(o), picks: await o.picks() }), true;
	}
	return false;
};
