import { join } from "node:path";
import type { GitHubRepo } from "../core/ports.js";
import type { CommandPorts } from "../lib/ports.js";

import type { StoryResult } from "./compare.js";

export async function publishReport(
	repo: GitHubRepo,
	report: { results: StoryResult[]; outDir: string },
	github: Pick<CommandPorts["gh"], "uploadPngAttachments">,
): Promise<void> {
	const { results, outDir } = report;
	const imagePath = (file: string) => join(outDir, file);
	const files = results.flatMap(({ images }) =>
		images.map(({ file }) => imagePath(file)),
	);
	const urls = await github.uploadPngAttachments(repo, files);
	for (const story of results) {
		for (const image of story.images) {
			const url = urls.get(imagePath(image.file));
			if (!url) throw new Error(`Missing GitHub attachment for ${image.file}`);
			image.githubUrl = url;
		}
	}
}
