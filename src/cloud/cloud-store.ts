import {
	type CommitRecordsOutput,
	type RunRecord,
	ShaSchema,
	type StoredNotRun,
	variants,
} from "../core/records.js";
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
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { createCloudClient } from "./client.js";
import { uploadChecks, uploadRun, uploadScreens } from "./upload.js";
import { API_TIMEOUT_MS, type UploadDeps } from "./upload-transport.js";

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
	private readonly checkLogUrls = new Map<string, string>();
	private readonly runLogUrls = new Map<string, string>();
	private readonly loadedCommits = new Set<string>();

	constructor(options: CloudStoreOptions = {}) {
		this.deps = options.deps ?? {};
		this.resolveRepoContext = options.resolveRepoContext;
	}

	private async readClient() {
		const apiUrl = this.deps.apiUrl ?? resolveApiUrl();
		const tokenResolver = this.deps.resolveToken ?? resolveToken;
		const auth = await tokenResolver(apiUrl);
		if (!auth) {
			throw new Error("not authenticated with lapdog cloud");
		}
		const fetchImpl = this.deps.fetchImpl ?? fetch;
		const timeoutMs = this.deps.apiTimeoutMs ?? API_TIMEOUT_MS;
		const client = createCloudClient({
			apiUrl,
			token: auth.token,
			fetchImpl,
			timeoutMs,
		});
		return { client, fetchImpl, timeoutMs };
	}

	private async fetchLog(url: string): Promise<string> {
		const fetchImpl = this.deps.fetchImpl ?? fetch;
		const timeoutMs = this.deps.apiTimeoutMs ?? API_TIMEOUT_MS;
		const response = await fetchImpl(url, {
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!response.ok) {
			throw new Error(`failed to fetch cloud log (HTTP ${response.status})`);
		}
		return await response.text();
	}

	private mapCommitRecords(
		commit: string,
		data: CommitRecordsOutput,
	): CommitRecords {
		const checks: StoredCheck[] = data.checks.map((c) => {
			const key = `${commit}:${c.name}`;
			if (c.log.status === "ready") {
				this.checkLogUrls.set(key, c.log.readUrl);
			} else {
				this.checkLogUrls.delete(key);
			}
			return {
				name: c.name,
				createdAt: c.createdAt,
				uploader: c.uploader ?? undefined,
				outcome: c.outcome,
			};
		});

		const runs: StoredRun[] = data.runs.map((r) => {
			const id = r.localId || r.id;
			if (r.log.status === "ready") {
				this.runLogUrls.set(`${commit}:${id}`, r.log.readUrl);
				this.runLogUrls.set(`${commit}:${r.id}`, r.log.readUrl);
			}
			const record: RunRecord = {
				version: 1,
				name: r.name,
				commit,
				command: { argv: r.argv, cwd: r.cwd },
				outcome: r.outcome,
				exitCode: r.exitCode,
				startedAt: r.startedAt,
				durationMs: r.durationMs,
			};
			return {
				id,
				name: r.name,
				record,
				hasLog: r.log.status === "ready",
			};
		});

		const screens: StoredScreens | undefined = data.screens
			? {
					url: data.screens.url,
					baseSha: data.screens.baseSha,
					headSha: data.screens.headSha,
					note: data.screens.note ?? undefined,
					storybookConfig: data.screens.storybookConfig ?? undefined,
					results: data.screens.stories.map((s) => ({
						id: s.id,
						title: s.title,
						name: s.name,
						status: s.status,
						images: variants.flatMap((variant) =>
							s.images[variant] || s.githubUrls[variant]
								? [
										{
											variant,
											githubUrl: s.githubUrls[variant] ?? undefined,
											file: `${s.id}-${variant}.png`,
										},
									]
								: [],
						),
					})),
				}
			: undefined;

		this.loadedCommits.add(commit);
		return {
			checks,
			notRun: data.notRun,
			runs,
			screens,
		};
	}

	async readCommit(commit: string): Promise<CommitRecords> {
		if (!ShaSchema.safeParse(commit).success) {
			return { checks: [], notRun: [], runs: [] };
		}
		const context = await this.resolveRepoContext?.();
		if (!context) {
			throw new Error(
				"cannot read from CloudStore without a GitHub repository context",
			);
		}
		const { client } = await this.readClient();
		const data = await client.commits.get({ repo: context.repo, commit });
		return this.mapCommitRecords(commit, data);
	}

	async latestRun(
		commit: string,
		name: string,
	): Promise<{ id: string; record: RunRecord } | undefined> {
		const runs = await this.listRuns(commit);
		const match = runs.find((entry) => entry.name === name);
		return match ? { id: match.id, record: match.record } : undefined;
	}

	async listRuns(commit: string): Promise<StoredRun[]> {
		const { runs } = await this.readCommit(commit);
		return runs;
	}

	async listChecks(
		commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }> {
		const { checks, notRun } = await this.readCommit(commit);
		return { checks, notRun };
	}

	async readLog(target: LogTarget): Promise<StoredLog | undefined> {
		const key =
			target.kind === "check"
				? `${target.commit}:${target.name}`
				: `${target.commit}:${target.id}`;
		const urls = target.kind === "check" ? this.checkLogUrls : this.runLogUrls;
		let url = urls.get(key);
		if (!(url || this.loadedCommits.has(target.commit))) {
			await this.readCommit(target.commit);
			url = urls.get(key);
		}
		if (!url) return undefined;
		return { content: await this.fetchLog(url) };
	}

	async readScreens(commit: string): Promise<StoredScreens | undefined> {
		const { screens } = await this.readCommit(commit);
		return screens;
	}

	private async resolveWriteParams(
		input: { repo?: string; branch?: string },
		localLocation?: string,
	): Promise<{
		repo: string;
		branch: string;
		deps: UploadDeps;
	}> {
		const apiUrl = this.deps.apiUrl ?? resolveApiUrl();
		const tokenResolver = this.deps.resolveToken ?? resolveToken;
		const auth = await tokenResolver(apiUrl);
		if (!auth) {
			throw new CloudStoreError(
				"not_authenticated",
				"not authenticated with lapdog cloud",
			);
		}
		let repo = input.repo;
		let branch = input.branch;
		if (!(repo && branch)) {
			const context = await this.resolveRepoContext?.();
			if (!context) {
				throw new CloudStoreError(
					"missing_origin",
					"expected a GitHub origin",
					{ localLocation },
				);
			}
			repo = context.repo;
			branch = context.branch;
		}
		return {
			repo,
			branch,
			deps: {
				...this.deps,
				apiUrl,
				resolveToken: async () => auth,
			},
		};
	}

	async writeRun(
		input: WriteRunInput & { localPath?: string },
	): Promise<WriteRunResult> {
		const localId = input.localId ?? "";
		if (input.noUpload) {
			return { id: localId };
		}

		const { localPath } = input;
		const localLocation = localPath ? `it is in ${localPath}` : undefined;
		const { repo, branch, deps } = await this.resolveWriteParams(
			input,
			localLocation,
		);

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
				localPath,
				noUpload: input.noUpload,
			},
			deps,
		);
		this.loadedCommits.delete(input.record.commit);
		return {
			id: uploaded?.id ?? localId,
			url: uploaded?.url,
		};
	}

	async writeChecks(
		input: WriteChecksInput & { localPaths?: ReadonlyMap<string, string> },
	): Promise<WriteChecksResult> {
		if (input.noUpload || input.checks.length === 0) {
			return {};
		}
		const paths = input.localPaths ? [...input.localPaths.values()] : [];
		const localLocation =
			paths.length > 0 ? `local logs: ${paths.join(", ")}` : undefined;
		const { repo, branch, deps } = await this.resolveWriteParams(
			input,
			localLocation,
		);
		const uploaded = await uploadChecks(
			{
				repo,
				sha: input.sha,
				branch,
				checks: input.checks,
				logs: input.logs.map((entry) => ({
					check: { name: entry.name },
					log: entry.log,
					localPath: input.localPaths?.get(entry.name),
				})),
				notRun: input.notRun,
				noUpload: input.noUpload,
			},
			deps,
		);
		this.loadedCommits.delete(input.sha);
		return uploaded ? { id: uploaded.id, url: uploaded.url } : {};
	}

	async writeScreens(input: WriteScreensInput): Promise<WriteScreensResult> {
		if (input.noUpload) {
			return {};
		}
		const { repo, branch, deps } = await this.resolveWriteParams(input);
		const uploaded = await uploadScreens(
			{
				repo,
				branch,
				baseSha: input.baseSha,
				headSha: input.headSha,
				note: input.note,
				storybookConfig: input.storybookConfig,
				results: input.results,
				outDir: input.outDir,
				noUpload: input.noUpload,
			},
			deps,
		);
		this.loadedCommits.delete(input.headSha);
		return uploaded ? { id: uploaded.id, url: uploaded.url } : {};
	}
}
