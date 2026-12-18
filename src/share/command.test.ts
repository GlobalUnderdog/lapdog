import { beforeEach, describe, expect, test, vi } from "vitest";

const {
	createMock,
	createTemporaryMock,
	revokeMock,
	uploadChecksMock,
	readCommitMock,
	readCheckLogMock,
	readRunLogMock,
	resolveTokenMock,
} = vi.hoisted(() => ({
	createMock: vi.fn(),
	createTemporaryMock: vi.fn(),
	revokeMock: vi.fn(),
	uploadChecksMock: vi.fn(),
	readCommitMock: vi.fn(),
	readCheckLogMock: vi.fn(),
	readRunLogMock: vi.fn(),
	resolveTokenMock: vi.fn(),
}));

vi.mock("../cloud/client.js", () => ({
	createCloudClient: () => ({
		shares: {
			create: createMock,
			createTemporary: createTemporaryMock,
			revoke: revokeMock,
			list: vi.fn(),
		},
	}),
}));

vi.mock("../cloud/upload.js", () => ({
	uploadChecks: uploadChecksMock,
}));

vi.mock("../cloud/upload-run.js", () => ({
	SHA256_SKIP_WARNING: "warning",
	uploadRun: vi.fn(),
}));

vi.mock("../cloud/upload-screens.js", () => ({
	uploadScreens: vi.fn(),
}));

vi.mock("../lib/auth-store.js", () => ({
	resolveApiUrl: () => "https://lapdog.example",
	resolveToken: resolveTokenMock,
}));

vi.mock("../lib/clis/git.js", () => ({
	currentBranch: vi.fn().mockResolvedValue("feat/test"),
	resolveCommit: vi.fn().mockResolvedValue("3f9c2ab".padEnd(40, "0")),
}));

vi.mock("../lib/git.js", () => ({
	repoSlug: vi.fn().mockResolvedValue("acme/web"),
}));

vi.mock("../lib/local-store.js", () => ({
	createLocalStore: vi.fn().mockResolvedValue({
		readCommit: readCommitMock,
		checkLog: async () => ({ log: await readCheckLogMock() }),
		runLog: async () => ({ log: await readRunLogMock() }),
		readCheckLog: readCheckLogMock,
		readRunLog: readRunLogMock,
	}),
}));

import { formatShareLines, publish } from "./command.js";

const COMMIT = "3f9c2ab".padEnd(40, "0");

describe("formatShareLines", () => {
	const now = Date.parse("2027-01-02T10:00:00.000Z");

	test("formats a reused link with expiry", () => {
		expect(
			formatShareLines({
				short: "3f9c2ab",
				url: "https://lapdog.globalunderdog.com/r/Pf7",
				expiresAt: "2027-01-14T10:00:00.000Z",
				repo: "acme/web",
				access: "github-read",
				reused: true,
				now,
			}),
		).toEqual([
			"shared the latest results for 3f9c2ab (existing link): https://lapdog.globalunderdog.com/r/Pf7",
			"only people who can read acme/web on GitHub, after signing in can open it until 2027-01-14 10:00 UTC (12 days left); --force creates a new link",
		]);
	});

	test("formats a reused link without expiry", () => {
		expect(
			formatShareLines({
				short: "3f9c2ab",
				url: "https://lapdog.globalunderdog.com/r/Zz9",
				expiresAt: null,
				repo: "acme/web",
				access: "link",
				reused: true,
				now,
			}),
		).toEqual([
			"shared the latest results for 3f9c2ab (existing link): https://lapdog.globalunderdog.com/r/Zz9",
			"anyone with the link can open it (never expires); --force creates a new link",
		]);
	});

	test("formats a new link with and without expiry", () => {
		expect(
			formatShareLines({
				short: "3f9c2ab",
				url: "https://lapdog.globalunderdog.com/r/New",
				expiresAt: "2027-02-01T10:00:00.000Z",
				repo: "acme/web",
				access: "link",
				reused: false,
				now,
			}),
		).toEqual([
			"shared the latest results for 3f9c2ab: https://lapdog.globalunderdog.com/r/New",
			"anyone with the link can open it until 2027-02-01 10:00 UTC (30 days)",
		]);
	});
});

describe("publish", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resolveTokenMock.mockResolvedValue({
			token: "lpd_user",
			source: "config",
		});
		readCommitMock.mockResolvedValue({
			checks: [
				{
					name: "lint",
					post: {
						context: "lapdog/lint",
						state: "success",
						description: "passed",
					},
				},
			],
			notRun: [],
			runs: [],
			screens: undefined,
		});
		readCheckLogMock.mockResolvedValue("ok");
		readRunLogMock.mockResolvedValue(undefined);
		uploadChecksMock.mockResolvedValue({ id: "run_1" });
		revokeMock.mockResolvedValue({ revokedAt: "2027-01-01T00:00:00.000Z" });
	});

	test("passes force: true when --force is set and prints reused in --json", async () => {
		createMock.mockResolvedValue({
			id: "00000000-0000-0000-0000-000000000001",
			url: "https://lapdog.example/r/Pf7",
			expiresAt: null,
			access: "link",
			reused: false,
			present: { checks: [], runs: [], screens: null },
		});
		const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
		const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			await publish({ commit: "HEAD", force: true, json: true });
			expect(createMock).toHaveBeenCalledWith({
				repo: "acme/web",
				commit: COMMIT,
				force: true,
			});
			expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({
				url: "https://lapdog.example/r/Pf7",
				reused: false,
			});
		} finally {
			log.mockRestore();
			err.mockRestore();
		}
	});

	test("does not revoke a reused Share when an upload fails, but revokes a new one", async () => {
		uploadChecksMock.mockRejectedValue(new Error("upload failed"));
		const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			createMock.mockResolvedValue({
				id: "00000000-0000-0000-0000-000000000001",
				url: "https://lapdog.example/r/Pf7",
				expiresAt: null,
				access: "link",
				reused: true,
				present: { checks: [], runs: [], screens: null },
			});
			await expect(publish({ commit: "HEAD" })).rejects.toThrow(
				"upload failed",
			);
			expect(revokeMock).not.toHaveBeenCalled();

			createMock.mockResolvedValue({
				id: "00000000-0000-0000-0000-000000000002",
				url: "https://lapdog.example/r/New",
				expiresAt: null,
				access: "link",
				reused: false,
				present: { checks: [], runs: [], screens: null },
			});
			await expect(publish({ commit: "HEAD" })).rejects.toThrow(
				"upload failed",
			);
			expect(revokeMock).toHaveBeenCalledWith({
				id: "00000000-0000-0000-0000-000000000002",
			});
		} finally {
			err.mockRestore();
		}
	});
});
