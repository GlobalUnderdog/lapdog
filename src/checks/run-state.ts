import type { StatusPost } from "../core/status.js";
import type { Check } from "../lib/check-config.js";
import type { PostedResult } from "./checks.js";
import { shutdownPosts } from "./outcome.js";

export type RunState = {
	phase: "running" | "posting" | "done";
	stop: AbortController;
	toRun: Check[];
	results: Map<string, PostedResult>;
	pendingPosted: Set<string>;
	pendingDone: Set<Promise<void>>;
	finalPosts: Map<string, Promise<boolean>>;
	stopScheduling?: () => void;
	sha: string;
	workers: Set<Promise<unknown>>;
	post(post: StatusPost, sha: string, timeout?: number): Promise<boolean>;
};

export function postFinal(
	state: RunState,
	post: StatusPost,
	timeout?: number,
): Promise<boolean> {
	const existing = state.finalPosts.get(post.context);
	if (existing) return existing;
	const posted = state.post(post, state.sha, timeout);
	state.finalPosts.set(post.context, posted);
	return posted;
}

async function postShutdownStatuses(
	state: RunState,
	completed: Map<string, PostedResult>,
	deadline: number,
): Promise<void> {
	// A pending post must settle before a replacement for its context starts.
	await Promise.all(state.pendingDone);
	for (const post of shutdownPosts(
		state.toRun,
		completed,
		state.pendingPosted,
	)) {
		if (state.finalPosts.has(post.context)) continue;
		const remaining = deadline - Date.now();
		if (remaining <= 0) break;
		await postFinal(state, post, remaining);
	}
	await Promise.all(state.finalPosts.values());
}

export async function shutdownRun(state: RunState, deadline: number) {
	state.stop.abort();
	if (state.phase === "done") return;
	if (state.phase === "posting") {
		await Promise.all(state.finalPosts.values());
		return;
	}
	state.stopScheduling?.();
	const completed = new Map(state.results);
	await Promise.allSettled(state.workers);
	await postShutdownStatuses(state, completed, deadline);
}
