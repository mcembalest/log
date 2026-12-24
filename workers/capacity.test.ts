import test from "node:test";
import assert from "node:assert/strict";
import { computeCommand, shellEnvironment, threadBudget } from "./capacity.ts";

test("recognize direct encodes without claiming probes, prompts or stream copies", () => {
	for (const command of ["ffmpeg -i in.mov out.mp4", "ffmpeg -i a -c:a copy -c:v libx264 b", "A=1 /opt/bin/blender scene -f 4", "HandBrakeCLI -i file"]) assert.ok(computeCommand(command));
	for (const command of ["ffprobe file", "echo ffmpeg -i file", "ffmpeg -version", "ffmpeg -i a -c copy b", "cat scene.blend"]) assert.ok(!computeCommand(command));
});

test("heavy workers get headroom and the submitting thread even on another thread's sweep", () => {
	assert.equal(threadBudget(8, 0), 4);
	assert.equal(threadBudget(8, 5), 2);
	assert.equal(threadBudget(1, 12), 1);
	const base = {REXCEL_THREAD:"3", OMP_NUM_THREADS:"2"};
	const env = shellEnvironment(base, {from:"4", heavy:true}, 3);
	assert.equal(env.REXCEL_THREAD, "4");
	assert.equal(env.OMP_NUM_THREADS,"2");
	assert.equal(env.OPENBLAS_NUM_THREADS,"3");
	assert.equal(env.LOG_JOB_THREADS,"3");
	assert.equal(base.REXCEL_THREAD, "3");
	assert.deepEqual(shellEnvironment(base, {}), {OMP_NUM_THREADS:"2"});
});
