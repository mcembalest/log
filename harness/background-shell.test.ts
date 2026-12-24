import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { getPriority } from "node:os";
import { join } from "node:path";

test("macOS shell gives up priority without altering argv or the server", { skip: process.platform !== "darwin" }, () => {
	const before = getPriority();
	const result = execFileSync(join(import.meta.dirname, "background-shell.sh"), ["-c", 'printf "%s|" "$1"; exec "$2" -p \'require("node:os").getPriority()\'', "bash", "two words $HOME", process.execPath], { encoding: "utf8" });
	assert.equal(result.trim(), "two words $HOME|" + Math.min(19, before + 5));
	assert.equal(getPriority(), before);
});
