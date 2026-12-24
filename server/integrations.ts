// Settings consumed by optional installation adapters. Reading these is independent
// of whether an adapter is installed and never starts a service.
import { conf } from "./config.ts";

export const backupSettings = (home?: string) => ({
	keepDaily: conf("backups.keepDaily", home),
	bucket: conf("backups.r2Bucket", home),
});
export const voiceSettings = (home?: string) => ({
	account: conf("wiring.voiceAccount", home),
	bucket: conf("wiring.voiceBucket", home),
});
export const sharingSettings = (home?: string) => ({
	namespace: conf("wiring.shareKv", home),
	owners: conf("wiring.shareOwners", home),
});
export const scanControlPort = (home?: string) => conf("system.scanPort", home);
