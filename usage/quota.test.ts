import test from "node:test";
import assert from "node:assert/strict";
import { planStates } from "./quota.ts";

const now = Date.UTC(2026, 10, 30, 12); // Mon 30 Nov 07:00 EST
const sat = Date.UTC(2026, 11, 5, 15); // Sat 5 Dec 10:00 EST
type Win = { utilization: number; status: string; resetsAt: number };
const win = (u: number, status = "allowed", resetsAt = sat): Win => ({ utilization: u, status, resetsAt });
const rep = (w5: Win, w7: Win, overageInUse = false, resetsAt?: number) => ({
	anthropic: { windows: { "5h": w5, "7d": w7 }, overageInUse },
	agy: { lastExhaustion: resetsAt ? { resetsAt } : undefined },
});

test("claude: rejected with overage in use", () => {
	assert.equal(planStates(rep(win(0.2), win(1, "rejected"), true), now).claude, "7d 100% · overage on · resets Sat");
});
test("claude: rejected, overage off", () => {
	assert.equal(planStates(rep(win(0.2), win(1, "rejected", Date.UTC(2026, 11, 4, 10, 17))), now).claude, "capped until Fri 05:17");
});
test("claude: higher window, resets only over 80%", () => {
	assert.equal(planStates(rep(win(0.93), win(0.4)), now).claude, "5h 93% · resets Sat");
	assert.equal(planStates(rep(win(0.1), win(0.4)), now).claude, "7d 40%");
});
test("ai-pro and api-key", () => {
	assert.equal(planStates(rep(win(0), win(0), false, Date.UTC(2026, 11, 4, 10, 17)), now)["ai-pro"], "capped until Fri 05:17");
	assert.equal(planStates(rep(win(0), win(0), false, now - 1), now)["ai-pro"], "weekly cap");
	assert.equal(planStates({}, now)["api-key"], "billed per token");
});
