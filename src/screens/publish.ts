import {
	type GitHubRepo,
	upsertComment as upsertGitHubComment,
} from "../clis/gh.js";
import { MARKER } from "./report.js";

export { findPullRequest, type GitHubRepo } from "../clis/gh.js";
export { IMAGE_BRANCH, pushImages } from "../clis/git.js";

/** `owner/name` of the `origin` remote (https or ssh URL). */
export function parseGitHubRemote(url: string): GitHubRepo {
	const match = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/);
	if (!match) throw new Error(`origin is not a GitHub remote: ${url}`);
	return { owner: match[1], name: match[2] };
}

export function imageUrl(
	repo: GitHubRepo,
	commit: string,
	path: string,
): string {
	return `https://github.com/${repo.owner}/${repo.name}/blob/${commit}/${path}?raw=true`;
}

/** Edits the PR comment that carries MARKER, or creates it. */
export function upsertComment(
	repo: GitHubRepo,
	pr: number,
	body: string,
): string {
	return upsertGitHubComment(repo, pr, body, MARKER);
}
