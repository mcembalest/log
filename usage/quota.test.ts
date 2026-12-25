import test from "node:test";
import assert from "node:assert/strict";
import { TZ } from "../server/organs.ts";
import { planStates } from "./quota.ts";

const now = Date.UTC(2026, 10, 30, 12); // Mon 30 Nov 12:00 UTC
const sat = Date.UTC(2026, 11, 5, 15); // Sat 5 Dec 15:00 UTC
const fri = Date.UTC(2026, 11, 4, 10, 17);
const fmt = (ms: number, withTime = false) => {
	const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms).map((x) => [x.type, x.value]));
	return withTime ? `${p.weekday} ${p.hour}:${p.minute}` : p.weekday;
};
type Win = { utilization: number; status: string; resetsAt: number };
const win = (u: number, status = "allowed", resetsAt = sat): Win => ({ utilization: u, status, resetsAt });
const rep = (w5: Win, w7: Win, overageInUse = false, resetsAt?: number) => ({
	anthropic: { windows: { "5h": w5, "7d": w7 }, overageInUse },
	agy: { lastExhaustion: resetsAt ? { resetsAt } : undefined },
});

test("claude: rejected with overage in use", () => {
	assert.equal(planStates(rep(win(0.2), win(1, "rejected"), true), now).claude, `7d 100% · overage on · resets ${fmt(sat)}`);
});
test("claude: rejected, overage off", () => {
	assert.equal(planStates(rep(win(0.2), win(1, "rejected", fri)), now).claude, `capped until ${fmt(fri, true)}`);
});
test("claude: higher window, resets only over 80%", () => {
	assert.equal(planStates(rep(win(0.93), win(0.4)), now).claude, `5h 93% · resets ${fmt(sat)}`);
	assert.equal(planStates(rep(win(0.1), win(0.4)), now).claude, "7d 40%");
});
test("ai-pro and api-key", () => {
	assert.equal(planStates(rep(win(0), win(0), false, fri), now)["ai-pro"], `capped until ${fmt(fri, true)}`);
	assert.equal(planStates(rep(win(0), win(0), false, now - 1), now)["ai-pro"], "weekly cap");
	assert.equal(planStates({}, now)["api-key"], "billed per token");
});
