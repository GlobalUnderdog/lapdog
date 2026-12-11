import { execFileSync } from "../../lib/clis/process.js";

export type GitHubRepo = { owner: string; name: string };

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

/** Edits the PR comment that carries the marker, or creates it. */
export function upsertComment(
	repo: GitHubRepo,
	pr: number,
	body: string,
	marker: string,
): string {
	const base = `repos/${repo.owner}/${repo.name}`;
	const existing = gh([
		"api",
		"--paginate",
		`${base}/issues/${pr}/comments`,
		"--jq",
		`.[] | select(.body | contains(${JSON.stringify(marker)})) | .id`,
	])
		.split("\n")
		.filter(Boolean)[0];
	const url = existing
		? gh([
				"api",
				"-X",
				"PATCH",
				`${base}/issues/comments/${existing}`,
				"-f",
				`body=${body}`,
				"--jq",
				".html_url",
			])
		: gh([
				"api",
				"-X",
				"POST",
				`${base}/issues/${pr}/comments`,
				"-f",
				`body=${body}`,
				"--jq",
				".html_url",
			]);
	return url;
}
