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
		assert.equal(interactiveAccount(f, "corp.example"), "ap");

		writeFileSync(f, JSON.stringify({ oauthAccount: { emailAddress: "user@personal.example", organizationUuid: "11111111-1111-1111-1111-111111111111" } }));
		assert.deepEqual(readSignIn(f), { email: "user@personal.example", org: "11111111-1111-1111-1111-111111111111" });
		assert.equal(interactiveAccount(f, "corp.example"), "personal");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("probeOrgId uses non-billing GET /v1/models and validates org header", async () => {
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

	const badHeaderFetch = async () => new Response("{}", { status: 200, headers: { [ORG_HEADER]: "bad header!" } });
	assert.equal(await probeOrgId("fixture-tok", badHeaderFetch), undefined);

	const offlineFetch = async () => {
		throw new Error("offline");
	};
	assert.equal(await probeOrgId("fixture-tok", offlineFetch), undefined);
});

test("warmWorkerOrgs caches per token fingerprint, refreshes on token change, and retains last org on transient failure", async () => {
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
	const fetchImpl = async (_url: string, init: RequestInit) => {
		calls++;
		if (fail) throw new Error("network down");
		const tok = String((init.headers as Record<string, string>).authorization).replace(/^Bearer /, "");
		return new Response("{}", { status: 200, headers: { [ORG_HEADER]: orgByToken[tok] ?? "" } });
	};
	const readSecret = (item: string) => (item === installation.claudeWork ? apToken : item === installation.claudePersonal ? "tok-pers-1" : undefined);

	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(calls, 2);
	assert.deepEqual(workerOrgs(), { ap: "aaaaaaaa-1111-1111-1111-111111111111", personal: "cccccccc-3333-3333-3333-333333333333" });

	// Within TTL: cached, zero additional probes.
	t += 60_000;
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(calls, 2);

	// Past TTL while offline: keeps previous org for same token.
	t += 61 * 60_000;
	fail = true;
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(calls, 4);
	assert.equal(workerOrgs().ap, "aaaaaaaa-1111-1111-1111-111111111111");

	// Token rotated: immediately re-probes even within TTL.
	fail = false;
	apToken = "tok-ap-2";
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(workerOrgs().ap, "bbbbbbbb-2222-2222-2222-222222222222");

	// Token removed: clears cached org.
	apToken = undefined;
	await warmWorkerOrgs({ readSecret, fetchImpl, now: () => t });
	assert.equal(workerOrgs().ap, undefined);
	resetWorkerOrgs();
});

test("knownOrgs and checkWorkerOrg detect verified, unverified, and mismatched orgs", () => {
	const known = knownOrgs(
		[
			{ email: "work@corp.example", org: "org-ap-0001" },
			{ email: "me@home.example", org: "org-pers-0002" },
			{ org: "org-pers-0003", fallback: "personal" },
		],
		"corp.example",
	);
	assert.deepEqual(known, [
		{ org: "org-ap-0001", account: "ap" },
		{ org: "org-pers-0002", account: "personal" },
		{ org: "org-pers-0003", account: "personal" },
	]);

	assert.deepEqual(checkWorkerOrg("ap", {}, known), { state: "unverified" });
	assert.deepEqual(checkWorkerOrg("ap", { ap: "org-ap-0001", personal: "org-pers-0002" }, known), { state: "verified", org: "org-ap-0001" });
	const m1 = checkWorkerOrg("ap", { ap: "org-pers-0002" }, known);
	assert.equal(m1.state, "mismatch");
	const m2 = checkWorkerOrg("ap", { ap: "org-same-0009", personal: "org-same-0009" }, []);
	assert.equal(m2.state, "mismatch");
});
