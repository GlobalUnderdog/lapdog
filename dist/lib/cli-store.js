import { CloudStore } from "../cloud/cloud-store.js";
import { describeError } from "../cloud/upload-transport.js";
import { CloudStoreError, } from "../core/store.js";
import { selectRunsToUpload } from "../core/sync.js";
import { resolveApiUrl, resolveToken } from "./auth-store.js";
import * as git from "./clis/git.js";
import { createLocalStore } from "./local-store.js";
import { readGitHubRepo, repoSlug } from "./repo-context.js";
export class CLIStore {
    local;
    cloud;
    isLoggedIn;
    stderr;
    resolveSyncCloud;
    constructor(options) {
        this.local = options.local;
        this.cloud = options.cloud;
        this.isLoggedIn = options.isLoggedIn;
        this.stderr = options.stderr ?? console.error;
        this.resolveSyncCloud = options.cloudForSync ?? (() => this.cloud);
    }
    async readStore() {
        if (await this.isLoggedIn()) {
            return this.cloud;
        }
        return this.local;
    }
    async tryCloudWrite(localResult, cloudWrite, keepLocalId = false) {
        try {
            const cloudResult = await cloudWrite();
            return {
                ...localResult,
                ...(cloudResult.id && !keepLocalId ? { id: cloudResult.id } : {}),
                ...(cloudResult.url ? { url: cloudResult.url } : {}),
            };
        }
        catch (error) {
            if (error instanceof CloudStoreError) {
                if (error.code === "not_authenticated" ||
                    error.code === "missing_app") {
                    return localResult;
                }
                if (error.code === "partial_upload") {
                    this.stderr(`warning: ${error.message}`);
                    return {
                        ...localResult,
                        ...(error.recordId && !keepLocalId ? { id: error.recordId } : {}),
                        ...(error.recordUrl ? { url: error.recordUrl } : {}),
                    };
                }
                return { ...localResult, uploadError: error.message };
            }
            return { ...localResult, uploadError: describeError(error) };
        }
    }
    async latestRun(commit, name) {
        return await (await this.readStore()).latestRun(commit, name);
    }
    async listRuns(commit) {
        return await (await this.readStore()).listRuns(commit);
    }
    async listChecks(commit) {
        return await (await this.readStore()).listChecks(commit);
    }
    async readLog(target) {
        return await (await this.readStore()).readLog(target);
    }
    async readScreens(commit) {
        return await (await this.readStore()).readScreens(commit);
    }
    async readCommit(commit) {
        return await (await this.readStore()).readCommit(commit);
    }
    async writeRun(input) {
        const localResult = await this.local.writeRun(input);
        const result = { id: localResult.id };
        if (input.noUpload) {
            return result;
        }
        const upload = {
            ...input,
            localId: localResult.id,
            ...(localResult.localPath ? { localPath: localResult.localPath } : {}),
        };
        return await this.tryCloudWrite(result, () => this.cloud.writeRun(upload), true);
    }
    async writeChecks(input) {
        const localResult = await this.local.writeChecks(input);
        const result = {
            ...(localResult.id ? { id: localResult.id } : {}),
            ...(localResult.localPaths ? { localPaths: localResult.localPaths } : {}),
        };
        if (input.noUpload) {
            return result;
        }
        const upload = {
            ...input,
            ...(localResult.localPaths ? { localPaths: localResult.localPaths } : {}),
        };
        return await this.tryCloudWrite(result, () => this.cloud.writeChecks(upload));
    }
    async writeScreens(input) {
        const localResult = await this.local.writeScreens(input);
        const result = {
            ...(localResult.id ? { id: localResult.id } : {}),
        };
        if (input.noUpload) {
            return result;
        }
        return await this.tryCloudWrite(result, () => this.cloud.writeScreens(input));
    }
    async sync(commit, options) {
        const local = await this.local.readCommit(commit);
        const { present = { checks: [], runs: [], screens: null }, token, apiUrl, } = await options.prepare(local);
        const presentCheckNames = new Set(present.checks.map((c) => c.name));
        const checks = local.checks.filter((c) => !presentCheckNames.has(c.name));
        const runs = selectRunsToUpload(local.runs, present.runs);
        const screens = present.screens ? undefined : local.screens;
        options.onUploadStart?.({
            checks: checks.length,
            runs: runs.length,
            screens: Boolean(screens),
        });
        const targetCloud = this.resolveSyncCloud({ apiUrl, token });
        let uploadedRunId;
        let uploadedScreensId;
        if (checks.length > 0) {
            const localPaths = new Map();
            const logs = await Promise.all(checks.map(async ({ name }) => {
                const stored = await this.local.readLog({
                    kind: "check",
                    commit,
                    name,
                });
                if (stored?.localPath)
                    localPaths.set(name, stored.localPath);
                return { name, log: stored?.content };
            }));
            const res = await targetCloud.writeChecks({
                repo: options.repo,
                branch: options.branch,
                sha: commit,
                checks,
                logs,
                ...(localPaths.size > 0 ? { localPaths } : {}),
            });
            uploadedRunId = res.id;
        }
        for (const r of runs) {
            const stored = await this.local.readLog({
                kind: "run",
                commit,
                id: r.id,
            });
            await targetCloud.writeRun({
                repo: options.repo,
                branch: options.branch,
                localId: r.id,
                ...(stored?.localPath ? { localPath: stored.localPath } : {}),
                record: r.record,
                files: stored === undefined
                    ? []
                    : [
                        {
                            name: "output.log",
                            bytes: Buffer.from(stored.content, "utf8"),
                            mediaType: "text/plain",
                        },
                    ],
            });
        }
        if (screens?.outDir) {
            const res = await targetCloud.writeScreens({
                ...screens,
                outDir: screens.outDir,
                repo: options.repo,
                branch: options.branch,
            });
            uploadedScreensId = res.id;
        }
        return {
            local,
            checks,
            runs,
            screens,
            uploadedRunId,
            uploadedScreensId,
        };
    }
}
export async function createCLIStore(options) {
    const cwd = options?.cwd ?? process.cwd();
    const root = options?.context?.root ?? (await git.repositoryRoot(cwd));
    const local = await createLocalStore(cwd);
    const cloud = new CloudStore({
        resolveRepoContext: async () => {
            try {
                const [repo, branch] = await Promise.all([
                    options?.context?.repo ?? readGitHubRepo(root),
                    options?.context?.branch ?? git.currentBranch(root),
                ]);
                return { repo: repoSlug(repo), branch };
            }
            catch {
                return null;
            }
        },
    });
    return new CLIStore({
        local,
        cloud,
        isLoggedIn: async () => Boolean(await resolveToken(resolveApiUrl())),
        cloudForSync: ({ apiUrl, token }) => new CloudStore({
            deps: {
                apiUrl,
                resolveToken: async () => token ? { token, source: "env" } : null,
                requireApp: false,
                stdout: () => undefined,
            },
        }),
    });
}
