import { execFileSync } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { DEFAULT_STATUS_URL } from "../../core/status.js";
import { command, commandStderr } from "./process.js";

export type GitHubRepo = { owner: string; name: string };

export async function checkAuth(): Promise<void> {
	await command(["gh", "auth", "token"]);
}

export async function checkCommit(repo: string, sha: string): Promise<void> {
	await command(["gh", "api", `repos/${repo}/commits/${sha}`]);
}

export const STATUS_PAGE_SIZE = 100;

export async function getCommitStatuses(
	repo: string,
	sha: string,
	page: number,
): Promise<unknown> {
	const { stdout } = await command([
		"gh",
		"api",
		`repos/${repo}/commits/${sha}/status?per_page=${STATUS_PAGE_SIZE}${page > 1 ? `&page=${page}` : ""}`,
	]);
	return JSON.parse(stdout);
}

export async function createCommitStatus(
	repo: string,
	sha: string,
	{
		state,
		context,
		description,
		targetUrl,
	}: {
		state: string;
		context: string;
		description: string;
		targetUrl?: string;
	},
	timeout: number,
): Promise<void> {
	await command(
		[
			"gh",
			"api",
			`repos/${repo}/statuses/${sha}`,
			"-f",
			`state=${state}`,
			"-f",
			`context=${context}`,
			"-f",
			`description=${description}`,
			"-f",
			`target_url=${targetUrl ?? DEFAULT_STATUS_URL}`,
		],
		process.cwd(),
		timeout,
	);
}

const gh = (args: string[]) =>
	execFileSync("gh", args, {
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
	}).trim();

/** The open PR whose head is `branch`, if any. */
export function findPullRequest(
	repo: GitHubRepo,
	branch: string,
): number | undefined {
	const out = gh([
		"api",
		`repos/${repo.owner}/${repo.name}/pulls?head=${repo.owner}:${branch}&state=open`,
		"--jq",
		".[0].number // empty",
	]);
	return out ? Number(out) : undefined;
}

export async function uploadPngAttachments(
	repo: GitHubRepo,
	files: string[],
): Promise<Map<string, string>> {
	const urls = new Map<string, string>();
	if (files.length === 0) return urls;

	for (const file of files) {
		if ((await stat(file)).size > 10 * 1024 * 1024)
			throw new Error(`Image exceeds GitHub's 10 MB attachment limit: ${file}`);
	}

	const repositoryId = gh([
		"api",
		`repos/${repo.owner}/${repo.name}`,
		"--jq",
		".id",
	]);
	if (!/^[1-9]\d*$/.test(repositoryId))
		throw new Error(
			`Could not determine GitHub repository ID for ${repo.owner}/${repo.name}`,
		);

	for (const file of files) {
		const name = basename(file);
		const query = new URLSearchParams({
			name,
			content_type: "image/png",
			repository_id: repositoryId,
		});
		// Use the same upload endpoint as gh --attach so we can update the
		// report by its comment ID after every upload has succeeded.
		const { stdout } = await command([
			"gh",
			"api",
			`https://uploads.github.com/user-attachments/assets?${query}`,
			"--method",
			"POST",
			"--header",
			"Content-Type: application/octet-stream",
			"--header",
			"Accept: application/vnd.github+json",
			"--input",
			file,
			"--jq",
			".url",
		]).catch((error: unknown) => {
			throw new Error(
				`Could not upload ${name} to GitHub: ${commandStderr(error).trim()}`,
			);
		});
		const url = stdout.trim();
		if (!/^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/.test(url))
			throw new Error(`GitHub returned an invalid attachment URL for ${name}`);
		urls.set(file, url);
	}
	return urls;
}

function listMarkerCommentIds(
	repo: GitHubRepo,
	pr: number,
	marker: string,
): string[] {
	const base = `repos/${repo.owner}/${repo.name}`;
	return gh([
		"api",
		"--paginate",
		`${base}/issues/${pr}/comments`,
		"--jq",
		`.[] | select(.body | contains(${JSON.stringify(marker)})) | .id`,
	])
		.split("\n")
		.filter(Boolean);
}

/** Reads the body of the first PR comment carrying `marker`, if any. */
export function readMarkerCommentBody(
	repo: GitHubRepo,
	pr: number,
	marker: string,
): string | undefined {
	const base = `repos/${repo.owner}/${repo.name}`;
	const body = gh([
		"api",
		"--paginate",
		`${base}/issues/${pr}/comments`,
		"--jq",
		`[.[] | select(.body | contains(${JSON.stringify(marker)}))][0].body // empty`,
	]);
	return body || undefined;
}

/** Deletes all PR comments carrying `marker`. */
export function deleteMarkerComments(
	repo: GitHubRepo,
	pr: number,
	marker: string,
): void {
	const base = `repos/${repo.owner}/${repo.name}`;
	for (const id of listMarkerCommentIds(repo, pr, marker)) {
		gh(["api", "-X", "DELETE", `${base}/issues/comments/${id}`]);
	}
}

/** Edits the PR comment that carries the marker, or creates it. */
export function upsertComment(
	repo: GitHubRepo,
	pr: number,
	body: string,
	marker: string,
): string {
	const base = `repos/${repo.owner}/${repo.name}`;
	const existing = listMarkerCommentIds(repo, pr, marker)[0];
	if (existing) {
		return gh([
			"api",
			"-X",
			"PATCH",
			`${base}/issues/comments/${existing}`,
			"-f",
			`body=${body}`,
			"--jq",
			".html_url",
		]);
	}
	const createdUrl = gh([
		"api",
		"-X",
		"POST",
		`${base}/issues/${pr}/comments`,
		"-f",
		`body=${body}`,
		"--jq",
		".html_url",
	]);
	// If checks and screens raced and both created a comment, keep the oldest
	// and delete the newer duplicate(s).
	const after = listMarkerCommentIds(repo, pr, marker).sort(
		(a, b) => Number(a) - Number(b),
	);
	if (after.length > 1) {
		const [keeper, ...duplicates] = after;
		for (const dup of duplicates) {
			try {
				gh(["api", "-X", "DELETE", `${base}/issues/comments/${dup}`]);
			} catch {
				/* another concurrent process may have deleted it */
			}
		}
		return gh([
			"api",
			"-X",
			"PATCH",
			`${base}/issues/comments/${keeper}`,
			"-f",
			`body=${body}`,
			"--jq",
			".html_url",
		]);
	}
	return createdUrl;
}

// Unknown visibility gets the same protection as a private repository.
export async function isPublic(repo: string) {
	try {
		const { stdout } = await command(
			["gh", "api", `repos/${repo}`, "--jq", ".visibility"],
			process.cwd(),
			5000,
		);
		return stdout.trim() === "public";
	} catch {
		return false;
	}
}
