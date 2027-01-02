// Notes left on a shared page (share/functions/api/feedback.ts) wait in a Workers KV namespace. Nothing polls them all day:
// startFeedback returns { tick, wake, stop }; wake(ms = 24 h) reads them now through the Cloudflare API (token: Keychain
// item log-cloudflare-token, read here and never logged) and again each `every` (5 min) until `ms` after the latest wake, then
// stops by itself. log.ts wakes it after a share's sync, at startup when a sync was within 24 h, and tick()s it when a share
// panel opens. A tick sends each artifact's new notes as ONE third-person message into its thread (tell), appends them to
// log_state "feedback" (state.ts) and deletes them from KV. Each note is also pushed onto the share's stack (sharing.ts:
// the share's `pending`) until a sync clears it; the stack is not re-told. Names: a share may carry names {email: "Full Name"}; else the address stands alone.
// A note left through a key link has {from: <label>, via: "key"} and no email; line() shows the label.
import { currentInstallation } from "../server/installation.ts";
import { readSecret } from "../server/secrets.ts";
import { appendAll, getDoc } from "../server/state.ts";

// Read at use time (never frozen at import), so the account follows the active installation profile.
const cloudflareAccountId = (home?: string): string => process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || currentInstallation(home).cloudflareAccount;

// The fields line() reads of a note. (Kept apart from the index signatures below: Omit<> over a type with
// `[k: string]: unknown` keeps only the index signature and drops every named field.)
type FeedbackFields = {
	note?: string;
	via?: string;
	from?: string;
	email?: string;
	block?: { text?: string };
};

export type FeedbackLineInput = FeedbackFields & {
	version?: number | string;
	[k: string]: unknown;
};

// A note as the shared page stores it in KV (its fields and whatever else it sent), and with its KV key.
type StoredNote = FeedbackFields & {
	artifact: string;
	at: number;
	version?: number;
	[k: string]: unknown;
};
export type FeedbackNote = StoredNote & { key: string };

export const line = (n: FeedbackLineInput, names: Record<string, string> = {}): string => {
	// a key link's note carries the link's label, not an email
	const who = n.via === "key" ? `${n.from} (key link)` : n.email && names[n.email] ? `${names[n.email]} <${n.email}>` : (n.email ?? "?");
	const q = (n.block?.text ?? "").replace(/\s+/g, " ");
	return `[feedback · ${who} · on ${n.version} · "${q.length > 120 ? `${q.slice(0, 120)}…` : q}"] ${n.note}`;
};

type FeedbackOpts = {
	home?: string;
	ns: string;
	tell: (artifact: number, text: string) => unknown | Promise<unknown>;
	stack?: { push: (artifact: string, list: FeedbackNote[]) => unknown };
	every?: number;
	api?: string;
	token?: string;
	fetchImpl?: typeof fetch;
};

// stack: sharing()'s handle (push, shares, touch).
export function startFeedback({ home, ns, tell, stack, every = 300_000, api: base = "https://api.cloudflare.com/client/v4", token, fetchImpl = fetch }: FeedbackOpts) {
	let busy = false;
	const tok = async (): Promise<string> => {
		const item = currentInstallation(home).cloudflareItem;
		const v = token ?? (await readSecret(item));
		if (!v) throw new Error(`missing secret ${item}`);
		return v;
	};
	const api = async (method: string, path: string): Promise<Response> => {
		const r = await fetchImpl(`${base}/accounts/${cloudflareAccountId(home)}/storage/kv/namespaces/${ns}${path}`, { method, headers: { Authorization: `Bearer ${await tok()}` } });
		return r;
	};
	const names = async (): Promise<Record<string, string>> => {
		try {
			const shares = getDoc("shares", {}, home) as Record<string, { names?: Record<string, string> }>;
			return Object.assign({}, ...Object.values(shares).map((s) => s.names ?? {})) as Record<string, string>;
		} catch {
			return {};
		}
	};
	async function tick(): Promise<number> {
		if (busy) return 0;
		busy = true;
		try {
			const l = (await (await api("GET", "/keys?prefix=note:&limit=100")).json()) as { success?: boolean; errors?: unknown; result?: Array<{ name: string }> };
			if (!l.success) throw new Error(`kv list: ${JSON.stringify(l.errors)}`);
			const notes: FeedbackNote[] = [];
			for (const k of l.result ?? []) {
				const r = await api("GET", `/values/${encodeURIComponent(k.name)}`);
				if (!r.ok) continue;
				try {
					notes.push({ key: k.name, ...((await r.json()) as StoredNote) });
				} catch {
					await api("DELETE", `/values/${encodeURIComponent(k.name)}`);
				}
			}
			const by = new Map<string, FeedbackNote[]>();
			for (const n of notes) by.set(n.artifact, [...(by.get(n.artifact) ?? []), n]);
			const nm = await names();
			let sent = 0;
			for (const [art, list] of by) {
				if (!/^\d+$/.test(art)) continue;
				list.sort((a, b) => a.at - b.at);
				const depth = await stack?.push(art, list); // before the tell: a retry after a failed tell finds them already stacked
				const text = list.map((n, i) => line(n, nm) + (typeof depth === "number" ? ` (stack: ${depth - list.length + i + 1})` : "")).join("\n");
				await tell(Number(art), text);
				appendAll(
					"feedback",
					list.map(({ key: _key, ...n }) => ({ ...n, delivered: Date.now() })),
					home,
				);
				for (const n of list) await api("DELETE", `/values/${encodeURIComponent(n.key)}`);
				sent += list.length;
			}
			return sent;
		} finally {
			busy = false;
		}
	}
	let timer: ReturnType<typeof setInterval> | null = null;
	let until = 0;
	const poll = (): void => {
		void tick().catch((e: unknown) => console.log("feedback:", e instanceof Error ? e.message : String(e)));
	};
	const stop = (): void => {
		if (timer !== null) clearInterval(timer);
		timer = null;
	};
	// Check now, then each `every` until `ms` after the latest wake.
	function wake(ms = 86_400_000): void {
		until = Date.now() + ms;
		poll();
		if (timer) return;
		timer = setInterval(() => (Date.now() >= until ? stop() : poll()), every);
		timer.unref();
	}
	return { tick, wake, stop };
}
