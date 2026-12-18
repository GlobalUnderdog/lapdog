import { z } from "zod";
import {
	CheckOutcomeSchema,
	DurationSchema,
	ExitCodeSchema,
	RunOutcomeSchema,
} from "./outcomes.js";

export const MAX_LOG_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const CHECK_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const WORKFLOW_CHECK_NAME_PATTERN =
	/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

export const CheckNameSchema = z
	.string()
	.refine((name) => CHECK_NAME_PATTERN.test(name) && !name.includes(".."), {
		error:
			'Check name must match /^[A-Za-z0-9][A-Za-z0-9._-]*$/ and must not contain ".."',
	});

export const WorkflowCheckNameSchema = z
	.string()
	.refine(
		(name) => WORKFLOW_CHECK_NAME_PATTERN.test(name) && !name.includes(".."),
		{
			error:
				'Check name must be "<name>" or "<workflow>/<job>" and must not contain ".."',
		},
	);

export const RepoSchema = z
	.string()
	.regex(/^[^/\s]+\/[^/\s]+$/, 'Repository must be in "owner/name" format');

export const ShaSchema = z
	.string()
	.regex(
		/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/,
		"Commit SHA must be a 40- or 64-character hex string",
	);

export const RelativeCwdSchema = z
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
		{
			error: 'Working directory must be relative and must not contain ".."',
		},
	);

export const NotRunEntrySchema = z.object({
	job: z.string().min(1),
	reason: z.string(),
});
export type StoredNotRun = z.infer<typeof NotRunEntrySchema>;

export const NotRunInputSchema = z.object({
	workflowFile: z.string().min(1),
	entries: z.array(NotRunEntrySchema),
});

export const CheckRecordSchema = z.object({
	name: WorkflowCheckNameSchema,
	outcome: CheckOutcomeSchema,
});
export type CheckRecord = z.infer<typeof CheckRecordSchema>;

export const RunRecordSchema = z.object({
	version: z.literal(1),
	name: CheckNameSchema,
	commit: ShaSchema,
	command: z.object({
		argv: z.array(z.string()).min(1),
		cwd: RelativeCwdSchema,
	}),
	outcome: RunOutcomeSchema,
	exitCode: ExitCodeSchema,
	startedAt: z.iso.datetime(),
	durationMs: DurationSchema,
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

export const variants = ["before", "after", "diff"] as const;
export const VariantSchema = z.enum(variants);
export type Variant = z.infer<typeof VariantSchema>;

export const screenStatuses = ["changed", "added", "removed"] as const;
export const ScreenStatusSchema = z.enum(screenStatuses);
export type ScreenStatus = z.infer<typeof ScreenStatusSchema>;

export const StoryIdSchema = z.string().regex(/^[a-z0-9_-]+$/);
export const GithubAttachmentSchema = z
	.url()
	.regex(/^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/);

export const ScreenCountsSchema = z.object({
	changedCount: z.number().int().nonnegative(),
	addedCount: z.number().int().nonnegative(),
	removedCount: z.number().int().nonnegative(),
});
export type ScreenCounts = z.infer<typeof ScreenCountsSchema>;

export function countScreenStatuses(
	stories: ReadonlyArray<{ status: ScreenStatus }>,
): ScreenCounts {
	let changedCount = 0;
	let addedCount = 0;
	let removedCount = 0;
	for (const story of stories) {
		if (story.status === "changed") changedCount++;
		else if (story.status === "added") addedCount++;
		else removedCount++;
	}
	return { changedCount, addedCount, removedCount };
}

export function formatScreenCounts({
	changedCount,
	addedCount,
	removedCount,
}: ScreenCounts): string {
	const parts: string[] = [];
	if (changedCount > 0) parts.push(`${changedCount} changed`);
	if (addedCount > 0) parts.push(`${addedCount} added`);
	if (removedCount > 0) parts.push(`${removedCount} removed`);
	return parts.length > 0 ? parts.join(", ") : "no changes";
}

export const ArtifactReadSchema = z.discriminatedUnion("status", [
	z.object({
		status: z.literal("ready"),
		readUrl: z.url(),
		sizeBytes: z.number().int(),
	}),
	z.object({ status: z.literal("expired") }),
	z.object({ status: z.literal("missing") }),
]);
export type ArtifactRead = z.infer<typeof ArtifactReadSchema>;

export const UploadTargetSchema = z.object({
	attachmentKey: z.string().min(1),
	uploadUrl: z.url(),
});
export const CreateRecordOutputSchema = z.object({
	id: z.string().min(1),
	url: z.url(),
	uploads: z.array(UploadTargetSchema),
});
export const FinalizeInputSchema = z.object({
	id: z.string().min(1),
});
export const FinalizeRecordOutputSchema = z.object({
	missing: z.array(z.string()),
});
export type CreateRecordOutput = z.infer<typeof CreateRecordOutputSchema>;
export type FinalizeInput = z.infer<typeof FinalizeInputSchema>;
export type FinalizeRecordOutput = z.infer<typeof FinalizeRecordOutputSchema>;

export const CreateRunInputSchema = z.object({
	repo: RepoSchema,
	sha: ShaSchema,
	branch: z.string().min(1),
	name: CheckNameSchema,
	argv: z.array(z.string()).min(1),
	cwd: RelativeCwdSchema,
	outcome: RunOutcomeSchema,
	exitCode: ExitCodeSchema,
	durationMs: DurationSchema,
	startedAt: z.iso.datetime(),
	localId: z.string().min(1),
	logBytes: z.number().int().nonnegative().optional(),
});
export type CreateRunInput = z.infer<typeof CreateRunInputSchema>;

export const CreateCheckSchema = CheckRecordSchema.extend({
	logBytes: z.number().int().nonnegative().optional(),
});
export const CreateChecksInputSchema = z.object({
	repo: RepoSchema,
	sha: ShaSchema,
	branch: z.string().min(1),
	checks: z
		.array(CreateCheckSchema)
		.min(1)
		.refine(
			(checks) => new Set(checks.map((c) => c.name)).size === checks.length,
			{ error: "Check names must be unique within a Run" },
		),
	notRun: NotRunInputSchema.optional(),
});
export type CreateChecksInput = z.infer<typeof CreateChecksInputSchema>;

const bytes = z.number().int().nonnegative().optional();
export const CreateScreensInputSchema = z.object({
	repo: RepoSchema,
	baseSha: ShaSchema,
	headSha: ShaSchema,
	branch: z.string().min(1),
	note: z.string().optional(),
	storybookConfig: z.string().optional(),
	stories: z
		.array(
			z.object({
				id: StoryIdSchema,
				title: z.string(),
				name: z.string(),
				status: ScreenStatusSchema,
				images: z.object({
					githubUrls: z
						.partialRecord(VariantSchema, GithubAttachmentSchema)
						.optional(),
					beforeBytes: bytes,
					afterBytes: bytes,
					diffBytes: bytes,
				}),
			}),
		)
		.refine(
			(rows) => new Set(rows.map((row) => row.id)).size === rows.length,
			"Duplicate story ID",
		),
});
export type CreateScreensInput = z.infer<typeof CreateScreensInputSchema>;

export const StoredCheckSchema = CheckRecordSchema.extend({
	createdAt: z.iso.datetime(),
	uploader: z.string().nullable(),
	log: ArtifactReadSchema,
});
export const StoredCommandRunSchema = z.object({
	id: z.string(),
	localId: z.string(),
	name: z.string(),
	argv: z.array(z.string()).min(1),
	cwd: z.string(),
	outcome: RunOutcomeSchema,
	exitCode: ExitCodeSchema,
	durationMs: DurationSchema,
	startedAt: z.iso.datetime(),
	log: ArtifactReadSchema,
});
export const StoredScreenStorySchema = z.object({
	id: z.string(),
	title: z.string(),
	name: z.string(),
	status: ScreenStatusSchema,
	githubUrls: z.record(VariantSchema, GithubAttachmentSchema.nullable()),
	images: z.record(VariantSchema, z.url().nullable()),
});
export const CommitRecordsOutputSchema = z.object({
	checks: z.array(StoredCheckSchema),
	notRun: z.array(NotRunEntrySchema),
	runs: z.array(StoredCommandRunSchema),
	screens: z
		.object({
			url: z.url(),
			baseSha: ShaSchema,
			headSha: ShaSchema,
			note: z.string().nullable(),
			storybookConfig: z.string().nullable(),
			stories: z.array(StoredScreenStorySchema),
		})
		.nullable(),
});
export type CommitRecordsOutput = z.infer<typeof CommitRecordsOutputSchema>;

export const PresentCheckSchema = z.object({
	name: z.string(),
	runId: z.string(),
	outcome: CheckOutcomeSchema,
});
export const PresentRunSchema = z.object({
	name: z.string(),
	localId: z.string(),
	outcome: RunOutcomeSchema,
	exitCode: ExitCodeSchema,
	durationMs: DurationSchema,
});
export const PresentScreensSchema = ScreenCountsSchema.extend({
	id: z.string(),
});
