// Release identity, manifest hashing, and preflight DB/settings checks shared by log.ts (/api/health) and scripts/deploy.ts.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SUPPORTED_DURABLE_SCHEMA: readonly [number, number] = [1, 3];
export const REQUIRED_DB_TABLES: readonly string[] = [
	"entries",
	"conversations",
	"documents",
	"document_revisions",
	"durable_metadata",
	"durable_schema",
	"log_state",
	"runs",
];

export interface PatchDigest {
	path: string;
	sha256: string;
}

export interface DepsManifest {
	rootLockSha256: string | null;
	webLockSha256: string | null;
	patches: PatchDigest[];
	rootDepsHash: string;
	webDepsHash: string | null;
}

export interface ClientManifest {
	buildId: string;
	distCount: number;
	assetCount: number;
	distSha256: string;
	runtimeCount: number;
	runtimeSha256: string;
	runtimeProbe: string;
}

export interface SchemaCompatibility {
	exists: boolean;
	durableVersion: number | null;
	supportedRange: [number, number];
	missingTables: string[];
	ok: boolean;
	error?: string;
}

export interface SettingsCompatibility {
	generation: number;
	at: number | null;
	configSha256: string;
	ok: boolean;
	invalidKeys: string[];
	error?: string;
}

export interface ReleaseManifest {
	releaseId: string;
	createdAt: number;
	sha: string;
	upstreamSha?: string;
	instanceSha?: string;
	shortSha: string;
	deps: DepsManifest;
	client: ClientManifest;
	schema: SchemaCompatibility;
	settings: SettingsCompatibility;
}

export interface ReleaseHealthIdentity {
	id: string | null;
	sha: string | null;
	upstreamSha?: string;
	instanceSha?: string;
	clientBuild: string | null;
	runtimeSha256: string | null;
	depsHash: string | null;
	schemaVersion: number | null;
	settingsGeneration: number;
	metadataUnavailable?: boolean;
}

export const sha256Bytes = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

export const sha256File = (path: string): string | null => {
	if (!existsSync(path)) return null;
	return sha256Bytes(readFileSync(path));
};

const walkFiles = (root: string, dir = root, out: string[] = []): string[] => {
	if (!existsSync(dir)) return out;
	for (const name of readdirSync(dir).sort()) {
		if (name === ".DS_Store") continue;
		const full = join(dir, name);
		const st = statSync(full);
		if (st.isDirectory()) walkFiles(root, full, out);
		else if (st.isFile()) out.push(relative(root, full).replace(/\\/g, "/"));
	}
	return out;
};

export const hashTree = (dir: string): { count: number; sha256: string; files: string[] } => {
	const files = walkFiles(dir);
	const h = createHash("sha256");
	for (const rel of files) {
		h.update(rel);
		h.update("\0");
		h.update(sha256Bytes(readFileSync(join(dir, rel))));
		h.update("\n");
	}
	return { count: files.length, sha256: h.digest("hex"), files };
};

export const readReleaseManifest = (dir: string): ReleaseManifest | null => {
	const p = join(dir, "release.json");
	if (!existsSync(p)) return null;
	try {
		return JSON.parse(readFileSync(p, "utf8")) as ReleaseManifest;
	} catch {
		return null;
	}
};

export const checkDbSchema = (home: string, supported: readonly [number, number] = SUPPORTED_DURABLE_SCHEMA, timeout = 3000): SchemaCompatibility => {
	const dbPath = join(home, "log.sqlite");
	const supportedRange: [number, number] = [supported[0], supported[1]];
	if (!existsSync(dbPath)) {
		return { exists: false, durableVersion: null, supportedRange, missingTables: [], ok: true };
	}
	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(dbPath, { readOnly: true, timeout });
		const tables = new Set(
			(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name),
		);
		const missingTables = REQUIRED_DB_TABLES.filter((t) => !tables.has(t));
		let durableVersion: number | null = null;
		if (tables.has("durable_schema")) {
			const row = db.prepare("SELECT version FROM durable_schema LIMIT 1").get() as { version?: unknown } | undefined;
			if (typeof row?.version === "number") durableVersion = row.version;
		}
		const versionOk = durableVersion !== null && durableVersion >= supportedRange[0] && durableVersion <= supportedRange[1];
		const ok = missingTables.length === 0 && versionOk;
		const error = ok
			? undefined
			: missingTables.length
				? `missing required tables: ${missingTables.join(", ")}`
				: `unsupported durable_schema version ${String(durableVersion)} (expected ${supportedRange[0]}..${supportedRange[1]})`;
		return { exists: true, durableVersion, supportedRange, missingTables, ok, ...(error ? { error } : {}) };
	} catch (e: unknown) {
		return {
			exists: true,
			durableVersion: null,
			supportedRange,
			missingTables: [],
			ok: false,
			error: e instanceof Error ? e.message : String(e),
		};
	} finally {
		try {
			db?.close();
		} catch {}
	}
};

const canonicalJson = (v: unknown): string => {
	if (v === null || typeof v !== "object") return JSON.stringify(v);
	if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
	const rec = v as Record<string, unknown>;
	return `{${Object.keys(rec)
		.sort()
		.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`)
		.join(",")}}`;
};

export interface ActiveSettings {
	generation: number;
	at: number | null;
	set: Record<string, unknown>;
	configSha256: string;
	error?: string;
}

export const readActiveSettings = (home: string, timeout = 3000): ActiveSettings => {
	const dbPath = join(home, "log.sqlite");
	let generation = 0;
	let at: number | null = null;
	let set: Record<string, unknown> = {};
	let fromDb = false;
	if (existsSync(dbPath)) {
		let db: DatabaseSync | undefined;
		try {
			db = new DatabaseSync(dbPath, { readOnly: true, timeout });
			const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'log_state'").get();
			if (hasTable) {
				const row = db
					.prepare("SELECT key, value, at FROM log_state WHERE store = 'generation' ORDER BY key DESC LIMIT 1")
					.get() as { key: string; value: string; at: number } | undefined;
				if (row) {
					const parsed = JSON.parse(row.value) as { set?: Record<string, unknown> };
					generation = Number(row.key) || 0;
					at = typeof row.at === "number" ? row.at : null;
					set = parsed?.set && typeof parsed.set === "object" ? parsed.set : {};
					fromDb = true;
				}
			}
		} catch (e: unknown) {
			return {
				generation: 0,
				at: null,
				set: {},
				configSha256: sha256Bytes("{}"),
				error: e instanceof Error ? e.message : String(e),
			};
		} finally {
			try {
				db?.close();
			} catch {}
		}
	}
	const filePath = process.env.LOG_CONFIG || join(home, "config.json");
	if (!fromDb && existsSync(filePath)) {
		try {
			const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
			if (raw && typeof raw === "object" && !Array.isArray(raw)) {
				set = Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith("$")));
			}
		} catch (e: unknown) {
			return {
				generation,
				at,
				set: {},
				configSha256: sha256Bytes("{}"),
				error: `config.json: ${e instanceof Error ? e.message : String(e)}`,
			};
		}
	}
	return { generation, at, set, configSha256: sha256Bytes(canonicalJson(set)) };
};

export const resolveConfiguredPort = (home: string, envPort = process.env.REXCEL_PORT): number => {
	const fromEnv = Number(envPort);
	if (Number.isInteger(fromEnv) && fromEnv >= 1 && fromEnv <= 65535) return fromEnv;
	const active = readActiveSettings(home);
	const fromSettings = Number(active.set["system.port"]);
	if (Number.isInteger(fromSettings) && fromSettings >= 1 && fromSettings <= 65535) return fromSettings;
	return 4747;
};

export const releaseIdentity = (dir: string, home: string, build?: string): ReleaseHealthIdentity => {
	const manifest = readReleaseManifest(dir);
	// Health is polled on the HTTP thread. Retry contention from the caller, never sleep here.
	const schema = checkDbSchema(home, SUPPORTED_DURABLE_SCHEMA, 0);
	const active = readActiveSettings(home, 0);
	return {
		id: manifest?.releaseId ?? null,
		sha: manifest?.sha ?? null,
		...(manifest?.upstreamSha && { upstreamSha: manifest.upstreamSha }),
		...(manifest?.instanceSha && { instanceSha: manifest.instanceSha }),
		clientBuild: build ?? manifest?.client?.buildId ?? null,
		runtimeSha256: manifest?.client?.runtimeSha256 ?? null,
		depsHash: manifest?.deps?.rootDepsHash ?? null,
		schemaVersion: schema.durableVersion,
		settingsGeneration: active.generation,
		...(schema.error || active.error ? { metadataUnavailable: true } : {}),
	};
};
