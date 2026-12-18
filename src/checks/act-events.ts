import type { Check } from "../lib/check-config.js";
import type { PostedResult } from "./checks.js";

export type ActEvent =
	| { type: "pending"; check: Check }
	| { type: "finished"; result: PostedResult };

type ActJsonLine = {
	jobID?: unknown;
	matrix?: unknown;
	jobResult?: unknown;
	msg?: unknown;
	level?: unknown;
};

type JobState = {
	check: Check;
	expectedLegs: number;
	startedAt?: number;
	legsCompleted: number;
	anyFailed: boolean;
	log: string;
	finishedResult?: PostedResult;
};

function formatMatrixPrefix(matrix: unknown): string {
	if (typeof matrix !== "object" || matrix === null || Array.isArray(matrix)) {
		return "";
	}
	const entries = Object.entries(matrix as Record<string, unknown>);
	if (entries.length === 0) return "";
	const parts = entries
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([k, v]) => `${k}=${String(v)}`);
	return `[${parts.join(", ")}] `;
}

function durationSeconds(startedAt: number | undefined, nowMs: number): number {
	if (startedAt === undefined) return 1;
	return Math.max(1, Math.round((nowMs - startedAt) / 1000));
}

export class ActEventTracker {
	private readonly byJobId = new Map<string, JobState>();
	private readonly byCheckName = new Map<string, JobState>();
	private readonly orderedChecks: Check[];
	private readonly generalLog: string[] = [];

	constructor(
		checks: Check[],
		jobIds: ReadonlyMap<string, string>,
		matrixLegs: ReadonlyMap<string, number>,
	) {
		this.orderedChecks = checks;
		for (const check of checks) {
			const jobId = jobIds.get(check.name) ?? check.name;
			const expectedLegs = Math.max(1, matrixLegs.get(check.name) ?? 1);
			const state: JobState = {
				check,
				expectedLegs,
				legsCompleted: 0,
				anyFailed: false,
				log: "",
			};
			this.byJobId.set(jobId, state);
			this.byCheckName.set(check.name, state);
		}
	}

	ingestLine(line: string, nowMs: number): ActEvent[] {
		const trimmed = line.trim();
		if (trimmed.length === 0) return [];
		let parsed: ActJsonLine;
		try {
			parsed = JSON.parse(trimmed) as ActJsonLine;
		} catch {
			this.generalLog.push(line);
			return [];
		}
		if (typeof parsed !== "object" || parsed === null) return [];

		const jobId = typeof parsed.jobID === "string" ? parsed.jobID : undefined;
		if (!jobId) {
			if (typeof parsed.msg === "string") {
				this.generalLog.push(parsed.msg);
			}
			return [];
		}

		const state = this.byJobId.get(jobId);
		if (!state) return [];

		const events: ActEvent[] = [];
		if (state.startedAt === undefined) {
			state.startedAt = nowMs;
			events.push({ type: "pending", check: state.check });
		}

		if (typeof parsed.msg === "string") {
			const prefix = formatMatrixPrefix(parsed.matrix);
			state.log += `${prefix}${parsed.msg}\n`;
		}

		if (typeof parsed.jobResult === "string" && !state.finishedResult) {
			state.legsCompleted += 1;
			if (parsed.jobResult !== "success") {
				state.anyFailed = true;
			}
			if (state.legsCompleted >= state.expectedLegs) {
				const result: PostedResult = {
					check: state.check,
					status: state.anyFailed ? "failed" : "passed",
					duration: durationSeconds(state.startedAt, nowMs),
					code: state.anyFailed ? 1 : 0,
					timedOut: false,
					log: state.log,
				};
				state.finishedResult = result;
				events.push({ type: "finished", result });
			}
		}

		return events;
	}

	finalize(nowMs: number, options?: { timedOut?: boolean }): PostedResult[] {
		const finalByName = new Map<string, PostedResult>();

		// Record already-finished jobs first.
		for (const check of this.orderedChecks) {
			const state = this.byCheckName.get(check.name);
			if (!state?.finishedResult) continue;
			finalByName.set(check.name, state.finishedResult);
		}

		// Resolve remaining jobs in dependency order (iterative fixed point).
		let progress = true;
		while (progress) {
			progress = false;
			for (const check of this.orderedChecks) {
				if (finalByName.has(check.name)) continue;
				const failedDeps = check.depends_on.filter((dep) => {
					const depResult = finalByName.get(dep);
					return (
						depResult?.status === "failed" ||
						depResult?.status === "blocked" ||
						depResult?.status === "error"
					);
				});
				if (failedDeps.length > 0) {
					finalByName.set(check.name, {
						check,
						status: "blocked",
						duration: 0,
						blockedOn: failedDeps,
					});
					progress = true;
				}
			}
		}

		// Any remaining unfinished job without a failed/blocked dependency becomes error.
		const extraLog =
			this.generalLog.length > 0 ? `${this.generalLog.join("\n")}\n` : "";
		for (const check of this.orderedChecks) {
			if (finalByName.has(check.name)) continue;
			const state = this.byCheckName.get(check.name);
			const log = (state?.log ?? "") || extraLog;
			if (options?.timedOut) {
				finalByName.set(check.name, {
					check,
					status: "error",
					duration: durationSeconds(state?.startedAt, nowMs),
					timedOut: true,
					errorReason: "timeout",
					log: log || undefined,
				});
			} else if (state && state.legsCompleted > 0 && state.anyFailed) {
				finalByName.set(check.name, {
					check,
					status: "failed",
					duration: durationSeconds(state.startedAt, nowMs),
					code: 1,
					timedOut: false,
					log: state.log,
				});
			} else {
				finalByName.set(check.name, {
					check,
					status: "error",
					duration: durationSeconds(state?.startedAt, nowMs),
					errorReason: "act exited without a result",
					log: log || undefined,
				});
			}
		}

		return this.orderedChecks.flatMap(
			(check) => finalByName.get(check.name) ?? [],
		);
	}
}
