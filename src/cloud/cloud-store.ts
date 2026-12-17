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
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { uploadChecks } from "./upload.js";
import { uploadRun } from "./upload-run.js";
import { uploadScreens } from "./upload-screens.js";
import type { UploadDeps } from "./upload-transport.js";

export class CloudReadNotImplementedError extends Error {
	constructor(operation: string) {
		super(`CloudStore.${operation} is not implemented yet`);
		this.name = "CloudReadNotImplementedError";
	}
}

export interface CloudStoreOptions {
	deps?: UploadDeps;
	resolveRepoContext?: () => Promise<{ repo: string; branch: string } | null>;
}

export class CloudStore implements Store {
	private readonly deps: UploadDeps;
	private readonly resolveRepoContext?: () => Promise<{
		repo: string;
		branch: string;
	} | null>;

	constructor(options: CloudStoreOptions = {}) {
		this.deps = options.deps ?? {};
		this.resolveRepoContext = options.resolveRepoContext;
	}

	latestRun(
		_commit: string,
		_name: string,
	): Promise<{ id: string; record: RunRecord } | undefined> {
		return Promise.reject(new CloudReadNotImplementedError("latestRun"));
	}

	listRuns(_commit: string): Promise<StoredRun[]> {
		return Promise.reject(new CloudReadNotImplementedError("listRuns"));
	}

	readRunLog(_commit: string, _id: string): Promise<string | undefined> {
		return Promise.reject(new CloudReadNotImplementedError("readRunLog"));
	}

	listChecks(
		_commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }> {
		return Promise.reject(new CloudReadNotImplementedError("listChecks"));
	}

	readCheckLog(_commit: string, _name: string): Promise<string | undefined> {
		return Promise.reject(new CloudReadNotImplementedError("readCheckLog"));
	}

	readScreens(_commit: string): Promise<StoredScreens | undefined> {
		return Promise.reject(new CloudReadNotImplementedError("readScreens"));
	}

	readCommit(_commit: string): Promise<CommitRecords> {
		return Promise.reject(new CloudReadNotImplementedError("readCommit"));
	}

	async writeRun(input: WriteRunInput): Promise<WriteRunResult> {
		const localId = input.localId ?? "";
		if (input.noUpload) {
			return { id: localId };
		}

		let repo = input.repo;
		let branch = input.branch;
		let effectiveDeps = this.deps;

		if (!(repo && branch)) {
			const apiUrl = this.deps.apiUrl ?? resolveApiUrl();
			const tokenResolver = this.deps.resolveToken ?? resolveToken;
			const auth = await tokenResolver(apiUrl);
			if (!auth) {
				return { id: localId };
			}
			const context = await this.resolveRepoContext?.();
			if (!context) {
				const stderr = this.deps.stderr ?? console.error;
				stderr(
					`warning: could not upload log (expected a GitHub origin); it is in .git/lapdog/runs/${localId}/`,
				);
				return { id: localId };
			}
			repo = context.repo;
			branch = context.branch;
			effectiveDeps = {
				...this.deps,
				apiUrl,
				resolveToken: async () => auth,
			};
		}

		const outputLog = input.files.find(
			(file) => file.name === "output.log",
		)?.bytes;
		const uploaded = await uploadRun(
			{
				repo,
				branch,
				localId,
				record: input.record,
				log: outputLog,
				noUpload: input.noUpload,
			},
			effectiveDeps,
		);
		return {
			id: uploaded?.id ?? localId,
			url: uploaded?.url,
		};
	}

	async writeChecks(input: WriteChecksInput): Promise<WriteChecksResult> {
		if (input.noUpload || input.posts.length === 0) {
			return {};
		}
		let repo = input.repo;
		let branch = input.branch;
		if (!(repo && branch)) {
			const context = await this.resolveRepoContext?.();
			if (!context) return {};
			repo = context.repo;
			branch = context.branch;
		}
		const uploaded = await uploadChecks(
			{
				repo,
				sha: input.sha,
				branch,
				posts: input.posts,
				logs: input.logs.map((entry) => ({
					check: { name: entry.name },
					log: entry.log,
				})),
				noUpload: input.noUpload,
			},
			this.deps,
		);
		return uploaded ? { id: uploaded.id, url: uploaded.url } : {};
	}

	async writeScreens(input: WriteScreensInput): Promise<WriteScreensResult> {
		if (input.noUpload) {
			return {};
		}
		let repo = input.repo;
		let branch = input.branch;
		if (!(repo && branch)) {
			const context = await this.resolveRepoContext?.();
			if (!context) return {};
			repo = context.repo;
			branch = context.branch;
		}
		const uploaded = await uploadScreens(
			{
				repo,
				branch,
				baseSha: input.baseSha,
				headSha: input.headSha,
				note: input.note,
				results: input.results,
				outDir: input.outDir,
				noUpload: input.noUpload,
			},
			this.deps,
		);
		return uploaded ? { id: uploaded.id, url: uploaded.url } : {};
	}
}
