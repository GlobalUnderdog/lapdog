import * as git from "./clis/git.js";
import { commandStderr } from "./clis/process.js";

// Preserve the async wrapper's Promise behavior for callers.
// biome-ignore lint/suspicious/useAwait: adding await would alter the returned Promise identity
export async function resolveGitDir(cwd = process.cwd()): Promise<string> {
	return git.resolveGitDir(cwd);
}

// Uses the merge base found by preflight's default-branch remote, without
// fetching. A missing merge base means the caller must run every Check.
export async function changedFiles(
	defaultBranch: string,
	cwd = process.cwd(),
): Promise<string[] | undefined> {
	try {
		const base = await git.mergeBaseWithOrigin(defaultBranch, cwd);
		return await git.diffNames(base, cwd);
	} catch {
		return undefined;
	}
}

// Resolved once per Run: the slug cannot change mid-Run, and the shutdown
// path must never stall resolving it again before a post. The lookup is
// cached as a promise, failure included, so a failed lookup is attempted
// exactly once too.
let slugLookup: Promise<string> | undefined;

export function repoSlug(): Promise<string> {
	slugLookup ??= git
		.originConfigUrl()
		.then((url) => url.replace(/^.*github\.com[/:]/, "").replace(/\.git$/, ""));
	return slugLookup;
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
		remoteSha = await git.remoteBranchRef(branch);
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
		const upstream = await git.upstreamBranch().catch(() => "");
		await git.pushBranch(branch, Boolean(upstream));
		console.error(`pushed ${branch} to origin (${sha.slice(0, 7)})`);
	} catch (error) {
		const text = commandStderr(error);
		if (isAuthFailure(text))
			throw new Error(
				"error: push to origin needs credentials; run gh auth setup-git, then lapdog checks",
			);
		if (/non-fast-forward|fetch first|rejected/i.test(text))
			throw new Error(
				`error: push of ${branch} rejected, origin has newer commits; run git pull --rebase, then lapdog checks`,
			);
		throw new Error(
			`error: push of ${branch} failed; run git push, then lapdog checks`,
		);
	}
}

export function dirtyTreeMessage(
	dirty: string,
	command: "checks" | "run",
): string {
	const lines = dirty.split("\n");
	const files = lines.map((line) => line.slice(3)).join(", ");
	return `${lines.length} uncommitted changes (${files}); run git commit or git stash, then lapdog ${command}`;
}
