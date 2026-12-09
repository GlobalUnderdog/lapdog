import { command, commandStderr, git } from "./proc.js";

// Preserve the async wrapper's Promise behavior for callers.
// biome-ignore lint/suspicious/useAwait: adding await would alter the returned Promise identity
export async function resolveGitDir(cwd = process.cwd()): Promise<string> {
	return git(["rev-parse", "--path-format=absolute", "--git-dir"], cwd);
}

// Uses the merge base found by preflight's default-branch remote, without
// fetching. A missing merge base means the caller must run every Check.
export async function changedFiles(
	defaultBranch: string,
	cwd = process.cwd(),
): Promise<string[] | undefined> {
	try {
		const base = await git(
			["merge-base", `origin/${defaultBranch}`, "HEAD"],
			cwd,
		);
		const names = await git(["diff", "--name-only", base, "HEAD"], cwd);
		return names ? names.split("\n").filter(Boolean) : [];
	} catch {
		return undefined;
	}
}

// Resolved once per Run: the slug cannot change mid-Run, and the shutdown
// path must never stall resolving it again before a post. The lookup is
// cached as a promise, failure included, so a failed lookup is attempted
// exactly once too.
let originLookup: Promise<string> | undefined;

function originUrl(): Promise<string> {
	originLookup ??= git(["config", "--get", "remote.origin.url"]);
	return originLookup;
}

export async function repoSlug(): Promise<string> {
	return (await originUrl())
		.replace(/^.*github\.com[/:]/, "")
		.replace(/\.git$/, "");
}

export async function isGitHubOrigin(): Promise<boolean> {
	return /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)[\w.-]+\/[\w.-]+$/.test(
		await originUrl(),
	);
}

function isAuthFailure(text: string) {
	return /could not read username|terminal prompts disabled|permission denied|authentication|credential|403/i.test(
		text,
	);
}

export async function push(branch: string, noPush: boolean, sha: string) {
	if (noPush) return;
	console.error("pushing…");
	let remoteSha = "";
	try {
		remoteSha = await git(["ls-remote", "origin", `refs/heads/${branch}`]);
	} catch {
		/* push will provide the useful error */
	}
	if (remoteSha.split(/\s/)[0] === sha) {
		console.error(
			`${branch} already up to date on origin (${sha.slice(0, 7)})`,
		);
		return;
	}
	try {
		const upstream = await git([
			"rev-parse",
			"--abbrev-ref",
			"--symbolic-full-name",
			"@{u}",
		]).catch(() => "");
		await command(
			upstream ? ["git", "push"] : ["git", "push", "-u", "origin", branch],
		);
		console.error(`pushed ${branch} to origin (${sha.slice(0, 7)})`);
	} catch (error) {
		const text = commandStderr(error);
		if (isAuthFailure(text))
			throw new Error(
				"error: push to origin needs credentials; run gh auth setup-git, then local-ci",
			);
		if (/non-fast-forward|fetch first|rejected/i.test(text))
			throw new Error(
				`error: push of ${branch} rejected, origin has newer commits; run git pull --rebase, then local-ci`,
			);
		throw new Error(
			`error: push of ${branch} failed; run git push, then local-ci`,
		);
	}
}
