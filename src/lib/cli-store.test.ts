import { describe, expect, it, vi } from "vitest";
import type { RunRecord } from "../core/run-record.js";
import type { Store } from "../core/store.js";
import { CLIStore } from "./cli-store.js";

const sha = "a".repeat(40);
const runRecord: RunRecord = {
	version: 1,
	name: "lint",
	commit: sha,
	command: { argv: ["pnpm", "lint"], cwd: "." },
	outcome: "passed",
	exitCode: 0,
	startedAt: "2026-12-16T12:00:00.000Z",
	durationMs: 500,
};

function mockStore() {
	return {
		latestRun: vi.fn<Store["latestRun"]>(),
		listRuns: vi.fn<Store["listRuns"]>(),
		readRunLog: vi.fn<Store["readRunLog"]>(),
		writeRun: vi.fn<Store["writeRun"]>(),
		listChecks: vi.fn<Store["listChecks"]>(),
		readCheckLog: vi.fn<Store["readCheckLog"]>(),
		writeChecks: vi.fn<Store["writeChecks"]>(),
		readScreens: vi.fn<Store["readScreens"]>(),
		writeScreens: vi.fn<Store["writeScreens"]>(),
		readCommit: vi.fn<Store["readCommit"]>(),
	} satisfies Store;
}

describe("CLIStore", () => {
	it("when logged in, strictly reads from cloud and never falls back to local", async () => {
		const local = mockStore();
		const cloud = mockStore();
		cloud.latestRun.mockResolvedValue({ id: "cloud-1", record: runRecord });
		cloud.listChecks.mockRejectedValue(new Error("cloud offline"));
		cloud.readCommit.mockResolvedValue({
			checks: [],
			notRun: [],
			runs: [],
		});

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => true,
		});

		expect(await store.latestRun(sha, "lint")).toEqual({
			id: "cloud-1",
			record: runRecord,
		});
		expect(local.latestRun).not.toHaveBeenCalled();

		await expect(store.listChecks(sha)).rejects.toThrow("cloud offline");
		expect(local.listChecks).not.toHaveBeenCalled();

		await store.readCommit(sha);
		expect(cloud.readCommit).toHaveBeenCalledWith(sha);
		expect(local.readCommit).not.toHaveBeenCalled();
	});

	it("when logged out, strictly reads from local and never calls cloud", async () => {
		const local = mockStore();
		const cloud = mockStore();
		local.latestRun.mockResolvedValue({ id: "local-1", record: runRecord });
		local.readCheckLog.mockResolvedValue("local log");

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => false,
		});

		expect(await store.latestRun(sha, "lint")).toEqual({
			id: "local-1",
			record: runRecord,
		});
		expect(await store.readCheckLog(sha, "lint")).toBe("local log");
		expect(cloud.latestRun).not.toHaveBeenCalled();
		expect(cloud.readCheckLog).not.toHaveBeenCalled();
	});

	it("always tries writing to both local and cloud regardless of login state", async () => {
		const local = mockStore();
		const cloud = mockStore();
		local.writeRun.mockResolvedValue({ id: "local-run-1" });
		cloud.writeRun.mockResolvedValue({
			id: "cloud-run-1",
			url: "https://cloud.test/runs/1",
		});
		local.writeChecks.mockResolvedValue({});
		cloud.writeChecks.mockResolvedValue({
			id: "cloud-checks-1",
			url: "https://cloud.test/checks/1",
		});
		local.writeScreens.mockResolvedValue({});
		cloud.writeScreens.mockResolvedValue({
			id: "cloud-screens-1",
			url: "https://cloud.test/screens/1",
		});

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => false,
		});

		const runResult = await store.writeRun({ record: runRecord, files: [] });
		expect(runResult).toEqual({
			id: "local-run-1",
			url: "https://cloud.test/runs/1",
		});
		expect(local.writeRun).toHaveBeenCalledTimes(1);
		expect(cloud.writeRun).toHaveBeenCalledWith({
			record: runRecord,
			files: [],
			localId: "local-run-1",
		});

		const checksInput = {
			sha,
			posts: [
				{
					context: "lapdog/lint",
					state: "success" as const,
					description: "passed in 1s",
				},
			],
			logs: [{ name: "lint", log: "ok" }],
		};
		expect(await store.writeChecks(checksInput)).toEqual({
			id: "cloud-checks-1",
			url: "https://cloud.test/checks/1",
		});
		expect(local.writeChecks).toHaveBeenCalledWith(checksInput);
		expect(cloud.writeChecks).toHaveBeenCalledWith(checksInput);

		const screensInput = {
			baseSha: "b".repeat(40),
			headSha: sha,
			results: [],
			outDir: "/tmp/out",
		};
		expect(await store.writeScreens(screensInput)).toEqual({
			id: "cloud-screens-1",
			url: "https://cloud.test/screens/1",
		});
		expect(local.writeScreens).toHaveBeenCalledWith(screensInput);
		expect(cloud.writeScreens).toHaveBeenCalledWith(screensInput);
	});

	it("preserves local write result if cloud write fails", async () => {
		const local = mockStore();
		const cloud = mockStore();
		local.writeRun.mockResolvedValue({ id: "local-run-1" });
		cloud.writeRun.mockRejectedValue(new Error("network down"));
		local.writeChecks.mockResolvedValue({ id: "local" });
		cloud.writeChecks.mockRejectedValue(new Error("offline"));

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => true,
		});

		expect(await store.writeRun({ record: runRecord, files: [] })).toEqual({
			id: "local-run-1",
			uploadError: "network down",
		});
		expect(await store.writeChecks({ sha, posts: [], logs: [] })).toMatchObject(
			{ id: "local", uploadError: "offline" },
		);
	});

	it("skips cloud write when noUpload is true", async () => {
		const local = mockStore();
		const cloud = mockStore();
		local.writeRun.mockResolvedValue({ id: "local-run-1" });
		local.writeChecks.mockResolvedValue({});
		local.writeScreens.mockResolvedValue({});

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => true,
		});

		await store.writeRun({ record: runRecord, files: [], noUpload: true });
		await store.writeChecks({ sha, posts: [], logs: [], noUpload: true });
		await store.writeScreens({
			baseSha: "b".repeat(40),
			headSha: sha,
			results: [],
			outDir: "/tmp/out",
			noUpload: true,
		});

		expect(cloud.writeRun).not.toHaveBeenCalled();
		expect(cloud.writeChecks).not.toHaveBeenCalled();
		expect(cloud.writeScreens).not.toHaveBeenCalled();
	});
});
