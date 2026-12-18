import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { MAX_IMAGE_BYTES, } from "../core/records.js";
import { CloudStoreError } from "../core/store.js";
import { classifyCloudError, prepareLogForUpload, putBlob, resolveUploadContext, } from "./upload-transport.js";
export async function uploadRecord(options, deps = {}) {
    const ctx = await resolveUploadContext(options.repo, deps);
    const { attachments, create, finalize } = await options.prepare(ctx);
    let created;
    try {
        created = await create();
    }
    catch (error) {
        throw classifyCloudError(error, options.localLocation);
    }
    if (created.uploads.length > 0) {
        const queue = created.uploads.values();
        const workers = Math.min(options.concurrency ?? 4, created.uploads.length);
        async function worker() {
            for (const { attachmentKey, uploadUrl } of queue) {
                const attachment = attachments.get(attachmentKey);
                if (!attachment)
                    continue;
                const body = await attachment.readBytes().catch(() => undefined);
                if (!body)
                    continue;
                await putBlob(uploadUrl, body, ctx.fetchImpl, ctx.putTimeoutMs, attachment.contentType);
            }
        }
        await Promise.all(Array.from({ length: workers }, worker));
    }
    let finalized;
    try {
        finalized = await finalize(created.id);
    }
    catch (error) {
        throw classifyCloudError(error, options.localLocation);
    }
    const uploadedCount = Math.max(0, created.uploads.length - finalized.missing.length);
    ctx.stdout(options.formatSummary(uploadedCount, created.url));
    if (finalized.missing.length > 0) {
        throw new CloudStoreError("partial_upload", options.formatPartialError(finalized.missing, options.localLocation), {
            recordId: created.id,
            recordUrl: created.url,
            missing: finalized.missing,
            localLocation: options.localLocation,
        });
    }
    return { id: created.id, url: created.url };
}
export async function uploadChecks(params, deps = {}) {
    if (params.noUpload || params.checks.length === 0) {
        return;
    }
    const paths = params.logs.flatMap((entry) => entry.localPath ? [entry.localPath] : []);
    const localLocation = paths.length > 0 ? `local logs: ${paths.join(", ")}` : undefined;
    return await uploadRecord({
        repo: params.repo,
        localLocation,
        prepare: ({ client, maxLogBytes }) => {
            const logsByName = new Map();
            for (const entry of params.logs) {
                logsByName.set(entry.check.name, entry);
            }
            const attachments = new Map();
            const checks = [];
            for (const record of params.checks) {
                const rawLog = logsByName.get(record.name);
                if (rawLog === undefined) {
                    checks.push(record);
                }
                else {
                    const bytes = prepareLogForUpload(rawLog.log ?? "", rawLog.localPath ?? "the Local Store", maxLogBytes);
                    attachments.set(record.name, {
                        contentType: "text/plain",
                        readBytes: async () => bytes,
                    });
                    checks.push({ ...record, logBytes: bytes.byteLength });
                }
            }
            return {
                attachments,
                create: () => client.checks.create({
                    repo: params.repo,
                    sha: params.sha,
                    branch: params.branch,
                    checks,
                    ...(params.notRun ? { notRun: params.notRun } : {}),
                }),
                finalize: (id) => client.checks.finalize({ id }),
            };
        },
        formatSummary: (count, url) => `uploaded ${count} log${count === 1 ? "" : "s"}: ${url}`,
        formatPartialError: (missing, loc) => `could not upload logs for ${missing.join(", ")}${loc ? `; ${loc}` : ""}`,
    }, deps);
}
const decoder = new TextDecoder();
export async function uploadRun(params, deps = {}) {
    if (params.noUpload) {
        return;
    }
    const localLocation = params.localPath
        ? `it is in ${params.localPath}`
        : undefined;
    return await uploadRecord({
        repo: params.repo,
        localLocation,
        prepare: ({ client, maxLogBytes }) => {
            const attachments = new Map();
            const logText = params.log === undefined
                ? undefined
                : typeof params.log === "string"
                    ? params.log
                    : decoder.decode(params.log);
            const preparedLog = logText === undefined
                ? undefined
                : prepareLogForUpload(logText, params.localPath ?? "the Local Store", maxLogBytes);
            if (preparedLog) {
                attachments.set("output.log", {
                    contentType: "text/plain",
                    readBytes: async () => preparedLog,
                });
            }
            return {
                attachments,
                create: () => client.runs.create({
                    repo: params.repo,
                    sha: params.record.commit,
                    branch: params.branch,
                    name: params.record.name,
                    argv: params.record.command.argv,
                    cwd: params.record.command.cwd,
                    outcome: params.record.outcome,
                    exitCode: params.record.exitCode,
                    durationMs: params.record.durationMs,
                    startedAt: params.record.startedAt,
                    localId: params.localId,
                    logBytes: preparedLog?.byteLength,
                }),
                finalize: (id) => client.runs.finalize({ id }),
            };
        },
        formatSummary: (_count, url) => `uploaded log: ${url}`,
        formatPartialError: (_missing, loc) => `could not upload log for ${params.record.name}${loc ? `; ${loc}` : ""}`,
    }, deps);
}
export async function uploadScreens({ outDir, noUpload, results, ...record }, deps = {}) {
    if (noUpload)
        return;
    return await uploadRecord({
        repo: record.repo,
        prepare: async ({ client, stderr }) => {
            const attachments = new Map();
            const stories = [];
            for (const { id, title, name, status, images } of results) {
                const sizes = {};
                for (const { file, variant, githubUrl } of images) {
                    const path = join(outDir, file);
                    const { size } = await stat(path);
                    if (size > MAX_IMAGE_BYTES) {
                        stderr(`warning: skipping ${file} (exceeds 10 MB)`);
                        continue;
                    }
                    sizes[`${variant}Bytes`] = size;
                    if (githubUrl) {
                        sizes.githubUrls ??= {};
                        sizes.githubUrls[variant] = githubUrl;
                    }
                    attachments.set(`${id}/${variant}`, {
                        contentType: "image/png",
                        readBytes: () => readFile(path),
                    });
                }
                stories.push({ id, title, name, status, images: sizes });
            }
            return {
                attachments,
                create: () => client.screens.create({ ...record, stories }),
                finalize: (id) => client.screens.finalize({ id }),
            };
        },
        formatSummary: (count, url) => count
            ? `uploaded ${count} screenshots: ${url}`
            : `uploaded screens report: ${url}`,
        formatPartialError: (missing) => `could not upload screenshot${missing.length === 1 ? "" : "s"} ${missing.join(", ")}`,
    }, deps);
}
