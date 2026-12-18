import {
	type CommentCheck,
	type CommentScreens,
	LAPDOG_COMMENT_MARKER,
	renderEmojiComment,
} from "../core/comment.js";
import type { Store, StoredScreens } from "../core/store.js";
import { findPullRequest, type GitHubRepo, upsertComment } from "./clis/gh.js";

export function parseRepoSlug(slug: string): GitHubRepo {
	const [owner, name] = slug.split("/");
	if (!(owner && name)) {
		throw new Error(`invalid repository slug: ${slug}`);
	}
	return { owner, name };
}

function commentScreens(s: StoredScreens): CommentScreens {
	return {
		context: `lapdog/screens/${s.storybookConfig ?? ".storybook"}`,
		baseSha: s.baseSha,
		headSha: s.headSha,
		note: s.note,
		cloudUrl: s.url,
		stories: s.results.map(({ title, name, status, images }) => ({
			title,
			name,
			status,
			images: images.flatMap(({ label, githubUrl }) =>
				githubUrl ? [{ label, url: githubUrl }] : [],
			),
		})),
	};
}

export async function buildPrComment(
	sha: string,
	store: Pick<Store, "readCommit" | "readCheckLog" | "readRunLog">,
): Promise<string> {
	const records = await store.readCommit(sha);
	const checks: CommentCheck[] = await Promise.all([
		...records.checks.map(async (c) => ({
			context: c.post.context,
			state: c.post.state,
			description: c.post.description,
			log:
				c.post.state === "failure" || c.post.state === "error"
					? await store.readCheckLog(sha, c.name).catch(() => undefined)
					: undefined,
		})),
		...records.runs.map(async (r) => ({
			context: r.post.context,
			state: r.post.state,
			description: r.post.description,
			log:
				r.hasLog && (r.post.state === "failure" || r.post.state === "error")
					? await store.readRunLog(sha, r.id).catch(() => undefined)
					: undefined,
		})),
	]);

	return renderEmojiComment({
		sha,
		checks,
		notRun: records.notRun.length > 0 ? records.notRun : undefined,
		screens: records.screens ? commentScreens(records.screens) : undefined,
		marker: LAPDOG_COMMENT_MARKER,
	});
}

export async function postPrComment(
	repoSlugStr: string,
	branch: string,
	sha: string,
	options: { pr?: number; store: Store },
): Promise<{ pr: number; url: string } | null> {
	const repo = parseRepoSlug(repoSlugStr);
	const pr = options.pr ?? findPullRequest(repo, branch);
	if (!pr) return null;
	const body = await buildPrComment(sha, options.store);
	const url = upsertComment(repo, pr, body, LAPDOG_COMMENT_MARKER);
	return { pr, url };
}
