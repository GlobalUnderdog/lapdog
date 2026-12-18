import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
	type CreateScreensInput,
	MAX_IMAGE_BYTES,
	VariantSchema,
} from "./contract.js";
import {
	putBlob,
	reportUploadError,
	resolveUploadContext,
	type UploadDeps,
} from "./upload-transport.js";

type Story = CreateScreensInput["stories"][number];
export type Params = Omit<CreateScreensInput, "stories"> & {
	outDir: string;
	noUpload?: boolean;
	results: (Pick<Story, "id" | "title" | "name"> & {
		status: Capitalize<Story["status"]>;
		images: { file: string; label: string; githubUrl?: string }[];
	})[];
};

async function prepareStories(
	outDir: string,
	results: Params["results"],
	warn: (line: string) => void,
) {
	const files = new Map<string, string>();
	const stories: Story[] = [];
	for (const { id, title, name, status, images } of results) {
		const sizes: Story["images"] = {};
		for (const { file, label, githubUrl } of images) {
			const variant = VariantSchema.parse(label.toLowerCase());
			const path = join(outDir, file);
			const { size } = await stat(path);
			if (size > MAX_IMAGE_BYTES) {
				warn(`warning: skipping ${file} (exceeds 10 MB)`);
				continue;
			}
			sizes[`${variant}Bytes`] = size;
			if (githubUrl) {
				sizes.githubUrls ??= {};
				sizes.githubUrls[variant] = githubUrl;
			}
			files.set(`${id}/${variant}`, path);
		}
		stories.push({
			id,
			title,
			name,
			status: status.toLowerCase() as Story["status"],
			images: sizes,
		});
	}
	return { files, stories };
}

export async function uploadScreens(
	{ outDir, noUpload, results, ...record }: Params,
	deps: Omit<UploadDeps, "maxLogBytes"> = {},
): Promise<{ id: string; url: string } | undefined> {
	if (noUpload) return;
	const warn = deps.stderr ?? console.error;
	let uploaded: { id: string; url: string } | undefined;
	try {
		const ctx = await resolveUploadContext(record.repo, deps);
		if (!ctx) return;
		const { client, fetchImpl, stdout, putTimeoutMs } = ctx;
		const { screens } = client;
		const { files, stories } = await prepareStories(outDir, results, warn);
		const created = await screens.create({ ...record, stories });
		uploaded = { id: created.id, url: created.url };
		const failed = new Set<string>();
		const queue = created.uploads.values();
		async function worker() {
			for (const { storyId, variant, uploadUrl } of queue) {
				const key = `${storyId}/${variant}`;
				const path = files.get(key);
				const bytes = path && (await readFile(path).catch(() => undefined));
				if (
					!(
						bytes &&
						(await putBlob(
							uploadUrl,
							bytes,
							fetchImpl,
							putTimeoutMs,
							"image/png",
						))
					)
				) {
					failed.add(key);
					warn(`warning: could not upload screenshot ${key}`);
				}
			}
		}
		await Promise.all(Array.from({ length: 4 }, worker));
		const { missing } = await screens.finalize({ id: created.id });
		for (const { storyId, variant } of missing) {
			const key = `${storyId}/${variant}`;
			if (!failed.has(key)) warn(`warning: missing screenshot ${key}`);
		}
		const count = created.uploads.length - missing.length;
		stdout(
			count
				? `uploaded ${count} screenshots: ${uploaded.url}`
				: `uploaded screens report: ${uploaded.url}`,
		);
	} catch (error) {
		reportUploadError(error, {
			action: `could not ${uploaded ? "finalize" : "upload"} screenshots`,
			itemLabel: "screenshots",
			strict: deps.strict,
			stderr: warn,
		});
	}
	return uploaded;
}
