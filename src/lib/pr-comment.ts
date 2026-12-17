import {
	type CommentCheck,
	type CommentScreens,
	LAPDOG_COMMENT_MARKER,
	renderEmojiComment,
} from "../core/comment.js";
import type { CommitRecords, Store } from "../core/store.js";
import { createCLIStore } from "./cli-store.js";
import { findPullRequest, type GitHubRepo, upsertComment } from "./clis/gh.js";

export function parseRepoSlug(slug: string): GitHubRepo {
	const [owner, name] = slug.split("/");
	if (!(owner && name)) {
		throw new Error(`invalid repository slug: ${slug}`);
	}
	return { owner, name };
}

const emptyCommit: CommitRecords = {
	checks: [],
	notRun: [],
	runs: [],
	screens: undefined,
};

export async function buildPrComment(
	sha: string,
	screensOverride?: CommentScreens,
	storeArg?: Store,
): Promise<string> {
	const store = storeArg ?? (await createCLIStore().catch(() => undefined));
	const records = store
		? await store.readCommit(sha).catch(() => emptyCommit)
		: emptyCommit;
	const checks: CommentCheck[] = await Promise.all([
		...records.checks.map(async (c) => ({
			context: c.post.context,
			state: c.post.state,
			description: c.post.description,
			log:
				store && (c.post.state === "failure" || c.post.state === "error")
					? await store.readCheckLog(sha, c.name).catch(() => undefined)
					: undefined,
		})),
		...records.runs.map(async (r) => ({
			context: r.post.context,
			state: r.post.state,
			description: r.post.description,
			log:
				store &&
				r.hasLog &&
				(r.post.state === "failure" || r.post.state === "error")
					? await store.readRunLog(sha, r.id).catch(() => undefined)
					: undefined,
		})),
	]);

	let screens = screensOverride;
	if (!screens && records.screens?.attachments) {
		const { attachments } = records.screens;
		const config =
			attachments.storybookConfig ??
			records.screens.storybookConfig ??
			".storybook";
		screens = {
			context: `lapdog/screens/${config}`,
			baseSha: records.screens.baseSha,
			headSha: records.screens.headSha,
			note: records.screens.note,
			cloudUrl: attachments.cloudUrl,
			stories: records.screens.results.map((story) => ({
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
		notRun: records.notRun.length > 0 ? records.notRun : undefined,
		screens,
		marker: LAPDOG_COMMENT_MARKER,
	});
}

export async function postPrComment(
	repoSlugStr: string,
	branch: string,
	sha: string,
	options?: { pr?: number; screens?: CommentScreens; store?: Store },
): Promise<{ pr: number; url: string } | null> {
	const repo = parseRepoSlug(repoSlugStr);
	const pr = options?.pr ?? findPullRequest(repo, branch);
	if (!pr) return null;
	const body = await buildPrComment(sha, options?.screens, options?.store);
	const url = upsertComment(repo, pr, body, LAPDOG_COMMENT_MARKER);
	return { pr, url };
}
