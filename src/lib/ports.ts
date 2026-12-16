import { join, resolve } from "node:path";
import { uploadRun } from "../cloud/upload-run.js";
import type { Ports, RunPorts } from "../core/ports.js";
import { runRecord } from "../core/run-record.js";
import { resolveApiUrl, resolveToken } from "./auth-store.js";
import * as git from "./clis/git.js";
import { execute, temporary } from "./execute.js";
import { repoSlug } from "./git.js";
import { publishStatus, readStatuses } from "./github.js";
import { localStore } from "./local-store.js";

// The clock is independent of the caller's working directory.
export function realPorts(_cwd?: string): Ports {
	return { now: () => new Date() };
}

export async function runPorts(signal: AbortSignal): Promise<RunPorts> {
	const cwd = process.cwd();
	const root = await git.repositoryRoot(cwd);
	const common = resolve(root, await git.commonDir(root));
	return {
		root,
		cwd,
		signal,
		...realPorts(cwd),
		execute: execute.bind(null, signal),
		temporary,
		log: console.error,
		postStatus: publishStatus,
		upload: async ({ localId, record, log, noUpload }) => {
			if (noUpload) return;
			const apiUrl = resolveApiUrl();
			const auth = await resolveToken(apiUrl);
			if (!auth) return;
			let repo: string;
			try {
				repo = await repoSlug();
			} catch {
				console.error(
					`warning: could not upload log (expected a GitHub origin); it is in .git/lapdog/runs/${localId}/`,
				);
				return;
			}
			const branch = await git.headBranch(root);
			await uploadRun(
				{
					repo,
					branch,
					localId,
					record: runRecord.parse(record),
					log,
					noUpload,
				},
				{ apiUrl, resolveToken: async () => auth },
			);
		},
		repo: repoSlug,
		commit: (ref) => git.resolveCommit(root, ref),
		statuses: readStatuses,
		status: git.workingTreeStatus,
		add: git.addDetachedWorktree,
		remove: git.removeWorktree,
		store: localStore(join(common, "lapdog", "runs")),
	};
}
