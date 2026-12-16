import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { ORPCError } from "@orpc/client";
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { isPublic } from "../lib/clis/gh.js";
import { createCloudClient } from "./client.js";
import {
	type CreateScreensInput,
	MAX_IMAGE_BYTES,
	VariantSchema,
} from "./contract.js";
import { putBlob, type UploadRunDeps } from "./upload.js";

type Story = CreateScreensInput["stories"][number];
export type Params = Omit<CreateScreensInput, "stories"> & {
	outDir: string;
	noUpload?: boolean;
	results: (Pick<Story, "id" | "title" | "name"> & {
		status: Capitalize<Story["status"]>;
		images: { file: string; label: string }[];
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
		for (const { file, label } of images) {
			const variant = VariantSchema.parse(label.toLowerCase());
			const path = join(outDir, file);
			const { size } = await stat(path);
			if (size > MAX_IMAGE_BYTES) {
				warn(`warning: skipping ${file} (exceeds 10 MB)`);
				continue;
			}
			sizes[`${variant}Bytes`] = size;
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
	deps: Omit<UploadRunDeps, "maxLogBytes"> = {},
): Promise<{ id: string; url: string } | undefined> {
	if (noUpload) return;
	const warn = deps.stderr ?? console.error;
	let uploaded: { id: string; url: string } | undefined;
	try {
		const apiUrl = deps.apiUrl ?? resolveApiUrl();
		const auth = await (deps.resolveToken ?? resolveToken)(apiUrl);
		if (!auth) return;
		const fetchImpl = deps.fetchImpl ?? fetch;
		const { screens } = createCloudClient({
			apiUrl,
			token: auth.token,
			requireApp: !(deps.strict || (await isPublic(record.repo))),
			fetchImpl,
			timeoutMs: deps.apiTimeoutMs,
		});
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
							deps.putTimeoutMs ?? 60000,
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
		(deps.stdout ?? console.log)(
			count
				? `uploaded ${count} screenshots: ${uploaded.url}`
				: `uploaded screens report: ${uploaded.url}`,
		);
	} catch (error) {
		if (deps.strict) throw error;
		if (error instanceof ORPCError && error.status === 412) return;
		if (error instanceof ORPCError && error.status === 401)
			warn(
				"warning: lapdog login expired; run lapdog auth login to upload screenshots",
			);
		else
			warn(
				`warning: could not ${uploaded ? "finalize" : "upload"} screenshots (${error instanceof Error ? error.message : String(error)})`,
			);
	}
	return uploaded;
}
