import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { arch, homedir, tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { determineAgent } from "@vercel/detect-agent";
import { createCloudClient } from "../cloud/client.js";
import type { RunPorts } from "../core/ports.js";
import * as authClient from "./auth-client.js";
import * as authStore from "./auth-store.js";
import { loadChecks } from "./check-config.js";
import { createCLIStore } from "./cli-store.js";
import * as act from "./clis/act.js";
import * as gh from "./clis/gh.js";
import * as git from "./clis/git.js";
import { runNodeCli, runStorybookCommand } from "./clis/process.js";
import { execute, runShellCheck, temporary } from "./execute.js";
import { changedFiles, push } from "./git.js";
import { postStatus, publishStatus } from "./github.js";
import type { Interrupt } from "./invoke.js";
import { createLocalStore } from "./local-store.js";
import { onPath } from "./on-path.js";
import { postPrComment } from "./pr-comment.js";
import * as projectFiles from "./project-files.js";
import {
	readGitHubRepo,
	readRepoContext,
	repoSlug,
	requirePushed,
} from "./repo-context.js";

export type CommandPorts = ReturnType<typeof realPorts>;

export function realPorts(
	signal: AbortSignal,
	onInterrupt: (handler: Interrupt) => void,
) {
	const cwd = process.cwd();
	return {
		cwd,
		signal,
		onInterrupt,
		now: () => new Date(),
		log: console.error,
		print: console.log,
		isTTY: process.stdout.isTTY === true,
		isAgent: async () => (await determineAgent()).isAgent,
		onPath,
		timestampedLog: (started: number) => (message: string) =>
			console.error(
				`[${((performance.now() - started) / 1000).toFixed(1)}s] ${message}`,
			),
		monotonicTime: () => performance.now(),
		files: { mkdir, mkdtemp, readFile, rm, writeFile, ...projectFiles },
		platform: { arch, homedir, tmpdir, name: process.platform },
		auth: {
			...authClient,
			...authStore,
			fetch,
			sleep: (ms: number, signal: AbortSignal) =>
				sleep(ms, undefined, { signal }),
		},
		act,
		gh,
		git,
		repoContext: (options?: Parameters<typeof readRepoContext>[1]) =>
			readRepoContext(cwd, options),
		readGitHubRepo: () => readGitHubRepo(cwd),
		requirePushed,
		loadChecks,
		createCLIStore,
		createCloudClient,
		createLocalStore,
		changedFiles,
		push,
		postStatus,
		publishStatus,
		postPrComment,
		runNodeCli: (args: string[]) => runNodeCli(args, signal),
		runStorybookCommand: (command: string, cwd: string) =>
			runStorybookCommand(command, cwd, signal),
		runShellCheck,
		execute: execute.bind(null, signal),
		temporary,
	};
}

export async function runPorts(ports: CommandPorts): Promise<RunPorts> {
	const { root, head } = await ports.repoContext();
	const store = await ports.createCLIStore({ cwd: ports.cwd });
	let identity: ReturnType<typeof ports.readGitHubRepo> | undefined;
	const github = () => (identity ??= ports.readGitHubRepo());
	return {
		root,
		head,
		cwd: ports.cwd,
		signal: ports.signal,
		now: ports.now,
		execute: ports.execute,
		temporary: ports.temporary,
		log: ports.log,
		postStatus: async (post, sha) =>
			ports.publishStatus(repoSlug(await github()), post, sha),
		repo: async () => repoSlug(await github()),
		requirePushed: async (sha) => ports.requirePushed(await github(), sha),
		commit: (ref) => ports.git.resolveCommit(root, ref),
		status: ports.git.workingTreeStatus,
		add: ports.git.addDetachedWorktree,
		remove: ports.git.removeWorktree,
		store,
	};
}
