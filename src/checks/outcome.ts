import {
	type CheckOutcome,
	checkCompleted,
	checkFailed,
} from "../core/outcomes.js";
import type { CheckRecord } from "../core/records.js";
import {
	checkStatus,
	interruptedStatus,
	type StatusPost,
	statusContext,
} from "../core/status.js";
import type { Check } from "../lib/check-config.js";
import { isPosted, type PostedResult, type Result } from "./checks.js";
import type { Plan } from "./plan.js";
import type { NotRunJob } from "./workflow-scan.js";

export function checkOutcome(result: PostedResult): CheckOutcome {
	const durationMs = result.duration * 1000;
	if (result.timedOut) {
		return {
			status: "timed-out",
			durationMs,
			incomplete: result.status === "error",
		};
	}
	switch (result.status) {
		case "blocked":
			return { status: "blocked", blockedOn: result.blockedOn ?? [] };
		case "path-skipped":
			return { status: "path-skipped" };
		case "passed":
			return { status: "passed", durationMs };
		case "failed":
			return { status: "failed", durationMs, exitCode: result.code ?? null };
		case "error":
			return {
				status: "error",
				durationMs,
				reason: result.errorReason ?? "act exited without a result",
			};
	}
}

export function resultPost(result: PostedResult): StatusPost {
	return checkStatus(result.check.name, checkOutcome(result));
}

export function outcome(
	plan: Plan,
	results: Result[],
	sha: string,
	notRun: NotRunJob[] = [],
) {
	const byName = new Map(
		[...plan.skipped, ...results].map((result) => [result.check.name, result]),
	);
	const ordered = plan.selected.flatMap(
		(check) => byName.get(check.name) ?? [],
	);
	const posted = ordered.filter(isPosted);
	const logs = posted.filter(
		(result) =>
			result.status === "passed" ||
			result.status === "failed" ||
			(result.status === "error" && result.log !== undefined),
	);
	const states = ordered.map((result) =>
		result.status === "reused" ? result.stored.outcome : checkOutcome(result),
	);
	// An incomplete timeout posts Commit Status `error`, so it counts as errored.
	const failed = states.filter(
		(outcome) =>
			outcome.status === "failed" ||
			(outcome.status === "timed-out" && checkCompleted(outcome)),
	).length;
	const blocked = states.filter(({ status }) => status === "blocked").length;
	const errored = states.filter((outcome) => !checkCompleted(outcome)).length;
	const failures = states.filter(checkFailed).length;
	const passed = states.filter(({ status }) => status === "passed").length;
	const pathSkipped = states.filter(
		({ status }) => status === "path-skipped",
	).length;
	const countEntries = [
		...(failures > 0
			? ([
					[failed, "failed"],
					[blocked, "blocked"],
					[errored, "errored"],
				] as const)
			: ([
					[passed, "passed"],
					[pathSkipped, "path-skipped"],
				] as const)),
		...(notRun.length > 0 ? ([[notRun.length, "not run"]] as const) : []),
	];
	const counts = countEntries
		.filter(([count]) => count > 0)
		.map(([count, label]) => `${count} ${label}`)
		.join(", ");

	const noRunMessage =
		posted.length === 0
			? plan.selected.length > 0
				? `0 Checks run on ${sha.slice(0, 7)}; ${counts}. --force runs them again`
				: `0 Checks run on ${sha.slice(0, 7)}; ${counts}`
			: undefined;

	return {
		results: ordered,
		notRun,
		logs,
		width: Math.max(
			0,
			...plan.selected.map((check) => check.name.length),
			...notRun.map((entry) => entry.job.length),
		),
		selected: plan.selected.length,
		notRunCount: notRun.length,
		failures,
		checks: [
			...posted.filter((result) => result.status === "path-skipped"),
			...posted.filter((result) => result.status !== "path-skipped"),
		].map(
			(result): CheckRecord => ({
				name: result.check.name,
				outcome: checkOutcome(result),
			}),
		),
		message: noRunMessage,
		exitCode: failures > 0 ? 1 : 0,
	};
}

export function postingOutcome(
	run: Pick<
		ReturnType<typeof outcome>,
		"selected" | "failures" | "exitCode"
	> & {
		notRunCount?: number;
	},
	repo: string,
	sha: string,
	{
		posted,
		pendingFailures,
		finalFailures,
	}: {
		posted: number;
		pendingFailures: number;
		finalFailures: number;
	},
) {
	const notRunSuffix =
		run.notRunCount && run.notRunCount > 0
			? `, ${run.notRunCount} not run`
			: "";
	const totals = `${
		run.failures
			? `${run.failures} of ${run.selected} Checks failed`
			: `all ${run.selected} Checks passed`
	}${notRunSuffix}`;
	return {
		message:
			posted > 0
				? `\nposted ${posted} Commit Status${posted === 1 ? "" : "es"} to ${repo} ${sha.slice(0, 7)}; ${totals}`
				: undefined,
		exitCode: pendingFailures > 0 || finalFailures > 0 ? 1 : run.exitCode,
	};
}

export function shutdownPosts(
	run: Check[],
	completed: ReadonlyMap<string, PostedResult>,
	pendingPosted: ReadonlySet<string>,
): StatusPost[] {
	return run.flatMap((check): StatusPost[] => {
		const result = completed.get(check.name);
		if (result) return [resultPost(result)];
		const context = statusContext(check.name);
		if (!pendingPosted.has(context)) return [];
		return [interruptedStatus(check.name)];
	});
}
