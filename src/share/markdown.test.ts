import { expect, test } from "vitest";
import { renderShareMarkdown } from "./markdown.js";

const sha = "a41e0d7".padEnd(40, "0");

test("renders share markdown with badges for checks and screens", () => {
	const shareUrl = "https://lapdog.globalunderdog.com/r/share1";
	const md = renderShareMarkdown({
		shareUrl,
		repo: "rin/parser",
		commit: sha,
		records: [
			{
				kind: "check",
				name: "lint",
				runId: "run1",
				outcome: { status: "passed", durationMs: 0 },
			},
			{
				kind: "check",
				name: "unit",
				runId: "run1",
				outcome: { status: "failed", durationMs: 0, exitCode: 1 },
			},
			{
				kind: "screens",
				id: "scr1",
				changedCount: 2,
				addedCount: 0,
				removedCount: 0,
			},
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

test("renders not-run jobs in share markdown", () => {
	const notRun = [
		{ job: "ci.yml/e2e", reason: "needs secret DATABASE_URL" },
		{ job: "ci.yml/macos-test", reason: "runs-on macos-latest" },
	];
	const md = renderShareMarkdown({
		shareUrl: "https://lapdog.globalunderdog.com/r/share1",
		repo: "rin/parser",
		commit: sha,
		records: [
			{
				kind: "check",
				name: "ci.yml/lint",
				runId: "run1",
				outcome: { status: "passed", durationMs: 0 },
			},
		],
		notRun,
	});
	expect(md).toContain("not run: ci.yml/e2e (needs secret DATABASE_URL)");
	expect(md).toContain("not run: ci.yml/macos-test (runs-on macos-latest)");
});
