import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
	failedStatus,
	passedStatus,
	type StatusPost,
	statusContext,
} from "../core/status.js";
import * as git from "./clis/git.js";
import { resolveGitDir } from "./git.js";

async function optional<T>(read: () => Promise<T>) {
	try {
		return await read();
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
		throw e;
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

const runRecordEntrySchema = z.object({
	version: z.literal(1),
	name: z.string(),
	commit: z.string(),
	outcome: z.enum(["passed", "failed", "timed-out"]),
	exitCode: z.number().int().nullable(),
	startedAt: z.string(),
	durationMs: z.number().int().nonnegative(),
});

export type LocalCheckResult = {
	name: string;
	post: StatusPost;
	path: string;
};

export type LocalRunResult = {
	name: string;
	post: StatusPost;
	path?: string;
};

export type LocalScreensResult = z.infer<typeof reportSchema> & {
	outDir: string;
	attachments?: z.infer<typeof attachmentsSchema>;
};

async function readLocalRuns(sha: string): Promise<LocalRunResult[]> {
	let runsDir: string;
	try {
		const root = await git.repositoryRoot(process.cwd());
		const common = resolve(root, await git.commonDir(root));
		runsDir = join(common, "lapdog", "runs");
	} catch {
		return [];
	}
	const ids = (await optional(() => readdir(runsDir))) ?? [];
	const latestByName = new Map<
		string,
		{ startedAt: string; result: LocalRunResult }
	>();
	for (const id of ids) {
		if (!/^[a-f0-9]+$/.test(id)) continue;
		const raw = await optional(() =>
			readFile(join(runsDir, id, "record.json"), "utf8"),
		);
		if (!raw) continue;
		const parsed = runRecordEntrySchema.safeParse(JSON.parse(raw));
		if (!parsed.success || parsed.data.commit !== sha) continue;
		const rec = parsed.data;
		const prev = latestByName.get(rec.name);
		if (prev && prev.startedAt >= rec.startedAt) continue;
		const statusName = `run/${rec.name}`;
		const seconds = Math.round(rec.durationMs / 1000);
		const post =
			rec.outcome === "passed"
				? passedStatus(statusName, seconds)
				: failedStatus(
						statusName,
						seconds,
						rec.exitCode === null ? "timeout" : `exit ${rec.exitCode}`,
					);
		const outputPath = join(runsDir, id, "attachments", "output.log");
		const hasLog = (await optional(() => readFile(outputPath))) !== undefined;
		latestByName.set(rec.name, {
			startedAt: rec.startedAt,
			result: {
				name: rec.name,
				post,
				path: hasLog ? outputPath : undefined,
			},
		});
	}
	return [...latestByName.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, entry]) => entry.result);
}

export async function localResults(sha: string) {
	const root = join(await resolveGitDir(), "lapdog");
	const dir = join(root, "logs", sha.slice(0, 7));
	const files = (await optional(() => readdir(dir))) ?? [];
	const checks: LocalCheckResult[] = [];
	for (const file of files.sort()) {
		if (!file.endsWith(".log")) continue;
		const name = file.slice(0, -4);
		const context = statusContext(name);
		const raw = await optional(() =>
			readFile(join(dir, `${name}.json`), "utf8"),
		);
		if (!raw) continue;
		const entry = JSON.parse(raw);
		if (entry.sha !== sha || entry.post?.context !== context) continue;
		checks.push({
			name,
			post: entry.post as StatusPost,
			path: join(dir, file),
		});
	}
	const runs = await readLocalRuns(sha);
	const outDir = join(root, "screens", sha);
	const raw = await optional(() =>
		readFile(join(outDir, "report.json"), "utf8"),
	);
	let screens: LocalScreensResult | undefined;
	if (raw) {
		const parsed = reportSchema.parse(JSON.parse(raw));
		if (parsed.headSha === sha) {
			const rawAttachments = await optional(() =>
				readFile(join(outDir, "attachments.json"), "utf8"),
			);
			const attachments = rawAttachments
				? attachmentsSchema.parse(JSON.parse(rawAttachments))
				: undefined;
			screens = { ...parsed, outDir, attachments };
		}
	}
	return { checks, runs, screens };
}

export const readLog = (path: string) => readFile(path, "utf8");
