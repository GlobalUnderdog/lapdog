import type { Check } from "./config.js";
import { repoSlug } from "./git.js";
import type { StatusPost } from "./outcome.js";
import { command } from "./proc.js";

type CommitStatus = { state: "success"; context: string };

// Every Commit Status post is bounded, so a hung gh call cannot block the
// exit an interrupt already requested.
const POST_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSuccessStatus(value: unknown): value is CommitStatus {
	return (
		isRecord(value) &&
		value.state === "success" &&
		typeof value.context === "string"
	);
}

// Latest state per local-ci/* context, as GitHub reports on the combined
// status endpoint. The top-level state is ignored: GitHub computes it over
// every tool's contexts, not just local-ci's.
export async function statuses(sha: string): Promise<Set<string>> {
	try {
		const response = await command([
			"gh",
			"api",
			`repos/${await repoSlug()}/commits/${sha}/status?per_page=100`,
		]);
		const combined: unknown = JSON.parse(response.stdout);
		if (!isRecord(combined) || !Array.isArray(combined.statuses))
			return new Set();
		return new Set(
			combined.statuses
				.filter(isSuccessStatus)
				.map((status) => status.context)
				.filter((context) => context.startsWith("local-ci/")),
		);
	} catch {
		return new Set();
	}
}

export function postPending(check: Check, sha: string): Promise<boolean> {
	return postStatus(
		{
			context: `local-ci/${check.name}`,
			state: "pending",
			description: "running…",
		},
		sha,
	);
}

export async function postStatus(
	post: StatusPost,
	sha: string,
	timeout: number = POST_TIMEOUT_MS,
): Promise<boolean> {
	const { context, state, description } = post;
	try {
		await command(
			[
				"gh",
				"api",
				`repos/${await repoSlug()}/statuses/${sha}`,
				"-f",
				`state=${state}`,
				"-f",
				`context=${context}`,
				"-f",
				`description=${description}`,
			],
			process.cwd(),
			timeout,
		);
		return true;
	} catch {
		if (state !== "error") {
			console.error(
				`error: failed to post Commit Status ${context} to GitHub; run gh auth login, then local-ci`,
			);
		}
		return false;
	}
}

export async function postResults(
	posts: StatusPost[],
	sha: string,
): Promise<{ posted: number; failures: number }> {
	let posted = 0;
	for (const post of posts) {
		if (await postStatus(post, sha)) posted += 1;
	}
	return { posted, failures: posts.length - posted };
}
