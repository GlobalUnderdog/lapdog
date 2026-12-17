import type { Command } from "commander";

export function configureInit(command: Command): void {
	command
		.description("Set up lapdog in this repository")
		.option(
			"--install-skill",
			"also install the lapdog skill for Claude Code and Codex",
		)
		.addHelpText(
			"after",
			`
Writes lapdog.yml from the scripts in package.json and never overwrites one.
Prints what is left to do.

Examples:
  lapdog init
  lapdog init --install-skill`,
		)
		.action(async (options: { installSkill?: boolean }) => {
			const { init } = await import("./init.js");
			try {
				await init({ installSkill: options.installSkill === true });
			} catch (error) {
				console.error(error instanceof Error ? error.message : String(error));
				process.exitCode = 1;
			}
		});
}
