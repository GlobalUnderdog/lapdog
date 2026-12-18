import type { StoredCheck } from "./store.js";

export type StatusPost = {
	context: string;
	state: "pending" | "success" | "failure" | "error";
	description: string;
	targetUrl?: string;
};

export const DEFAULT_STATUS_URL = "https://lapdog.globalunderdog.com";

export const STATUS_PREFIX = "lapdog/";

export function statusContext(name: string): string {
	return STATUS_PREFIX + name;
}

export function pendingStatus(name: string): StatusPost {
	return {
		context: statusContext(name),
		state: "pending",
		description: "running…",
	};
}

export function interruptedStatus(name: string): StatusPost {
	return {
		context: statusContext(name),
		state: "error",
		description: "interrupted",
	};
}

export function passedStatus(name: string, seconds: number): StatusPost {
	return {
		context: statusContext(name),
		state: "success",
		description: `passed in ${seconds}s`,
	};
}

export function failedStatus(
	name: string,
	seconds: number,
	reason: string,
): StatusPost {
	return {
		context: statusContext(name),
		state: "failure",
		description: `failed in ${seconds}s (${reason})`,
	};
}

export type LatestStatus = Pick<StatusPost, "state" | "description"> & {
	createdAt?: string;
	creator?: string;
};

export function latestFromStore(
	checks: readonly StoredCheck[],
): Map<string, LatestStatus> {
	return new Map(
		checks.map(({ post, createdAt, uploader }) => [
			post.context,
			{ ...post, createdAt, creator: uploader },
		]),
	);
}

export type FinalStatus =
	| { status: "passed"; duration?: number }
	| { status: "failed"; duration?: number; code?: number; timedOut: boolean }
	| { status: "blocked"; blockedOn: string[] }
	| { status: "path-skipped" };

export function parseFinalStatus({
	state,
	description,
}: LatestStatus): FinalStatus | undefined {
	const seconds = / in (\d+)s/.exec(description)?.[1];
	const duration = seconds === undefined ? undefined : Number(seconds);
	if (state === "success")
		return description === "no matching changes"
			? { status: "path-skipped" }
			: { status: "passed", duration };
	if (state !== "failure") return;
	const blocked = /^not run; depends on (.+)$/.exec(description)?.[1];
	if (blocked) return { status: "blocked", blockedOn: blocked.split(", ") };
	if (description.startsWith("failed")) {
		const exit = /\(exit (\d+)\)$/.exec(description)?.[1];
		return {
			status: "failed",
			duration,
			code: exit === undefined ? undefined : Number(exit),
			timedOut: description.endsWith("(timeout)"),
		};
	}
}
