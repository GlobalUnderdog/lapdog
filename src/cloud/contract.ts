import { oc } from "@orpc/contract";
import { z } from "zod";

export const MAX_LOG_BYTES = 10 * 1024 * 1024;
export const LOG_TTL_DAYS = 30;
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
	.regex(/^[0-9a-f]{40}$/, "Commit SHA must be a 40-character hex string");

const RunStateSchema = z.enum(["success", "failure"]);
export const CheckStateSchema = RunStateSchema.or(z.literal("error"));
export const RunOutcomeSchema = z.enum(["passed", "failed", "timed-out"]);

export const NotRunInputSchema = z.object({
	workflowFile: z.string().min(1),
	entries: z.array(
		z.object({
			job: z.string().min(1),
			reason: z.string(),
		}),
	),
});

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

export const CreateRunInputSchema = z.object({
	repo: RepoSchema,
	sha: ShaSchema,
	branch: z.string().min(1),
	name: CheckNameSchema,
	argv: z.array(z.string()).min(1),
	cwd: RelativeCwdSchema,
	state: RunStateSchema,
	description: z.string(),
	outcome: RunOutcomeSchema.optional(),
	exitCode: z.number().int().nullable().optional(),
	durationMs: z.number().int().nonnegative().optional(),
	startedAt: z.iso.datetime(),
	localId: z.string().min(1),
	logBytes: z.number().int().nonnegative().optional(),
});

export const CreateRunOutputSchema = z.object({
	id: z.string().min(1),
	url: z.url(),
	uploadUrl: z.url().optional(),
});

export const FinalizeRunOutputSchema = z.object({
	missing: z.boolean(),
});

export type CreateRunInput = z.infer<typeof CreateRunInputSchema>;
export type CreateRunOutput = z.infer<typeof CreateRunOutputSchema>;
export type FinalizeRunOutput = z.infer<typeof FinalizeRunOutputSchema>;

export const CreateCheckSchema = z.object({
	name: WorkflowCheckNameSchema,
	state: CheckStateSchema,
	description: z.string(),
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

export const CreateChecksOutputSchema = z.object({
	id: z.string().min(1),
	url: z.url(),
	uploads: z.array(
		z.object({
			check: z.string().min(1),
			uploadUrl: z.url(),
		}),
	),
});

export const FinalizeInputSchema = z.object({
	id: z.string().min(1),
});

export const FinalizeChecksOutputSchema = z.object({
	missing: z.array(z.string()),
});

export type CreateChecksInput = z.infer<typeof CreateChecksInputSchema>;
export type CreateChecksOutput = z.infer<typeof CreateChecksOutputSchema>;
export type FinalizeInput = z.infer<typeof FinalizeInputSchema>;
export type FinalizeChecksOutput = z.infer<typeof FinalizeChecksOutputSchema>;

const base = oc.errors({
	GONE: { status: 410 },
	TOO_MANY_REQUESTS: { status: 429 },
	FORBIDDEN: { status: 403 },
	UNAUTHENTICATED: { status: 401 },
	NOT_FOUND: { status: 404 },
	PAYLOAD_TOO_LARGE: { status: 413 },
});

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const ARTIFACT_TTL_DAYS = 30;
export const variants = ["before", "after", "diff"] as const;
export const VariantSchema = z.enum(variants);
export type Variant = z.infer<typeof VariantSchema>;
export const StoryIdSchema = z.string().regex(/^[a-z0-9_-]+$/);
const imageKey = z.object({ storyId: StoryIdSchema, variant: VariantSchema });
const bytes = z.number().int().nonnegative().optional();
const GithubAttachmentSchema = z
	.url()
	.regex(/^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/);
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
				status: z.enum(["changed", "added", "removed"]),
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
const ShareSchema = z.object({
	id: z.uuid(),
	url: z.url(), // https://…/r/<token>
	expiresAt: z.iso.datetime().nullable(),
	access: z.enum(["link", "github-read"]),
});
const PresentCheckSchema = z.object({
	name: z.string(),
	runId: z.string(),
	state: CheckStateSchema,
	description: z.string(),
});
const PresentRunSchema = z.object({
	name: z.string(),
	localId: z.string(),
	state: RunStateSchema,
	description: z.string(),
});
const PresentScreensSchema = z.object({
	id: z.string(),
	changedCount: z.number().int().nonnegative(),
});
const ScopeInput = z.object({ repo: RepoSchema, commit: ShaSchema });

const CloudLogReadSchema = z.union([
	z.object({
		status: z.literal("ready"),
		readUrl: z.url(),
		sizeBytes: z.number().int(),
	}),
	z.object({ status: z.enum(["expired", "missing"]) }),
]);

export const CommitRecordsOutputSchema = z.object({
	checks: z.array(
		z.object({
			createdAt: z.iso.datetime(),
			uploader: z.string().nullable(),
			name: z.string(),
			state: CheckStateSchema,
			description: z.string(),
			log: CloudLogReadSchema,
		}),
	),
	notRun: z.array(
		z.object({
			job: z.string(),
			reason: z.string(),
		}),
	),
	runs: z.array(
		z.object({
			id: z.string(),
			localId: z.string(),
			name: z.string(),
			argv: z.array(z.string()).min(1),
			cwd: z.string(),
			state: RunStateSchema,
			description: z.string(),
			outcome: RunOutcomeSchema,
			exitCode: z.number().int().nullable(),
			durationMs: z.number().int().nonnegative(),
			startedAt: z.iso.datetime(),
			log: CloudLogReadSchema,
		}),
	),
	screens: z
		.object({
			url: z.url(),
			baseSha: ShaSchema,
			headSha: ShaSchema,
			note: z.string().nullable(),
			storybookConfig: z.string().nullable(),
			stories: z.array(
				z.object({
					id: z.string(),
					title: z.string(),
					name: z.string(),
					status: z.enum(["changed", "added", "removed"]),
					githubUrls: z.record(
						VariantSchema,
						GithubAttachmentSchema.nullable(),
					),
					images: z.record(VariantSchema, z.url().nullable()),
				}),
			),
		})
		.nullable(),
});
export type CommitRecordsOutput = z.infer<typeof CommitRecordsOutputSchema>;

export const cloudContract = {
	commits: {
		get: base
			.route({
				method: "GET",
				path: "/commits/{commit}",
			})
			.input(ScopeInput)
			.output(CommitRecordsOutputSchema),
	},
	shares: {
		// Signed out: creates the temporary Workspace, its Share and an upload key.
		createTemporary: base
			.route({ method: "POST", path: "/shares/temporary" })
			.input(ScopeInput)
			.output(
				ShareSchema.extend({
					claimUrl: z.url(),
					uploadKey: z.string().startsWith("lpd_"), // kept in memory, never printed
					uploadKeyExpiresAt: z.iso.datetime(),
				}),
			),
		// Signed in: `present` is what the Workspace already has for the commit.
		create: base
			.route({ method: "POST", path: "/shares" })
			.input(ScopeInput.extend({ force: z.boolean().optional() }))
			.output(
				ShareSchema.extend({
					reused: z.boolean(),
					present: z.object({
						checks: z.array(PresentCheckSchema),
						runs: z.array(PresentRunSchema),
						screens: PresentScreensSchema.nullable(),
					}),
				}),
			),
		list: base
			.route({ method: "GET", path: "/shares" })
			.input(
				z
					.object({
						repo: RepoSchema.optional(),
						commit: ShaSchema.optional(),
					})
					.optional(),
			)
			.output(
				z.array(
					ShareSchema.extend({
						repo: RepoSchema,
						commit: ShaSchema,
					}),
				),
			),
		revoke: base
			.route({ method: "POST", path: "/shares/{id}/revoke" })
			.input(z.object({ id: z.uuid() }))
			.output(z.object({ revokedAt: z.iso.datetime() })),
	},

	screens: {
		create: base
			.route({ method: "POST", path: "/screens" })
			.input(CreateScreensInputSchema)
			.output(
				z.object({
					id: z.string(),
					url: z.url(),
					uploads: z.array(imageKey.extend({ uploadUrl: z.url() })),
				}),
			),
		finalize: base
			.route({ method: "POST", path: "/screens/{id}/finalize" })
			.input(FinalizeInputSchema)
			.output(z.object({ missing: z.array(imageKey) })),
	},
	checks: {
		create: base
			.route({
				method: "POST",
				path: "/checks",
			})
			.input(CreateChecksInputSchema)
			.output(CreateChecksOutputSchema),
		finalize: base
			.route({
				method: "POST",
				path: "/checks/{id}/finalize",
			})
			.input(FinalizeInputSchema)
			.output(FinalizeChecksOutputSchema),
	},
	runs: {
		create: base
			.route({
				method: "POST",
				path: "/runs",
			})
			.input(CreateRunInputSchema)
			.output(CreateRunOutputSchema),
		finalize: base
			.route({
				method: "POST",
				path: "/runs/{id}/finalize",
			})
			.input(FinalizeInputSchema)
			.output(FinalizeRunOutputSchema),
	},
};

export type CloudContract = typeof cloudContract;
