import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

import { uploadPngAttachments, upsertComment } from "../lib/clis/gh.js";
import type { StoryResult } from "./compare.js";
import { publishReport } from "./publish.js";

vi.mock("../lib/clis/gh.js", () => ({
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
		status: "changed",
		images: [
			{ file: "button-before.png", variant: "before" },
			{ file: "button-after.png", variant: "after" },
			{ file: "button-diff.png", variant: "diff" },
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

it("adds native attachment URLs to the stored images", async () => {
	const urls = files.map(
		(_, index) => `https://github.com/user-attachments/assets/image-${index}`,
	);
	vi.mocked(uploadPngAttachments).mockResolvedValue(
		new Map(files.map((file, index) => [file, urls[index]])),
	);
	await publishReport(repo, report, { uploadPngAttachments });
	expect(uploadPngAttachments).toHaveBeenCalledExactlyOnceWith(repo, files);
	expect(results[0].images.map((image) => image.githubUrl)).toEqual(urls);
});
it("keeps the PR comment untouched when an upload fails", async () => {
	vi.mocked(uploadPngAttachments).mockRejectedValue(
		new Error("second upload failed"),
	);

	await expect(
		publishReport(repo, report, { uploadPngAttachments }),
	).rejects.toThrow("second upload failed");
	expect(upsertComment).not.toHaveBeenCalled();
});
