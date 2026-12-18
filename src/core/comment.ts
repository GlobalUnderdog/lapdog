import type { ScreenStatus, Variant } from "./records.js";
export const LAPDOG_COMMENT_MARKER = "<!-- lapdog -->";

export const MAX_COMMENT_CHARS = 65_000;

function capitalize(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}

export type CommentCheck = {
	context: string;
	state: "success" | "failure" | "error" | "pending";
	description: string;
	log?: string;
};

export type CommentScreenStory = {
	title: string;
	name: string;
	status: ScreenStatus;
	images: Array<{ variant: Variant; url: string }>;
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

export type EmojiCommentInput = {
	sha: string;
	checks: CommentCheck[];
	notRun?: CommentNotRun[];
	screens?: CommentScreens;

	marker?: string;
};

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
		const heading = `#### ${label} (${capitalize(status)})`;
		const rendered = images.map(
			({ url, variant }) =>
				`[![${variant === "diff" ? "Changes highlighted in green" : capitalize(variant)}](${url})](${url})`,
		);
		const [first, second, overlay] = rendered;
		if (!overlay) {
			parts.push([heading, ...rendered].join("\n\n"));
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
	}
	const screensBlock = input.screens ? renderScreensSection(input.screens) : "";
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
