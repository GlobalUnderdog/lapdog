import { join } from "node:path";
import {
	deleteMarkerComments,
	type GitHubRepo,
	uploadPngAttachments,
} from "../lib/clis/gh.js";

import type { StoryResult } from "./compare.js";
import { MARKER as LEGACY_MARKER } from "./report.js";

/** `owner/name` of the `origin` remote (https or ssh URL). */
export function parseGitHubRemote(url: string): GitHubRepo {
	const match = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/);
	if (!match) throw new Error(`origin is not a GitHub remote: ${url}`);
	return { owner: match[1], name: match[2] };
}

export async function publishReport(
	repo: GitHubRepo,
	pr: number,
	report: { results: StoryResult[]; outDir: string },
): Promise<void> {
	const { results, outDir } = report;
	const imagePath = (file: string) => join(outDir, file);
	const files = results.flatMap(({ images }) =>
		images.map(({ file }) => imagePath(file)),
	);
	const urls = await uploadPngAttachments(repo, files);
	for (const story of results) {
		for (const image of story.images) {
			const url = urls.get(imagePath(image.file));
			if (!url) throw new Error(`Missing GitHub attachment for ${image.file}`);
			image.githubUrl = url;
		}
	}
	try {
		deleteMarkerComments(repo, pr, LEGACY_MARKER);
	} catch {
		/* best-effort cleanup of legacy comment */
	}
}
