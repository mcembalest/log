import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installation } from "../server/installation.ts";
import { accountOfEmail, interactiveAccount, readSignIn } from "./claude-account.ts";
import { checkWorkerOrg, knownOrgs, MODELS_URL, ORG_HEADER, probeOrgId, resetWorkerOrgs, warmWorkerOrgs, workerOrgs } from "./org-probe.ts";

test("claude-account classifies work vs personal emails and reads .claude.json sign-in", () => {
	assert.equal(accountOfEmail("alice@corp.example", "corp.example"), "ap");
	assert.equal(accountOfEmail("ALICE@CORP.EXAMPLE", "corp.example"), "ap");
	assert.equal(accountOfEmail("alice@personal.example", "corp.example"), "personal");
	assert.equal(accountOfEmail(undefined, "corp.example"), undefined);

	const dir = mkdtempSync(join(tmpdir(), "log-claude-acct-"));
	try {
		const f = join(dir, ".claude.json");
		assert.deepEqual(readSignIn(f), {});
		assert.equal(interactiveAccount(f, "corp.example"), undefined);

		writeFileSync(f, JSON.stringify({ oauthAccount: { emailAddress: "user@personal.example", organizationUuid: "11111111-1111-1111-1111-111111111111" } }));
		assert.deepEqual(readSignIn(f), { email: "user@personal.example", org: "11111111-1111-1111-1111-111111111111" });
		assert.equal(interactiveAccount(f, "corp.example"), "personal");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("probeOrgId requires HTTP 2xx success and validates org header", async () => {
	let seenUrl = "";
	let seenMethod = "";
	let seenAuth = "";
	const okFetch = async (url: string, init: RequestInit) => {
		seenUrl = url;
		seenMethod = init.method ?? "";
		seenAuth = String((init.headers as Record<string, string>)?.authorization ?? "");
		return new Response("{}", { status: 200, headers: { [ORG_HEADER]: "a1b2c3d4-0000-0000-0000-000000000001" } });
	};
	assert.equal(await probeOrgId("fixture-tok", okFetch), "a1b2c3d4-0000-0000-0000-000000000001");
	assert.equal(seenUrl, MODELS_URL);
	assert.equal(seenMethod, "GET");
	assert.equal(seenAuth, "Bearer fixture-tok");

	// Non-2xx (e.g. HTTP 401) must reject even if response carries an org header
	const authFailFetch = async () => new Response("{}", { status: 401, headers: { [ORG_HEADER]: "a1b2c3d4-0000-0000-0000-000000000001" } });
	assert.equal(await probeOrgId("fixture-tok", authFailFetch), undefined);

	const serverErrFetch = async () => new Response("{}", { status: 500, headers: { [ORG_HEADER]: "a1b2c3d4-0000-0000-0000-000000000001" } });
	assert.equal(await probeOrgId("fixture-tok", serverErrFetch), undefined);

	const badHeaderFetch = async () => new Response("{}", { status: 200, headers: { [ORG_HEADER]: "bad header!" } });
	assert.equal(await probeOrgId("fixture-tok", badHeaderFetch), undefined);

	const offlineFetch = async () => {
		throw new Error("offline");
	};
	assert.equal(await probeOrgId("fixture-tok", offlineFetch), undefined);
});

test("warmWorkerOrgs caches per token fingerprint, marks failed refresh stale (never verified), and refreshes on token change", async () => {
	resetWorkerOrgs();
	let calls = 0;
	let t = 1_000_000;
	let apToken: string | undefined = "tok-ap-1";
	let fail = false;
	const orgByToken: Record<string, string> = {
		"tok-ap-1": "aaaaaaaa-1111-1111-1111-111111111111",
		"tok-ap-2": "bbbbbbbb-2222-2222-2222-222222222222",
		"tok-pers-1": "cccccccc-3333-3333-3333-333333333333",
	};
	const known = knownOrgs(
		[
			{ email: "work@corp.example", org: "aaaaaaaa-1111-1111-1111-111111111111" },
			{ email: "me@home.example", org: "cccccccc-3333-3333-3333-333333333333" },
		],
		"corp.example",
	);
	const fetchImpl = async (_url: string, init: RequestInit) => {
		calls++;
		if (fail) throw new Error("network down");
		const tok = String((init.headers as Record<string, string>).authorization).replace(/^Bearer /, "");
		return new Response("{}", { status: 200, headers: { [ORG_HEADER]: orgByToken[tok] ?? "" } });
	};
	const readSecret = (item: string) => (item === installation.claudeWork ? apToken : item === installation.claudePersonal ? "tok-pers-1" : undefined);

	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(calls, 2);
	assert.deepEqual(workerOrgs(() => t), {
		ap: { org: "aaaaaaaa-1111-1111-1111-111111111111", fresh: true, verifiedAt: 1_000_000 },
		personal: { org: "cccccccc-3333-3333-3333-333333333333", fresh: true, verifiedAt: 1_000_000 },
	});
	assert.equal(checkWorkerOrg("ap", workerOrgs(() => t), known).state, "verified");

	// Within TTL: cached, zero additional probes.
	t += 60_000;
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(calls, 2);
	assert.equal(workerOrgs(() => t).ap?.fresh, true);

	// Past TTL while offline: retains last org for mismatch safety, but fresh=false so checkWorkerOrg returns stale, NEVER verified.
	t += 61 * 60_000;
	fail = true;
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(calls, 4);
	assert.equal(workerOrgs(() => t).ap?.org, "aaaaaaaa-1111-1111-1111-111111111111");
	assert.equal(workerOrgs(() => t).ap?.fresh, false);
	assert.equal(checkWorkerOrg("ap", workerOrgs(() => t), known).state, "stale");

	// Token rotated: immediately re-probes even within TTL.
	fail = false;
	apToken = "tok-ap-2";
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(workerOrgs(() => t).ap?.org, "bbbbbbbb-2222-2222-2222-222222222222");
	assert.equal(workerOrgs(() => t).ap?.fresh, true);

	// Token removed: clears cached org.
	apToken = undefined;
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(workerOrgs(() => t).ap, undefined);
	resetWorkerOrgs();
});

test("knownOrgs and checkWorkerOrg require positive match + freshness and distinguish unknown, stale, inferred, verified, and mismatch", () => {
	const known = knownOrgs(
		[
			{ email: "work@corp.example", org: "org-ap-0001" },
			{ email: "me@home.example", org: "org-pers-0002" },
			{ org: "org-pers-0003", fallback: "personal" },
		],
		"corp.example",
	);
	assert.deepEqual(known, [
		{ org: "org-ap-0001", account: "ap", source: "signin" },
		{ org: "org-pers-0002", account: "personal", source: "signin" },
		{ org: "org-pers-0003", account: "personal", source: "inferred" },
	]);

	// No probe -> unknown
	assert.deepEqual(checkWorkerOrg("ap", {}, known), { state: "unknown" });

	// Unknown org with empty known list must NOT return verified
	const unk = checkWorkerOrg("ap", { ap: "org-unknown-000" }, []);
	assert.equal(unk.state, "unknown");
	assert.equal(unk.org, "org-unknown-000");

	// Fresh positive match against email-backed sign-in -> verified
	assert.deepEqual(checkWorkerOrg("ap", { ap: "org-ap-0001", personal: "org-pers-0002" }, known), { state: "verified", org: "org-ap-0001" });

	// Positive match only via fallback dir (no email) -> inferred (not verified)
	const inf = checkWorkerOrg("personal", { personal: "org-pers-0003" }, known);
	assert.equal(inf.state, "inferred");
	assert.equal(inf.org, "org-pers-0003");

	// Stale probe -> stale (not verified), while stale mismatch still flags mismatch
	const st = checkWorkerOrg("ap", { ap: { org: "org-ap-0001", fresh: false, verifiedAt: 1000 } }, known);
	assert.equal(st.state, "stale");
	const stMis = checkWorkerOrg("ap", { ap: { org: "org-pers-0002", fresh: false, verifiedAt: 1000 } }, known);
	assert.equal(stMis.state, "mismatch");

	const m1 = checkWorkerOrg("ap", { ap: "org-pers-0002" }, known);
	assert.equal(m1.state, "mismatch");
	const m2 = checkWorkerOrg("ap", { ap: "org-same-0009", personal: "org-same-0009" }, []);
	assert.equal(m2.state, "mismatch");
});
