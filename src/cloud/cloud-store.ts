import { type RunRecord, runResultPost } from "../core/run-record.js";
import { statusContext } from "../core/status.js";
import type {
	CommitRecords,
	ScreenStory,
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
import { createCloudClient } from "./client.js";
import { type CommitRecordsOutput, ShaSchema, variants } from "./contract.js";
import { uploadChecks } from "./upload.js";
import { uploadRun } from "./upload-run.js";
import { uploadScreens } from "./upload-screens.js";
import { API_TIMEOUT_MS, type UploadDeps } from "./upload-transport.js";

export interface CloudStoreOptions {
	deps?: UploadDeps;
	resolveRepoContext?: () => Promise<{ repo: string; branch: string } | null>;
}

function capitalizeStatus(
	status: "changed" | "added" | "removed",
): ScreenStory["status"] {
	switch (status) {
		case "changed":
			return "Changed";
		case "added":
			return "Added";
		case "removed":
			return "Removed";
	}
}

function capitalizeVariant(variant: (typeof variants)[number]): string {
	switch (variant) {
		case "before":
			return "Before";
		case "after":
			return "After";
		case "diff":
			return "Diff";
	}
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
				post: {
					context: statusContext(c.name),
					state: c.state,
					description: c.description,
				},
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
				post: runResultPost(record),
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
						status: capitalizeStatus(s.status),
						images: variants.flatMap((variant) =>
							s.images[variant] || s.githubUrls[variant]
								? [
										{
											label: capitalizeVariant(variant),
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

	async readRunLog(commit: string, id: string): Promise<string | undefined> {
		const key = `${commit}:${id}`;
		let url = this.runLogUrls.get(key);
		if (!(url || this.loadedCommits.has(commit))) {
			await this.readCommit(commit);
			url = this.runLogUrls.get(key);
		}
		if (!url) return undefined;
		return await this.fetchLog(url);
	}

	async listChecks(
		commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }> {
		const { checks, notRun } = await this.readCommit(commit);
		return { checks, notRun };
	}

	async readCheckLog(
		commit: string,
		name: string,
	): Promise<string | undefined> {
		const key = `${commit}:${name}`;
		let url = this.checkLogUrls.get(key);
		if (!(url || this.loadedCommits.has(commit))) {
			await this.readCommit(commit);
			url = this.checkLogUrls.get(key);
		}
		if (!url) return undefined;
		return await this.fetchLog(url);
	}

	async readScreens(commit: string): Promise<StoredScreens | undefined> {
		const { screens } = await this.readCommit(commit);
		return screens;
	}

	async writeRun(
		input: WriteRunInput & { localPath?: string },
	): Promise<WriteRunResult> {
		const localId = input.localId ?? "";
		if (input.noUpload) {
			return { id: localId };
		}

		let repo = input.repo;
		let branch = input.branch;
		const { localPath } = input;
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
					`warning: could not upload log (expected a GitHub origin)${localPath ? `; it is in ${localPath}` : ""}`,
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
				localPath,
				noUpload: input.noUpload,
			},
			effectiveDeps,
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
					localPath: input.localPaths?.get(entry.name),
				})),
				notRun: input.notRun,
				noUpload: input.noUpload,
			},
			this.deps,
		);
		this.loadedCommits.delete(input.sha);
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
				storybookConfig: input.storybookConfig,
				results: input.results,
				outDir: input.outDir,
				noUpload: input.noUpload,
			},
			this.deps,
		);
		this.loadedCommits.delete(input.headSha);
		return uploaded ? { id: uploaded.id, url: uploaded.url } : {};
	}
}
