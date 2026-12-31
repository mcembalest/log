// Log can't report its own death, so this runs beside it as its own launchd job (local.log.log.watchdog, every
// minute): it beats to the dead-man Worker off the mini (deadman/), asks /api/health, and after two misses pushes the user through the
// same Web Push subscriptions the server keeps, then once more when Log answers again.
//   bun server/watchdog.ts          one check (what launchd runs)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logHome } from "./places.ts";
import { startPush } from "./push.ts";
import { conf, registerPluginSchema } from "./config.ts";
import { readSecretSync } from "./secrets.ts";
import { reapCustodian, sampleHostVitals, scheduledTidyAllowed, scheduledTidyWanted, tidyDue, type HostVitals } from "./custodian.ts";
import { CUSTODIAN_CONFIG_SCHEMA } from "./custodian-plugin.ts";

const home = logHome();
// The custodian's plugin settings (thresholds, the scheduled-tidy opt-in), so this process reads them as the server does.
try { registerPluginSchema({ custodian: CUSTODIAN_CONFIG_SCHEMA }); } catch {}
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
// vitals here (the push names the pressure); reaping and tidying wait until after the push, at the end.
let vitals: HostVitals | undefined;
try {
	vitals = sampleHostVitals({ home });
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
// Reap only verified Log test orphans (scratch matches alone must not trigger a run every minute). The audited tidy
// deletes, so it runs only with the operator's opt-in (custodian.scheduledTidy, default off), Log healthy, the host
// nominal, stale candidates present and the cooldown passed. Otherwise the stale counts stay a report in the vitals.
try {
	const tidy = scheduledTidyWanted(vitals, { optIn: scheduledTidyAllowed(home), healthOk: ok, due: () => tidyDue(home, Date.now()) });
	if (vitals && (vitals.orphans.length || tidy)) await reapCustodian({ dryRun: false, home, tidy });
} catch {}
process.exit(0);
