import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
	type RunRecord,
	runRecord,
	runResultPost,
} from "../core/run-record.js";
import { type StatusPost, statusContext } from "../core/status.js";
import * as git from "./clis/git.js";
import { resolveGitDir } from "./git.js";
import { localStore } from "./local-store.js";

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

export type LocalCheckResult = {
	name: string;
	post: StatusPost;
	path: string;
};

export type LocalRunResult = {
	id: string;
	name: string;
	record: RunRecord;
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
	const entries = localStore(runsDir).forCommit(sha);
	const latestByName = new Map<string, LocalRunResult>();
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
		const outputPath = join(runsDir, id, "attachments", "output.log");
		const hasLog = (await optional(() => readFile(outputPath))) !== undefined;
		latestByName.set(rec.name, {
			id,
			name: rec.name,
			record: rec,
			post: runResultPost(rec),
			path: hasLog ? outputPath : undefined,
		});
	}
	return [...latestByName.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, entry]) => entry);
}

const notRunFileSchema = z.object({
	sha: z.string(),
	notRun: z.array(
		z.object({
			job: z.string(),
			reason: z.string(),
		}),
	),
});

export type LocalNotRun = {
	job: string;
	reason: string;
};

async function collectChecksFromDir(
	dir: string,
	sha: string,
	prefix: string,
	checks: LocalCheckResult[],
	notRun: LocalNotRun[],
): Promise<void> {
	const entries =
		(await optional(() => readdir(dir, { withFileTypes: true }))) ?? [];
	entries.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		if (entry.isDirectory() && prefix === "") {
			await collectChecksFromDir(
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
			const raw = await optional(() => readFile(join(dir, entry.name), "utf8"));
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
			path: join(dir, entry.name),
		});
	}
}

export async function localResults(sha: string) {
	const root = join(await resolveGitDir(), "lapdog");
	const dir = join(root, "logs", sha.slice(0, 7));
	const checks: LocalCheckResult[] = [];
	const notRun: LocalNotRun[] = [];
	await collectChecksFromDir(dir, sha, "", checks, notRun);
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
	return { checks, notRun, runs, screens };
}

export const readLog = (path: string) => readFile(path, "utf8");
