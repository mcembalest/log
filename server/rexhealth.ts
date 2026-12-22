// Is the Rex server there, and is it the same one? log outlives Rex restarts (it runs under launchd), so everything
// that holds a Rex connection (the engine, the events stream) waits for Rex and reconnects through this.
//
// Event-driven via Rex's native push stream (`rex events --json --autostart=false`, 0 polls while up instead of
// spawning `rex server status` every 3 s = 28,800 spawns/day). On connect, reads `rex server status --json` once to
// capture { instance_id, rex_version } and holds one silent `rex events` stream; when the stream closes (Rex stopped
// or restarted), emits "down" immediately and retries with backoff until Rex answers again.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

export type RexWatcher = EventEmitter & { isUp: () => boolean; ready: () => Promise<unknown>; close: () => void };

export const watchRex = ({ every = 3000, log = console.log, onChange }: { every?: number; log?: typeof console.log; onChange?: () => void } = {}): RexWatcher => {
	const rex = new EventEmitter() as RexWatcher;
	if (onChange) for (const ev of ["change", "up", "down"]) rex.on(ev, onChange);
	let up: boolean | undefined; // undefined until the first answer or miss
	let instance: string | undefined;
	let version: string | undefined;
	let closed = false;
	let stream: ChildProcess | undefined;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;

	const status = () =>
		new Promise<any>((resolve) =>
			execFile("rex", ["server", "status", "--json", "--autostart=false"], { timeout: 4000 }, (err, out) => {
				try {
					resolve(err ? undefined : JSON.parse(out));
				} catch {
					resolve(undefined);
				}
			}),
		);

	const markDown = () => {
		if (up !== false) {
			if (up) log("rex: server not answering; waiting for it");
			up = false;
			rex.emit("down");
		}
	};

	const schedule = (ms: number) => {
		if (closed) return;
		if (retryTimer) clearTimeout(retryTimer);
		retryTimer = setTimeout(() => {
			retryTimer = undefined;
			connect().catch((e) => log("rex: status check failed", e));
		}, ms);
		retryTimer.unref?.();
	};

	let changeTimer: ReturnType<typeof setTimeout> | undefined;
	const bumpChange = () => {
		if (closed || changeTimer) return;
		changeTimer = setTimeout(() => {
			changeTimer = undefined;
			if (!closed) rex.emit("change");
		}, 180);
		changeTimer.unref?.();
	};

	const holdStream = () => {
		if (closed) return;
		const p = spawn("rex", ["events", "--json", "--autostart=false"], { stdio: ["ignore", "pipe", "ignore"] });
		stream = p;
		p.unref?.();
		p.stdout?.on("data", bumpChange);
		let ended = false;
		const onEnd = () => {
			if (ended) return;
			ended = true;
			if (stream === p) stream = undefined;
			if (closed) return;
			markDown();
			schedule(Math.min(1000, every));
		};
		p.once("exit", onEnd);
		p.once("error", onEnd);
	};

	const connect = async () => {
		if (closed) return;
		const s = await status();
		if (!s?.instance_id) {
			markDown();
			schedule(every);
			return;
		}
		const same = up && s.instance_id === instance;
		if (!same) {
			if (up) rex.emit("down"); // restarted while disconnected
			const restarted = instance !== undefined && s.instance_id !== instance;
			const from = version;
			[up, instance, version] = [true, s.instance_id, s.rex_version];
			if (restarted) log(`rex: server is back (${from} -> ${version}); reconnecting`);
			else if (from !== undefined) log("rex: server answering again");
			rex.emit("up", { restarted, from, version });
		}
		holdStream();
	};

	connect().catch((e) => log("rex: status check failed", e));
	rex.isUp = () => up === true;
	// Resolves once Rex answers (at once if it does now).
	rex.ready = () => (up ? Promise.resolve() : new Promise((r) => rex.once("up", r)));
	rex.close = () => {
		closed = true;
		if (retryTimer) clearTimeout(retryTimer);
		try {
			stream?.kill();
		} catch {}
	};
	return rex;
};
