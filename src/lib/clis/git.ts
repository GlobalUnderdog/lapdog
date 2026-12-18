import { command, spawnTracked } from "./process.js";

async function git(args: string[], cwd = process.cwd()): Promise<string> {
	return (await command(["git", ...args], cwd)).stdout.trimEnd();
}

export function resolveGitDir(cwd: string): Promise<string> {
	return git(["rev-parse", "--path-format=absolute", "--git-dir"], cwd);
}

export function workingTreeStatus(cwd = process.cwd()): Promise<string> {
	return git(["status", "--porcelain"], cwd);
}

export function currentBranch(cwd?: string): Promise<string> {
	return git(["branch", "--show-current"], cwd);
}

export async function remoteDefaultBranch(cwd: string, offline?: boolean) {
	try {
		const ref = await git(["symbolic-ref", "refs/remotes/origin/HEAD"], cwd);
		return ref.replace(/^refs\/remotes\/origin\//, "");
	} catch (error) {
		if (offline) throw error;
		const refs = await git(["ls-remote", "--symref", "origin", "HEAD"], cwd);
		const branch = /^ref: refs\/heads\/([^\t]+)\tHEAD/m.exec(refs)?.[1];
		if (!branch) throw error;
		return branch;
	}
}

export function headCommit(cwd?: string): Promise<string> {
	return git(["rev-parse", "HEAD"], cwd);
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

// The configured URL, not `git remote get-url`: an insteadOf rewrite changes
// transport only and must not change which GitHub repo lapdog acts on.
export function originConfigUrl(cwd?: string): Promise<string> {
	return git(["config", "--get", "remote.origin.url"], cwd);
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

export function repositoryRoot(cwd: string): Promise<string> {
	return git(["rev-parse", "--show-toplevel"], cwd);
}

export function fetchOriginBranch(
	repo: string,
	branch: string,
): Promise<string> {
	return git(["fetch", "--quiet", "origin", branch], repo);
}

export function resolveCommit(repo: string, ref: string): Promise<string> {
	return git(
		["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
		repo,
	);
}

export function mergeBase(
	repo: string,
	base: string,
	head: string,
): Promise<string> {
	return git(["merge-base", base, head], repo);
}

export function commonDir(repo: string): Promise<string> {
	return git(["rev-parse", "--git-common-dir"], repo);
}

export async function diffPaths(
	repo: string,
	base: string,
	head: string,
): Promise<string[]> {
	return (
		await git(["diff", "--name-only", "--no-renames", "-z", base, head], repo)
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
		await git(["--literal-pathspecs", "ls-tree", sha, "--", path], repo),
	);
}

export function checkoutDetached(repo: string, sha: string): Promise<string> {
	return git(["checkout", "--quiet", "--detach", "--force", sha], repo);
}

export function addDetachedWorktree(
	repo: string,
	dir: string,
	sha: string,
): Promise<string> {
	return git(["worktree", "add", "--quiet", "--detach", dir, sha], repo);
}

// Extracts `path` as committed at `sha` into `dir`: `git archive` of that
// tree piped into `tar`, so the copy holds only committed files, never
// untracked or ignored ones, and nothing from outside `path`.
export async function extractTree(
	root: string,
	sha: string,
	path: string,
	dir: string,
	signal?: AbortSignal,
): Promise<void> {
	const tree = path === "." ? sha : `${sha}:${path}`;
	let archiveError = "";
	let tarError = "";
	const archive = spawnTracked({
		argv: ["git", "archive", "--format=tar", tree],
		cwd: root,
		signal,
		onData: (stream, data) => {
			if (stream === "stderr") archiveError += data.toString();
		},
	});
	const tar = spawnTracked({
		argv: ["tar", "-x", "-C", dir],
		input: "pipe",
		signal,
		onData: (stream, data) => {
			if (stream === "stderr") tarError += data.toString();
		},
	});
	if (tar.child.stdin) {
		tar.child.stdin.on("error", () => archive.kill());
		archive.child.stdout?.pipe(tar.child.stdin);
	}
	const [archived, extracted] = await Promise.all([archive.result, tar.result]);
	signal?.throwIfAborted();
	if (archived.code !== 0)
		throw new Error(
			`copy: ${path} is not a folder at ${sha.slice(0, 7)}; fix copy in lapdog.yml (${archiveError.trim() || archived.error?.message || `git archive exited ${archived.code}`})`,
		);
	if (extracted.code !== 0)
		throw new Error(
			`copy: extracting ${path} failed (${tarError.trim() || extracted.error?.message || `tar exited ${extracted.code}`})`,
		);
}

export function removeWorktree(repo: string, dir: string) {
	return git(["worktree", "remove", "--force", dir], repo);
}

export async function isIgnored(path: string, cwd: string): Promise<boolean> {
	try {
		await git(["check-ignore", "-q", path], cwd);
		return true;
	} catch {
		return false;
	}
}
