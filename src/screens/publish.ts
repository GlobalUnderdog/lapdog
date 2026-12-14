import { join } from "node:path";
import {
	type GitHubRepo,
	uploadPngAttachments,
	upsertComment,
} from "../lib/clis/gh.js";
import type { StoryResult } from "./compare.js";
import { buildReport, MARKER } from "./report.js";

/** `owner/name` of the `origin` remote (https or ssh URL). */
export function parseGitHubRemote(url: string): GitHubRepo {
	const match = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/);
	if (!match) throw new Error(`origin is not a GitHub remote: ${url}`);
	return { owner: match[1], name: match[2] };
}

export async function publishReport(
	repo: GitHubRepo,
	pr: number,
	report: {
		base: string;
		head: string;
		results: StoryResult[];
		outDir: string;
		note?: string;
		cloudUrl?: string;
	},
): Promise<string> {
	const { base, head, results, outDir, note } = report;
	const imagePath = (file: string) => join(outDir, file);
	const files = results.flatMap(({ images }) =>
		images.map(({ file }) => imagePath(file)),
	);
	const urls = await uploadPngAttachments(repo, files);
	const body = buildReport(
		base,
		head,
		results,
		(file) => {
			const url = urls.get(imagePath(file));
			if (!url) throw new Error(`Missing GitHub attachment for ${file}`);
			return url;
		},
		note,
		report.cloudUrl,
	);
	return upsertComment(repo, pr, body, MARKER);
}
