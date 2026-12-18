import type { Command } from "commander";
import { invoke } from "../lib/invoke.js";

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
		.action((options: { installSkill?: boolean }) =>
			invoke(async (ports) => {
				const { init } = await import("./init.js");
				await init({ installSkill: options.installSkill === true }, ports);
			}),
		);
}
