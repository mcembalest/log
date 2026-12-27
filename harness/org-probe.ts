// Which Anthropic organization each worker sign-in (Keychain installation.claudeWork / claudePersonal, from
// `claude setup-token`) really bills, so the contact card can't call a token "AP" that is in fact the Personal org.
//
// - probeOrgId: one non-billing request, GET /v1/models (lists models, runs none), reading only the
//   anthropic-organization-id response header. The token goes in the Authorization header and nowhere else: it is
//   never returned, logged or cached (only a SHA-256 fingerprint, to notice a replaced token).
// - warmWorkerOrgs: probes both items, cached in memory (an hour when it answered, five minutes after a failure);
//   silent when offline, signed out or refused.
// - workerOrgs: the cached orgs, synchronously, for drivers().
// - knownOrgs / checkWorkerOrg: pure. The orgs Claude Code's own sign-ins name (.claude.json oauthAccount), and the
//   verdict for one worker row: unverified, verified (distinct from the other account), or mismatch.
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
		const org = r.headers.get(ORG_HEADER)?.trim();
		await r.body?.cancel().catch(() => {});
		return org && ORG_ID.test(org) ? org : undefined;
	} catch {
		return undefined;
	}
};

const cache = new Map<string, { org?: string; fp: string; at: number; ok: boolean }>();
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
			if (hit && hit.fp === fp && now() - hit.at < (hit.ok ? OK_TTL : FAIL_TTL)) return;
			const org = await probeOrgId(token, fetchImpl);
			// A failed probe keeps the last answer for the same token (offline is not a different org).
			cache.set(item, org ? { org, fp, at: now(), ok: true } : { org: hit?.fp === fp ? hit.org : undefined, fp, at: now(), ok: false });
		}),
	);
};

export interface WorkerOrgs {
	ap?: string;
	personal?: string;
}
export const workerOrgs = (): WorkerOrgs => ({ ap: cache.get(installation.claudeWork)?.org, personal: cache.get(installation.claudePersonal)?.org });
export const resetWorkerOrgs = () => cache.clear();

export interface KnownOrg {
	org: string;
	account: ClaudeAccount;
}
// Orgs named by Claude Code's sign-ins. Each is the account its email says; `fallback` when it names no email (the
// personal config dir is Personal), and skipped when there is neither.
export const knownOrgs = (signIns: Array<ClaudeSignIn & { fallback?: ClaudeAccount }>, workDomain = installation.workDomain): KnownOrg[] =>
	signIns.flatMap((s) => {
		const account = accountOfEmail(s.email, workDomain) ?? s.fallback;
		return s.org && account ? [{ org: s.org, account }] : [];
	});

export type OrgVerdict = { state: "unverified" } | { state: "verified"; org: string } | { state: "mismatch"; org: string; reason: string };
export const shortOrg = (org: string) => org.slice(0, 8);

// A worker sign-in is wrong when its org is one the other account is known by: the other worker item's probed org, or
// an org a Claude Code sign-in of the other account names.
export const checkWorkerOrg = (acct: ClaudeAccount, orgs: WorkerOrgs, known: KnownOrg[]): OrgVerdict => {
	const org = orgs[acct];
	if (!org) return { state: "unverified" };
	const other: ClaudeAccount = acct === "ap" ? "personal" : "ap";
	const otherName = other === "ap" ? "AP" : "Personal";
	const otherItem = other === "ap" ? installation.claudeWork : installation.claudePersonal;
	if (known.some((k) => k.account === other && k.org === org)) return { state: "mismatch", org, reason: `same org as the ${otherName} Claude sign-in` };
	if (orgs[other] === org) return { state: "mismatch", org, reason: `same org as Keychain ${otherItem}` };
	return { state: "verified", org };
};
