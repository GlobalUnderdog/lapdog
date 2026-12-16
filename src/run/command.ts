import { type Command, InvalidArgumentError } from "commander";
import { CHECK_NAME_PATTERN } from "../cloud/contract.js";
import type { RunPorts } from "../core/ports.js";
import { errorMessage } from "../lib/clis/process.js";
import { runPorts } from "../lib/ports.js";
import { defaultName } from "./outcome.js";
import { type Options, run } from "./run.js";
import type { RunRecord } from "./store.js";

async function invoke(action: (ports: RunPorts) => Promise<RunRecord>) {
	const controller = new AbortController();
	function interrupt() {
		controller.abort();
	}
	process.on("SIGINT", interrupt);
	process.on("SIGTERM", interrupt);
	try {
		const result = await action(await runPorts(controller.signal));
		process.exitCode = result.exitCode ?? 124;
	} catch (error) {
		if (!controller.signal.aborted) {
			console.error(
				"error:",
				(error as NodeJS.ErrnoException)?.code === "ENOENT" &&
					(error as NodeJS.ErrnoException).path === "gh"
					? "install the GitHub CLI (gh) to use --status"
					: errorMessage(error),
			);
		}
		process.exitCode = controller.signal.aborted ? 130 : 2;
	} finally {
		process.off("SIGINT", interrupt);
		process.off("SIGTERM", interrupt);
	}
}

export function configureRun(command: Command) {
	command
		.option("--status", "post a GitHub Commit Status")
		.option("--commit <ref>", "commit to run at (default: HEAD)")
		.option("--force", "run again and compare with the previous result")
		.option("--no-upload", "skip uploading the record and log when logged in")
		.description("Record or reuse a command result at a commit")
		.usage("[options] [-- <argv...>]")
		.option("--name <name>", "name for the record and status")
		.option("--timeout <s>", "stop after this many seconds", (value) => {
			const ms = Number(value) * 1000;
			if (!(ms >= 1 && ms <= 2147483647))
				throw new InvalidArgumentError(
					"expected a positive timeout in seconds",
				);
			return ms;
		})
		.argument("[argv...]")
		.action(
			(
				argv: string[],
				options: Omit<Options, "noUpload"> & {
					name?: string;
					upload: boolean;
				},
			) =>
				invoke((ports) => {
					if (!options.name && argv.length === 0)
						throw new Error("--name is required without a command");
					const name = options.name ?? defaultName(argv);
					if (!CHECK_NAME_PATTERN.test(name))
						throw new Error("invalid run name");
					return run(ports, name, argv, {
						...options,
						noUpload: !options.upload,
					});
				}),
		);
}
