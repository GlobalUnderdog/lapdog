import { type Command, InvalidArgumentError } from "commander";
import { UsageError } from "../core/command.js";
import { CheckNameSchema } from "../core/records.js";
import { errorMessage } from "../lib/clis/process.js";
import { invoke } from "../lib/invoke.js";
import { runPorts } from "../lib/ports.js";
import { defaultName } from "./outcome.js";
import { type Options, run } from "./run.js";

function runError(error: unknown) {
	const spawn = error as NodeJS.ErrnoException;
	return spawn?.code === "ENOENT" && spawn.path === "gh"
		? "error: install the GitHub CLI (gh) to use --status"
		: `error: ${errorMessage(error)}`;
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
				invoke(
					async (ports) => {
						if (!options.name && argv.length === 0)
							throw new UsageError("--name is required without a command");
						const name = options.name ?? defaultName(argv);
						if (!CheckNameSchema.safeParse(name).success)
							throw new UsageError("invalid run name");
						const result = await run(await runPorts(ports), name, argv, {
							...options,
							noUpload: !options.upload,
						});
						return result.exitCode ?? 124;
					},
					{ graceful: true, error: runError },
				),
		);
}
