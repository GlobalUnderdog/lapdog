import { z } from "zod";
import { failedStatus, passedStatus } from "./status.js";

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const runRecord = z.object({
	version: z.literal(1),
	name: z.string().regex(NAME_PATTERN),
	commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
	command: z.object({
		argv: z.array(z.string()).min(1),
		cwd: z
			.string()
			.min(1)
			.refine(
				(path) =>
					!(
						path.startsWith("/") ||
						path.startsWith("\\") ||
						/^[A-Za-z]:/.test(path) ||
						path.split(/[\\/]/).includes("..")
					),
			),
	}),
	outcome: z.enum(["passed", "failed", "timed-out"]),
	exitCode: z.number().int().nullable(),
	startedAt: z.iso.datetime(),
	durationMs: z.number().int().nonnegative(),
});

export type RunRecord = z.infer<typeof runRecord>;

export function runResultPost(record: RunRecord) {
	const name = `run/${record.name}`;
	const seconds = Math.round(record.durationMs / 1000);
	return record.outcome === "passed"
		? passedStatus(name, seconds)
		: failedStatus(
				name,
				seconds,
				record.exitCode === null ? "timeout" : `exit ${record.exitCode}`,
			);
}
