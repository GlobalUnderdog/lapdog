import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { LAPDOG_COMMENT_MARKER } from "../core/comment.js";
import {
	deleteMarkerComments,
	uploadPngAttachments,
	upsertComment,
} from "../lib/clis/gh.js";
import type { StoryResult } from "./compare.js";
import { publishReport } from "./publish.js";
import { MARKER as LEGACY_MARKER } from "./report.js";

vi.mock("../lib/clis/gh.js", () => ({
	deleteMarkerComments: vi.fn(),
	uploadPngAttachments: vi.fn(),
	upsertComment: vi.fn(),
}));

const repo = { owner: "example", name: "app" };
const outDir = "report";
const results: StoryResult[] = [
	{
		id: "button",
		title: "Button",
		name: "Default",
		status: "Changed",
		images: [
			{ file: "button-before.png", label: "Before" },
			{ file: "button-after.png", label: "After" },
			{ file: "button-diff.png", label: "Diff" },
		],
	},
];
const report = { base: "1111111", head: "2222222", results, outDir };
const files = results.flatMap(({ images }) =>
	images.map(({ file }) => join(outDir, file)),
);

beforeEach(() => {
	vi.resetAllMocks();
});

it("publishes native attachment URLs in the unified lapdog comment and cleans legacy marker", async () => {
	const urls = files.map(
		(_, index) => `https://github.com/user-attachments/assets/image-${index}`,
	);
	vi.mocked(uploadPngAttachments).mockResolvedValue(
		new Map(files.map((file, index) => [file, urls[index]])),
	);
	const commentUrl = "https://github.com/example/app/pull/7#issuecomment-42";
	vi.mocked(upsertComment).mockReturnValue(commentUrl);

	await expect(publishReport(repo, 7, report)).resolves.toBe(commentUrl);

	expect(uploadPngAttachments).toHaveBeenCalledExactlyOnceWith(repo, files);
	expect(upsertComment).toHaveBeenCalledExactlyOnceWith(
		repo,
		7,
		expect.stringContaining(LAPDOG_COMMENT_MARKER),
		LAPDOG_COMMENT_MARKER,
	);
	expect(deleteMarkerComments).toHaveBeenCalledExactlyOnceWith(
		repo,
		7,
		LEGACY_MARKER,
	);
	const body = vi.mocked(upsertComment).mock.calls[0][2];
	expect(body).toContain("- ❌ `lapdog/screens/.storybook` 1 changed");
	expect(body).toContain(`[![Before](${urls[0]})](${urls[0]})`);
	expect(body).toContain(`[![After](${urls[1]})](${urls[1]})`);
	expect(body).toContain(
		`[![Changes highlighted in green](${urls[2]})](${urls[2]})`,
	);
	expect(body).not.toContain(".png");
	expect(body).not.toContain("Interactive compare view");
	const cloudUrl = "https://cloud.test/screens/id";
	await publishReport(repo, 7, { ...report, cloudUrl });
	expect(vi.mocked(upsertComment).mock.calls[1][2]).toContain(
		`[Interactive compare view](${cloudUrl})`,
	);
});

it("keeps the PR comment untouched when an upload fails", async () => {
	vi.mocked(uploadPngAttachments).mockRejectedValue(
		new Error("second upload failed"),
	);

	await expect(publishReport(repo, 7, report)).rejects.toThrow(
		"second upload failed",
	);
	expect(upsertComment).not.toHaveBeenCalled();
});
