import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { extractTree } from "./git.js";
import { command } from "./process.js";

export const MIN_ACT_VERSION = "0.2.99";

export type ActPlatform = {
	label: string;
	image: string;
};

export type ActArgvOptions = {
	event: "pull_request" | "push";
	workflowPath: string;
	jobs?: number;
	platforms: ActPlatform[];
};

export function buildActArgs(options: ActArgvOptions): string[] {
	const args = [
		options.event,
		"-W",
		options.workflowPath,
		"--json",
		"--container-daemon-socket",
		"-",
	];
	if (options.jobs !== undefined) {
		args.push("--concurrent-jobs", String(options.jobs));
	}
	for (const { label, image } of options.platforms) {
		args.push("-P", `${label}=${image}`);
	}
	return args;
}

export function parseSemver(
	text: string,
): [number, number, number] | undefined {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isVersionAtLeast(actual: string, minimum: string): boolean {
	const a = parseSemver(actual);
	const b = parseSemver(minimum);
	if (!(a && b)) return false;
	for (let i = 0; i < 3; i++) {
		if (a[i] > b[i]) return true;
		if (a[i] < b[i]) return false;
	}
	return true;
}

export async function checkDocker(): Promise<void> {
	try {
		await command(["docker", "info"]);
	} catch {
		throw new Error(
			"error: docker is required for --from-workflow; install and start Docker, then run lapdog checks --from-workflow",
		);
	}
}

export async function checkAct(minVersion = MIN_ACT_VERSION): Promise<string> {
	let output: string;
	try {
		const res = await command(["act", "--version"]);
		output = `${res.stdout}\n${res.stderr}`.trim();
	} catch {
		throw new Error(
			`error: act >= ${minVersion} is required for --from-workflow; install nektos/act (https://nektosact.com), then run lapdog checks --from-workflow`,
		);
	}
	if (!isVersionAtLeast(output, minVersion)) {
		throw new Error(
			`error: act >= ${minVersion} is required for --from-workflow (found: ${output}); upgrade nektos/act and try again`,
		);
	}
	return output;
}

export async function ensureDockerImages(
	images: readonly string[],
	onPull?: (image: string) => void,
): Promise<void> {
	for (const image of images) {
		let present = false;
		try {
			await command(["docker", "image", "inspect", image]);
			present = true;
		} catch {
			present = false;
		}
		if (present) continue;
		onPull?.(image);
		try {
			await command(["docker", "pull", image]);
		} catch {
			throw new Error(
				`error: could not pull Docker image ${image}; check your network and Docker daemon`,
			);
		}
	}
}

export async function prepareNeutralCopy(options: {
	root: string;
	sha: string;
	repoName: string;
	workflowRelPath: string;
	trimmedWorkflowYaml: string;
}): Promise<string> {
	const baseDir = process.env.LAPDOG_ACT_TMPDIR ?? "/tmp/lapdog";
	const safeRepo = options.repoName.replace(/[^A-Za-z0-9._-]/g, "_");
	const copyDir = join(baseDir, safeRepo);
	await rm(copyDir, { recursive: true, force: true });
	await mkdir(copyDir, { recursive: true });
	try {
		await extractTree(options.root, options.sha, ".", copyDir);
		const targetWorkflow = join(copyDir, options.workflowRelPath);
		await mkdir(dirname(targetWorkflow), { recursive: true });
		await writeFile(targetWorkflow, options.trimmedWorkflowYaml, "utf8");
		return copyDir;
	} catch (error) {
		await rm(copyDir, { recursive: true, force: true });
		throw error;
	}
}

export async function removeNeutralCopy(copyDir: string): Promise<void> {
	await rm(copyDir, { recursive: true, force: true });
}

const runningAct = new Set<ChildProcess>();
const KILL_GRACE_MS = 100;

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
	try {
		if (child.pid) process.kill(-child.pid, signal);
	} catch {
		/* already exited */
	}
}

export function killRunningAct(): void {
	for (const child of runningAct) signalProcessGroup(child, "SIGKILL");
}

export async function terminateRunningAct(): Promise<void> {
	const children = [...runningAct];
	if (children.length === 0) return;
	const exited = new Set<ChildProcess>();
	const closes = children.map(
		(child) =>
			new Promise<void>((resolve) => {
				child.once("close", () => {
					exited.add(child);
					resolve();
				});
			}),
	);
	for (const child of children) signalProcessGroup(child, "SIGTERM");
	await Promise.race([
		Promise.all(closes),
		new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS)),
	]);
	for (const child of children) {
		if (!exited.has(child)) signalProcessGroup(child, "SIGKILL");
	}
	await Promise.all(closes);
}

export type RunActOptions = {
	args: string[];
	cwd: string;
	timeoutMs: number;
	onLine: (line: string) => void;
	signal?: AbortSignal;
};

export type RunActResult = {
	code: number;
	timedOut: boolean;
	aborted: boolean;
};

function createLineSplitter(onLine: (line: string) => void) {
	let buffer = "";
	return {
		push(chunk: string) {
			buffer += chunk;
			const lines = buffer.split(/\r?\n/);
			buffer = lines.pop() ?? "";
			for (const line of lines) onLine(line);
		},
		flush() {
			if (buffer.length > 0) {
				onLine(buffer);
				buffer = "";
			}
		},
	};
}

export function runActProcess(options: RunActOptions): Promise<RunActResult> {
	return new Promise((resolve) => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			GIT_TERMINAL_PROMPT: "0",
			GIT_ASKPASS: "",
		};
		delete env.GITHUB_TOKEN;
		const child = spawn("act", options.args, {
			cwd: options.cwd,
			env,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		if (child.pid) runningAct.add(child);

		let settled = false;
		let timedOut = false;
		let aborted = false;

		const stdoutSplitter = createLineSplitter(options.onLine);
		const stderrSplitter = createLineSplitter(options.onLine);
		child.stdout?.on("data", (data: Buffer) =>
			stdoutSplitter.push(data.toString("utf8")),
		);
		child.stderr?.on("data", (data: Buffer) =>
			stderrSplitter.push(data.toString("utf8")),
		);

		const finish = (code: number) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			runningAct.delete(child);
			stdoutSplitter.flush();
			stderrSplitter.flush();
			resolve({ code, timedOut, aborted });
		};

		const killGroup = () => {
			signalProcessGroup(child, "SIGTERM");
			setTimeout(() => {
				if (!settled) signalProcessGroup(child, "SIGKILL");
			}, KILL_GRACE_MS).unref();
		};

		const onAbort = () => {
			aborted = true;
			killGroup();
		};

		if (options.signal?.aborted) {
			onAbort();
		} else {
			options.signal?.addEventListener("abort", onAbort, { once: true });
		}

		const timer = setTimeout(() => {
			timedOut = true;
			killGroup();
		}, options.timeoutMs);

		child.on("error", () => finish(1));
		child.on("close", (code) => finish(code ?? 1));
	});
}
