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
