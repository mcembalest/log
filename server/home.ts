// Log's runtime folder: LOG_HOME, else the older REXCEL_HOME, else ~/.rexcel.
// Kept in its own tiny file so state.ts and config.ts never cycle with places.ts.
import { homedir } from "node:os";
import { join } from "node:path";

export const logHome = (env: NodeJS.ProcessEnv = process.env): string =>
	env.LOG_HOME || env.REXCEL_HOME || join(env.HOME || homedir(), ".rexcel");
