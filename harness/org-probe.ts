// Which Anthropic organization each worker sign-in (Keychain installation.claudeWork / claudePersonal, from
// `claude setup-token`) really bills, so the contact card can't call a token "AP" that is in fact the Personal org.
//
// - probeOrgId: one non-billing request, GET /v1/models (lists models, runs none), requiring HTTP 2xx success and
//   reading only the anthropic-organization-id response header. The token goes in the Authorization header and nowhere
//   else: it is never returned, logged or cached (only a SHA-256 fingerprint, to notice a replaced token).
// - warmWorkerOrgs: probes both items, cached in memory (an hour when it answered, five minutes after a failure);
//   silent when offline, signed out or refused. Failed or expired refreshes are marked stale, never verified.
// - workerOrgs: the cached org probes with freshness, synchronously, for drivers().
// - knownOrgs / checkWorkerOrg: pure. Requires HTTP 2xx freshness AND a positive match against a known expected org
//   for the account to return `verified`, distinguishing `stale`, `inferred`, `unknown`, `verified`, and `mismatch`.
import { createHash } from "node:crypto";
import { installation } from "../server/installation.ts";
import { readSecretSync } from "../server/secrets.ts";
import { accountOfEmail, type ClaudeAccount, type ClaudeSignIn } from "./claude-account.ts";

export const ORG_HEADER = "anthropic-organization-id";
export const MODELS_URL = "https://api.anthropic.com/v1/models";
const OK_TTL = 60 * 60_000;
const FAIL_TTL = 5 * 60_000;
const ORG_ID = /^[0-9a-zA-Z][0-9a-zA-Z-]{7,63}$/;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const probeOrgId = async (token: string, fetchImpl: Fetch = fetch, timeoutMs = 5000): Promise<string | undefined> => {
	try {
		const r = await fetchImpl(MODELS_URL, {
			method: "GET",
			headers: { authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "anthropic-beta": "oauth-2025-04-20" },
			signal: AbortSignal.timeout(timeoutMs),
		});
		const ok = r.ok && r.status >= 200 && r.status < 300;
		const org = ok ? r.headers.get(ORG_HEADER)?.trim() : undefined;
		await r.body?.cancel().catch(() => {});
		return org && ORG_ID.test(org) ? org : undefined;
	} catch {
		return undefined;
	}
};

type CachedOrg = { org?: string; fp: string; at: number; verifiedAt?: number; ok: boolean };
const cache = new Map<string, CachedOrg>();
const fingerprint = (token: string) => createHash("sha256").update(token).digest("hex");

export const warmWorkerOrgs = async ({
	readSecret = (item: string) => readSecretSync(item),
	fetchImpl = fetch as Fetch,
	now = Date.now,
	items = [installation.claudeWork, installation.claudePersonal],
}: { readSecret?: (item: string) => string | undefined; fetchImpl?: Fetch; now?: () => number; items?: string[] } = {}) => {
	await Promise.all(
		items.map(async (item) => {
			let token: string | undefined;
			try {
				token = readSecret(item)?.trim();
			} catch {}
			if (!token) return void cache.delete(item);
			const fp = fingerprint(token);
			const hit = cache.get(item);
			const t = now();
			if (hit && hit.fp === fp && t - hit.at < (hit.ok ? OK_TTL : FAIL_TTL)) return;
			const org = await probeOrgId(token, fetchImpl);
			// A failed probe retains the last org for mismatch visibility on the same token, but marks ok: false so it is stale, never verified.
			cache.set(
				item,
				org
					? { org, fp, at: t, verifiedAt: t, ok: true }
					: { org: hit?.fp === fp ? hit.org : undefined, fp, at: t, verifiedAt: hit?.fp === fp ? hit.verifiedAt : undefined, ok: false },
			);
		}),
	);
};

export interface WorkerOrgProbe {
	org: string;
	fresh: boolean;
	verifiedAt?: number;
}

export interface WorkerOrgs {
	ap?: string | WorkerOrgProbe;
	personal?: string | WorkerOrgProbe;
}

const readCachedProbe = (item: string, now: () => number): WorkerOrgProbe | undefined => {
	const hit = cache.get(item);
	if (!hit?.org) return undefined;
	const fresh = Boolean(hit.ok && hit.verifiedAt !== undefined && now() - hit.verifiedAt < OK_TTL);
	return { org: hit.org, fresh, ...(hit.verifiedAt !== undefined && { verifiedAt: hit.verifiedAt }) };
};

export const workerOrgs = (now: () => number = Date.now): { ap?: WorkerOrgProbe; personal?: WorkerOrgProbe } => ({
	ap: readCachedProbe(installation.claudeWork, now),
	personal: readCachedProbe(installation.claudePersonal, now),
});
export const resetWorkerOrgs = () => cache.clear();

export type OrgEvidenceSource = "expected" | "signin" | "inferred";

export interface KnownOrg {
	org: string;
	account: ClaudeAccount;
	source?: OrgEvidenceSource;
}
// Orgs named by Claude Code's sign-ins or explicit expectations. Email-matched sign-ins carry source "signin";
// directory-fallback entries without email carry source "inferred" so callers never confuse fallback inference with verification.
export const knownOrgs = (
	signIns: Array<ClaudeSignIn & { fallback?: ClaudeAccount; source?: OrgEvidenceSource }>,
	workDomain = installation.workDomain,
): KnownOrg[] =>
	signIns.flatMap((s) => {
		const fromEmail = accountOfEmail(s.email, workDomain);
		const account = fromEmail ?? s.fallback;
		if (!s.org || !account) return [];
		const source: OrgEvidenceSource = s.source ?? (fromEmail ? "signin" : "inferred");
		return [{ org: s.org, account, source }];
	});

export type OrgVerdict =
	| { state: "unknown"; org?: string; reason?: string }
	| { state: "stale"; org: string; verifiedAt?: number; reason: string }
	| { state: "inferred"; org: string; reason: string }
	| { state: "verified"; org: string }
	| { state: "mismatch"; org: string; reason: string };
export const shortOrg = (org: string) => org.slice(0, 8);

const normalizeProbe = (entry: string | WorkerOrgProbe | undefined): WorkerOrgProbe | undefined =>
	typeof entry === "string" ? (entry ? { org: entry, fresh: true } : undefined) : entry?.org ? entry : undefined;

// Verify a worker token's probed org against known expected orgs:
// 1) mismatch against the other account (checked even on stale probes so misrouting is never hidden);
// 2) stale if the latest probe failed or expired;
// 3) verified only on a fresh positive match against a non-inferred known expected org for `acct`;
// 4) inferred if it only matched a fallback sign-in without email;
// 5) unknown if no probe exists or no known expected org matches `acct`.
export const checkWorkerOrg = (acct: ClaudeAccount, orgs: WorkerOrgs, known: KnownOrg[]): OrgVerdict => {
	const probe = normalizeProbe(orgs[acct]);
	if (!probe) return { state: "unknown" };
	const other: ClaudeAccount = acct === "ap" ? "personal" : "ap";
	const acctName = acct === "ap" ? "AP" : "Personal";
	const otherName = other === "ap" ? "AP" : "Personal";
	const otherItem = other === "ap" ? installation.claudeWork : installation.claudePersonal;
	const otherProbe = normalizeProbe(orgs[other]);
	if (known.some((k) => k.account === other && k.org === probe.org))
		return { state: "mismatch", org: probe.org, reason: `same org as the ${otherName} Claude sign-in` };
	if (otherProbe && otherProbe.org === probe.org) return { state: "mismatch", org: probe.org, reason: `same org as Keychain ${otherItem}` };
	if (!probe.fresh)
		return {
			state: "stale",
			org: probe.org,
			...(probe.verifiedAt !== undefined && { verifiedAt: probe.verifiedAt }),
			reason: "last org probe failed or expired",
		};
	const matches = known.filter((k) => k.account === acct && k.org === probe.org);
	if (matches.some((k) => k.source !== "inferred")) return { state: "verified", org: probe.org };
	if (matches.length > 0) return { state: "inferred", org: probe.org, reason: "matched fallback sign-in without email" };
	return { state: "unknown", org: probe.org, reason: `no known expected org for ${acctName}` };
};
