import { oc } from "@orpc/contract";
import { z } from "zod";

export const MAX_LOG_BYTES = 10 * 1024 * 1024;
export const LOG_TTL_DAYS = 30;
export const CHECK_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const CheckNameSchema = z
	.string()
	.refine((name) => CHECK_NAME_PATTERN.test(name) && !name.includes(".."), {
		error:
			'Check name must match /^[A-Za-z0-9][A-Za-z0-9._-]*$/ and must not contain ".."',
	});

export const RepoSchema = z
	.string()
	.regex(/^[^/\s]+\/[^/\s]+$/, 'Repository must be in "owner/name" format');

export const ShaSchema = z
	.string()
	.regex(/^[0-9a-f]{40}$/, "Commit SHA must be a 40-character hex string");

export const CheckStateSchema = z.enum(["success", "failure"]);

export const CreateRunCheckSchema = z.object({
	name: CheckNameSchema,
	state: CheckStateSchema,
	description: z.string(),
	logBytes: z.number().int().nonnegative().optional(),
});

export const CreateRunInputSchema = z.object({
	repo: RepoSchema,
	sha: ShaSchema,
	branch: z.string().min(1),
	checks: z
		.array(CreateRunCheckSchema)
		.min(1)
		.refine(
			(checks) => new Set(checks.map((c) => c.name)).size === checks.length,
			{ error: "Check names must be unique within a Run" },
		),
});

export const CreateRunOutputSchema = z.object({
	id: z.string().min(1),
	url: z.url(),
	uploads: z.array(
		z.object({
			check: z.string().min(1),
			uploadUrl: z.url(),
		}),
	),
});

export const FinalizeRunInputSchema = z.object({
	id: z.string().min(1),
});

export const FinalizeRunOutputSchema = z.object({
	missing: z.array(z.string()),
});

export type CreateRunInput = z.infer<typeof CreateRunInputSchema>;
export type CreateRunOutput = z.infer<typeof CreateRunOutputSchema>;
export type FinalizeRunInput = z.infer<typeof FinalizeRunInputSchema>;
export type FinalizeRunOutput = z.infer<typeof FinalizeRunOutputSchema>;

const base = oc.errors({
	UNAUTHENTICATED: { status: 401 },
	NOT_FOUND: { status: 404 },
	PAYLOAD_TOO_LARGE: { status: 413 },
});

export const cloudContract = {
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
			.input(FinalizeRunInputSchema)
			.output(FinalizeRunOutputSchema),
	},
};

export type CloudContract = typeof cloudContract;
