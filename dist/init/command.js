import { invoke } from "../lib/invoke.js";
export function configureInit(command) {
    command
        .description("Set up lapdog in this repository")
        .addHelpText("after", `
Installs the lapdog skill for Claude Code, Codex, and other coding agents. An
agent then writes lapdog.yml: in a terminal, init prints a command for each agent CLI it finds.

Example:
  lapdog init`)
        .action(() => invoke(async (ports) => {
        const { init } = await import("./init.js");
        await init(ports);
    }));
}
