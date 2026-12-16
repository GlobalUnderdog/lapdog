import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type CommentScreens, LAPDOG_COMMENT_MARKER } from "../core/comment.js";
import {
	deleteMarkerComments,
	type GitHubRepo,
	uploadPngAttachments,
	upsertComment,
} from "../lib/clis/gh.js";
import { buildPrComment } from "../lib/pr-comment.js";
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
	report: {
		base: string;
		head: string;
		results: StoryResult[];
		outDir: string;
		snapshotDir?: string;
		storybookConfig?: string;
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
	const fileUrlMap: Record<string, string> = {};
	for (const story of results) {
		for (const { file } of story.images) {
			const url = urls.get(imagePath(file));
			if (!url) throw new Error(`Missing GitHub attachment for ${file}`);
			fileUrlMap[file] = url;
		}
	}
	const storybookConfig = report.storybookConfig ?? ".storybook";
	if (report.snapshotDir) {
		await writeFile(
			join(report.snapshotDir, "attachments.json"),
			JSON.stringify({
				urls: fileUrlMap,
				cloudUrl: report.cloudUrl,
				storybookConfig,
			}),
		);
	}
	const screensSection: CommentScreens = {
		context: `lapdog/screens/${storybookConfig}`,
		baseSha: base,
		headSha: head,
		note,
		cloudUrl: report.cloudUrl,
		stories: results.map((story) => ({
			title: story.title,
			name: story.name,
			status: story.status,
			images: story.images.map(({ label, file }) => ({
				label,
				url: fileUrlMap[file],
			})),
		})),
	};
	const body = await buildPrComment(head, screensSection);
	const commentUrl = upsertComment(repo, pr, body, LAPDOG_COMMENT_MARKER);
	try {
		deleteMarkerComments(repo, pr, LEGACY_MARKER);
	} catch {
		/* best-effort cleanup of legacy comment */
	}
	return commentUrl;
}
