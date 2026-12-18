import {
	type CommentCheck,
	type CommentScreens,
	LAPDOG_COMMENT_MARKER,
	renderEmojiComment,
} from "../core/comment.js";
import { runResultPost } from "../core/run-record.js";
import { checkStatus } from "../core/status.js";
import type { CommitRecords, Store, StoredScreens } from "../core/store.js";
import { findPullRequest, upsertComment } from "./clis/gh.js";

import { parseRepoSlug } from "./repo-context.js";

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
			images: images.flatMap(({ variant, githubUrl }) =>
				githubUrl ? [{ variant, url: githubUrl }] : [],
			),
		})),
	};
}

export function commitChecks(
	sha: string,
	records: CommitRecords,
	store: Pick<Store, "readLog">,
): Promise<CommentCheck[]> {
	return Promise.all([
		...records.checks.map(async (c) => ({
			...checkStatus(c.name, c.outcome),
			log:
				c.outcome.status !== "passed" && c.outcome.status !== "path-skipped"
					? await store
							.readLog({ kind: "check", commit: sha, name: c.name })
							.then((entry) => entry?.content)
							.catch(() => undefined)
					: undefined,
		})),
		...records.runs.map(async (r) => ({
			...runResultPost(r.record),
			log:
				r.hasLog && r.record.outcome !== "passed"
					? await store
							.readLog({ kind: "run", commit: sha, id: r.id })
							.then((entry) => entry?.content)
							.catch(() => undefined)
					: undefined,
		})),
	]);
}
export async function buildPrComment(
	sha: string,
	store: Pick<Store, "readCommit" | "readLog">,
): Promise<string> {
	const records = await store.readCommit(sha);
	const checks = await commitChecks(sha, records, store);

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
	const pr = options.pr ?? (await findPullRequest(repo, branch));
	if (!pr) return null;
	const body = await buildPrComment(sha, options.store);
	const url = await upsertComment(repo, pr, body, LAPDOG_COMMENT_MARKER);
	return { pr, url };
}
