import { type ChildProcess, spawn } from "node:child_process";
import process from "node:process";
import type { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

// Noninteractive git and gh: never prompt, fail instead.
export const safeEnv = (): NodeJS.ProcessEnv => ({
	...process.env,
	GIT_TERMINAL_PROMPT: "0",
	GIT_ASKPASS: "",
});

const KILL_GRACE_MS = 100;
const inFlight = new Set<TrackedProcess>();

type SpawnOptions = ({ argv: readonly string[] } | { shell: string }) & {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	root?: string;
	attachDir?: string;
	input?: "ignore" | "inherit" | "pipe";
	signal?: AbortSignal;
	timeout?: number;
	captureLimit?: number;
	onData?(stream: "stdout" | "stderr", chunk: Buffer): void;
	output?: { stdout: Writable; stderr: Writable };
};

type ProcessResult = {
	code: number | null;
	signal: NodeJS.Signals | null;
	error?: Error;
	timedOut: boolean;
	aborted: boolean;
	output: Buffer;
};

type TrackedProcess = {
	child: ChildProcess;
	result: Promise<ProcessResult>;
	kill(): void;
	terminate(): void;
};

export function spawnTracked(options: SpawnOptions): TrackedProcess {
	const shell = "shell" in options;
	const argv = shell
		? process.platform === "win32"
			? [process.env.ComSpec ?? "cmd.exe", "/d", "/s", "/c", options.shell]
			: ["/bin/sh", "-c", options.shell]
		: options.argv;
	const child = spawn(argv[0], argv.slice(1), {
		cwd: options.cwd,
		env: {
			...(options.env ?? safeEnv()),
			...(options.root !== undefined && { LAPDOG_ROOT: options.root }),
			...(options.attachDir !== undefined && {
				LAPDOG_ATTACH_DIR: options.attachDir,
			}),
		},
		detached: true,
		stdio: [options.input ?? "ignore", "pipe", "pipe"],
	});
	const killGroup = (signal: NodeJS.Signals) => {
		if (child.pid === undefined) return;
		try {
			if (process.platform === "win32") child.kill(signal);
			else process.kill(-child.pid, signal);
		} catch {
			// The group already exited.
		}
	};
	let escalation: ReturnType<typeof setTimeout> | undefined;
	function terminate() {
		if (escalation !== undefined) return;
		killGroup("SIGTERM");
		escalation = setTimeout(() => {
			killGroup("SIGKILL");
			// A descendant outside the process group can still hold these pipes.
			child.stdout?.destroy();
			child.stderr?.destroy();
		}, KILL_GRACE_MS);
		escalation.unref();
	}
	let timedOut = false;
	let aborted = false;
	function abort() {
		aborted = true;
		terminate();
	}

	const chunks: Buffer[] = [];
	let retained = 0;
	const limit = options.captureLimit ?? 0;
	for (const stream of ["stdout", "stderr"] as const) {
		child[stream]?.on("data", (chunk: Buffer) => {
			if (retained < limit) {
				const slice = chunk.subarray(0, limit - retained);
				chunks.push(slice);
				retained += slice.length;
			}
			options.onData?.(stream, chunk);
		});
		if (options.output)
			child[stream]?.pipe(options.output[stream], { end: false });
	}
	const timer =
		options.timeout === undefined
			? undefined
			: setTimeout(() => {
					timedOut = true;
					terminate();
				}, options.timeout);
	options.signal?.addEventListener("abort", abort, { once: true });
	if (options.signal?.aborted) abort();
	const result = new Promise<ProcessResult>((resolve) => {
		let error: Error | undefined;
		child.once("error", (failure) => {
			error = failure;
		});
		child.once("close", (code, signal) => {
			clearTimeout(timer);
			// A shell can exit before the subprocesses in its group. Finish
			// escalation before releasing the handle on cancellation.
			if (escalation !== undefined) {
				clearTimeout(escalation);
				killGroup("SIGKILL");
			}
			options.signal?.removeEventListener("abort", abort);
			inFlight.delete(handle);
			resolve({
				code,
				signal,
				error,
				timedOut,
				aborted,
				output: Buffer.concat(chunks, retained),
			});
		});
	});
	const handle = {
		child,
		result,
		kill: () => killGroup("SIGKILL"),
		terminate,
	};
	inFlight.add(handle);
	return handle;
}

export function killInFlightCommands(): Promise<ProcessResult>[] {
	const children = [...inFlight];
	for (const child of children) child.kill();
	return children.map(({ result }) => result);
}

export async function waitForInFlightCommands(
	children: Promise<ProcessResult>[],
	ms: number,
): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			Promise.all(children),
			new Promise((resolve) => {
				timer = setTimeout(resolve, ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

export async function runNodeCli(args: string[], signal?: AbortSignal) {
	const { result } = spawnTracked({
		argv: [process.execPath, ...args],
		env: process.env,
		signal,
		input: "inherit",
		output: process,
	});
	const outcome = await result;
	if (outcome.error) throw outcome.error;
	return outcome.code ?? 1;
}

export async function runStorybookCommand(
	command: string,
	cwd: string,
	signal?: AbortSignal,
): Promise<void> {
	const limit = 16 * 1024 * 1024;
	const outcome = await spawnTracked({
		shell: command,
		cwd,
		env: process.env,
		signal,
		captureLimit: limit + 1,
	}).result;
	signal?.throwIfAborted();
	if (outcome.error) throw outcome.error;
	if (outcome.code !== 0)
		throw new Error(`Command failed: ${command}\n${outcome.output.toString()}`);
	if (outcome.output.length > limit)
		throw new Error(`Command output exceeded ${limit} bytes: ${command}`);
}

export async function command(
	args: string[],
	cwd = process.cwd(),
	timeout?: number,
): Promise<{ stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const decoders = { stdout: new StringDecoder(), stderr: new StringDecoder() };
	const outcome = await spawnTracked({
		argv: args,
		cwd,
		timeout,
		onData: (stream, data) => {
			const text = decoders[stream].write(data);
			if (stream === "stdout") stdout += text;
			else stderr += text;
		},
	}).result;
	stdout += decoders.stdout.end();
	stderr += decoders.stderr.end();
	if (outcome.error) throw Object.assign(outcome.error, { stdout, stderr });
	if (outcome.timedOut) {
		throw Object.assign(
			new Error(`Command timed out after ${timeout}ms: ${args.join(" ")}`),
			{ stdout, stderr, killed: true, code: null, signal: outcome.signal },
		);
	}
	if (outcome.code !== 0) {
		throw Object.assign(new Error(`Command failed: ${args.join(" ")}`), {
			stdout,
			stderr,
			code: outcome.code,
			signal: outcome.signal,
		});
	}
	return { stdout, stderr };
}

export function commandStderr(error: unknown): string {
	if (
		error instanceof Error &&
		"stderr" in error &&
		typeof error.stderr === "string"
	) {
		return error.stderr;
	}
	return String(error);
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
