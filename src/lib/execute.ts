import { mkdtempSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_LOG_BYTES } from "../cloud/contract.js";
import { killInFlightCommands, startRun } from "./clis/process.js";
import { collect } from "./collect.js";

export function temporary(prefix: string) {
	const path = mkdtempSync(join(tmpdir(), prefix));
	return { path, remove: () => rmSync(path, { force: true, recursive: true }) };
}

export async function execute(
	signal: AbortSignal,
	argv: string[],
	cwd: string,
	root: string,
	timeout?: number,
) {
	const dir = temporary("lapdog-attach-");
	try {
		const child = startRun(argv, cwd, root, dir.path);
		signal.addEventListener("abort", killInFlightCommands, { once: true });
		let timedOut = false;
		const timer =
			timeout === undefined
				? undefined
				: setTimeout(() => {
						timedOut = true;
						killInFlightCommands();
					}, timeout);
		const chunks: Buffer[] = [];
		let size = 0;
		function capture(chunk: Buffer) {
			if (size > MAX_LOG_BYTES) return;
			chunks.push(chunk.subarray(0, MAX_LOG_BYTES + 1 - size));
			size += chunk.length;
		}
		child.stdout.on("data", capture).pipe(process.stdout, { end: false });
		child.stderr.on("data", capture).pipe(process.stderr, { end: false });
		const code = await new Promise<number>((resolve, reject) => {
			child.once("error", reject);
			child.once("close", (code, signal) =>
				resolve(code ?? (signal ? 128 + constants.signals[signal] : 1)),
			);
		}).finally(() => clearTimeout(timer));
		signal.throwIfAborted();
		// Retain at most one byte beyond the limit so collect can reject the
		// entire log and reserve its name even when the output was too large.
		const bytes = Buffer.concat(chunks);
		return {
			exitCode: timedOut ? null : code,
			files: collect(dir.path, [
				{ name: "output.log", bytes, mediaType: "text/plain" },
			]),
		};
	} finally {
		signal.removeEventListener("abort", killInFlightCommands);
		dir.remove();
	}
}
