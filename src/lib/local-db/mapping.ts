import { basename } from "node:path";
import { z } from "zod";
import { CheckOutcomeSchema } from "../../core/outcomes.js";
import {
	type CheckRecord,
	RunRecordSchema,
	ScreenStatusSchema,
	type Variant,
	variants,
} from "../../core/records.js";
import type { ScreenStory } from "../../core/store.js";
import type {
	checkResult,
	commandRun,
	screenRun,
	screenStory,
} from "./schema.js";

export const notRunSchema = z.object({
	workflowFile: z.string(),
	entries: z.array(z.object({ job: z.string(), reason: z.string() })),
});
export const imageFile = z.string().regex(/^[\w-]+\.png$/);

export function readRun(row: typeof commandRun.$inferSelect) {
	return {
		id: row.id,
		record: RunRecordSchema.parse({
			version: 1,
			name: row.name,
			commit: row.sha,
			command: { argv: row.argv, cwd: row.cwd },
			outcome: row.outcome,
			exitCode: row.exitCode,
			startedAt: row.startedAt.toISOString(),
			durationMs: row.durationMs,
		}),
	};
}

export function readCheck(
	row: typeof checkResult.$inferSelect & { createdAt: Date },
) {
	return {
		createdAt: row.createdAt.toISOString(),
		name: row.name,
		outcome: CheckOutcomeSchema.parse(row.outcome),
	};
}

export function readStory(
	row: typeof screenStory.$inferSelect,
	paths: Array<{ pathname: string; githubUrl: string | null } | null>,
): ScreenStory {
	return {
		id: row.storyId,
		title: row.title,
		name: row.name,
		status: ScreenStatusSchema.parse(row.status),
		images: variants.flatMap((variant, i) => {
			const path = paths[i];
			return path === null
				? []
				: [
						{
							variant,
							file: imageFile.parse(basename(path.pathname)),
							githubUrl: path.githubUrl ?? undefined,
						},
					];
		}),
	};
}

const screenHeader = z.object({
	id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	baseSha: z.string(),
	headSha: z.string(),
	note: z.string().nullable(),
	storybookConfig: z.string().nullable(),
});
export function readScreenRun(row: typeof screenRun.$inferSelect) {
	return screenHeader.parse(row);
}

export function writeCheck(
	runId: string,
	check: CheckRecord,
	logId: (name: string) => string | undefined,
): typeof checkResult.$inferInsert {
	return {
		runId,
		...check,
		logArtifactId: logId(check.name),
	};
}

export function writeStory(
	screenRunId: string,
	story: ScreenStory,
	artifactId: (file: string) => string | undefined,
): typeof screenStory.$inferInsert {
	const image = (variant: Variant) => {
		const item = story.images.find((i) => i.variant === variant);
		return item && artifactId(item.file);
	};
	return {
		screenRunId,
		storyId: story.id,
		title: story.title,
		name: story.name,
		status: story.status,
		beforeArtifactId: image("before"),
		afterArtifactId: image("after"),
		diffArtifactId: image("diff"),
	};
}
