import {
	type LatestStatus,
	STATUS_PREFIX,
	type StatusPost,
} from "../core/status.js";
import {
	createCommitStatus,
	getCommitStatuses,
	STATUS_PAGE_SIZE,
} from "./clis/gh.js";
import { repoSlug } from "./git.js";

// Every Commit Status post is bounded, so a hung gh call cannot block the
// exit an interrupt already requested.
const POST_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCommitStatus(
	value: unknown,
): value is Pick<StatusPost, "state" | "context"> & Record<string, unknown> {
	return (
		isRecord(value) &&
		(value.state === "pending" ||
			value.state === "success" ||
			value.state === "failure" ||
			value.state === "error") &&
		typeof value.context === "string" &&
		value.context.startsWith(STATUS_PREFIX)
	);
}

function statusDetails(
	status: Pick<StatusPost, "state"> & Record<string, unknown>,
): LatestStatus {
	return {
		state: status.state,
		description:
			typeof status.description === "string" ? status.description : "",
		createdAt:
			typeof status.created_at === "string" ? status.created_at : undefined,
		creator:
			isRecord(status.creator) && typeof status.creator.login === "string"
				? status.creator.login
				: undefined,
		targetUrl:
			typeof status.target_url === "string" ? status.target_url : undefined,
	};
}

// Latest lapdog/* state per context; first entry wins, since GitHub lists
// newest first. The top-level combined state is ignored.
export async function readStatuses(
	sha: string,
): Promise<Map<string, LatestStatus>> {
	const repo = await repoSlug();
	const latest = new Map<string, LatestStatus>();
	for (let page = 1; ; page += 1) {
		const combined = await getCommitStatuses(repo, sha, page);
		if (!(isRecord(combined) && Array.isArray(combined.statuses)))
			throw new Error("invalid GitHub Commit Status response");
		for (const status of combined.statuses) {
			if (isCommitStatus(status) && !latest.has(status.context))
				latest.set(status.context, statusDetails(status));
		}
		if (
			combined.statuses.length < STATUS_PAGE_SIZE ||
			(typeof combined.total_count === "number" &&
				page * STATUS_PAGE_SIZE >= combined.total_count)
		)
			break;
	}
	return latest;
}

export async function statuses(
	sha: string,
): Promise<Map<string, LatestStatus>> {
	try {
		return await readStatuses(sha);
	} catch {
		return new Map();
	}
}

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
