import {
	type CommentCheck,
	type CommentScreens,
	LAPDOG_COMMENT_MARKER,
	renderEmojiComment,
} from "../core/comment.js";
import { findPullRequest, type GitHubRepo, upsertComment } from "./clis/gh.js";
import { localResults, readLog } from "./share-store.js";

export function parseRepoSlug(slug: string): GitHubRepo {
	const [owner, name] = slug.split("/");
	if (!(owner && name)) {
		throw new Error(`invalid repository slug: ${slug}`);
	}
	return { owner, name };
}

export async function buildPrComment(
	sha: string,
	screensOverride?: CommentScreens,
): Promise<string> {
	const local = await localResults(sha).catch(() => ({
		checks: [],
		notRun: [],
		runs: [],
		screens: undefined,
	}));
	const checks: CommentCheck[] = await Promise.all([
		...local.checks.map(async (c) => ({
			context: c.post.context,
			state: c.post.state,
			description: c.post.description,
			log:
				c.post.state === "failure" || c.post.state === "error"
					? await readLog(c.path).catch(() => undefined)
					: undefined,
		})),
		...local.runs.map(async (r) => ({
			context: r.post.context,
			state: r.post.state,
			description: r.post.description,
			log:
				r.path && (r.post.state === "failure" || r.post.state === "error")
					? await readLog(r.path).catch(() => undefined)
					: undefined,
		})),
	]);

	let screens = screensOverride;
	if (!screens && local.screens?.attachments) {
		const { attachments } = local.screens;
		const config =
			attachments.storybookConfig ??
			local.screens.storybookConfig ??
			".storybook";
		screens = {
			context: `lapdog/screens/${config}`,
			baseSha: local.screens.baseSha,
			headSha: local.screens.headSha,
			note: local.screens.note,
			cloudUrl: attachments.cloudUrl,
			stories: local.screens.results.map((story) => ({
				title: story.title,
				name: story.name,
				status: story.status,
				images: story.images.flatMap(({ label, file }) => {
					const url = attachments.urls[file];
					return url ? [{ label, url }] : [];
				}),
			})),
		};
	}

	return renderEmojiComment({
		sha,
		checks,
		notRun: local.notRun.length > 0 ? local.notRun : undefined,
		screens,
		marker: LAPDOG_COMMENT_MARKER,
	});
}

export async function postPrComment(
	repoSlugStr: string,
	branch: string,
	sha: string,
	options?: { pr?: number; screens?: CommentScreens },
): Promise<{ pr: number; url: string } | null> {
	const repo = parseRepoSlug(repoSlugStr);
	const pr = options?.pr ?? findPullRequest(repo, branch);
	if (!pr) return null;
	const body = await buildPrComment(sha, options?.screens);
	const url = upsertComment(repo, pr, body, LAPDOG_COMMENT_MARKER);
	return { pr, url };
}
