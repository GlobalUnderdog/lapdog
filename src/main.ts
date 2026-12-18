import process from "node:process";
import { Command, CommanderError } from "commander";
import packageJson from "../package.json" with { type: "json" };
import { configureAuth } from "./auth/command.js";
import { configureChecks } from "./checks/command.js";
import { UsageError } from "./core/command.js";
import { configureInit } from "./init/command.js";
import { invoke } from "./lib/invoke.js";
import { configureRun } from "./run/command.js";
import { configureScreens } from "./screens/command.js";
import { configureShare } from "./share/command.js";
import { configureSummary } from "./summary/command.js";

export async function main() {
	const { version } = packageJson;
	const program = new Command("lapdog")
		.usage("<command> [options]")
		.version(version)
		.enablePositionalOptions()
		.exitOverride();

	configureInit(program.command("init"));
	configureRun(program.command("run"));
	program
		.command("rerun", { hidden: true })
		.allowUnknownOption()
		.allowExcessArguments()
		.helpOption(false)
		.action(() =>
			invoke(() => {
				throw new UsageError(
					"rerun was removed; use lapdog run --commit <sha> --name <name> --force",
				);
			}),
		);

	configureAuth(program.command("auth"));
	configureChecks(program.command("checks"), version);
	configureScreens(program.command("screens"));
	configureShare(program.command("share"));
	configureSummary(program.command("summary"));

	try {
		await program.parseAsync();
	} catch (error) {
		if (!(error instanceof CommanderError)) throw error;
		process.exitCode = error.exitCode === 0 ? 0 : 2;
	}
}
