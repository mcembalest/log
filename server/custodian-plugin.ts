// Device Custodian as a standard plugin: serves GET /api/custodian (host vitals plus recent reaper receipts) and
// declares as live settings the custodian's pressure thresholds and the default-off operator opt-in to scheduled tidy.
// custodian.ts reads them through liveThresholds and scheduledTidyAllowed, so a change applies on the next sample, no
// restart. Unset, or outside server boot, the defaults apply: the custodian's thresholds, and tidy off (report-only).
import type { SettingDef } from "./config.ts";
import {
	CUSTODIAN_SETTINGS,
	DEFAULT_CRITICAL_LOAD_RATIO,
	DEFAULT_MIN_FREE_DISK_GB,
	DEFAULT_SHED_LOAD_RATIO,
	liveThresholds,
	readCustodianReceipts,
	sampleHostVitals,
} from "./custodian.ts";
import { defineServerPlugin, type LogPlugin, type PluginRoute } from "./plugins.ts";

export const CUSTODIAN_ROUTES: readonly PluginRoute[] = Object.freeze([{ method: "GET", path: "/api/custodian" }]);

export const CUSTODIAN_CONFIG_SCHEMA: Record<string, SettingDef> = {
	[CUSTODIAN_SETTINGS.shedLoadRatio]: {
		group: "system", type: "number", default: DEFAULT_SHED_LOAD_RATIO, min: 0.1, max: 16, step: 0.1,
		label: "Custodian: shed at load per core",
		help: "Load per core at or above which background work (daily rounds, sweeps) waits.",
	},
	[CUSTODIAN_SETTINGS.criticalLoadRatio]: {
		group: "system", type: "number", default: DEFAULT_CRITICAL_LOAD_RATIO, min: 0.1, max: 32, step: 0.1,
		label: "Custodian: critical at load per core",
		help: "Load per core at or above which the host counts as critical (never below the shed level).",
	},
	[CUSTODIAN_SETTINGS.minFreeDiskGb]: {
		group: "system", type: "number", default: DEFAULT_MIN_FREE_DISK_GB, min: 0, max: 100000, step: 1, unit: "GB",
		label: "Custodian: minimum free disk",
		help: "Free disk below which background work waits, whatever the free fraction (0 = no absolute floor).",
	},
	[CUSTODIAN_SETTINGS.scheduledTidy]: {
		group: "system", type: "switch", default: false,
		label: "Custodian: scheduled tidy (deletes)",
		help: "Off: the custodian only reports stale worktrees and contained folders. On: the watchdog runs the audited tidy at most daily, only while Log is healthy and the host is nominal. Scratch stays report-only either way.",
	},
};

export const custodianPlugin = (opts: { home?: string } = {}): LogPlugin => defineServerPlugin({
	name: "custodian",
	kind: "standard",
	description: "Device custodian: host vitals, pressure zones and reaper receipts",
	version: "1.0.0",
	configSchema: CUSTODIAN_CONFIG_SCHEMA,
	routes: CUSTODIAN_ROUTES,
	setup(c) {
		const home = opts.home ?? c.home;
		return {
			handle(req, res, url, { json }) {
				if (url.pathname !== "/api/custodian" || req.method !== "GET") return false;
				json(req, res, { ...sampleHostVitals({ home, thresholds: liveThresholds(home) }), receipts: readCustodianReceipts(home, 20) });
				return true;
			},
		};
	},
});
