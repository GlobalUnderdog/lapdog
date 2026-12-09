import type { Check } from "./config.js";
import { isGitHubOrigin, repoSlug } from "./git.js";
import type { StatusPost } from "./outcome.js";
import { command } from "./proc.js";

export type CommitStatus = {
	state: "pending" | "success" | "failure" | "error";
	context: string;
	description: string;
};

// Every Commit Status post is bounded, so a hung gh call cannot block the
// exit an interrupt already requested.
const POST_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCommitStatus(value: unknown): value is CommitStatus {
	return (
		isRecord(value) &&
		(value.state === "pending" ||
			value.state === "success" ||
			value.state === "failure" ||
			value.state === "error") &&
		typeof value.context === "string" &&
		value.context.startsWith("local-ci/")
	);
}

export class GitHubStatuses {
	private readonly requests = new AbortController();
	private useFetch = false;

	constructor(private readonly token: string) {}

	abort(): void {
		this.requests.abort();
	}

	private async fetch(endpoint: string, timeout: number, post?: StatusPost) {
		const response = await fetch(`https://api.github.com/${endpoint}`, {
			method: post ? "POST" : "GET",
			headers: {
				Authorization: `Bearer ${this.token}`,
				Accept: "application/vnd.github+json",
				"Content-Type": "application/json",
			},
			body: post ? JSON.stringify(post) : undefined,
			redirect: "error",
			signal: AbortSignal.any([
				this.requests.signal,
				AbortSignal.timeout(timeout),
			]),
		});
		const body = await response.text();
		if (!response.ok) throw new Error(`GitHub API returned ${response.status}`);
		return body;
	}

	private async readStatuses(endpoint: string): Promise<string> {
		const env = process.env;
		if (
			this.token &&
			(!env.GH_HOST || env.GH_HOST === "github.com") &&
			!env.GH_CONFIG_DIR &&
			!Object.keys(env).some(
				(key) => /^(https?|all)_proxy$/i.test(key) && env[key],
			) &&
			(await isGitHubOrigin())
		) {
			try {
				const body = await this.fetch(endpoint, POST_TIMEOUT_MS);
				this.useFetch = true;
				return body;
			} catch {
				// A custom gh installation may supply its own transport.
				// Fall back on this read only. Retrying writes could duplicate them.
			}
		}
		this.requests.signal.throwIfAborted();
		return (
			await command(["gh", "api", endpoint], process.cwd(), POST_TIMEOUT_MS)
		).stdout;
	}

	// First entry wins per context because GitHub lists newest first.
	async statuses(
		sha: string,
	): Promise<Map<string, Pick<CommitStatus, "state" | "description">>> {
		try {
			const combined: unknown = JSON.parse(
				await this.readStatuses(
					`repos/${await repoSlug()}/commits/${sha}/status?per_page=100`,
				),
			);
			if (!(isRecord(combined) && Array.isArray(combined.statuses)))
				return new Map();
			const latest = new Map<
				string,
				Pick<CommitStatus, "state" | "description">
			>();
			for (const status of combined.statuses) {
				if (isCommitStatus(status) && !latest.has(status.context))
					latest.set(status.context, {
						state: status.state,
						description:
							typeof status.description === "string" ? status.description : "",
					});
			}
			return latest;
		} catch {
			return new Map();
		}
	}

	postPending(check: Check, sha: string): Promise<boolean> {
		return this.postStatus(
			{
				context: `local-ci/${check.name}`,
				state: "pending",
				description: "running…",
			},
			sha,
		);
	}

	async postStatus(
		post: StatusPost,
		sha: string,
		timeout: number = POST_TIMEOUT_MS,
	): Promise<boolean> {
		const { context, state, description } = post;
		try {
			const endpoint = `repos/${await repoSlug()}/statuses/${sha}`;
			this.requests.signal.throwIfAborted();
			if (this.useFetch) await this.fetch(endpoint, timeout, post);
			else
				await command(
					[
						"gh",
						"api",
						endpoint,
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
}
