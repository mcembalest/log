// Behavioral evaluation for parallel user intents from one conversation (Main).
// Disposable fixtures only: no live requests, no live homepage/server changes.
// Exercises real Log primitives (server/inputs.ts, server/steer.ts, server/nonce.ts, workers/runner.ts)
// across five scenarios ("also B", "change only B", "how is A?", "stop B", restart mid-flight)
// to verify existing behavior and pin exact architectural gaps.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { stateDb } from "../server/state.ts";
import { userInput } from "../server/inputs.ts";
import { interrupt } from "../server/steer.ts";
import { submitOnce } from "../server/nonce.ts";
import { openStore } from "../workers/jobs-store.ts";
import { replyRun, startRun, stopRun, sweepRuns, waitRun } from "../workers/runner.ts";
import { endRunners } from "../workers/test-runners.ts";

process.env.LOG_RUN_LAUNCH = "direct";

const inHome = (name: string, body: (home: string, site: string) => Promise<void>) =>
	test(name, async () => {
		const home = mkdtempSync(join(tmpdir(), "parallel-intents-"));
		const site = join(home, "site");
		mkdirSync(join(site, "log-server"), { recursive: true });
		writeFileSync(join(site, "log-server", "index.html"), "<h1>log-server docs</h1>\n");
		writeFileSync(join(site, "index.html"), "<h1>old homepage</h1>\n");
		stateDb(home);
		try {
			await body(home, site);
		} finally {
			await endRunners(home);
			rmSync(home, { recursive: true, force: true });
		}
	});

const until = async (ok: () => boolean, ms = 5000) => {
	const end = Date.now() + ms;
	while (Date.now() < end && !ok()) await new Promise((r) => setTimeout(r, 40));
	assert.ok(ok(), "condition timed out");
};

inHome("1. 'also B' while A is running: worker jobs run concurrently and preserve shared constraint /log-server/", async (home, site) => {
	const store = openStore(home);
	const logFile = join(home, "events.log");
	// Goal A: simplify docs skeleton (touches docs-skeleton.md only, preserves /log-server/)
	const a = startRun({
		home,
		cwd: site,
		name: "goal-A-docs-skeleton",
		cmd: `echo "A:start" >> ${logFile}; i=0; until test -f b-started; do i=$((i+1)); test "$i" -le 200 || exit 1; sleep 0.05; done; printf "# Start\\n## How it works\\n## Reference\\n" > ${join(site, "docs-skeleton.md")}; echo "A:done" >> ${logFile}; echo "DONE: docs skeleton ready"`,
	});
	await until(() => store.read(a.id)?.outcome === "running" && existsSync(logFile));

	// Goal B arrives while A is running: redirect homepage while preserving /log-server/
	const b = startRun({
		home,
		cwd: site,
		name: "goal-B-homepage-redirect",
		cmd: `echo "B:start" >> ${logFile}; touch b-started; printf "<meta http-equiv=refresh content='0;url=/new'>\\n" > ${join(site, "index.html")}; echo "B:done" >> ${logFile}; echo "DONE: homepage redirected"`,
	});

	const [ra, rb] = await Promise.all([waitRun(a.id, home), waitRun(b.id, home)]);
	assert.equal(ra.outcome, "DONE");
	assert.equal(rb.outcome, "DONE");
	// Overlap proves concurrency: B started before A finished
	const evs = readFileSync(logFile, "utf8").trim().split("\n");
	assert.equal(evs[0], "A:start");
	assert.ok(evs.includes("B:start") && evs.indexOf("B:start") < evs.indexOf("A:done"), `expected concurrent overlap, got ${evs.join(",")}`);
	// Shared constraint preserved & both deliverables intact
	assert.equal(readFileSync(join(site, "log-server", "index.html"), "utf8"), "<h1>log-server docs</h1>\n");
	assert.match(readFileSync(join(site, "docs-skeleton.md"), "utf8"), /## Reference/);
	assert.match(readFileSync(join(site, "index.html"), "utf8"), /url=\/new/);
});

inHome("2. 'change only B': replyRun rejects live steer (gap), stop+relaunch lets latest B win while A completes once", async (home, site) => {
	const store = openStore(home);
	const aCount = join(home, "a-count.log");
	const a = startRun({
		home,
		cwd: site,
		name: "goal-A",
		cmd: `sleep 0.6; echo A >> ${aCount}; echo "DONE: A"`,
	});
	const b1 = startRun({
		home,
		cwd: site,
		name: "goal-B-v1",
		cmd: `sleep 3; printf "OLD_REDIRECT\\n" > ${join(site, "index.html")}; echo "DONE: B v1"`,
	});
	await until(() => store.read(a.id)?.outcome === "running" && store.read(b1.id)?.outcome === "running");

	// GAP: workers/runner.ts replyRun cannot steer an in-flight job (throws before end or without sessionId)
	assert.throws(() => replyRun(b1.id, "redirect to /v2 instead, keep /log-server/", home), /has no conversation|is running/);

	// Current workaround: stop only B1 and launch B2 with the latest instruction; A keeps running untouched
	stopRun(b1.id, home);
	const rb1 = await waitRun(b1.id, home);
	assert.equal(rb1.outcome, "stopped");
	const b2 = startRun({
		home,
		cwd: site,
		name: "goal-B-v2",
		cmd: `printf "LATEST_V2_REDIRECT\\n" > ${join(site, "index.html")}; echo "DONE: B v2"`,
	});

	const [ra, rb2] = await Promise.all([waitRun(a.id, home), waitRun(b2.id, home)]);
	assert.equal(ra.outcome, "DONE");
	assert.equal(rb2.outcome, "DONE");
	assert.deepEqual(readFileSync(aCount, "utf8").trim().split("\n"), ["A"]); // A ran once
	assert.equal(readFileSync(join(site, "index.html"), "utf8"), "LATEST_V2_REDIRECT\n"); // B's latest won
	assert.equal(readFileSync(join(site, "log-server", "index.html"), "utf8"), "<h1>log-server docs</h1>\n");
});

inHome("3. 'how is A?' + 'stop B': status read is non-disruptive and stopping B leaves A intact", async (home, site) => {
	const store = openStore(home);
	const a = startRun({
		home,
		cwd: site,
		name: "goal-A",
		cmd: `sleep 0.5; echo "A_DELIVERABLE" > ${join(site, "a.txt")}; echo "DONE: A"`,
	});
	const b = startRun({
		home,
		cwd: site,
		name: "goal-B",
		cmd: `sleep 30; echo "B_LATE_SIDE_EFFECT" > ${join(site, "b-late.txt")}`,
	});
	await until(() => store.read(a.id)?.outcome === "running" && store.read(b.id)?.outcome === "running");

	// "how is A?": observational read does not disturb either job
	const snapA = store.read(a.id);
	assert.equal(snapA?.outcome, "running");
	assert.equal(store.read(b.id)?.outcome, "running");

	// "stop B": terminates only B; A finishes normally
	stopRun(b.id, home);
	const [ra, rb] = await Promise.all([waitRun(a.id, home), waitRun(b.id, home)]);
	assert.equal(rb.outcome, "stopped");
	assert.equal(ra.outcome, "DONE");
	assert.equal(existsSync(join(site, "b-late.txt")), false);
	assert.equal(readFileSync(join(site, "a.txt"), "utf8"), "A_DELIVERABLE\n");
});

inHome("4. Restart mid-flight: sweepRuns + submitOnce guarantee single delivery, zero duplicate side effects, zero lost deliverables", async (home, site) => {
	const a = startRun({
		home,
		cwd: site,
		name: "goal-A",
		cmd: `sleep 0.15; echo "A_OK" > ${join(site, "a.txt")}; echo "DONE: A"`,
	});
	const b = startRun({
		home,
		cwd: site,
		name: "goal-B-latest",
		cmd: `sleep 0.15; echo "B_LATEST" > ${join(site, "b.txt")}; echo "DONE: B latest"`,
	});
	await Promise.all([waitRun(a.id, home), waitRun(b.id, home)]);

	// First server instance fails mid-tell (simulating crash/restart)
	await sweepRuns(async () => {
		throw new Error("server restarting");
	}, home).catch(() => {});

	// Restarted server instance runs sweep twice; each job must be delivered once
	const delivered: string[] = [];
	const tell = async (j: { name: string; outcome: string }) => delivered.push(`${j.name}:${j.outcome}`);
	await sweepRuns(tell, home);
	await sweepRuns(tell, home);
	assert.deepEqual(delivered.sort(), ["goal-A:DONE", "goal-B-latest:DONE"]);

	// Real pi-durable Harness restart: replaying B's latest nonce across close+reopen commits once
	const piDb = join(home, "pi-restart.sqlite");
	const openH = async () =>
		Harness.open(await openNodeSqliteStorage(piDb), { models: createModels({}), registry: createRegistry() }, BACKGROUND_CONTEXT);
	const h1 = await openH();
	const root1 = await h1.root(BACKGROUND_CONTEXT);
	const opts = { scope: "send", sender: "max", nonce: "intent-b-v2", payload: { text: "change only B" }, ctx: BACKGROUND_CONTEXT };
	const r1 = await submitOnce(root1, userInput("change only B"), opts);
	assert.equal(r1.status, "submitted");
	await h1.close(BACKGROUND_CONTEXT);

	const h2 = await openH();
	const root2 = await h2.root(BACKGROUND_CONTEXT);
	const r2 = await submitOnce(root2, userInput("change only B"), opts);
	assert.equal(r2.status, "duplicate");
	const page = await root2.entries({}, 50, undefined, BACKGROUND_CONTEXT);
	const inbox = (await h2.snapshot(InboxDoc, root2.id, BACKGROUND_CONTEXT))?.items ?? [];
	const userMsgs = page.items.filter((e) => e.kind === "log.user").length + inbox.filter((i) => i.entry?.kind === "log.user").length;
	assert.equal(userMsgs, 1);
	await h2.close(BACKGROUND_CONTEXT);
	assert.equal(readFileSync(join(site, "a.txt"), "utf8"), "A_OK\n");
	assert.equal(readFileSync(join(site, "b.txt"), "utf8"), "B_LATEST\n");
});

test("5. Main inline-turn gaps: userInput submits as steer (not followUp), and interrupting a running tool aborts A's active step", async () => {
	const draft = userInput("also redirect my homepage");
	// Existing behavior: Main submits the user's message with whenBusy:"steer" (waits for current tool round to finish).
	// Gap in log.ts:510: steer(id) only acts when item.mode === "followUp", so Steer button no-ops on mode:"steer" items.
	assert.equal(draft.whenBusy, "steer");

	// Existing behavior: interrupt() aborts running tool tasks rather than spawning a concurrent lane.
	const aborted: number[] = [];
	const fakeHarness = { async abortTask(id: number) { aborted.push(id); } };
	const kind = await interrupt(fakeHarness, { tools: [{ taskId: 42, status: "running" }] }, () => false, {});
	assert.equal(kind, "tools");
	assert.deepEqual(aborted, [42]);
});
