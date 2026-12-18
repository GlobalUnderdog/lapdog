import { relative, resolve } from "node:path";
import { UsageError } from "../core/command.js";
import type { Check } from "../lib/check-config.js";
import { dirtyTreeMessage } from "../lib/git.js";
import type { CommandPorts } from "../lib/ports.js";
import { repoSlug } from "../lib/repo-context.js";
import { type ScannedWorkflow, scanWorkflow } from "./workflow-scan.js";

export type Options = {
	fromWorkflow?: string;
	force: boolean;
	noPush: boolean;
	noUpload?: boolean;
	jobs?: number;
	only?: string[];
};

export type WorkflowSource = {
	relPath: string;
	yamlText: string;
	scanned: ScannedWorkflow;
};

async function loadWorkflowSource(
	workflowPath: string,
	root: string,
	ports: CommandPorts,
): Promise<WorkflowSource> {
	const absPath = resolve(root, workflowPath);
	const relPath = relative(root, absPath);
	if (relPath.startsWith("..") || relPath === "") {
		throw new Error(
			`error: workflow file must be inside the repository: ${workflowPath}`,
		);
	}
	let yamlText: string;
	try {
		yamlText = await ports.files.readFile(absPath, "utf8");
	} catch {
		throw new Error(`error: workflow file not found: ${workflowPath}`);
	}
	const scanned = scanWorkflow(relPath, yamlText);
	await ports.act.checkDocker();
	await ports.act.checkAct();
	await ports.act.ensureDockerImages(scanned.images, (image) => {
		ports.log(`pulling ${image} (first run only)`);
	});
	return { relPath, yamlText, scanned };
}

export async function preflight(options: Options, ports: CommandPorts) {
	const dirty = await ports.git.workingTreeStatus();
	if (dirty) throw new Error(`error: ${dirtyTreeMessage(dirty, "checks")}`);
	const context = await ports.repoContext({
		github: true,
		defaultBranch: true,
	});
	ports.signal.throwIfAborted();
	const { branch, head: sha, root, repo, defaultBranch } = context;
	if (!(repo && defaultBranch))
		throw new Error("could not resolve GitHub repository");
	if (!branch)
		throw new Error("switch to a branch before running lapdog checks");
	if (branch === defaultBranch)
		throw new Error(
			`error: on default branch ${defaultBranch}; run git switch -c <branch>, then lapdog checks`,
		);
	try {
		await ports.gh.checkAuth();
	} catch {
		throw new Error(
			"error: no GitHub token; run gh auth login, then lapdog checks",
		);
	}
	let checks: Check[];
	let jobs: number | undefined;
	let workflow: WorkflowSource | undefined;
	if (options.fromWorkflow === undefined) {
		const config = await ports.loadChecks(root);
		checks = config.checks;
		jobs = config.jobs;
	} else {
		workflow = await loadWorkflowSource(options.fromWorkflow, root, ports);
		checks = workflow.scanned.checks;
	}
	if (options.noPush) {
		try {
			await ports.requirePushed(repo, sha);
		} catch {
			throw new Error(
				`error: ${sha.slice(0, 7)} is not on GitHub; run lapdog checks without --no-push`,
			);
		}
	}
	validateOnly(options, checks);
	return {
		checks,
		jobs,
		workflow,
		branch,
		defaultBranch,
		sha,
		root,
		repo,
		slug: repoSlug(repo),
	};
}

function validateOnly(options: Options, checks: Check[]): void {
	if (!options.only) return;
	const names = checks.map((check) => check.name);
	for (const name of options.only) {
		if (names.includes(name)) continue;
		throw new UsageError(
			`error: unknown Check "${name}" for --only; Checks: ${names.join(", ")}`,
		);
	}
}
