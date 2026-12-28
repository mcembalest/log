// Event-driven Rex jobs-session watcher: wakes sweepRuns immediately on child exit, block/window close, or terminal
// OSC 7501 status instead of waiting for the fallback poll tick.
import { spawn, type ChildProcess } from "node:child_process";
import { workerPath } from "./capacity.ts";

const TERMINAL_STATUS_STATES = new Set(["done", "error", "blocked"]);

export const isJobWakeEvent = (line: string): boolean => {
	const trimmed = line.trim();
	if (!trimmed || trimmed[0] !== "{") return false;
	let ev: any;
	try {
		ev = JSON.parse(trimmed);
	} catch {
		return false;
	}
	if (ev?.type !== "session_event") return false;
	const inner = ev.payload?.event;
	if (!inner || typeof inner !== "object") return false;
	if (inner.type === "block_closed" || inner.type === "window_closed") return true;
	if (inner.type !== "block_event") return false;
	const p = inner.payload;
	if (p?.name === "child_exited") return true;
	if (p?.name === "program_status_changed") {
		const state = p?.payload?.record?.state;
		return typeof state === "string" && TERMINAL_STATUS_STATES.has(state);
	}
	return false;
};

export type JobEventsSpawn = (
	command: string,
	args: string[],
	options: { env: NodeJS.ProcessEnv; stdio: ["ignore", "pipe", "ignore"] },
) => Pick<ChildProcess, "stdout" | "kill" | "once" | "unref">;

export type WatchJobEventsOptions = {
	session?: string;
	spawnFn?: JobEventsSpawn;
	env?: NodeJS.ProcessEnv;
	initialBackoffMs?: number;
	maxBackoffMs?: number;
	connectedGraceMs?: number;
	stableResetMs?: number;
};

export type JobEventsWatcher = {
	close: () => void;
	connected: () => boolean;
};

export const watchJobEvents = (onWake: () => void, opts: WatchJobEventsOptions = {}): JobEventsWatcher => {
	const session = opts.session ?? "jobs";
	const spawnFn: JobEventsSpawn = opts.spawnFn ?? spawn;
	const env = opts.env ?? { ...process.env, PATH: workerPath(process.env.PATH) };
	const initialBackoffMs = opts.initialBackoffMs ?? 2_000;
	const maxBackoffMs = opts.maxBackoffMs ?? 30_000;
	const connectedGraceMs = opts.connectedGraceMs ?? 400;
	const stableResetMs = opts.stableResetMs ?? 10_000;

	let closed = false;
	let isConnected = false;
	let backoffMs = initialBackoffMs;
	let stream: ReturnType<JobEventsSpawn> | undefined;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let graceTimer: ReturnType<typeof setTimeout> | undefined;

	const clearTimers = () => {
		if (retryTimer) {
			clearTimeout(retryTimer);
			retryTimer = undefined;
		}
		if (graceTimer) {
			clearTimeout(graceTimer);
			graceTimer = undefined;
		}
	};

	const scheduleReconnect = (delayMs: number) => {
		if (closed) return;
		if (retryTimer) clearTimeout(retryTimer);
		retryTimer = setTimeout(() => {
			retryTimer = undefined;
			connect();
		}, delayMs);
		retryTimer.unref?.();
	};

	const connect = () => {
		if (closed) return;
		const startedAt = Date.now();
		let p: ReturnType<JobEventsSpawn>;
		try {
			p = spawnFn("rex", ["events", "-s", session, "--json", "--autostart=false"], {
				env,
				stdio: ["ignore", "pipe", "ignore"],
			});
		} catch {
			isConnected = false;
			const wait = backoffMs;
			backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
			scheduleReconnect(wait);
			return;
		}
		stream = p;
		p.unref?.();

		graceTimer = setTimeout(() => {
			graceTimer = undefined;
			if (!closed && stream === p) isConnected = true;
		}, connectedGraceMs);
		graceTimer.unref?.();

		let buf = "";
		p.stdout?.setEncoding?.("utf8");
		p.stdout?.on("data", (chunk: string | Buffer) => {
			if (closed || stream !== p) return;
			const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
			const lines = (buf + text).split("\n");
			buf = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.trim()) continue;
				if (!isConnected) {
					isConnected = true;
					if (graceTimer) {
						clearTimeout(graceTimer);
						graceTimer = undefined;
					}
				}
				if (isJobWakeEvent(line)) onWake();
			}
		});

		let ended = false;
		const onEnd = () => {
			if (ended) return;
			ended = true;
			if (graceTimer) {
				clearTimeout(graceTimer);
				graceTimer = undefined;
			}
			if (stream === p) stream = undefined;
			isConnected = false;
			if (closed) return;
			const uptime = Date.now() - startedAt;
			if (uptime >= stableResetMs) backoffMs = initialBackoffMs;
			const wait = backoffMs;
			backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
			scheduleReconnect(wait);
		};
		p.once("exit", onEnd);
		p.once("error", onEnd);
	};

	const close = () => {
		if (closed) return;
		closed = true;
		isConnected = false;
		process.off("exit", close);
		clearTimers();
		const active = stream;
		stream = undefined;
		try {
			active?.kill();
		} catch {}
	};

	process.once("exit", close);
	connect();
	return { close, connected: () => isConnected };
};
