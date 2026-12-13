import { isPosted, type PostedResult, type Result } from "./checks.js";
import type { Check } from "./config.js";
import type { Plan } from "./plan.js";

export type StatusPost = {
	context: string;
	state: "pending" | "success" | "failure" | "error";
	description: string;
};

export function resultPost(result: PostedResult): StatusPost {
	const context = `lapdog/${result.check.name}`;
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
			return {
				context,
				state: "success",
				description: `passed in ${result.duration}s`,
			};
		case "failed":
			return {
				context,
				state: "failure",
				description: `failed in ${result.duration}s (${result.timedOut ? "timeout" : `exit ${result.code}`})`,
			};
	}
}

export function outcome(plan: Plan, results: Result[], sha: string) {
	const byName = new Map(
		[...plan.skipped, ...results].map((result) => [result.check.name, result]),
	);
	const ordered = plan.selected.flatMap(
		(check) => byName.get(check.name) ?? [],
	);
	const ran = ordered.filter(
		(result) =>
			result.status !== "already-passed" && result.status !== "path-skipped",
	);
	const pathSkipped = plan.skipped.filter(
		(result) => result.status === "path-skipped",
	);
	const failures = ran.filter(
		(result) => result.status === "failed" || result.status === "blocked",
	).length;

	return {
		results: ordered,
		logs: ran.filter((result) => result.status !== "blocked"),
		width: Math.max(0, ...plan.selected.map((check) => check.name.length)),
		selected: plan.selected.length,
		failures,
		posts: [...pathSkipped, ...ran].filter(isPosted).map(resultPost),
		message:
			ran.length === 0 && pathSkipped.length === 0
				? `0 Checks run; all ${plan.selected.length} already passed on ${sha.slice(0, 7)}`
				: undefined,
		exitCode: failures > 0 ? 1 : 0,
	};
}

export function postingOutcome(
	run: Pick<ReturnType<typeof outcome>, "selected" | "failures" | "exitCode">,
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
				? `\nposted ${posted} Commit Status${posted === 1 ? "" : "es"} to ${sha.slice(0, 7)}; ${totals}`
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
		const context = `lapdog/${check.name}`;
		if (!pendingPosted.has(context)) return [];
		return [{ context, state: "error", description: "interrupted" }];
	});
}
