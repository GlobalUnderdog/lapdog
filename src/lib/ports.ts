import type { Ports, RunPorts } from "../core/ports.js";
import { createCLIStore } from "./cli-store.js";
import * as git from "./clis/git.js";
import { execute, temporary } from "./execute.js";
import { repoSlug } from "./git.js";
import { publishStatus, readStatuses } from "./github.js";

// The clock is independent of the caller's working directory.
export function realPorts(_cwd?: string): Ports {
	return { now: () => new Date() };
}

export async function runPorts(signal: AbortSignal): Promise<RunPorts> {
	const cwd = process.cwd();
	const root = await git.repositoryRoot(cwd);
	const store = await createCLIStore({ cwd });
	return {
		root,
		cwd,
		signal,
		...realPorts(cwd),
		execute: execute.bind(null, signal),
		temporary,
		log: console.error,
		postStatus: publishStatus,
		repo: repoSlug,
		commit: (ref) => git.resolveCommit(root, ref),
		statuses: readStatuses,
		status: git.workingTreeStatus,
		add: git.addDetachedWorktree,
		remove: git.removeWorktree,
		store,
	};
}
