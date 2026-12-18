import { expect, test, vi } from "vitest";
import { LAPDOG_COMMENT_MARKER } from "../core/comment.js";
import type { CommandPorts } from "../lib/ports.js";
import { runSummary } from "./command.js";

test("prints the Emoji comment without the marker or screens", async () => {
	const sha = "a".repeat(40);
	const print = vi.fn();
	const store = {
		readCommit: async () => ({
			checks: [
				{ name: "lint", outcome: { status: "passed", durationMs: 4000 } },
			],
			notRun: [],
			runs: [],
			screens: {
				baseSha: "b".repeat(40),
				headSha: sha,
				results: [
					{
						id: "button",
						title: "Button",
						name: "Primary",
						status: "changed",
						images: [
							{
								variant: "after",
								file: "after.png",
								githubUrl: "https://github.com/user-attachments/assets/x",
							},
						],
					},
				],
			},
		}),
		readLog: vi.fn(),
	};
	const ports = {
		cwd: "/repo",
		print,
		git: { resolveCommit: async () => sha },
		createCLIStore: async () => store,
	} as unknown as CommandPorts;

	await runSummary("HEAD", ports);

	const body = print.mock.calls.flat().join("\n");
	expect(body).toContain("lapdog/lint");
	expect(body).not.toContain(LAPDOG_COMMENT_MARKER);
	expect(body).not.toContain("Button");
	expect(body).not.toContain("user-attachments");
});
