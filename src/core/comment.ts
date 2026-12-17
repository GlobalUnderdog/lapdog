export const LAPDOG_COMMENT_MARKER = "<!-- lapdog -->";
export const LAPDOG_SCREENS_START = "<!-- lapdog:screens:start -->";
export const LAPDOG_SCREENS_END = "<!-- lapdog:screens:end -->";
export const MAX_COMMENT_CHARS = 65_000;

export type CommentCheck = {
	context: string;
	state: "success" | "failure" | "error" | "pending";
	description: string;
	log?: string;
};

export type CommentScreenStory = {
	title: string;
	name: string;
	status: "Changed" | "Added" | "Removed";
	images: Array<{ label: string; url: string }>;
};

export type CommentScreens = {
	context: string;
	baseSha: string;
	headSha: string;
	note?: string;
	cloudUrl?: string;
	stories: CommentScreenStory[];
};

export type CommentNotRun = {
	job: string;
	reason: string;
};

export type PreservedScreens = {
	bullet?: string;
	block?: string;
};

export type EmojiCommentInput = {
	sha: string;
	checks: CommentCheck[];
	notRun?: CommentNotRun[];
	screens?: CommentScreens;
	preservedScreens?: PreservedScreens;
	marker?: string;
};

export function extractScreensFromComment(
	body: string,
): PreservedScreens | undefined {
	const bullet = body.match(/^- [^\n]*`lapdog\/screens\/[^`]+`[^\n]*$/m)?.[0];
	const start = body.indexOf(LAPDOG_SCREENS_START);
	const end = start >= 0 ? body.indexOf(LAPDOG_SCREENS_END, start) : -1;
	const block =
		start >= 0 && end > start
			? body.slice(start, end + LAPDOG_SCREENS_END.length)
			: undefined;
	if (!(bullet || block)) return undefined;
	return { bullet, block };
}

function formatInt(value: number): string {
	const str = String(Math.max(0, Math.floor(value)));
	let out = "";
	for (let i = 0; i < str.length; i++) {
		if (i > 0 && (str.length - i) % 3 === 0) out += ",";
		out += str[i];
	}
	return out;
}

function stateIcon(state: CommentCheck["state"]): string {
	switch (state) {
		case "success":
			return "✅";
		case "failure":
		case "error":
			return "❌";
		case "pending":
			return "⏳";
	}
}

function codeFence(text: string): string {
	let longest = 2;
	let current = 0;
	for (const ch of text) {
		if (ch === "`") {
			current += 1;
			if (current > longest) longest = current;
		} else {
			current = 0;
		}
	}
	return "`".repeat(longest + 1);
}

function renderLogDetails(
	context: string,
	log: string,
	budget: number,
): string {
	if (budget <= 0) return "";
	const trimmed = log.length > budget ? log.slice(-budget) : log;
	const truncated = trimmed.length < log.length;
	const summary = truncated
		? `<code>${context}</code> log, last ${formatInt(trimmed.length)} of ${formatInt(log.length)} chars`
		: `<code>${context}</code> log (${formatInt(log.length)} chars)`;
	const fence = codeFence(trimmed);
	return `<details open><summary>${summary}</summary>\n\n${fence}\n${trimmed}\n${fence}\n\n</details>`;
}

function renderScreensSection(screens: CommentScreens): string {
	const parts: string[] = [];
	if (screens.cloudUrl) {
		parts.push(
			`\`${screens.baseSha.slice(0, 7)}\` → \`${screens.headSha.slice(0, 7)}\` · [Interactive compare view](${screens.cloudUrl})`,
		);
	}
	if (screens.note) {
		parts.push(screens.note);
	}
	for (const { title, name, status, images } of screens.stories) {
		const label = name ? `${title} — ${name}` : title;
		const heading = `#### ${label} (${status})`;
		const rendered = images.map(
			({ url, label: imgLabel }) =>
				`[![${imgLabel === "Diff" ? "Changes highlighted in green" : imgLabel}](${url})](${url})`,
		);
		const [first, second, overlay] = rendered;
		if (!overlay) {
			if (first) parts.push(`${heading}\n\n${first}`);
			continue;
		}
		parts.push(
			[
				heading,
				overlay,
				["<details>", "<summary>Compare before and after</summary>"].join("\n"),
				[
					"| Before | After |",
					"| --- | --- |",
					`| ${first} | ${second} |`,
				].join("\n"),
				"</details>",
			].join("\n\n"),
		);
	}
	return parts.join("\n\n");
}

export function renderEmojiComment(
	input: EmojiCommentInput,
	maxChars = MAX_COMMENT_CHARS,
): string {
	const header = `### lapdog · \`${input.sha.slice(0, 7)}\``;
	const bullets = input.checks.map(
		(check) =>
			`- ${stateIcon(check.state)} \`${check.context}\` ${check.description}`,
	);
	for (const entry of input.notRun ?? []) {
		bullets.push(`- ⏭️ not run: \`${entry.job}\` (${entry.reason})`);
	}
	if (input.screens) {
		const count = input.screens.stories.length;
		const icon = count > 0 ? "❌" : "✅";
		const desc =
			count > 0
				? `${count} changed`
				: input.screens.note
					? input.screens.note
					: "no changes";
		bullets.push(`- ${icon} \`${input.screens.context}\` ${desc}`);
	} else if (input.preservedScreens?.bullet) {
		bullets.push(input.preservedScreens.bullet);
	}
	const renderedScreens = input.screens
		? renderScreensSection(input.screens)
		: "";
	const screensBlock = renderedScreens
		? `${LAPDOG_SCREENS_START}\n${renderedScreens}\n${LAPDOG_SCREENS_END}`
		: (input.preservedScreens?.block ?? "");
	const footer =
		"<sub>Posted by [lapdog](https://lapdog.globalunderdog.com) from the Author's machine.</sub>";

	const prefix = input.marker ? `${input.marker}\n` : "";
	const fixedParts = [
		`${prefix}${header}`,
		...(bullets.length > 0 ? [bullets.join("\n")] : []),
		...(screensBlock ? [screensBlock] : []),
		footer,
	];
	const baseLength = fixedParts.join("\n\n").length;

	const failingWithLogs = input.checks.filter(
		(check): check is CommentCheck & { log: string } =>
			(check.state === "failure" || check.state === "error") &&
			typeof check.log === "string" &&
			check.log.length > 0,
	);

	const logBlocks: string[] = [];
	if (failingWithLogs.length > 0) {
		// Account for "\n\n" separators between log blocks and surrounding sections.
		const separatorOverhead = 2 * failingWithLogs.length;
		const wrapperEstimate = 160;
		const available = Math.max(
			0,
			maxChars -
				baseLength -
				separatorOverhead -
				wrapperEstimate * failingWithLogs.length,
		);
		const perLogBudget = Math.floor(available / failingWithLogs.length);
		if (perLogBudget > 0) {
			for (const check of failingWithLogs) {
				const block = renderLogDetails(check.context, check.log, perLogBudget);
				if (block) logBlocks.push(block);
			}
		}
	}

	const sections = [
		`${prefix}${header}`,
		...(bullets.length > 0 ? [bullets.join("\n")] : []),
		...logBlocks,
		...(screensBlock ? [screensBlock] : []),
		footer,
	];
	return sections.join("\n\n");
}

export type ShareBadgeRecord =
	| {
			kind: "check";
			name: string;
			runId: string;
			state: "success" | "failure";
	  }
	| {
			kind: "screens";
			id: string;
			changedCount: number;
	  };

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
			const outcome = record.state === "success" ? "passed" : "failed";
			const alt = `${record.name} ${outcome} on ${repo} ${sha7}`;
			const img = `${base}/b/c~${record.runId}~${record.name}.svg`;
			const link = `${base}#${record.name}`;
			return `[![${alt}](${img})](${link})`;
		}
		const outcome =
			record.changedCount > 0 ? `${record.changedCount} changed` : "no changes";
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
