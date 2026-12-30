// Log can't report its own death, so this runs beside it as its own launchd job (local.log.log.watchdog, every
// minute): it beats to the dead-man Worker off the mini (deadman/), asks /api/health, and after two misses pushes the user through the
// same Web Push subscriptions the server keeps, then once more when Log answers again.
//   bun server/watchdog.ts          one check (what launchd runs)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logHome } from "./places.ts";
import { startPush } from "./push.ts";
import { conf } from "./config.ts";
import { readSecretSync } from "./secrets.ts";
import { reapCustodian, sampleHostVitals, type HostVitals } from "./custodian.ts";

const home = logHome();
const STATE = join(home, "watchdog.json");
const read = () => {
	try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return { misses: 0, told: false }; }
};
const s = read();
let ok = false;
try {
	ok = (await fetch("http://localhost:4747/api/health", { signal: AbortSignal.timeout(10_000) })).status === 200;
} catch {}
const push = () => startPush({ home });
// The beat to the dead-man Worker off the mini (deadman/), which pushes when the mini itself goes quiet.
try {
	const url = conf("wiring.deadman", home);
	const token = readSecretSync("log-deadman-token");
	if (url && token) await fetch(`${url}/beat`, { method: "POST", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
} catch {}
// The custodian (custodian.ts), after the health check and the beat so it can never delay or break them: sample host
// vitals and reap only verified Log test orphans and stale scratch spills, leaving a receipt when it does.
let vitals: HostVitals | undefined;
try {
	vitals = sampleHostVitals({ home });
	if (vitals.orphans.length || vitals.scratchSpills.length) await reapCustodian({ dryRun: false, home });
} catch {}
const load = vitals && vitals.pressure !== "nominal"
	? ` Host pressure ${vitals.pressure} (load ${vitals.host.load1.toFixed(1)} on ${vitals.host.cpus} cores, ${Math.round(vitals.host.diskFreeBytes / 2 ** 30)} GB disk free).`
	: "";
if (ok) {
	if (s.told) await push().notify(`Log is back after about ${s.misses} minutes down.`, "watchdog");
	writeFileSync(STATE, JSON.stringify({ misses: 0, told: false }));
} else {
	s.misses++;
	if (s.misses >= 2 && !s.told) {
		await push().notify(`Log hasn't answered for ${s.misses} minutes. Last lines: ~/.log/out/server.err.${load}`, "watchdog");
		s.told = true;
	}
	writeFileSync(STATE, JSON.stringify(s));
}
process.exit(0);
