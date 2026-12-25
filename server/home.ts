// Log's runtime folder: LOG_HOME, else the older REXCEL_HOME, else ~/.log-server.
// Kept in its own tiny file so state.ts and config.ts never cycle with places.ts.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_HOME_DIR = ".log-server";

export const logHome = (env: NodeJS.ProcessEnv = process.env): string =>
	env.LOG_HOME || env.REXCEL_HOME || join(env.HOME || homedir(), DEFAULT_HOME_DIR);

// Optional private instance directory (profile.json, ui.json, plugins/, ops/):
// LOG_INSTANCE, else <logHome>/instance (~/.log-server/instance on fresh installs).
export const logInstance = (env: NodeJS.ProcessEnv = process.env): string =>
	env.LOG_INSTANCE ? resolve(env.LOG_INSTANCE) : join(logHome(env), "instance");
