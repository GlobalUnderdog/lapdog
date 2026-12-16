import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import type { Ports } from "../core/ports.js";
import type { FinalStatus, LatestStatus } from "../core/status.js";
import type { Check } from "../lib/check-config.js";
import { extractTree } from "../lib/clis/git.js";
import { startCheck } from "../lib/clis/process.js";

export type PostedResult = {
	check: Check;
	// Named as in docs/context/check-states.md.
	status: "passed" | "failed" | "blocked" | "path-skipped" | "error";
	duration: number;
	code?: number;
	timedOut?: boolean;
	errorReason?: string;
	log?: string;
	// Set when status is "blocked": every direct dependency that did not
	// pass, in depends_on order.
	blockedOn?: string[];
};

export type Result =
	| PostedResult
	| {
			check: Check;
			status: "reused";
			outcome: FinalStatus;
			stored: LatestStatus;
	  };

export function isPosted(result: Result): result is PostedResult {
	return result.status !== "reused";
}

// Checks currently running, so a SIGINT/SIGTERM handler can stop them
// before posting interrupted statuses and exiting.
type CheckProcess = ReturnType<typeof startCheck>;

const running = new Set<CheckProcess>();
const KILL_GRACE_MS = 100;

export function killRunningChecks(): void {
	for (const child of running) signalCheck(child, "SIGKILL");
}

function signalCheck(child: CheckProcess, signal: NodeJS.Signals): void {
	try {
		if (child.pid) process.kill(-child.pid, signal);
	} catch {
		/* already exited */
	}
}

// Stops every running Check and resolves only once they are all gone:
// SIGTERM to each process group, SIGKILL to whatever survives the grace
// period (a Check may ignore SIGTERM), then wait for every exit.
export async function terminateRunningChecks(): Promise<void> {
	const children = [...running];
	const exited = new Set<CheckProcess>();
	const closes = children.map(
		(child) =>
			new Promise<void>((resolve) => {
				child.on("close", () => {
					exited.add(child);
					resolve();
				});
			}),
	);
	for (const child of children) signalCheck(child, "SIGTERM");
	await Promise.race([
		Promise.all(closes),
		new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS)),
	]);
	for (const child of children) {
		if (!exited.has(child)) signalCheck(child, "SIGKILL");
	}
	await Promise.all(closes);
}

// Runs a Check's command. Every Check gets LAPDOG_ROOT, the worktree's
// root. A Check with `copy` runs in a fresh temp directory holding only
// that folder at `sha`; the copy is deleted when the Check passes and kept,
// with its path at the end of the log, when it fails or times out.
export async function runCheck(
	check: Check,
	root: string,
	ports: Ports,
	sha = "HEAD",
	signal?: AbortSignal,
): Promise<PostedResult> {
	const start = ports.now().getTime();
	const duration = () =>
		Math.max(1, Math.round((ports.now().getTime() - start) / 1000));
	console.error(`running ${check.name}…`);
	let cwd = root;
	let copyDir: string | undefined;
	if (check.copy !== undefined) {
		copyDir = await mkdtemp(join(tmpdir(), `lapdog-${check.name}-`));
		try {
			await extractTree(root, sha, check.copy, copyDir);
		} catch (error) {
			await rm(copyDir, { recursive: true, force: true });
			return {
				check,
				status: "failed",
				duration: duration(),
				code: 1,
				timedOut: false,
				log: `lapdog: ${error instanceof Error ? error.message : String(error)}\n`,
			};
		}
		if (signal?.aborted) {
			await rm(copyDir, { recursive: true, force: true });
			signal.throwIfAborted();
		}
		cwd = copyDir;
	}
	const result = await spawnCheck(check, cwd, root, duration);
	if (copyDir !== undefined) {
		if (result.status === "passed") {
			await rm(copyDir, { recursive: true, force: true });
		} else {
			const log = result.log ?? "";
			result.log = `${log}${log === "" || log.endsWith("\n") ? "" : "\n"}lapdog: copy of ${check.copy} kept in ${copyDir}\n`;
		}
	}
	return result;
}

function spawnCheck(
	check: Check,
	cwd: string,
	root: string,
	duration: () => number,
): Promise<PostedResult> {
	if (check.command === undefined) {
		return Promise.resolve({
			check,
			status: "failed",
			duration: duration(),
			code: 1,
			timedOut: false,
			log: `lapdog: Check "${check.name}" has no shell command\n`,
		});
	}
	const command = check.command;
	return new Promise((resolve) => {
		const child = startCheck(command, cwd, root);
		if (child.pid) running.add(child);
		let output = "";
		let settled = false;
		let timedOut = false;
		child.stdout?.on("data", (data: Buffer) => {
			output += data.toString();
		});
		child.stderr?.on("data", (data: Buffer) => {
			output += data.toString();
		});
		const finish = (timedOut: boolean, code: number) => {
			if (settled) return;
			settled = true;
			resolve({
				check,
				status: timedOut || code !== 0 ? "failed" : "passed",
				duration: duration(),
				code: timedOut ? undefined : code,
				timedOut,
				log: output,
			});
		};
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				if (child.pid) process.kill(-child.pid, "SIGTERM");
			} catch {
				/* already exited */
			}
			setTimeout(() => {
				try {
					if (child.pid) process.kill(-child.pid, "SIGKILL");
				} catch {
					/* already exited */
				}
				finish(true, 1);
			}, 100);
		}, check.timeout * 1000);
		child.on("close", (code) => {
			running.delete(child);
			clearTimeout(timer);
			finish(timedOut, code ?? 1);
		});
	});
}
