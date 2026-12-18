import { basename } from "node:path";
import { z } from "zod";
import { runRecord } from "../../core/run-record.js";
import {
	STATUS_PREFIX,
	type StatusPost,
	statusContext,
} from "../../core/status.js";
import type { ScreenStory } from "../../core/store.js";
import {
	checkResult,
	type commandRun,
	type screenRun,
	screenStory,
} from "./schema.js";

export const notRunSchema = z.object({
	workflowFile: z.string(),
	entries: z.array(z.object({ job: z.string(), reason: z.string() })),
});
export const imageFile = z.string().regex(/^[\w-]+\.png$/);
const statusState = z.enum(checkResult.state.enumValues);
export function readRun(row: typeof commandRun.$inferSelect) {
	statusState.parse(row.state);
	return {
		id: row.id,
		record: runRecord.parse({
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
		post: {
			context: statusContext(row.name),
			state: statusState.parse(row.state),
			description: z.string().parse(row.description),
		},
	};
}

const statuses = {
	Changed: "changed",
	Added: "added",
	Removed: "removed",
} as const;
const labels = {
	changed: "Changed",
	added: "Added",
	removed: "Removed",
} as const;
export function readStory(
	row: typeof screenStory.$inferSelect,
	paths: Array<{ pathname: string; githubUrl: string | null } | null>,
): ScreenStory {
	const status = z.enum(screenStory.status.enumValues).parse(row.status);
	return {
		id: row.storyId,
		title: row.title,
		name: row.name,
		status: labels[status],
		images: paths.flatMap((path, i) =>
			path === null
				? []
				: [
						{
							label: ["Before", "After", "Diff"][i],
							file: imageFile.parse(basename(path.pathname)),
							githubUrl: path.githubUrl ?? undefined,
						},
					],
		),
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
	post: StatusPost,
	logId: (name: string) => string | undefined,
): typeof checkResult.$inferInsert {
	if (!post.context.startsWith(STATUS_PREFIX))
		throw new Error("Invalid Check context");
	const name = post.context.slice(STATUS_PREFIX.length);
	return {
		runId,
		name,
		state: post.state,
		description: post.description,
		logArtifactId: logId(name),
	};
}

export function writeStory(
	screenRunId: string,
	story: ScreenStory,
	artifactId: (file: string) => string | undefined,
): typeof screenStory.$inferInsert {
	const image = (label: string) => {
		const item = story.images.find((i) => i.label === label);
		return item && artifactId(item.file);
	};
	return {
		screenRunId,
		storyId: story.id,
		title: story.title,
		name: story.name,
		status: statuses[story.status],
		beforeArtifactId: image("Before"),
		afterArtifactId: image("After"),
		diffArtifactId: image("Diff"),
	};
}
