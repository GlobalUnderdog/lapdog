import type { CommentNotRun } from "../core/comment.js";
import { type CheckOutcome, outcomeLabel } from "../core/outcomes.js";
import { formatScreenCounts, type ScreenCounts } from "../core/records.js";

export type ShareBadgeRecord =
	| {
			kind: "check";
			name: string;
			runId: string;
			outcome: CheckOutcome;
	  }
	| ({
			kind: "screens";
			id: string;
	  } & ScreenCounts);

export function renderShareMarkdown({
	shareUrl,
	repo,
	commit,
	records,
	notRun,
}: {
	shareUrl: string;
	repo: string;
	commit: string;
	records: ShareBadgeRecord[];
	notRun?: CommentNotRun[];
}): string {
	const sha7 = commit.slice(0, 7);
	const base = shareUrl.replace(/\/+$/, "");
	const badges = records.map((record) => {
		if (record.kind === "check") {
			const outcome = outcomeLabel(record.outcome.status);
			const alt = `${record.name} ${outcome} on ${repo} ${sha7}`;
			const img = `${base}/b/c~${record.runId}~${record.name}.svg`;
			const link = `${base}#${record.name}`;
			return `[![${alt}](${img})](${link})`;
		}
		const outcome = formatScreenCounts(record);
		const alt = `screens ${outcome} on ${repo} ${sha7}`;
		const img = `${base}/b/s~${record.id}.svg`;
		const link = `${base}#screens`;
		return `[![${alt}](${img})](${link})`;
	});
	const notRunLines = (notRun ?? []).map(
		(entry) => `not run: ${entry.job} (${entry.reason})`,
	);
	return [
		`### lapdog · \`${sha7}\` · ran on the contributor's machine, not your CI`,
		...(badges.length > 0 ? [badges.join("\n")] : []),
		...(notRunLines.length > 0 ? [notRunLines.join("\n")] : []),
		`Logs and the exact commands: ${base}`,
	].join("\n\n");
}
