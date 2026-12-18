import { join } from "node:path";
import type { StoredCheck } from "../core/store.js";
import type { Check } from "../lib/check-config.js";
import type { CommandPorts } from "../lib/ports.js";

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
			stored: StoredCheck;
	  };

export function isPosted(result: Result): result is PostedResult {
	return result.status !== "reused";
}

// Runs a Check's command. Every Check gets LAPDOG_ROOT, the worktree's
// root. A Check with `copy` runs in a fresh temp directory holding only
// that folder at `sha`; the copy is deleted when the Check passes and kept,
// with its path at the end of the log, when it fails or times out.
export async function runCheck(
	check: Check,
	root: string,
	ports: CommandPorts,
	sha = "HEAD",
	signal?: AbortSignal,
): Promise<PostedResult> {
	const start = ports.now().getTime();
	const duration = () =>
		Math.max(1, Math.round((ports.now().getTime() - start) / 1000));
	ports.log(`running ${check.name}…`);
	let cwd = root;
	let copyDir: string | undefined;
	if (check.copy !== undefined) {
		copyDir = await ports.files.mkdtemp(
			join(ports.platform.tmpdir(), `lapdog-${check.name}-`),
		);
		try {
			await ports.git.extractTree(root, sha, check.copy, copyDir, signal);
		} catch (error) {
			await ports.files.rm(copyDir, { recursive: true, force: true });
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
			await ports.files.rm(copyDir, { recursive: true, force: true });
			signal.throwIfAborted();
		}
		cwd = copyDir;
	}
	const result = await spawnCheck(check, cwd, root, duration, ports, signal);
	if (copyDir !== undefined) {
		if (result.status === "passed") {
			await ports.files.rm(copyDir, { recursive: true, force: true });
		} else {
			const log = result.log ?? "";
			result.log = `${log}${log === "" || log.endsWith("\n") ? "" : "\n"}lapdog: copy of ${check.copy} kept in ${copyDir}\n`;
		}
	}
	return result;
}

async function spawnCheck(
	check: Check,
	cwd: string,
	root: string,
	duration: () => number,
	ports: CommandPorts,
	signal?: AbortSignal,
): Promise<PostedResult> {
	if (check.command === undefined) {
		return {
			check,
			status: "failed",
			duration: duration(),
			code: 1,
			timedOut: false,
			log: `lapdog: Check "${check.name}" has no shell command\n`,
		};
	}
	const { code, timedOut, log } = await ports.runShellCheck(
		check.command,
		cwd,
		root,
		check.timeout * 1000,
		signal,
	);
	return {
		check,
		status: timedOut || code !== 0 ? "failed" : "passed",
		duration: duration(),
		code: timedOut ? undefined : code,
		timedOut,
		log,
	};
}
