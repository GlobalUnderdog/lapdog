import { join } from "node:path";
import { AGENT_CLIS } from "./agent-clis.js";
/** Claude Code reads .claude; Codex and other agents read .agents. */
const SKILL_PATHS = [
    ".claude/skills/lapdog/SKILL.md",
    ".agents/skills/lapdog/SKILL.md",
];
// No quotes, backticks or $: it is pasted inside double quotes in any shell.
export const SETUP_PROMPT = "Set up lapdog in this repository by reading .agents/skills/lapdog/SKILL.md and following its Set up a repo steps.";
async function installSkill(root, { files, git, print }) {
    const skill = await files.packagedSkill();
    for (const path of SKILL_PATHS) {
        await files.writeText(join(root, path), skill);
        const ignored = (await git.isIgnored(path, root))
            ? " (ignored by git; allow it to share it)"
            : "";
        print(`installed ${path}${ignored}`);
    }
}
/** What a person in a shell is told: a command for each agent they have. */
async function handOff(ports) {
    const found = [];
    for (const cli of AGENT_CLIS) {
        if (await ports.onPath(cli.bin))
            found.push(cli);
    }
    if (found.length === 0) {
        return `Next, paste this into your coding agent:

  ${SETUP_PROMPT}`;
    }
    const commands = found.map((cli) => `  ${cli.command(SETUP_PROMPT)}`);
    return `Next, have a coding agent write lapdog.yml. Copy one of these:

${commands.join("\n\n")}`;
}
// lapdog.yml is left to an agent: choosing Checks takes reading the repository, not rules.
export async function init(ports) {
    const root = await ports.git.repositoryRoot(ports.cwd).catch(() => {
        throw new Error("error: not a git repository; run git init first");
    });
    await installSkill(root, ports);
    // No terminal means a program is reading, even an agent nothing else recognizes.
    const agent = !ports.isTTY || (await ports.isAgent());
    ports.print(agent
        ? `\nNext, do this now:\n${SETUP_PROMPT}`
        : `\n${await handOff(ports)}`);
}
