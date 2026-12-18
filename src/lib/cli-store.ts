import { CloudStore } from "../cloud/cloud-store.js";
import { describeError } from "../cloud/upload-transport.js";
import type { GitHubRepo } from "../core/ports.js";
import type { RunRecord } from "../core/run-record.js";
import type {
	CommitRecords,
	Store,
	StoredCheck,
	StoredNotRun,
	StoredRun,
	StoredScreens,
	WriteChecksInput,
	WriteChecksResult,
	WriteRunInput,
	WriteRunResult,
	WriteScreensInput,
	WriteScreensResult,
} from "../core/store.js";
import { resolveApiUrl, resolveToken } from "./auth-store.js";
import * as git from "./clis/git.js";
import { createLocalStore, type LocalStore } from "./local-store.js";
import { readGitHubRepo, repoSlug } from "./repo-context.js";

type ChecksWritten = WriteChecksResult & {
	localPaths?: ReadonlyMap<string, string>;
};

export interface CLIStoreOptions {
	local: Store & Partial<Pick<LocalStore, "checkLogPath">>;
	cloud: Store;
	isLoggedIn: () => Promise<boolean>;
}

export class CLIStore implements Store {
	private readonly local: CLIStoreOptions["local"];
	private readonly cloud: Store;
	private readonly isLoggedIn: () => Promise<boolean>;

	constructor(options: CLIStoreOptions) {
		this.local = options.local;
		this.cloud = options.cloud;
		this.isLoggedIn = options.isLoggedIn;
	}

	private async readStore(): Promise<Store> {
		if (await this.isLoggedIn()) {
			return this.cloud;
		}
		return this.local;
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

	async readRunLog(commit: string, id: string): Promise<string | undefined> {
		return await (await this.readStore()).readRunLog(commit, id);
	}

	async listChecks(
		commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }> {
		return await (await this.readStore()).listChecks(commit);
	}

	async checkLogPath(commit: string, name: string) {
		if (await this.isLoggedIn()) return undefined;
		return await this.local.checkLogPath?.(commit, name);
	}
	async readCheckLog(
		commit: string,
		name: string,
	): Promise<string | undefined> {
		return await (await this.readStore()).readCheckLog(commit, name);
	}

	async readScreens(commit: string): Promise<StoredScreens | undefined> {
		return await (await this.readStore()).readScreens(commit);
	}

	async readCommit(commit: string): Promise<CommitRecords> {
		return await (await this.readStore()).readCommit(commit);
	}

	async writeRun(input: WriteRunInput): Promise<WriteRunResult> {
		const localResult: WriteRunResult & { localPath?: string } =
			await this.local.writeRun(input);
		if (input.noUpload) {
			return { id: localResult.id };
		}
		let cloudResult: WriteRunResult | undefined;
		try {
			const upload = {
				...input,
				localId: localResult.id,
				localPath: localResult.localPath,
			};
			cloudResult = await this.cloud.writeRun(upload);
		} catch (error) {
			return { id: localResult.id, uploadError: describeError(error) };
		}
		return {
			id: localResult.id,
			url: cloudResult?.url,
		};
	}

	async writeChecks(input: WriteChecksInput): Promise<ChecksWritten> {
		const { id, localPaths }: ChecksWritten =
			await this.local.writeChecks(input);
		if (!input.noUpload) {
			try {
				const upload = { ...input, localPaths };
				return { ...(await this.cloud.writeChecks(upload)), localPaths };
			} catch (error) {
				return { id, localPaths, uploadError: describeError(error) };
			}
		}
		return { localPaths };
	}

	async writeScreens(input: WriteScreensInput): Promise<WriteScreensResult> {
		await this.local.writeScreens(input);
		if (input.noUpload) {
			return {};
		}
		try {
			return await this.cloud.writeScreens(input);
		} catch {
			/* cloud write failures never discard the local write */
			return {};
		}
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
		deps: { throwOnCreateError: true },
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
	});
}
