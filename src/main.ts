import process from "node:process";
import { Command, CommanderError } from "commander";
import packageJson from "../package.json" with { type: "json" };
import { configureChecks } from "./checks/command.js";
import { configureScreens } from "./screens/command.js";

export async function main() {
	const { version } = packageJson;
	const program = new Command("lapdog")
		.usage("<command> [options]")
		.version(version)
		.enablePositionalOptions()
		.exitOverride()
		.addHelpText("after", "\nOmitting the command runs checks.");

	configureChecks(program.command("checks", { isDefault: true }), version);
	configureScreens(program.command("screens"));

	try {
		await program.parseAsync();
	} catch (error) {
		if (!(error instanceof CommanderError)) throw error;
		process.exitCode = error.exitCode === 0 ? 0 : 2;
	}
}
