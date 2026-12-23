// The tailnet guard: after a reboot Tailscale can stay "Stopped" and the phone can't reach log. Every 5 min this reads
// the backend state (`status --json` .BackendState); on "Stopped" it runs `up` once (no flags: settings untouched),
// re-reads the state and tells the main chat with ONE note per outage. If `up` fails the note says so, then quiet until
// the state changes. Nothing when Running. Never runs `down`. cli: REXCEL_TAILSCALE_CLI points at a fake in tests.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const sh = promisify(execFile);
export const CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

export function startTailnet({ tell, cli = CLI, every = 300_000 }: { tell: (text: string) => unknown | Promise<unknown>; cli?: string; every?: number }) {
	let busy = false;
	let last: string | null = null; // the state we last acted on or saw; a note is owed only when we leave Running/Stopped-and-quiet
	const state = async (): Promise<string> => {
		try {
			return JSON.parse((await sh(cli, ["status", "--json"], { timeout: 30_000, maxBuffer: 8e6 })).stdout).BackendState ?? "unknown";
		} catch (e: unknown) {
			// status --json exits non-zero with JSON on stdout in some states; read it if present
			try {
				return JSON.parse(String((e as { stdout?: unknown })?.stdout ?? "")).BackendState ?? "unknown";
			} catch {
				return "unreadable";
			}
		}
	};
	async function tick() {
		if (busy) return;
		busy = true;
		try {
			const s = await state();
			if (s !== "Stopped") return void (last = s);
			if (last === "Stopped-failed") return; // already noted this outage
			let note: string | undefined;
			try {
				await sh(cli, ["up"], { timeout: 60_000 });
			} catch (e: unknown) {
				const msg = e instanceof Error ? e.message : String(e);
				note = `ran tailscale up, it failed: ${msg.split("\n")[0].slice(0, 120)}`;
			}
			const after = await state();
			if (!note) note = `ran tailscale up → ${after}`;
			last = after === "Stopped" ? "Stopped-failed" : after;
			await tell(`[event · tailnet was stopped; ${note}]`);
		} catch (e: unknown) {
			console.log("log: tailnet guard failed", e instanceof Error ? e.message : String(e));
		} finally {
			busy = false;
		}
	}
	const t = setInterval(tick, every);
	t.unref();
	tick();
	return { tick, stop: () => clearInterval(t) };
}
