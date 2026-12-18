import { join } from "node:path";
import type { CommandPorts } from "../lib/ports.js";
import {
	packageManager,
	planChecks,
	renderConfig,
	uncovered,
	workflowCommands,
} from "./plan.js";

/** Where Claude Code and Codex look for a repository's skills. */
const SKILL_PATHS = [
	".claude/skills/lapdog/SKILL.md",
	".agents/skills/lapdog/SKILL.md",
];

function parsePackage(text: string | undefined): Record<string, unknown> {
	if (text === undefined) return {};
	try {
		return JSON.parse(text) ?? {};
	} catch {
		throw new Error("error: package.json: invalid JSON");
	}
}

async function readWorkflows(
	root: string,
	{ files }: CommandPorts,
): Promise<string[]> {
	const folder = join(root, ".github/workflows");
	const names = (await files.listFiles(folder))
		.filter((name) => /\.ya?ml$/.test(name))
		.sort();
	return Promise.all(
		names.map(async (name) => (await files.readText(join(folder, name))) ?? ""),
	);
}

/** Returns what the next steps need to name. */
async function writeConfig(root: string, ports: CommandPorts) {
	const { files, print } = ports;
	const entries = new Set(await files.listFiles(root));
	const pkg = parsePackage(await files.readText(join(root, "package.json")));
	const manager = packageManager(pkg.packageManager, entries);
	if (entries.has("lapdog.yml")) {
		print("kept the existing lapdog.yml");
		return { manager, missing: [] };
	}
	const scripts = (pkg.scripts ?? {}) as Record<string, unknown>;
	const checks = planChecks(scripts, manager);
	const missing = uncovered(
		workflowCommands(await readWorkflows(root, ports)),
		checks,
	);
	if (checks.length === 0) {
		print(
			"no lint, typecheck, test, or build script in package.json; lapdog.yml not written",
		);
		for (const line of missing) print(`  workflow command: ${line}`);
		return { manager, missing: [] };
	}
	await files.writeText(
		join(root, "lapdog.yml"),
		renderConfig(checks, missing),
	);
	print(
		`created lapdog.yml\n${checks.length} Checks: ${checks.map((check) => check.name).join(", ")}`,
	);
	if (missing.length > 0) {
		console.log("Workflow commands with no Check yet:");
		for (const line of missing) print(`  ${line}`);
	}
	return { manager, missing };
}

async function installSkill(root: string, { files, git, print }: CommandPorts) {
	const skill = await files.packagedSkill();
	for (const path of SKILL_PATHS) {
		await files.writeText(join(root, path), skill);
		const ignored = (await git.isIgnored(path, root))
			? " (ignored by git; allow it to share it)"
			: "";
		print(`installed ${path}${ignored}`);
	}
}

export async function init(
	options: { installSkill: boolean },
	ports: CommandPorts,
) {
	const { print } = ports;
	const root = await ports.git.repositoryRoot(ports.cwd).catch(() => {
		throw new Error("error: not a git repository; run git init first");
	});
	const { manager, missing } = await writeConfig(root, ports);
	if (options.installSkill) await installSkill(root, ports);
	const exec = {
		npm: "npx",
		pnpm: "pnpm exec",
		yarn: "yarn",
		bun: "bunx",
	}[manager];
	const review =
		missing.length > 0
			? "Add a Check to lapdog.yml for each workflow command listed above. Leave one out only if it cannot run on this machine, such as a deploy."
			: "Review lapdog.yml: one Check for each command your pull request workflows run.";
	print(`
Next:
1. ${review}
2. Commit it on a feature branch.
3. Run \`${exec} lapdog checks\` and fix what fails until it exits 0.`);
}
