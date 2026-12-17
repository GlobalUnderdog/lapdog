import { expect, test } from "vitest";
import {
	extractScreensFromComment,
	LAPDOG_COMMENT_MARKER,
	MAX_COMMENT_CHARS,
	renderEmojiComment,
	renderShareMarkdown,
} from "./comment.js";

const sha = "a41e0d7".padEnd(40, "0");

test("renders passing and failing checks with log tail and footer", () => {
	const body = renderEmojiComment({
		sha,
		marker: LAPDOG_COMMENT_MARKER,
		checks: [
			{ context: "lapdog/lint", state: "success", description: "passed in 4s" },
			{
				context: "lapdog/unit",
				state: "failure",
				description: "failed in 7s (exit 1)",
				log: "FAIL src/parser.test.ts\nexpected 1 to be 2",
			},
			{
				context: "lapdog/run/migrate-dry-run",
				state: "success",
				description: "passed in 12s",
			},
		],
	});

	expect(body).toContain("<!-- lapdog -->\n### lapdog · `a41e0d7`");
	expect(body).toContain("- ✅ `lapdog/lint` passed in 4s");
	expect(body).toContain("- ❌ `lapdog/unit` failed in 7s (exit 1)");
	expect(body).toContain("- ✅ `lapdog/run/migrate-dry-run` passed in 12s");
	expect(body).toContain("<details open><summary>");
	expect(body).toContain("<code>lapdog/unit</code> log (42 chars)");
	expect(body).toContain("FAIL src/parser.test.ts");
	expect(body).toContain(
		"<sub>Posted by [lapdog](https://lapdog.globalunderdog.com) from the Author's machine.</sub>",
	);
});

test("omits marker when not provided (summary mode)", () => {
	const body = renderEmojiComment({
		sha,
		checks: [
			{ context: "lapdog/lint", state: "success", description: "passed in 1s" },
		],
	});

	expect(body.startsWith("### lapdog · `a41e0d7`")).toBe(true);
	expect(body).not.toContain("<!-- lapdog -->");
});

test("splits log budget across failing checks to stay under GitHub limit", () => {
	const bigLog = "x".repeat(50_000);
	const body = renderEmojiComment({
		sha,
		marker: LAPDOG_COMMENT_MARKER,
		checks: [
			{
				context: "lapdog/unit",
				state: "failure",
				description: "failed in 7s (exit 1)",
				log: `${bigLog}UNIT_END`,
			},
			{
				context: "lapdog/e2e",
				state: "failure",
				description: "failed in 9s (exit 1)",
				log: `${bigLog}E2E_END`,
			},
		],
	});

	expect(body.length).toBeLessThanOrEqual(MAX_COMMENT_CHARS);
	expect(body).toContain("UNIT_END");
	expect(body).toContain("E2E_END");
	expect(body).toContain("of 50,008 chars");
	expect(body).toContain("of 50,007 chars");
});

test("uses a longer fence when log contains triple backticks", () => {
	const body = renderEmojiComment({
		sha,
		checks: [
			{
				context: "lapdog/unit",
				state: "failure",
				description: "failed in 2s (exit 1)",
				log: "```ts\nconst x = 1;\n```",
			},
		],
	});

	expect(body).toContain("````\n```ts");
});

test("renders screens summary line and story images", () => {
	const body = renderEmojiComment({
		sha,
		marker: LAPDOG_COMMENT_MARKER,
		checks: [
			{ context: "lapdog/lint", state: "success", description: "passed in 4s" },
		],
		screens: {
			context: "lapdog/screens/.storybook",
			baseSha: "1111111000000000000000000000000000000000",
			headSha: sha,
			cloudUrl: "https://lapdog.globalunderdog.com/workspace/w/screens/s1",
			stories: [
				{
					title: "Button",
					name: "Primary",
					status: "Changed",
					images: [
						{
							label: "Before",
							url: "https://github.com/user-attachments/assets/1",
						},
						{
							label: "After",
							url: "https://github.com/user-attachments/assets/2",
						},
						{
							label: "Diff",
							url: "https://github.com/user-attachments/assets/3",
						},
					],
				},
			],
		},
	});

	expect(body).toContain("- ❌ `lapdog/screens/.storybook` 1 changed");
	expect(body).toContain(
		"[Interactive compare view](https://lapdog.globalunderdog.com/workspace/w/screens/s1)",
	);
	expect(body).toContain("#### Button — Primary (Changed)");
	expect(body).toContain("Compare before and after");

	const preserved = extractScreensFromComment(body);
	expect(preserved?.bullet).toBe("- ❌ `lapdog/screens/.storybook` 1 changed");
	expect(preserved?.block).toContain("Interactive compare view");

	const rerendered = renderEmojiComment({
		sha,
		marker: LAPDOG_COMMENT_MARKER,
		checks: [
			{ context: "lapdog/unit", state: "success", description: "passed in 2s" },
		],
		preservedScreens: preserved,
	});
	expect(rerendered).toContain("- ✅ `lapdog/unit` passed in 2s");
	expect(rerendered).toContain("- ❌ `lapdog/screens/.storybook` 1 changed");
	expect(rerendered).toContain("Interactive compare view");
	expect(rerendered).toContain("Compare before and after");
});

test("renders share markdown with badges for checks and screens", () => {
	const shareUrl = "https://lapdog.globalunderdog.com/r/share1";
	const md = renderShareMarkdown({
		shareUrl,
		repo: "rin/parser",
		commit: sha,
		records: [
			{ kind: "check", name: "lint", runId: "run1", state: "success" },
			{ kind: "check", name: "unit", runId: "run1", state: "failure" },
			{ kind: "screens", id: "scr1", changedCount: 2 },
		],
	});

	expect(md).toContain(
		"### lapdog · `a41e0d7` · ran on the contributor's machine, not your CI",
	);
	expect(md).toContain(
		`[![lint passed on rin/parser a41e0d7](${shareUrl}/b/c~run1~lint.svg)](${shareUrl}#lint)`,
	);
	expect(md).toContain(
		`[![unit failed on rin/parser a41e0d7](${shareUrl}/b/c~run1~unit.svg)](${shareUrl}#unit)`,
	);
	expect(md).toContain(
		`[![screens 2 changed on rin/parser a41e0d7](${shareUrl}/b/s~scr1.svg)](${shareUrl}#screens)`,
	);
	expect(md).toContain(`Logs and the exact commands: ${shareUrl}`);
});

test("renders not-run jobs in PR comments and share markdown", () => {
	const notRun = [
		{ job: "ci.yml/e2e", reason: "needs secret DATABASE_URL" },
		{ job: "ci.yml/macos-test", reason: "runs-on macos-latest" },
	];
	const comment = renderEmojiComment({
		sha,
		checks: [
			{
				context: "lapdog/ci.yml/lint",
				state: "success",
				description: "passed in 4s",
			},
		],
		notRun,
	});
	expect(comment).toContain(
		"- ⏭️ not run: `ci.yml/e2e` (needs secret DATABASE_URL)",
	);
	expect(comment).toContain(
		"- ⏭️ not run: `ci.yml/macos-test` (runs-on macos-latest)",
	);

	const md = renderShareMarkdown({
		shareUrl: "https://lapdog.globalunderdog.com/r/share1",
		repo: "rin/parser",
		commit: sha,
		records: [
			{ kind: "check", name: "ci.yml/lint", runId: "run1", state: "success" },
		],
		notRun,
	});
	expect(md).toContain("not run: ci.yml/e2e (needs secret DATABASE_URL)");
	expect(md).toContain("not run: ci.yml/macos-test (runs-on macos-latest)");
});
