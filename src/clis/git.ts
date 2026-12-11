import {
	type ChildProcess,
	execFile,
	execFileSync,
	spawn,
} from "node:child_process";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { command, safeEnv } from "./process.js";

export const IMAGE_BRANCH = "visual-diffs";
const REMOTE_REF = "refs/visual-diff/remote";
const executeFile = promisify(execFile);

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

async function worktreeGit(args: string[], cwd: string): Promise<string> {
	const { stdout } = await executeFile("git", args, { cwd });
	return stdout.trimEnd();
}

export function repositoryRoot(cwd: string): Promise<string> {
	return worktreeGit(["rev-parse", "--show-toplevel"], cwd);
}

export function fetchOriginBranch(
	repo: string,
	branch: string,
): Promise<string> {
	return worktreeGit(["fetch", "--quiet", "origin", branch], repo);
}

export function resolveCommit(repo: string, ref: string): Promise<string> {
	return worktreeGit(["rev-parse", `${ref}^{commit}`], repo);
}

export function mergeBase(
	repo: string,
	base: string,
	head: string,
): Promise<string> {
	return worktreeGit(["merge-base", base, head], repo);
}

export function originRemoteUrl(repo: string): Promise<string> {
	return worktreeGit(["remote", "get-url", "origin"], repo);
}

export function headBranch(repo: string): Promise<string> {
	return worktreeGit(["rev-parse", "--abbrev-ref", "HEAD"], repo);
}

export function remoteTrackingCommit(
	repo: string,
	branch: string,
): Promise<string> {
	return worktreeGit(["rev-parse", `origin/${branch}`], repo);
}

export function commonDir(repo: string): Promise<string> {
	return worktreeGit(["rev-parse", "--git-common-dir"], repo);
}

export async function diffPaths(
	repo: string,
	base: string,
	head: string,
): Promise<string[]> {
	return (
		await worktreeGit(
			["diff", "--name-only", "--no-renames", "-z", base, head],
			repo,
		)
	)
		.split("\0")
		.filter(Boolean);
}

export async function hasTrackedPath(
	repo: string,
	sha: string,
	path: string,
): Promise<boolean> {
	return Boolean(
		await worktreeGit(
			["--literal-pathspecs", "ls-tree", sha, "--", path],
			repo,
		),
	);
}

export function checkoutDetached(repo: string, sha: string): Promise<string> {
	return worktreeGit(["checkout", "--quiet", "--detach", "--force", sha], repo);
}

export function addDetachedWorktree(
	repo: string,
	dir: string,
	sha: string,
): Promise<string> {
	return worktreeGit(
		["worktree", "add", "--quiet", "--detach", dir, sha],
		repo,
	);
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

const gitSync = (
	repo: string,
	args: string[],
	options: { env?: Record<string, string>; input?: string } = {},
) =>
	execFileSync("git", args, {
		cwd: repo,
		env: { ...process.env, ...options.env },
		input: options.input,
		encoding: "utf8",
		stdio: ["pipe", "pipe", "pipe"],
	}).trim();

/**
 * Adds `files` (branch path → local file) on top of the remote image branch
 * and pushes. Retries once if another run pushed first.
 * @returns the commit that holds the images, for permanent links
 */
export function pushImages(
	repo: string,
	files: { path: string; file: string }[],
	message: string,
): string {
	for (let attempt = 0; ; attempt++) {
		let parent: string | undefined;
		try {
			gitSync(repo, [
				"fetch",
				"--quiet",
				"origin",
				`+refs/heads/${IMAGE_BRANCH}:${REMOTE_REF}`,
			]);
			parent = gitSync(repo, ["rev-parse", REMOTE_REF]);
		} catch {
			parent = undefined; // The branch doesn't exist yet.
		}
		const index = join(tmpdir(), `visual-diff-index-${process.pid}`);
		const env = { GIT_INDEX_FILE: index };
		try {
			gitSync(repo, parent ? ["read-tree", parent] : ["read-tree", "--empty"], {
				env,
			});
			const blobs = gitSync(repo, ["hash-object", "-w", "--stdin-paths"], {
				input: files.map((f) => f.file).join("\n"),
			}).split("\n");
			gitSync(repo, ["update-index", "--add", "--index-info"], {
				env,
				input: files.map((f, i) => `100644 ${blobs[i]}\t${f.path}`).join("\n"),
			});
			const tree = gitSync(repo, ["write-tree"], { env });
			// Same images as last time: link to the existing commit.
			if (parent && gitSync(repo, ["rev-parse", `${parent}^{tree}`]) === tree)
				return parent;
			const commit = gitSync(repo, [
				"commit-tree",
				tree,
				...(parent ? ["-p", parent] : []),
				"-m",
				message,
			]);
			try {
				gitSync(repo, [
					"push",
					"--quiet",
					"origin",
					`${commit}:refs/heads/${IMAGE_BRANCH}`,
				]);
				return commit;
			} catch (error) {
				if (attempt >= 1) throw error;
			}
		} finally {
			rmSync(index, { force: true });
		}
	}
}
