import { beforeEach, describe, expect, test, vi } from "vitest";
import { CloudStoreError } from "../core/store.js";
import type { CLIStore } from "../lib/cli-store.js";
import type { CommandPorts } from "../lib/ports.js";
import { formatShareLines, publish } from "./command.js";

const COMMIT = "3f9c2ab".padEnd(40, "0");

function createPortsFixture() {
	const createMock = vi.fn();
	const createTemporaryMock = vi.fn();
	const revokeMock = vi.fn().mockResolvedValue({
		revokedAt: "2027-01-01T00:00:00.000Z",
	});
	const resolveTokenMock = vi.fn().mockResolvedValue({
		token: "lpd_user",
		source: "store" as const,
	});
	const syncMock = vi.fn<CLIStore["sync"]>();
	const printMock = vi.fn();
	const logMock = vi.fn();

	const ports = {
		cwd: "/repo",
		print: printMock,
		log: logMock,
		git: {
			resolveCommit: vi.fn().mockResolvedValue(COMMIT),
		},
		readGitHubRepo: vi.fn().mockResolvedValue({ owner: "acme", name: "web" }),
		repoContext: vi.fn().mockResolvedValue({
			root: "/repo",
			branch: "feat/test",
			head: COMMIT,
		}),
		auth: {
			resolveApiUrl: () => "https://lapdog.example",
			resolveToken: resolveTokenMock,
		},
		createCloudClient: vi.fn(() => ({
			shares: {
				create: createMock,
				createTemporary: createTemporaryMock,
				revoke: revokeMock,
				list: vi.fn(),
			},
		})),
		createCLIStore: vi.fn().mockResolvedValue({
			sync: syncMock,
		}),
	} as unknown as CommandPorts;

	return {
		ports,
		createMock,
		createTemporaryMock,
		revokeMock,
		resolveTokenMock,
		syncMock,
		printMock,
		logMock,
	};
}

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
	let fx: ReturnType<typeof createPortsFixture>;
	const localCommit = {
		checks: [
			{
				name: "lint",
				outcome: { status: "passed" as const, durationMs: 1000 },
			},
		],
		notRun: [],
		runs: [],
		screens: undefined,
	};

	beforeEach(() => {
		fx = createPortsFixture();
	});

	test("passes force: true when --force is set and prints reused in --json", async () => {
		fx.createMock.mockResolvedValue({
			id: "00000000-0000-0000-0000-000000000001",
			url: "https://lapdog.example/r/Pf7",
			expiresAt: null,
			access: "link",
			reused: false,
			present: { checks: [], runs: [], screens: null },
		});
		fx.syncMock.mockImplementation(async (_commit, options) => {
			await options.prepare(localCommit);
			return {
				local: localCommit,
				checks: localCommit.checks,
				runs: [],
				uploadedRunId: "run_1",
			};
		});

		await publish({ commit: "HEAD", force: true, json: true }, fx.ports);
		expect(fx.createMock).toHaveBeenCalledWith({
			repo: "acme/web",
			commit: COMMIT,
			force: true,
		});
		expect(JSON.parse(fx.printMock.mock.calls[0][0] as string)).toMatchObject({
			url: "https://lapdog.example/r/Pf7",
			reused: false,
		});
	});

	test("does not revoke a reused Share when an upload fails, but revokes a new one", async () => {
		fx.syncMock.mockImplementation(async (_commit, options) => {
			await options.prepare(localCommit);
			throw new CloudStoreError("upload_failed", "upload failed");
		});

		fx.createMock.mockResolvedValue({
			id: "00000000-0000-0000-0000-000000000001",
			url: "https://lapdog.example/r/Pf7",
			expiresAt: null,
			access: "link",
			reused: true,
			present: { checks: [], runs: [], screens: null },
		});
		await expect(publish({ commit: "HEAD" }, fx.ports)).rejects.toThrow(
			"upload failed",
		);
		expect(fx.revokeMock).not.toHaveBeenCalled();

		fx.createMock.mockResolvedValue({
			id: "00000000-0000-0000-0000-000000000002",
			url: "https://lapdog.example/r/New",
			expiresAt: null,
			access: "link",
			reused: false,
			present: { checks: [], runs: [], screens: null },
		});
		await expect(publish({ commit: "HEAD" }, fx.ports)).rejects.toThrow(
			"upload failed",
		);
		expect(fx.revokeMock).toHaveBeenCalledWith({
			id: "00000000-0000-0000-0000-000000000002",
		});
	});
});
