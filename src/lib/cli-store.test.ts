import { describe, expect, it, vi } from "vitest";
import type { RunRecord } from "../core/records.js";
import { CloudStoreError, type Store } from "../core/store.js";
import { CLIStore } from "./cli-store.js";

const sha = "a".repeat(40);
const baseSha = "b".repeat(40);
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
		writeRun: vi.fn<Store["writeRun"]>(),
		listChecks: vi.fn<Store["listChecks"]>(),
		writeChecks: vi.fn<Store["writeChecks"]>(),
		readScreens: vi.fn<Store["readScreens"]>(),
		writeScreens: vi.fn<Store["writeScreens"]>(),
		readLog: vi.fn<Store["readLog"]>(),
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
		local.readLog.mockResolvedValue({ content: "local log" });

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => false,
		});

		expect(await store.latestRun(sha, "lint")).toEqual({
			id: "local-1",
			record: runRecord,
		});
		expect(
			await store.readLog({ kind: "check", commit: sha, name: "lint" }),
		).toEqual({ content: "local log" });
		expect(cloud.latestRun).not.toHaveBeenCalled();
		expect(cloud.readLog).not.toHaveBeenCalled();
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
			checks: [
				{
					name: "lint",
					outcome: { status: "passed" as const, durationMs: 1000 },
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
			baseSha,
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

	it("applies one error policy across all record kinds and silently skips not_authenticated / missing_app", async () => {
		const local = mockStore();
		const cloud = mockStore();
		const stderr = vi.fn();
		local.writeRun.mockResolvedValue({ id: "local-run-1" });
		local.writeChecks.mockResolvedValue({ id: "local-checks-1" });
		local.writeScreens.mockResolvedValue({ id: "local-screens-1" });

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => true,
			stderr,
		});

		cloud.writeRun.mockRejectedValueOnce(new Error("network down"));
		cloud.writeChecks.mockRejectedValueOnce(new Error("offline"));
		cloud.writeScreens.mockRejectedValueOnce(
			new CloudStoreError("missing_origin", "expected a GitHub origin"),
		);

		expect(await store.writeRun({ record: runRecord, files: [] })).toEqual({
			id: "local-run-1",
			uploadError: "network down",
		});
		expect(
			await store.writeChecks({ sha, checks: [], logs: [] }),
		).toMatchObject({ id: "local-checks-1", uploadError: "offline" });
		expect(
			await store.writeScreens({
				baseSha,
				headSha: sha,
				results: [],
				outDir: "/tmp/out",
			}),
		).toEqual({
			id: "local-screens-1",
			uploadError: "expected a GitHub origin",
		});

		cloud.writeRun.mockRejectedValueOnce(
			new CloudStoreError("not_authenticated", "not authenticated"),
		);
		cloud.writeChecks.mockRejectedValueOnce(
			new CloudStoreError("missing_app", "install app"),
		);
		cloud.writeScreens.mockRejectedValueOnce(
			new CloudStoreError("partial_upload", "could not upload diff", {
				recordId: "cloud-scr-1",
				recordUrl: "https://cloud.test/screens/1",
				missing: ["btn/diff"],
			}),
		);

		expect(await store.writeRun({ record: runRecord, files: [] })).toEqual({
			id: "local-run-1",
		});
		expect(await store.writeChecks({ sha, checks: [], logs: [] })).toEqual({
			id: "local-checks-1",
		});
		expect(
			await store.writeScreens({
				baseSha,
				headSha: sha,
				results: [],
				outDir: "/tmp/out",
			}),
		).toEqual({
			id: "cloud-scr-1",
			url: "https://cloud.test/screens/1",
		});
		expect(stderr).toHaveBeenCalledWith("warning: could not upload diff");
	});

	it("preserves local ids and skips cloud write when noUpload is true", async () => {
		const local = mockStore();
		const cloud = mockStore();
		local.writeRun.mockResolvedValue({ id: "local-run-1" });
		local.writeChecks.mockResolvedValue({ id: "local-checks-1" });
		local.writeScreens.mockResolvedValue({ id: "local-screens-1" });

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => true,
		});

		expect(
			await store.writeRun({ record: runRecord, files: [], noUpload: true }),
		).toEqual({ id: "local-run-1" });
		expect(
			await store.writeChecks({ sha, checks: [], logs: [], noUpload: true }),
		).toEqual({ id: "local-checks-1" });
		expect(
			await store.writeScreens({
				baseSha,
				headSha: sha,
				results: [],
				outDir: "/tmp/out",
				noUpload: true,
			}),
		).toEqual({ id: "local-screens-1" });

		expect(cloud.writeRun).not.toHaveBeenCalled();
		expect(cloud.writeChecks).not.toHaveBeenCalled();
		expect(cloud.writeScreens).not.toHaveBeenCalled();
	});

	it("sync uploads missing local checks, runs, and screens and throws on cloud errors", async () => {
		const local = mockStore();
		const cloud = mockStore();
		const syncCloud = mockStore();
		local.readCommit.mockResolvedValue({
			checks: [
				{ name: "lint", outcome: { status: "passed", durationMs: 100 } },
				{
					name: "unit",
					outcome: { status: "failed", durationMs: 200, exitCode: 1 },
				},
			],
			notRun: [],
			runs: [{ id: "run-1", name: "migrate", record: runRecord, hasLog: true }],
			screens: {
				baseSha,
				headSha: sha,
				outDir: "/tmp/screens",
				results: [],
			},
		});
		local.readLog.mockResolvedValue({
			content: "log body",
			localPath: ".git/lapdog/a.log",
		});
		syncCloud.writeChecks.mockResolvedValue({ id: "cloud-check-run" });
		syncCloud.writeRun.mockResolvedValue({ id: "cloud-cmd-run" });
		syncCloud.writeScreens.mockResolvedValue({ id: "cloud-screen-run" });

		const store = new CLIStore({
			local,
			cloud,
			isLoggedIn: async () => false,
			cloudForSync: () => syncCloud,
		});

		const res = await store.sync(sha, {
			repo: "acme/web",
			branch: "feat",
			prepare: async () => ({
				present: {
					checks: [{ name: "lint" }],
					runs: [],
					screens: null,
				},
				token: "tok",
			}),
		});

		expect(res.checks.map((c) => c.name)).toEqual(["unit"]);
		expect(res.uploadedRunId).toBe("cloud-check-run");
		expect(res.uploadedScreensId).toBe("cloud-screen-run");
		expect(syncCloud.writeChecks).toHaveBeenCalledWith(
			expect.objectContaining({
				repo: "acme/web",
				branch: "feat",
				sha,
				checks: [
					{
						name: "unit",
						outcome: { status: "failed", durationMs: 200, exitCode: 1 },
					},
				],
				logs: [{ name: "unit", log: "log body" }],
			}),
		);
		expect(syncCloud.writeRun).toHaveBeenCalledTimes(1);
		expect(syncCloud.writeScreens).toHaveBeenCalledTimes(1);

		syncCloud.writeChecks.mockRejectedValueOnce(
			new CloudStoreError("partial_upload", "missing", { missing: ["unit"] }),
		);
		await expect(
			store.sync(sha, {
				repo: "acme/web",
				branch: "feat",
				prepare: async () => ({
					present: { checks: [], runs: [], screens: null },
				}),
			}),
		).rejects.toMatchObject({ code: "partial_upload" });
	});
});
