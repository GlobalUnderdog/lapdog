import { z } from "zod";

export const RunOutcomeSchema = z.enum(["passed", "failed", "timed-out"]);
export const DurationSchema = z.number().int().nonnegative();
export const ExitCodeSchema = z.number().int().nullable();

export const CheckOutcomeSchema = z.discriminatedUnion("status", [
	z.object({ status: z.literal("passed"), durationMs: DurationSchema }),
	z.object({
		status: z.literal("failed"),
		durationMs: DurationSchema,
		exitCode: ExitCodeSchema,
	}),
	z.object({
		status: z.literal("timed-out"),
		durationMs: DurationSchema,
		// The workflow backstop can expire before act reports a result.
		incomplete: z.boolean(),
	}),
	z.object({
		status: z.literal("blocked"),
		blockedOn: z.array(z.string()).min(1),
	}),
	z.object({ status: z.literal("path-skipped") }),
	z.object({
		status: z.literal("error"),
		durationMs: DurationSchema,
		reason: z.string(),
	}),
]);

export type CheckOutcome = z.infer<typeof CheckOutcomeSchema>;
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

export function checkFailed({ status }: CheckOutcome): boolean {
	return status !== "passed" && status !== "path-skipped";
}

export function checkCompleted(outcome: CheckOutcome): boolean {
	return (
		outcome.status !== "error" &&
		(outcome.status !== "timed-out" || !outcome.incomplete)
	);
}

export function describeCheck(outcome: CheckOutcome): string {
	switch (outcome.status) {
		case "passed":
			return `passed in ${Math.round(outcome.durationMs / 1000)}s`;
		case "failed":
			return describeRun(outcome.status, outcome.exitCode, outcome.durationMs);
		case "timed-out":
			return `timed out in ${Math.round(outcome.durationMs / 1000)}s`;
		case "blocked":
			return `not run; depends on ${outcome.blockedOn.join(", ")}`;
		case "path-skipped":
			return "no matching changes";
		case "error":
			return outcome.reason;
	}
}

export function describeRun(
	outcome: RunOutcome,
	exitCode: number | null,
	durationMs: number,
): string {
	const seconds = Math.round(durationMs / 1000);
	if (outcome === "passed") return `passed in ${seconds}s`;
	if (outcome === "timed-out") return `timed out in ${seconds}s`;
	return exitCode === null
		? `failed in ${seconds}s`
		: `failed in ${seconds}s (exit ${exitCode})`;
}

export function outcomeLabel(
	status: CheckOutcome["status"] | RunOutcome,
): string {
	switch (status) {
		case "path-skipped":
			return "skipped";
		case "timed-out":
			return "timed out";
		default:
			return status;
	}
}
