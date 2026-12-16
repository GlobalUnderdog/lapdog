import {
	failedStatus,
	interruptedStatus,
	passedStatus,
	type StatusPost,
	statusContext,
} from "../core/status.js";
import type { Check } from "../lib/check-config.js";
import { isPosted, type PostedResult, type Result } from "./checks.js";
import type { Plan } from "./plan.js";

export function resultPost(result: PostedResult): StatusPost {
	const context = statusContext(result.check.name);
	switch (result.status) {
		case "blocked":
			return {
				context,
				state: "failure",
				description: `not run; depends on ${(result.blockedOn ?? []).join(", ")}`,
			};
		case "path-skipped":
			return { context, state: "success", description: "no matching changes" };
		case "passed":
			return passedStatus(result.check.name, result.duration);
		case "failed":
			return failedStatus(
				result.check.name,
				result.duration,
				result.timedOut ? "timeout" : `exit ${result.code}`,
			);
	}
}

export function outcome(plan: Plan, results: Result[], sha: string) {
	const byName = new Map(
		[...plan.skipped, ...results].map((result) => [result.check.name, result]),
	);
	const ordered = plan.selected.flatMap(
		(check) => byName.get(check.name) ?? [],
	);
	const posted = ordered.filter(isPosted);
	const logs = posted.filter(
		(result) => result.status === "passed" || result.status === "failed",
	);
	const states = ordered.map((result) =>
		result.status === "reused" ? result.outcome.status : result.status,
	);
	const failed = states.filter((status) => status === "failed").length;
	const blocked = states.filter((status) => status === "blocked").length;
	const failures = failed + blocked;
	const passed = states.filter((status) => status === "passed").length;
	const pathSkipped = states.filter(
		(status) => status === "path-skipped",
	).length;
	const counts = (
		failures > 0
			? ([
					[failed, "failed"],
					[blocked, "blocked"],
				] as const)
			: ([
					[passed, "passed"],
					[pathSkipped, "path-skipped"],
				] as const)
	)
		.filter(([count]) => count > 0)
		.map(([count, label]) => `${count} ${label}`)
		.join(", ");

	return {
		results: ordered,
		logs,
		width: Math.max(0, ...plan.selected.map((check) => check.name.length)),
		selected: plan.selected.length,
		failures,
		posts: [
			...posted.filter((result) => result.status === "path-skipped"),
			...posted.filter((result) => result.status !== "path-skipped"),
		].map(resultPost),
		message:
			posted.length === 0
				? `0 Checks run on ${sha.slice(0, 7)}; ${counts}. --force runs them again`
				: undefined,
		exitCode: failures > 0 ? 1 : 0,
	};
}

export function postingOutcome(
	run: Pick<ReturnType<typeof outcome>, "selected" | "failures" | "exitCode">,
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
	const totals = run.failures
		? `${run.failures} of ${run.selected} Checks failed`
		: `all ${run.selected} Checks passed`;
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
