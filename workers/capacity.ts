// A budget is advisory. The shared CPU slot itself is enforced by claimWaiting.
import { availableParallelism, freemem, loadavg, totalmem } from "node:os";

export function hostCapacity() {
	const cores = availableParallelism();
	const load = loadavg()[0];
	return {
		cores, load1m: Math.round(load * 100) / 100,
		freeMiB: Math.floor(freemem() / 1048576), totalMiB: Math.floor(totalmem() / 1048576),
		workerThreads: threadBudget(cores, load),
	};
}

export function threadBudget(cores: number, load: number) {
	// Leave room for the server and UI. Load includes other processes on the host.
	return Math.max(1, Math.min(Math.floor(cores / 2), cores - 1 - Math.ceil(load)));
}

// Match the executable of a direct shell command only. Never parse arbitrary
// scripts or infer work from filenames, quoted strings or agent prompts.
export function computeCommand(command: string): boolean {
	const direct = command.trim().replace(/^(?:[A-Za-z_]\w*=[^\s;&|]+\s+)*/, "");
	const [bin, ...args] = direct.split(/\s+/);
	const name = bin.split("/").pop();
	if (["-h", "--help", "-version", "--version"].includes(args[0])) return false;
	if (name === "ffmpeg") return args.includes("-i") && !args.some((x,i) => x === "copy" && ["-c","-codec","-c:v","-vcodec"].includes(args[i-1]));
	if (name === "blender") return args.some(x => ["-a","--render-anim","-f","--render-frame"].includes(x));
	return name === "HandBrakeCLI" || name === "x265" || name === "x264";
}

export function shellEnvironment(base: NodeJS.ProcessEnv, job: { from?: string; heavy?: boolean }, budget?: number) {
	const env = { ...base };
	// A queued job can be started by a different thread or by the server tick.
	if (job.from) env.REXCEL_THREAD = job.from;
	else delete env.REXCEL_THREAD;
	if (job.heavy) {
		const limit = String(budget ?? hostCapacity().workerThreads);
		env.LOG_JOB_THREADS = limit;
		for (const name of ["OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"]) env[name] ??= limit;
	}
	return env;
}
