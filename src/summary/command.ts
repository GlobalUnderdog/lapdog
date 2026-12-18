import type { Command } from "commander";
import { type CommentCheck, renderEmojiComment } from "../core/comment.js";
import { runResultPost } from "../core/run-record.js";
import { checkStatus } from "../core/status.js";
import { createCLIStore } from "../lib/cli-store.js";
import { resolveCommit } from "../lib/clis/git.js";

export async function runSummary(ref: string): Promise<void> {
	const sha = await resolveCommit(process.cwd(), ref);
	const store = await createCLIStore();
	const records = await store.readCommit(sha);
	if (records.checks.length === 0 && records.runs.length === 0) {
		throw new Error(
			`nothing recorded for ${sha.slice(0, 7)}; run lapdog checks first`,
		);
	}
	const checks: CommentCheck[] = await Promise.all([
		...records.checks.map(async (c) => ({
			...checkStatus(c.name, c.outcome),
			log:
				c.outcome.status !== "passed" && c.outcome.status !== "path-skipped"
					? await store.readCheckLog(sha, c.name).catch(() => undefined)
					: undefined,
		})),
		...records.runs.map(async (r) => ({
			...runResultPost(r.record),
			log:
				r.hasLog && r.record.outcome !== "passed"
					? await store.readRunLog(sha, r.id).catch(() => undefined)
					: undefined,
		})),
	]);
	// Summary omits the marker and screens (ADR 0015 / pr-evidence.md).
	console.log(renderEmojiComment({ sha, checks }));
}

export function configureSummary(command: Command) {
	command
		.description("Print an Emoji comment summary of local results for a commit")
		.option("--commit <ref>", "commit to summarize", "HEAD")
		.action(async (options: { commit: string }) => {
			if (!options.commit || options.commit.startsWith("-")) {
				command.error("invalid commit", { exitCode: 2 });
			}
			try {
				await runSummary(options.commit);
			} catch (error) {
				console.error(error instanceof Error ? error.message : String(error));
				process.exitCode = 1;
			}
		});
}
