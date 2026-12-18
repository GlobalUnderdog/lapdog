import { CloudStore } from "../cloud/cloud-store.js";
import { describeError } from "../cloud/upload-transport.js";
import type { GitHubRepo } from "../core/ports.js";
import type { CheckRecord, RunRecord, StoredNotRun } from "../core/records.js";
import {
	CloudStoreError,
	type CommitRecords,
	type LogTarget,
	type Store,
	type StoredCheck,
	type StoredLog,
	type StoredRun,
	type StoredScreens,
	type WriteChecksInput,
	type WriteChecksResult,
	type WriteRunInput,
	type WriteRunResult,
	type WriteScreensInput,
	type WriteScreensResult,
} from "../core/store.js";
import { type PresentRunRef, selectRunsToUpload } from "../core/sync.js";
import { resolveApiUrl, resolveToken } from "./auth-store.js";
import * as git from "./clis/git.js";
import { createLocalStore } from "./local-store.js";
import { readGitHubRepo, repoSlug } from "./repo-context.js";

export interface SyncPresent {
	checks: ReadonlyArray<{ name: string }>;
	runs: ReadonlyArray<PresentRunRef>;
	screens: unknown | null;
}

export interface SyncOptions {
	repo: string;
	branch: string;
	prepare: (local: CommitRecords) => Promise<{
		present?: SyncPresent;
		token?: string;
		apiUrl?: string;
	}>;
	onUploadStart?: (counts: {
		checks: number;
		runs: number;
		screens: boolean;
	}) => void;
}

export interface SyncResult {
	local: CommitRecords;
	checks: CheckRecord[];
	runs: StoredRun[];
	screens?: StoredScreens;
	uploadedRunId?: string;
	uploadedScreensId?: string;
}

export interface CLIStoreOptions {
	local: Store;
	cloud: Store;
	isLoggedIn: () => Promise<boolean>;
	stderr?: (line: string) => void;
	cloudForSync?: (options: { apiUrl?: string; token?: string }) => Store;
}

export class CLIStore implements Store {
	private readonly local: Store;
	private readonly cloud: Store;
	private readonly isLoggedIn: () => Promise<boolean>;
	private readonly stderr: (line: string) => void;
	private readonly resolveSyncCloud: (options: {
		apiUrl?: string;
		token?: string;
	}) => Store;

	constructor(options: CLIStoreOptions) {
		this.local = options.local;
		this.cloud = options.cloud;
		this.isLoggedIn = options.isLoggedIn;
		this.stderr = options.stderr ?? console.error;
		this.resolveSyncCloud = options.cloudForSync ?? (() => this.cloud);
	}

	private async readStore(): Promise<Store> {
		if (await this.isLoggedIn()) {
			return this.cloud;
		}
		return this.local;
	}

	private async tryCloudWrite<
		T extends { id?: string; url?: string; uploadError?: string },
	>(
		localResult: T,
		cloudWrite: () => Promise<{ id?: string; url?: string }>,
		keepLocalId = false,
	): Promise<T> {
		try {
			const cloudResult = await cloudWrite();
			return {
				...localResult,
				...(cloudResult.id && !keepLocalId ? { id: cloudResult.id } : {}),
				...(cloudResult.url ? { url: cloudResult.url } : {}),
			};
		} catch (error) {
			if (error instanceof CloudStoreError) {
				if (
					error.code === "not_authenticated" ||
					error.code === "missing_app"
				) {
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

	async latestRun(
		commit: string,
		name: string,
	): Promise<{ id: string; record: RunRecord } | undefined> {
		return await (await this.readStore()).latestRun(commit, name);
	}

	async listRuns(commit: string): Promise<StoredRun[]> {
		return await (await this.readStore()).listRuns(commit);
	}

	async listChecks(
		commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }> {
		return await (await this.readStore()).listChecks(commit);
	}

	async readLog(target: LogTarget): Promise<StoredLog | undefined> {
		return await (await this.readStore()).readLog(target);
	}

	async readScreens(commit: string): Promise<StoredScreens | undefined> {
		return await (await this.readStore()).readScreens(commit);
	}

	async readCommit(commit: string): Promise<CommitRecords> {
		return await (await this.readStore()).readCommit(commit);
	}

	async writeRun(input: WriteRunInput): Promise<WriteRunResult> {
		const localResult = await this.local.writeRun(input);
		const result: WriteRunResult = { id: localResult.id };
		if (input.noUpload) {
			return result;
		}
		const upload: WriteRunInput = {
			...input,
			localId: localResult.id,
			...(localResult.localPath ? { localPath: localResult.localPath } : {}),
		};
		return await this.tryCloudWrite(
			result,
			() => this.cloud.writeRun(upload),
			true,
		);
	}

	async writeChecks(input: WriteChecksInput): Promise<WriteChecksResult> {
		const localResult = await this.local.writeChecks(input);
		const result: WriteChecksResult = {
			...(localResult.id ? { id: localResult.id } : {}),
			...(localResult.localPaths ? { localPaths: localResult.localPaths } : {}),
		};
		if (input.noUpload) {
			return result;
		}
		const upload: WriteChecksInput = {
			...input,
			...(localResult.localPaths ? { localPaths: localResult.localPaths } : {}),
		};
		return await this.tryCloudWrite(result, () =>
			this.cloud.writeChecks(upload),
		);
	}

	async writeScreens(input: WriteScreensInput): Promise<WriteScreensResult> {
		const localResult = await this.local.writeScreens(input);
		const result: WriteScreensResult = {
			...(localResult.id ? { id: localResult.id } : {}),
		};
		if (input.noUpload) {
			return result;
		}
		return await this.tryCloudWrite(result, () =>
			this.cloud.writeScreens(input),
		);
	}

	async sync(commit: string, options: SyncOptions): Promise<SyncResult> {
		const local = await this.local.readCommit(commit);
		const {
			present = { checks: [], runs: [], screens: null },
			token,
			apiUrl,
		} = await options.prepare(local);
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
		let uploadedRunId: string | undefined;
		let uploadedScreensId: string | undefined;
		if (checks.length > 0) {
			const localPaths = new Map<string, string>();
			const logs = await Promise.all(
				checks.map(async ({ name }) => {
					const stored = await this.local.readLog({
						kind: "check",
						commit,
						name,
					});
					if (stored?.localPath) localPaths.set(name, stored.localPath);
					return { name, log: stored?.content };
				}),
			);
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
				files:
					stored === undefined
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

export async function createCLIStore(options?: {
	cwd?: string;
	context?: { root: string; branch: string; repo?: GitHubRepo };
}): Promise<CLIStore> {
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
			} catch {
				return null;
			}
		},
	});
	return new CLIStore({
		local,
		cloud,
		isLoggedIn: async () => Boolean(await resolveToken(resolveApiUrl())),
		cloudForSync: ({ apiUrl, token }) =>
			new CloudStore({
				deps: {
					apiUrl,
					resolveToken: async () =>
						token ? { token, source: "env" as const } : null,
					requireApp: false,
					stdout: () => undefined,
				},
			}),
	});
}
