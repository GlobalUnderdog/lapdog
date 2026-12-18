import { expect, test, vi } from "vitest";
import { buildPrComment } from "./pr-comment.js";

test("lists stored stories and renders only durable GitHub image links", async () => {
	const sha = "a".repeat(40);
	const githubUrl = "https://github.com/user-attachments/assets/abc";
	const url = "https://cloud.test/workspace/w/screens/id";
	const story = {
		id: "button",
		title: "Button",
		name: "Primary",
		status: "Changed" as const,
		images: [
			{ label: "Before", file: "before.png" },
			{ label: "After", file: "after.png", githubUrl },
		],
	};
	const body = await buildPrComment(sha, {
		readCommit: async () => ({
			checks: [],
			notRun: [],
			runs: [],
			screens: {
				baseSha: "b".repeat(40),
				headSha: sha,
				url,
				results: [story, { ...story, id: "link", title: "Link", images: [] }],
			},
		}),
		readCheckLog: vi.fn(),
		readRunLog: vi.fn(),
	});
	expect(body).toContain(`[Interactive compare view](${url})`);
	expect(body).toContain(`[![After](${githubUrl})](${githubUrl})`);
	expect(body).toContain("#### Link — Primary (Changed)");
	expect(body).not.toContain(".png");
});
