import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type StatusPost, statusContext } from "../core/status.js";
import { resolveGitDir } from "./git.js";
import { statuses } from "./github.js";

async function optional<T>(read: () => Promise<T>) {
	try {
		return await read();
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
		throw e;
	}
}
const report = z.object({
	baseSha: z.string(),
	headSha: z.string(),
	note: z.string().optional(),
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

export async function localResults(sha: string) {
	const root = join(await resolveGitDir(), "lapdog");
	const dir = join(root, "logs", sha.slice(0, 7));
	const files = (await optional(() => readdir(dir))) ?? [];
	let remote: Awaited<ReturnType<typeof statuses>> | undefined;
	const checks = [];
	for (const file of files.sort()) {
		if (!file.endsWith(".log")) continue;
		const name = file.slice(0, -4);
		const context = statusContext(name);
		const raw = await optional(() =>
			readFile(join(dir, `${name}.json`), "utf8"),
		);
		let post: StatusPost;
		if (raw) {
			const entry = JSON.parse(raw);
			if (entry.sha !== sha || entry.post.context !== context) continue;
			post = entry.post;
		} else {
			remote ??= await statuses(sha);
			const status = remote.get(context);
			if (
				!(status && (status.state === "success" || status.state === "failure"))
			)
				continue;
			post = { ...status, context };
		}
		checks.push({ name, post, path: join(dir, file) });
	}
	const outDir = join(root, "screens", sha);
	const raw = await optional(() =>
		readFile(join(outDir, "report.json"), "utf8"),
	);
	const screens = raw
		? { ...report.parse(JSON.parse(raw)), outDir }
		: undefined;
	return { checks, screens: screens?.headSha === sha ? screens : undefined };
}
export const readLog = (path: string) => readFile(path, "utf8");
