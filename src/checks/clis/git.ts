import { type ChildProcess, spawn } from "../../lib/clis/process.js";
import { command, safeEnv } from "./process.js";

async function git(args: string[], cwd = process.cwd()): Promise<string> {
	return (await command(["git", ...args], cwd)).stdout.trimEnd();
}

export function resolveGitDir(cwd: string): Promise<string> {
	return git(["rev-parse", "--path-format=absolute", "--git-dir"], cwd);
}

export function workingTreeStatus(): Promise<string> {
	return git(["status", "--porcelain"]);
}

export function currentBranch(): Promise<string> {
	return git(["branch", "--show-current"]);
}

export function remoteDefaultBranch(): Promise<string> {
	return git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
}

export function headCommit(): Promise<string> {
	return git(["rev-parse", "HEAD"]);
}

export function mergeBaseWithOrigin(
	branch: string,
	cwd: string,
): Promise<string> {
	return git(["merge-base", `origin/${branch}`, "HEAD"], cwd);
}

export async function diffNames(base: string, cwd: string): Promise<string[]> {
	return (await git(["diff", "--name-only", base, "HEAD"], cwd))
		.split("\n")
		.filter(Boolean);
}

export function originConfigUrl(): Promise<string> {
	return git(["config", "--get", "remote.origin.url"]);
}

export function remoteBranchRef(branch: string): Promise<string> {
	return git(["ls-remote", "origin", `refs/heads/${branch}`]);
}

export function upstreamBranch(): Promise<string> {
	return git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
}

export async function pushBranch(
	branch: string,
	hasUpstream: boolean,
): Promise<void> {
	await git(hasUpstream ? ["push"] : ["push", "-u", "origin", branch]);
}

// Extracts `path` as committed at `sha` into `dir`: `git archive` of that
// tree piped into `tar`, so the copy holds only committed files, never
// untracked or ignored ones, and nothing from outside `path`.
export function extractTree(
	root: string,
	sha: string,
	path: string,
	dir: string,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const tree = path === "." ? sha : `${sha}:${path}`;
		const archive = spawn("git", ["archive", "--format=tar", tree], {
			cwd: root,
			env: safeEnv,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const tar = spawn("tar", ["-x", "-C", dir], {
			stdio: ["pipe", "ignore", "pipe"],
		});
		let archiveError = "";
		let tarError = "";
		archive.stderr?.on("data", (data: Buffer) => {
			archiveError += data.toString();
		});
		tar.stderr?.on("data", (data: Buffer) => {
			tarError += data.toString();
		});
		archive.stdout?.pipe(tar.stdin as NodeJS.WritableStream);
		const closed = (child: ChildProcess) =>
			new Promise<number>((done) => {
				child.on("error", () => done(1));
				child.on("close", (code) => done(code ?? 1));
			});
		Promise.all([closed(archive), closed(tar)]).then(
			([archiveCode, tarCode]) => {
				if (archiveCode !== 0)
					reject(
						new Error(
							`copy: ${path} is not a folder at ${sha.slice(0, 7)}; fix copy in lapdog.yml (${archiveError.trim() || `git archive exited ${archiveCode}`})`,
						),
					);
				else if (tarCode === 0) resolve();
				else
					reject(
						new Error(
							`copy: extracting ${path} failed (${tarError.trim() || `tar exited ${tarCode}`})`,
						),
					);
			},
		);
	});
}
