import type { StatusPost } from "../core/status.js";
import { createCommitStatus } from "./clis/gh.js";
import { repoSlug } from "./git.js";

// Every Commit Status post is bounded, so a hung gh call cannot block the
// exit an interrupt already requested.
const POST_TIMEOUT_MS = 10_000;

export async function publishStatus(
	post: StatusPost,
	sha: string,
	timeout = POST_TIMEOUT_MS,
) {
	await createCommitStatus(await repoSlug(), sha, post, timeout);
}

export async function postStatus(
	post: StatusPost,
	sha: string,
	timeout: number = POST_TIMEOUT_MS,
): Promise<boolean> {
	const { context, state } = post;
	try {
		await publishStatus(post, sha, timeout);
		return true;
	} catch {
		if (state !== "error") {
			console.error(
				`error: failed to post Commit Status ${context} to GitHub; run gh auth login, then lapdog checks`,
			);
		}
		return false;
	}
}
