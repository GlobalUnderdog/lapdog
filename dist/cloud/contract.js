import { oc } from "@orpc/contract";
import { z } from "zod";
import { CommitRecordsOutputSchema, CreateChecksInputSchema, CreateRecordOutputSchema, CreateRunInputSchema, CreateScreensInputSchema, FinalizeInputSchema, FinalizeRecordOutputSchema, PresentCheckSchema, PresentRunSchema, PresentScreensSchema, RepoSchema, ShaSchema, } from "../core/records.js";
const base = oc.errors({
    GONE: { status: 410 },
    TOO_MANY_REQUESTS: { status: 429 },
    FORBIDDEN: { status: 403 },
    UNAUTHENTICATED: { status: 401 },
    NOT_FOUND: { status: 404 },
    PAYLOAD_TOO_LARGE: { status: 413 },
});
const ShareSchema = z.object({
    id: z.uuid(),
    url: z.url(), // https://…/r/<token>
    expiresAt: z.iso.datetime().nullable(),
    access: z.enum(["link", "github-read"]),
});
const ScopeInput = z.object({ repo: RepoSchema, commit: ShaSchema });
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
            .output(ShareSchema.extend({
            claimUrl: z.url(),
            uploadKey: z.string().startsWith("lpd_"), // kept in memory, never printed
            uploadKeyExpiresAt: z.iso.datetime(),
        })),
        // Signed in: `present` is what the Workspace already has for the commit.
        create: base
            .route({ method: "POST", path: "/shares" })
            .input(ScopeInput.extend({ force: z.boolean().optional() }))
            .output(ShareSchema.extend({
            reused: z.boolean(),
            present: z.object({
                checks: z.array(PresentCheckSchema),
                runs: z.array(PresentRunSchema),
                screens: PresentScreensSchema.nullable(),
            }),
        })),
        list: base
            .route({ method: "GET", path: "/shares" })
            .input(z
            .object({
            repo: RepoSchema.optional(),
            commit: ShaSchema.optional(),
        })
            .optional())
            .output(z.array(ShareSchema.extend({
            repo: RepoSchema,
            commit: ShaSchema,
        }))),
        revoke: base
            .route({ method: "POST", path: "/shares/{id}/revoke" })
            .input(z.object({ id: z.uuid() }))
            .output(z.object({ revokedAt: z.iso.datetime() })),
    },
    screens: {
        create: base
            .route({ method: "POST", path: "/screens" })
            .input(CreateScreensInputSchema)
            .output(CreateRecordOutputSchema),
        finalize: base
            .route({ method: "POST", path: "/screens/{id}/finalize" })
            .input(FinalizeInputSchema)
            .output(FinalizeRecordOutputSchema),
    },
    checks: {
        create: base
            .route({
            method: "POST",
            path: "/checks",
        })
            .input(CreateChecksInputSchema)
            .output(CreateRecordOutputSchema),
        finalize: base
            .route({
            method: "POST",
            path: "/checks/{id}/finalize",
        })
            .input(FinalizeInputSchema)
            .output(FinalizeRecordOutputSchema),
    },
    runs: {
        create: base
            .route({
            method: "POST",
            path: "/runs",
        })
            .input(CreateRunInputSchema)
            .output(CreateRecordOutputSchema),
        finalize: base
            .route({
            method: "POST",
            path: "/runs/{id}/finalize",
        })
            .input(FinalizeInputSchema)
            .output(FinalizeRecordOutputSchema),
    },
};
