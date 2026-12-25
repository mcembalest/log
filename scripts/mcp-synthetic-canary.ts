#!/usr/bin/env bun
// Isolated synthetic-only scoped MCP canary harness for local edge + external Funnel testing.
// Spins up a dedicated temp SQLite DB with synthetic-only threads, separate loopback ports
// (never touching live :4747/:4749 or real user data), mode-0600 per-agent disposable tokens
// (never printed to stdout/logs), automatic TTL auto-shutdown, and one-command revocation.
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
	hasActiveCanaryPrincipal,
	loadCanaryState,
	mcpEdge,
	revokeCanaryPrincipals,
	SYNTHETIC_CANARY_ACK,
	SYNTHETIC_CANARY_ENV,
	writePrivateJsonAtomic,
	type CanaryPrincipal,
} from "../server/mcp-edge.ts";
import { listener } from "../server/scoped-mcp.ts";

export const DEFAULT_CANARY_PRINCIPALS = ["dot-canary", "duet-canary", "muse-canary"] as const;
const RESERVED_PORTS = new Set([4747, 4748, 4749, 4750]);

export type SyntheticCanaryOptions = {
	stateDir: string;
	hostname: string;
	edgePort?: number;
	backendPort?: number;
	ttlMs?: number;
	allowSend?: boolean;
	forwardMcpProtocolHeaders?: boolean;
	allowLoopbackHost?: boolean;
	principals?: readonly string[];
	ttlCheckIntervalMs?: number;
	getenv?: (k: string) => string | undefined;
};

export type SyntheticCanaryHandle = {
	stateDir: string;
	hostname: string;
	edgePort: number;
	backendPort: number;
	syntheticThreadId: number;
	rootThreadId: number;
	seededEntryId: number;
	principals: string[];
	expiresAt: string;
	canaryStateFile: string;
	grantsFile: string;
	tokensFile: string;
	metaFile: string;
	stop: () => Promise<void>;
	stopped: Promise<void>;
};

const sha256Hex = (v: string) => createHash("sha256").update(v).digest("hex");

function assertIsolatedPort(port: number, label: string) {
	if (port === 0) return; // ephemeral port in tests
	if (!Number.isInteger(port) || port < 1024 || port > 65535 || RESERVED_PORTS.has(port)) {
		throw Error(`${label} must be 1024..65535 and never one of live ports 4747, 4748, 4749, 4750`);
	}
}

export async function startSyntheticCanary(opts: SyntheticCanaryOptions): Promise<SyntheticCanaryHandle> {
	const getenv = opts.getenv ?? (k => process.env[k]);
	if (getenv(SYNTHETIC_CANARY_ENV) !== "1") {
		throw Error(`Refusing to start synthetic canary without ${SYNTHETIC_CANARY_ENV}=1`);
	}
	if (!isAbsolute(opts.stateDir)) throw Error("stateDir must be an absolute path");
	const edgePortReq = opts.edgePort ?? 4760;
	const backendPortReq = opts.backendPort ?? 4761;
	assertIsolatedPort(edgePortReq, "edgePort");
	assertIsolatedPort(backendPortReq, "backendPort");
	if (edgePortReq !== 0 && edgePortReq === backendPortReq) throw Error("edgePort and backendPort must differ");

	const ttlMs = opts.ttlMs ?? 30 * 60 * 1000;
	if (!Number.isFinite(ttlMs) || ttlMs < 50 || ttlMs > 2 * 60 * 60 * 1000) {
		throw Error("ttlMs must be between 50ms and 2 hours");
	}

	mkdirSync(opts.stateDir, { recursive: true, mode: 0o700 });
	chmodSync(opts.stateDir, 0o700);

	const dbPath = join(opts.stateDir, "log.sqlite");
	const grantsFile = join(opts.stateDir, "mcp-grants.json");
	const canaryStateFile = join(opts.stateDir, "canary-state.json");
	const tokensFile = join(opts.stateDir, "tokens.private.json");
	const metaFile = join(opts.stateDir, "meta.json");

	const ctx = BACKGROUND_CONTEXT;
	const harness = await Harness.open(await openNodeSqliteStorage(dbPath), {
		models: createModels({}),
		registry: createRegistry(),
	}, ctx);
	const root = await harness.root(ctx);
	const synth = await harness.createConversation({ ownership: { kind: "ownerless" } }, ctx);
	let seededEntryId = 0;
	await synth.commit(async tx => {
		const e = await tx.appendEntry(synth.id, {
			kind: "log.user",
			data: { text: "Synthetic MCP canary seed message (no real user history).", at: Date.now() },
		});
		seededEntryId = e.id;
	}, ctx);

	const names = [...(opts.principals ?? DEFAULT_CANARY_PRINCIPALS)];
	if (names.length < 1 || names.length > 4) throw Error("principals must contain 1..4 unique app ids");
	const expiresAt = new Date(Date.now() + ttlMs).toISOString();

	const principals: CanaryPrincipal[] = [];
	const grants: Array<Record<string, unknown>> = [];
	const privateTokens: Record<string, { bearer: string; app: string; expiresAt: string }> = {};

	for (const app of names) {
		const disposableBearer = `synth_${app.replace(/[^a-z0-9]/g, "")}_${randomBytes(24).toString("hex")}`;
		const localToken = randomBytes(32).toString("hex");
		principals.push({
			enabled: true,
			app,
			tokenSha256: sha256Hex(disposableBearer),
			localToken,
			expiresAt,
			allowSend: !!opts.allowSend,
		});
		grants.push({
			app,
			sha256: sha256Hex(localToken),
			threads: [synth.id],
			send: opts.allowSend ? [synth.id] : [],
			archived: false,
		});
		privateTokens[app] = { bearer: disposableBearer, app, expiresAt };
	}

	writePrivateJsonAtomic(grantsFile, grants);
	writePrivateJsonAtomic(canaryStateFile, { enabled: true, principals });
	writePrivateJsonAtomic(tokensFile, privateTokens);

	const prevEvents = process.env.LOG_MCP_EVENTS;
	const prevFollowUp = process.env.LOG_MCP_FOLLOW_UP;
	const prevWebhooks = process.env.LOG_MCP_WEBHOOKS;
	process.env.LOG_MCP_EVENTS = "1";
	if (opts.allowSend) process.env.LOG_MCP_FOLLOW_UP = "1";
	else delete process.env.LOG_MCP_FOLLOW_UP;
	delete process.env.LOG_MCP_WEBHOOKS;

	const roDb = new DatabaseSync(dbPath, { readOnly: true });
	const backend: Server = listener(
		{ home: opts.stateDir, harness, ctx } as any,
		() => ({ root: root.id, rooms: [{ id: synth.id, title: "Synthetic MCP Canary" }], artifacts: [] }),
		roDb,
	);
	backend.listen(backendPortReq, "127.0.0.1");
	await once(backend, "listening");
	const backendPort = (backend.address() as { port: number }).port;

	const edge: Server = mcpEdge({
		hostname: opts.hostname,
		mode: "synthetic-bearer-canary",
		listenPort: edgePortReq === 0 ? 4760 : edgePortReq,
		upstreamPort: backendPort,
		forwardMcpProtocolHeaders: !!opts.forwardMcpProtocolHeaders,
		allowLoopbackHost: !!opts.allowLoopbackHost,
		syntheticOnlyAck: SYNTHETIC_CANARY_ACK,
		canaryStateFile,
		grantsFile,
	}, { getenv });
	edge.listen(edgePortReq, "127.0.0.1");
	await once(edge, "listening");
	const edgePort = (edge.address() as { port: number }).port;

	writePrivateJsonAtomic(metaFile, {
		pid: process.pid,
		hostname: opts.hostname,
		edgePort,
		backendPort,
		syntheticThreadId: synth.id,
		principals: names,
		allowSend: !!opts.allowSend,
		expiresAt,
	});

	let resolveStopped!: () => void;
	const stopped = new Promise<void>(r => { resolveStopped = r; });
	let closing = false;
	let timer: ReturnType<typeof setInterval> | undefined;

	const stop = async () => {
		if (closing) return stopped;
		closing = true;
		if (timer) clearInterval(timer);
		// Always revoke canary state + remove grants + delete private token file on stop/expiry.
		try { revokeCanaryPrincipals(canaryStateFile, grantsFile, { tokensFile }); } catch {}
		await new Promise<void>(r => edge.close(() => r()));
		await new Promise<void>(r => backend.close(() => r()));
		roDb.close();
		await harness.close(ctx);
		if (prevEvents === undefined) delete process.env.LOG_MCP_EVENTS; else process.env.LOG_MCP_EVENTS = prevEvents;
		if (prevFollowUp === undefined) delete process.env.LOG_MCP_FOLLOW_UP; else process.env.LOG_MCP_FOLLOW_UP = prevFollowUp;
		if (prevWebhooks === undefined) delete process.env.LOG_MCP_WEBHOOKS; else process.env.LOG_MCP_WEBHOOKS = prevWebhooks;
		rmSync(metaFile, { force: true });
		resolveStopped();
	};

	const checkEvery = Math.min(opts.ttlCheckIntervalMs ?? 5000, Math.max(25, Math.floor(ttlMs / 2)));
	timer = setInterval(() => {
		if (!hasActiveCanaryPrincipal(canaryStateFile, Date.now())) void stop();
	}, checkEvery);
	timer.unref();

	return {
		stateDir: opts.stateDir,
		hostname: opts.hostname,
		edgePort,
		backendPort,
		syntheticThreadId: synth.id,
		rootThreadId: root.id,
		seededEntryId,
		principals: names,
		expiresAt,
		canaryStateFile,
		grantsFile,
		tokensFile,
		metaFile,
		stop,
		stopped,
	};
}

export function revokeSyntheticCanary(stateDir: string, app?: string) {
	const canaryStateFile = join(stateDir, "canary-state.json");
	const grantsFile = join(stateDir, "mcp-grants.json");
	const tokensFile = join(stateDir, "tokens.private.json");
	const metaFile = join(stateDir, "meta.json");
	const res = revokeCanaryPrincipals(canaryStateFile, grantsFile, { app, tokensFile });
	let signaledPid: number | undefined;
	if (!app && existsSync(metaFile)) {
		try {
			const meta = JSON.parse(readFileSync(metaFile, "utf8")) as { pid?: number };
			if (typeof meta.pid === "number" && meta.pid > 0 && meta.pid !== process.pid) {
				try { process.kill(meta.pid, "SIGTERM"); signaledPid = meta.pid; } catch {}
			}
		} catch {}
	}
	return { ...res, signaledPid };
}

if (import.meta.main) {
	const [cmd, ...rest] = process.argv.slice(2);
	const { values } = parseArgs({
		args: rest,
		options: {
			"state-dir": { type: "string" },
			hostname: { type: "string" },
			"edge-port": { type: "string" },
			"backend-port": { type: "string" },
			"ttl-minutes": { type: "string" },
			"allow-send": { type: "boolean", default: false },
			"forward-mcp-headers": { type: "boolean", default: false },
			app: { type: "string" },
		},
		strict: true,
	});
	const stateDir = values["state-dir"];
	if (!stateDir || !isAbsolute(stateDir)) {
		console.error("Usage: bun scripts/mcp-synthetic-canary.ts <start|revoke|status> --state-dir /abs/private/dir [options]");
		process.exit(1);
	}
	if (cmd === "revoke") {
		const out = revokeSyntheticCanary(stateDir, values.app);
		console.log(JSON.stringify({ ok: true, action: "revoke", ...out }));
		process.exit(0);
	}
	if (cmd === "status") {
		const canaryStateFile = join(stateDir, "canary-state.json");
		const grantsFile = join(stateDir, "mcp-grants.json");
		const metaFile = join(stateDir, "meta.json");
		const active = hasActiveCanaryPrincipal(canaryStateFile);
		const state = existsSync(canaryStateFile) ? loadCanaryState(canaryStateFile) : null;
		const grants = existsSync(grantsFile) ? JSON.parse(readFileSync(grantsFile, "utf8")) : [];
		const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, "utf8")) : null;
		console.log(JSON.stringify({
			active,
			meta,
			grantsCount: Array.isArray(grants) ? grants.length : 0,
			principals: state?.principals.map(p => ({ app: p.app, enabled: p.enabled, expiresAt: p.expiresAt, allowSend: p.allowSend })) ?? [],
		}));
		process.exit(0);
	}
	if (cmd === "start") {
		const hostname = values.hostname;
		if (!hostname) {
			console.error("--hostname <fqdn> is required");
			process.exit(1);
		}
		const ttlMin = Number(values["ttl-minutes"] ?? "30");
		const handle = await startSyntheticCanary({
			stateDir,
			hostname,
			edgePort: values["edge-port"] ? Number(values["edge-port"]) : 4760,
			backendPort: values["backend-port"] ? Number(values["backend-port"]) : 4761,
			ttlMs: ttlMin * 60 * 1000,
			allowSend: values["allow-send"],
			forwardMcpProtocolHeaders: values["forward-mcp-headers"],
		});
		console.warn("WARNING: SYNTHETIC-ONLY CANARY ACTIVE. NEVER GRANT REAL THREADS OR PASTE TOKENS INTO CHAT/LOGS.");
		console.log(JSON.stringify({
			ok: true,
			mode: values["allow-send"] ? "synthetic-send" : "synthetic-read-only",
			hostname: handle.hostname,
			edgeListen: `127.0.0.1:${handle.edgePort}`,
			backendListen: `127.0.0.1:${handle.backendPort}`,
			syntheticThreadId: handle.syntheticThreadId,
			principals: handle.principals,
			expiresAt: handle.expiresAt,
			stateDir: handle.stateDir,
			tokensFile: handle.tokensFile,
			revokeCommand: `bun scripts/mcp-synthetic-canary.ts revoke --state-dir ${handle.stateDir}`,
		}));
		for (const sig of ["SIGINT", "SIGTERM"] as const) {
			process.once(sig, () => { void handle.stop(); });
		}
		await handle.stopped;
		process.exit(0);
	}
	console.error("Unknown command; expected start | revoke | status");
	process.exit(1);
}
