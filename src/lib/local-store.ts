import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import {
	copyFile,
	mkdir,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import {
	type RunRecord,
	runRecord,
	runResultPost,
} from "../core/run-record.js";
import { type StatusPost, statusContext } from "../core/status.js";
import type {
	CommitRecords,
	ScreenAttachments,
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
import * as git from "./clis/git.js";
import { resolveGitDir } from "./git.js";

async function optional<T>(read: () => Promise<T>): Promise<T | undefined> {
	try {
		return await read();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

const reportSchema = z.object({
	baseSha: z.string(),
	headSha: z.string(),
	note: z.string().optional(),
	storybookConfig: z.string().optional(),
	results: z.array(
		z.object({
			id: z.string(),
			title: z.string(),
			name: z.string(),
			status: z.enum(["Changed", "Added", "Removed"]),
			images: z.array(
				z.object({
					label: z.string(),
					file: z.string().regex(/^[\w-]+\.png$/),
				}),
			),
		}),
	),
});

const attachmentsSchema = z.object({
	urls: z.record(z.string(), z.string()),
	cloudUrl: z.string().optional(),
	storybookConfig: z.string().optional(),
});

const notRunFileSchema = z.object({
	sha: z.string(),
	notRun: z.array(
		z.object({
			job: z.string(),
			reason: z.string(),
		}),
	),
});

export interface LocalStorePaths {
	gitDir: string;
	commonDir?: string;
}

export class LocalStore implements Store {
	private readonly runsDir: string;
	private readonly logsDir: string;
	private readonly screensDir: string;

	constructor({ gitDir, commonDir }: LocalStorePaths) {
		this.runsDir = join(commonDir ?? gitDir, "lapdog", "runs");
		this.logsDir = join(gitDir, "lapdog", "logs");
		this.screensDir = join(gitDir, "lapdog", "screens");
	}

	readRunByPrefix(prefix: string): { id: string; record: unknown } {
		const ids =
			/^[a-f0-9]+$/.test(prefix) && existsSync(this.runsDir)
				? readdirSync(this.runsDir).filter(
						(id) => /^[a-f0-9]+$/.test(id) && id.startsWith(prefix),
					)
				: [];
		if (ids.length === 0) throw new Error(`no record matching ${prefix}`);
		if (ids.length > 1) throw new Error(`ambiguous record prefix ${prefix}`);
		const id = ids[0];
		const record: unknown = JSON.parse(
			readFileSync(join(this.runsDir, id, "record.json"), "utf8"),
		);
		return { id, record };
	}

	private readRawRunsForCommit(
		commit: string,
	): Array<{ id: string; record: unknown }> {
		const matches: Array<{ id: string; record: unknown }> = [];
		for (const id of existsSync(this.runsDir)
			? readdirSync(this.runsDir).sort()
			: []) {
			if (!/^[a-f0-9]+$/.test(id)) continue;
			const path = join(this.runsDir, id, "record.json");
			if (!existsSync(path)) continue;
			const record = JSON.parse(readFileSync(path, "utf8"));
			if (record?.commit === commit) {
				matches.push({ id, record });
			}
		}
		return matches;
	}

	latestRun(
		commit: string,
		name: string,
	): Promise<{ id: string; record: RunRecord } | undefined> {
		let latest: { id: string; record: unknown; startedAt: string } | undefined;
		for (const { id, record } of this.readRawRunsForCommit(commit)) {
			const candidate = record as Record<string, unknown>;
			if (
				candidate.name === name &&
				typeof candidate.startedAt === "string" &&
				(!latest ||
					Date.parse(candidate.startedAt) >= Date.parse(latest.startedAt))
			) {
				latest = { id, record, startedAt: candidate.startedAt };
			}
		}
		if (!latest) return Promise.resolve(undefined);
		return Promise.resolve({
			id: latest.id,
			record: runRecord.parse(latest.record),
		});
	}

	async listRuns(commit: string): Promise<StoredRun[]> {
		const entries = this.readRawRunsForCommit(commit);
		const latestByName = new Map<string, StoredRun>();
		for (const { id, record } of entries) {
			const parsed = runRecord.safeParse(record);
			if (!parsed.success) continue;
			const rec = parsed.data;
			const prev = latestByName.get(rec.name);
			if (prev) {
				const prevTime = Date.parse(prev.record.startedAt);
				const nextTime = Date.parse(rec.startedAt);
				if (nextTime < prevTime || (nextTime === prevTime && id <= prev.id))
					continue;
			}
			const outputPath = join(this.runsDir, id, "attachments", "output.log");
			const hasLog = (await optional(() => readFile(outputPath))) !== undefined;
			latestByName.set(rec.name, {
				id,
				name: rec.name,
				record: rec,
				post: runResultPost(rec),
				hasLog,
			});
		}
		return [...latestByName.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([, entry]) => entry);
	}

	async readRunLog(_commit: string, id: string): Promise<string | undefined> {
		if (!/^[a-f0-9]+$/.test(id)) return undefined;
		return await optional(() =>
			readFile(join(this.runsDir, id, "attachments", "output.log"), "utf8"),
		);
	}

	writeRun(input: WriteRunInput): Promise<WriteRunResult> {
		mkdirSync(this.runsDir, { recursive: true });
		const id = randomBytes(5).toString("hex");
		const temp = mkdtempSync(join(this.runsDir, ".tmp-"));
		try {
			mkdirSync(join(temp, "attachments"));
			for (const file of input.files) {
				if (file.name.includes("/") || file.name === "..")
					throw new Error("invalid attachment name");
				writeFileSync(join(temp, "attachments", file.name), file.bytes, {
					flag: "wx",
				});
			}
			writeFileSync(
				join(temp, "record.json"),
				JSON.stringify(input.record, null, 2),
			);
			renameSync(temp, join(this.runsDir, id));
			return Promise.resolve({ id });
		} finally {
			rmSync(temp, { recursive: true, force: true });
		}
	}

	private async collectChecksFromDir(
		dir: string,
		sha: string,
		prefix: string,
		checks: StoredCheck[],
		notRun: StoredNotRun[],
	): Promise<void> {
		const entries =
			(await optional(() => readdir(dir, { withFileTypes: true }))) ?? [];
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (entry.isDirectory() && prefix === "") {
				await this.collectChecksFromDir(
					join(dir, entry.name),
					sha,
					`${entry.name}/`,
					checks,
					notRun,
				);
				continue;
			}
			if (!entry.isFile()) continue;
			if (entry.name === "not-run.json") {
				const raw = await optional(() =>
					readFile(join(dir, entry.name), "utf8"),
				);
				if (!raw) continue;
				const parsed = notRunFileSchema.safeParse(JSON.parse(raw));
				if (parsed.success && parsed.data.sha === sha) {
					notRun.push(...parsed.data.notRun);
				}
				continue;
			}
			if (!entry.name.endsWith(".log")) continue;
			const baseName = entry.name.slice(0, -4);
			const name = `${prefix}${baseName}`;
			const context = statusContext(name);
			const raw = await optional(() =>
				readFile(join(dir, `${baseName}.json`), "utf8"),
			);
			if (!raw) continue;
			const parsedEntry = JSON.parse(raw);
			if (parsedEntry.sha !== sha || parsedEntry.post?.context !== context)
				continue;
			checks.push({
				name,
				post: parsedEntry.post as StatusPost,
			});
		}
	}

	async listChecks(
		commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }> {
		const dir = join(this.logsDir, commit.slice(0, 7));
		const checks: StoredCheck[] = [];
		const notRun: StoredNotRun[] = [];
		await this.collectChecksFromDir(dir, commit, "", checks, notRun);
		return { checks, notRun };
	}

	async readCheckLog(
		commit: string,
		name: string,
	): Promise<string | undefined> {
		const logPath = join(this.logsDir, commit.slice(0, 7), `${name}.log`);
		return await optional(() => readFile(logPath, "utf8"));
	}

	async writeChecks(input: WriteChecksInput): Promise<WriteChecksResult> {
		const logDir = join(this.logsDir, input.sha.slice(0, 7));
		for (const entry of input.logs) {
			const logPath = join(logDir, `${entry.name}.log`);
			await mkdir(dirname(logPath), { recursive: true });
			await writeFile(logPath, entry.log ?? "");
			const post = input.posts.find(
				(p) => p.context === statusContext(entry.name),
			);
			if (post) {
				await writeFile(
					join(logDir, `${entry.name}.json`),
					JSON.stringify({ sha: input.sha, post }),
				);
			}
		}
		if (input.notRun) {
			const notRunPath = join(
				logDir,
				input.notRun.workflowFile,
				"not-run.json",
			);
			if (input.notRun.entries.length > 0) {
				await mkdir(dirname(notRunPath), { recursive: true });
				await writeFile(
					notRunPath,
					JSON.stringify({
						sha: input.sha,
						workflowFile: input.notRun.workflowFile,
						notRun: input.notRun.entries.map(({ job, reason }) => ({
							job,
							reason,
						})),
					}),
				);
			} else {
				await rm(notRunPath, { force: true }).catch(() => undefined);
			}
		}
		return {};
	}

	async readScreens(commit: string): Promise<StoredScreens | undefined> {
		const outDir = join(this.screensDir, commit);
		const raw = await optional(() =>
			readFile(join(outDir, "report.json"), "utf8"),
		);
		if (!raw) return undefined;
		const parsed = reportSchema.parse(JSON.parse(raw));
		if (parsed.headSha !== commit) return undefined;
		const rawAttachments = await optional(() =>
			readFile(join(outDir, "attachments.json"), "utf8"),
		);
		const attachments = rawAttachments
			? attachmentsSchema.parse(JSON.parse(rawAttachments))
			: undefined;
		return { ...parsed, outDir, attachments };
	}

	async writeScreens(input: WriteScreensInput): Promise<WriteScreensResult> {
		const snapshot = join(this.screensDir, input.headSha);
		await mkdir(snapshot, { recursive: true });
		if (resolve(input.outDir) !== resolve(snapshot)) {
			for (const story of input.results) {
				for (const { file } of story.images) {
					await copyFile(join(input.outDir, file), join(snapshot, file));
				}
			}
		}
		await writeFile(
			join(snapshot, "report.json"),
			JSON.stringify({
				baseSha: input.baseSha,
				headSha: input.headSha,
				note: input.note,
				storybookConfig: input.storybookConfig,
				results: input.results,
			}),
		);
		return {};
	}

	async writeScreenAttachments(
		commit: string,
		attachments: ScreenAttachments,
	): Promise<void> {
		const snapshot = join(this.screensDir, commit);
		await mkdir(snapshot, { recursive: true });
		await writeFile(
			join(snapshot, "attachments.json"),
			JSON.stringify(attachments),
		);
	}

	async readCommit(commit: string): Promise<CommitRecords> {
		const [{ checks, notRun }, runs, screens] = await Promise.all([
			this.listChecks(commit),
			this.listRuns(commit),
			this.readScreens(commit),
		]);
		return { checks, notRun, runs, screens };
	}
}

export async function createLocalStore(
	cwd = process.cwd(),
): Promise<LocalStore> {
	const root = await git.repositoryRoot(cwd);
	const [gitDir, commonRel] = await Promise.all([
		resolveGitDir(root),
		git.commonDir(root),
	]);
	return new LocalStore({
		gitDir,
		commonDir: resolve(root, commonRel),
	});
}
