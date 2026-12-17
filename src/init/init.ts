import { join } from "node:path";
import { isIgnored, repositoryRoot } from "../lib/clis/git.js";
import {
	listFiles,
	packagedSkill,
	readText,
	writeText,
} from "../lib/project-files.js";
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

async function readWorkflows(root: string): Promise<string[]> {
	const folder = join(root, ".github/workflows");
	const names = (await listFiles(folder))
		.filter((name) => /\.ya?ml$/.test(name))
		.sort();
	return Promise.all(
		names.map(async (name) => (await readText(join(folder, name))) ?? ""),
	);
}

/** Returns the package manager so the next steps can name the right command. */
async function writeConfig(root: string) {
	const files = new Set(await listFiles(root));
	const pkg = parsePackage(await readText(join(root, "package.json")));
	const manager = packageManager(pkg.packageManager, files);
	if (files.has("lapdog.yml")) {
		console.log("kept the existing lapdog.yml");
		return manager;
	}
	const scripts = (pkg.scripts ?? {}) as Record<string, unknown>;
	const checks = planChecks(scripts, manager);
	const missing = uncovered(
		workflowCommands(await readWorkflows(root)),
		checks,
	);
	if (checks.length === 0) {
		console.log(
			"no lint, typecheck, test, or build script in package.json; lapdog.yml not written",
		);
		for (const line of missing) console.log(`  workflow command: ${line}`);
		return manager;
	}
	await writeText(join(root, "lapdog.yml"), renderConfig(checks, missing));
	console.log(
		`created lapdog.yml\n${checks.length} Checks: ${checks.map((check) => check.name).join(", ")}`,
	);
	if (missing.length > 0) {
		console.log(
			`${missing.length} workflow commands have no Check; see the comments in lapdog.yml`,
		);
	}
	return manager;
}

async function installSkill(root: string) {
	const skill = await packagedSkill();
	for (const path of SKILL_PATHS) {
		await writeText(join(root, path), skill);
		const ignored = (await isIgnored(path, root))
			? " (ignored by git; allow it to share it)"
			: "";
		console.log(`installed ${path}${ignored}`);
	}
}

export async function init(options: { installSkill: boolean }) {
	const root = await repositoryRoot(process.cwd()).catch(() => {
		throw new Error("error: not a git repository; run git init first");
	});
	const manager = await writeConfig(root);
	if (options.installSkill) await installSkill(root);
	const exec = {
		npm: "npx",
		pnpm: "pnpm exec",
		yarn: "yarn",
		bun: "bunx",
	}[manager];
	console.log(`
Next:
1. Review lapdog.yml: one Check for each command your pull request workflows run.
2. Commit it on a feature branch.
3. Run \`${exec} lapdog checks\` and fix what fails until it exits 0.`);
}
