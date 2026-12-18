import type { Command } from "commander";
import { renderEmojiComment } from "../core/comment.js";
import { invoke } from "../lib/invoke.js";
import type { CommandPorts } from "../lib/ports.js";
import { commitChecks } from "../lib/pr-comment.js";

export async function runSummary(
	ref: string,
	ports: CommandPorts,
): Promise<void> {
	const sha = await ports.git.resolveCommit(ports.cwd, ref);
	const store = await ports.createCLIStore();
	const records = await store.readCommit(sha);
	if (records.checks.length === 0 && records.runs.length === 0) {
		throw new Error(
			`nothing recorded for ${sha.slice(0, 7)}; run lapdog checks first`,
		);
	}
	const checks = await commitChecks(sha, records, store);
	// No marker: nothing edits a pasted summary later. No screens: a fork Author
	// cannot attach images, so `share --markdown` carries visual evidence.
	ports.print(renderEmojiComment({ sha, checks }));
}

export function configureSummary(command: Command) {
	command
		.description("Print an Emoji comment summary of local results for a commit")
		.option("--commit <ref>", "commit to summarize", "HEAD")
		.action(async (options: { commit: string }) => {
			if (!options.commit || options.commit.startsWith("-")) {
				command.error("invalid commit", { exitCode: 2 });
			}
			await invoke((ports) => runSummary(options.commit, ports));
		});
}
