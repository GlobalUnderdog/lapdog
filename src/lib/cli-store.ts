import { CloudStore } from "../cloud/cloud-store.js";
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
import { repoSlug } from "./git.js";
import { createLocalStore } from "./local-store.js";

export interface CLIStoreOptions {
	local: Store;
	cloud: Store;
	isLoggedIn: () => Promise<boolean>;
}

export class CLIStore implements Store {
	private readonly local: Store;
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
		const localResult = await this.local.writeRun(input);
		if (input.noUpload) {
			return localResult;
		}
		let cloudResult: WriteRunResult | undefined;
		try {
			cloudResult = await this.cloud.writeRun({
				...input,
				localId: localResult.id,
			});
		} catch {
			/* cloud write failures never discard the local write */
		}
		return {
			id: localResult.id,
			url: cloudResult?.url,
		};
	}

	async writeChecks(input: WriteChecksInput): Promise<WriteChecksResult> {
		await this.local.writeChecks(input);
		if (input.noUpload) {
			return {};
		}
		try {
			return await this.cloud.writeChecks(input);
		} catch {
			/* cloud write failures never discard the local write */
			return {};
		}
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
}): Promise<CLIStore> {
	const cwd = options?.cwd ?? process.cwd();
	const root = await git.repositoryRoot(cwd);
	const local = await createLocalStore(cwd);
	const cloud = new CloudStore({
		resolveRepoContext: async () => {
			try {
				const [repo, branch] = await Promise.all([
					repoSlug(),
					git.headBranch(root),
				]);
				return { repo, branch };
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
