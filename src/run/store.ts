import { isAbsolute } from "node:path";
import { z } from "zod";
import { CHECK_NAME_PATTERN } from "../cloud/contract.js";
import type { RecordStore } from "../core/ports.js";

export const runRecord = z.object({
	version: z.literal(1),
	name: z.string().regex(CHECK_NAME_PATTERN),
	commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
	cleanTree: z.boolean(),
	command: z.object({
		argv: z.array(z.string()).min(1),
		cwd: z
			.string()
			.refine((path) => !(isAbsolute(path) || path.split("/").includes(".."))),
	}),
	outcome: z.enum(["passed", "failed", "timed-out"]),
	exitCode: z.number().int().nullable(),
	startedAt: z.iso.datetime(),
	durationMs: z.number().int().nonnegative(),
	rerunOf: z
		.string()
		.regex(/^[a-f0-9]+$/)
		.optional(),
});
export type RunRecord = z.infer<typeof runRecord>;
export function load(store: RecordStore, prefix: string) {
	const { id, record } = store.read(prefix);
	return { id, record: runRecord.parse(record) };
}
