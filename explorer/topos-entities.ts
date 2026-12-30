// GET /api/explorer/topos: the one list of devices, accounts, organs and threads behind every Topos view. Organigram,
// Timeweave and Timewire read names, order and membership from here, so none of them can know something the others don't.
import { readInstanceMesh, readMcpClients } from "../server/mesh-stream.ts";
import { organNamesFor, readOrgans } from "../server/organs.ts";
import type { ToposEntities, ToposOrgan, ToposSource, ToposThread } from "../web/src/components/explorer/topos-types.ts";
import { DEVICE_REF, eventIndexFor } from "./event-index.ts";

type Item = { id: number; title?: string; home?: number | null };

/** Kinds of device told apart by name, most specific first. A name that fits none is a device of its own. */
const DEVICE_KINDS = [
	{ id: "recorder", label: "Voice recorder", re: /\brecorder\b/i },
	{ id: "tablet", label: "Tablet", re: /\b(ipad|tablet)\b/i },
	{ id: "phone", label: "Phone", re: /(iphone|android|pixel|\bphone\b)/i },
	{ id: "laptop", label: "Laptop", re: /(macbook|laptop|notebook|thinkpad)/i },
	// A message from the host itself arrives without an address, which Log records as "Mac (menu bar)".
	{ id: "host", label: "Host", re: /(\(menu bar\)|\bmini\b|\bimac\b|mac studio|\bserver\b|\bhost\b|\bdesktop\b)/i },
] as const;
const UNNAMED = { id: "unnamed", label: "Unnamed device" };
const ADDRESS = /^[\d.:a-f]+$/i;

const kindOf = (text: string) => DEVICE_KINDS.find((k) => k.re.test(text));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

type Source = Omit<ToposSource, "total" | "lastAt" | "hours">;
type Route = NonNullable<ToposSource["routes"]>[number];

/** The built-in Log web gateway every browser and the host itself reach Log through, as Organigram draws it. */
const WEB_ROUTE: Route = { to: "web:log", kind: "web" };

/** Where a configured device's messages go before they reach a thread: Log web, or the accounts it signs in to. */
export const routesOf = (
	links: ReadonlyArray<{ to: string; kind: string }>,
	accounts: ReadonlyArray<{ id: string; clientId?: string }>,
): Route[] => {
	const out: Route[] = [];
	const seen = new Set<string>();
	const add = (r: Route) => {
		if (seen.has(r.to)) return;
		seen.add(r.to);
		out.push(r);
	};
	for (const lk of links) {
		if (lk.kind === "direct" || lk.kind === "pwa" || lk.to === "log-web") add({ ...WEB_ROUTE });
		else if (lk.kind === "device") {
			const a = accounts.find((x) => x.id === lk.to || x.clientId === lk.to);
			if (a) add({ to: `app:${a.clientId ?? a.id}`, kind: "account" });
		}
	}
	return out;
};

export type SourceBook = {
	sources: Source[];
	/** The key of whoever `ref` names ("app:<grant>" or "dev:<name as sent>"), or the ref itself when it is a thread. */
	keyOf: (ref: string) => string;
	/** Adds a source for a ref nothing configured covers. */
	meet: (ref: string) => string;
};

/** Configured devices and accounts, then grants nobody labelled. `meet` adds the ones only the history knows. */
export const sourceBook = (home?: string): SourceBook => {
	const mesh = home ? readInstanceMesh(home) : {};
	const grants = home ? readMcpClients(home) : [];
	const devices = (mesh.devices ?? []).map((d) => ({
		source: {
			key: `device:${d.id}`,
			kind: "device",
			label: d.label,
			...(d.sub ? { sub: d.sub } : {}),
			status: "active",
			configId: d.id,
			routes: routesOf(d.links ?? [], mesh.accounts ?? []),
		} satisfies Source,
		name: d.label.toLowerCase(),
		// Its own name decides; the longer texts only when the name says nothing.
		kind: [d.label, d.id, d.sub, d.role].map((t) => kindOf(t ?? "")?.id).find(Boolean),
	}));
	const granted = new Set(grants.map((g) => g.id));
	const accounts: Source[] = (mesh.accounts ?? []).map((a) => ({
		key: `app:${a.clientId ?? a.id}`,
		kind: "account",
		label: a.label,
		...(a.sub ? { sub: a.sub } : {}),
		status: a.kind === "host" ? "host" : granted.has(a.clientId ?? a.id) ? "active" : "unconnected",
		configId: a.id,
	}));
	const known = new Set(accounts.map((a) => a.key));
	for (const g of grants) if (!known.has(`app:${g.id}`)) accounts.push({ key: `app:${g.id}`, kind: "account", label: g.id, status: "active" });

	const sources: Source[] = [...devices.map((d) => d.source), ...accounts];
	const byKey = new Map(sources.map((s) => [s.key, s]));
	const resolve = (ref: string): Source | undefined => {
		if (!ref.startsWith(DEVICE_REF)) return byKey.get(ref) ?? (ref.startsWith("app:") ? { key: ref, kind: "account", label: ref.slice(4), status: "past" } : undefined);
		const name = ref.slice(DEVICE_REF.length).trim();
		const exact = devices.find((d) => d.name === name.toLowerCase());
		if (exact) return exact.source;
		const kind = kindOf(name);
		const like = kind && devices.find((d) => d.kind === kind.id);
		if (like) return like.source;
		const as = kind ?? (!name || ADDRESS.test(name) ? UNNAMED : { id: slug(name) || UNNAMED.id, label: name });
		return { key: `device:${as.id}`, kind: "device", label: as.label, status: "active", routes: [{ ...WEB_ROUTE }] };
	};
	const seen = new Map<string, Source | undefined>();
	const once = (ref: string) => {
		if (!seen.has(ref)) seen.set(ref, resolve(ref));
		return seen.get(ref);
	};
	return {
		sources,
		keyOf: (ref) => once(ref)?.key ?? ref,
		meet: (ref) => {
			const s = once(ref);
			if (s && !byKey.has(s.key)) {
				byKey.set(s.key, s);
				sources.push(s);
			}
			return s?.key ?? ref;
		},
	};
};

/** Organs in role order, without the room they share: that is a folder, not an organ. */
export const organList = (organs: Record<string, number>): ToposOrgan[] => {
	const names = organNamesFor(organs);
	return Object.entries(organs).flatMap(([role, id]) => (role === "room" ? [] : [{ role, id, label: names[id] ?? role }]));
};

/** Every catalogued thread under one name. An organ goes by its organ name and the main chat is Main, in every view. */
export const catalogue = ({ rooms, items, organs, root }: { rooms: readonly Item[]; items: readonly Item[]; organs: readonly ToposOrgan[]; root: number }): Map<number, Omit<ToposThread, "total">> => {
	const organ = new Map(organs.map((o) => [o.id, o]));
	const roomIds = new Set([root, ...rooms.map((r) => r.id)]);
	const out = new Map<number, Omit<ToposThread, "total">>([[root, { id: root, title: "Main", home: null, room: true }]]);
	const put = (i: Item, room: boolean) => {
		if (out.has(i.id)) return;
		const o = organ.get(i.id);
		out.set(i.id, {
			id: i.id,
			title: o?.label ?? i.title ?? `#${i.id}`,
			home: i.home != null && i.home !== i.id && roomIds.has(i.home) ? i.home : root,
			room,
			...(o ? { organ: o.role } : {}),
		});
	};
	for (const r of rooms) put(r, true);
	for (const i of items) put(i, false);
	return out;
};

export const toposEntities = async ({
	dbPath,
	home,
	rooms,
	items,
	root = 1,
	organs: organIds = home ? readOrgans(home) : {},
	now = Date.now(),
	indexFile,
}: {
	dbPath: string;
	home?: string;
	rooms: readonly Item[];
	items: readonly Item[];
	root?: number;
	organs?: Record<string, number>;
	now?: number;
	indexFile?: string;
}): Promise<ToposEntities> => {
	const index = eventIndexFor(dbPath, root, indexFile);
	await index.follow();
	const book = sourceBook(home);
	const sent = new Map<string, Map<number, number>>();
	const last = new Map<string, number>();
	const rows = index.db
		.prepare("SELECT from_ref AS ref, at / 3600000 AS hour, count(*) AS n, max(at) AS last FROM links WHERE from_ref GLOB '[a-z]*' GROUP BY from_ref, hour ORDER BY hour")
		.all() as Array<{ ref: string; hour: number; n: number; last: number }>;
	for (const r of rows) {
		const key = book.meet(r.ref);
		let hours = sent.get(key);
		if (!hours) sent.set(key, (hours = new Map()));
		hours.set(Number(r.hour), (hours.get(Number(r.hour)) ?? 0) + Number(r.n));
		last.set(key, Math.max(last.get(key) ?? 0, Number(r.last)));
	}
	const sources = book.sources.map((s): ToposSource => {
		const hours = [...(sent.get(s.key) ?? [])];
		return { ...s, total: hours.reduce((n, [, c]) => n + c, 0), lastAt: last.get(s.key) ?? null, hours: hours.flat() };
	});
	const rank = (s: ToposSource) => (s.kind === "account" ? 2 : Number(s.key === `device:${UNNAMED.id}`));
	sources.sort((a, b) => rank(a) - rank(b));

	const organs = organList(organIds);
	const threads = new Map<number, ToposThread>();
	for (const [id, t] of catalogue({ rooms, items, organs, root })) threads.set(id, { ...t, total: 0 });
	for (const r of index.db.prepare("SELECT thread, sum(received + written) AS n FROM hours GROUP BY thread ORDER BY thread").all()) {
		const id = Number(r.thread);
		const t = threads.get(id);
		if (t) t.total = Number(r.n);
		else threads.set(id, { id, title: `#${id}`, home: null, room: false, deleted: true, total: Number(r.n) });
	}
	return { at: now, root, sources, organs, ...(organIds.room ? { organRoom: organIds.room } : {}), threads: [...threads.values()] };
};
