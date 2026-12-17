import { describe, expect, it, vi } from "vitest";
import type { RunRecord } from "../core/run-record.js";
import { CloudReadNotImplementedError, CloudStore } from "./cloud-store.js";

const sha = "a".repeat(40);
const runRecord: RunRecord = {
	version: 1,
	name: "migrate",
	commit: sha,
	command: { argv: ["pnpm", "migrate"], cwd: "." },
	outcome: "passed",
	exitCode: 0,
	startedAt: "2026-12-16T12:00:00.000Z",
	durationMs: 1000,
};

describe("CloudStore", () => {
	it("rejects read operations with CloudReadNotImplementedError until endpoints exist", async () => {
		const store = new CloudStore();
		await expect(store.latestRun(sha, "migrate")).rejects.toThrow(
			CloudReadNotImplementedError,
		);
		await expect(store.listRuns(sha)).rejects.toThrow(
			CloudReadNotImplementedError,
		);
		await expect(store.readRunLog(sha, "abc")).rejects.toThrow(
			CloudReadNotImplementedError,
		);
		await expect(store.listChecks(sha)).rejects.toThrow(
			CloudReadNotImplementedError,
		);
		await expect(store.readCheckLog(sha, "lint")).rejects.toThrow(
			CloudReadNotImplementedError,
		);
		await expect(store.readScreens(sha)).rejects.toThrow(
			CloudReadNotImplementedError,
		);
		await expect(store.readCommit(sha)).rejects.toThrow(
			CloudReadNotImplementedError,
		);
	});

	it("skips writeRun cleanly when unauthenticated without warning", async () => {
		const stderr = vi.fn();
		const resolveRepoContext = vi.fn();
		const store = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => null,
				stderr,
			},
			resolveRepoContext,
		});
		const result = await store.writeRun({
			localId: "abc123",
			record: runRecord,
			files: [],
		});
		expect(result).toEqual({ id: "abc123" });
		expect(resolveRepoContext).not.toHaveBeenCalled();
		expect(stderr).not.toHaveBeenCalled();
	});

	it("warns when authenticated writeRun has no GitHub origin", async () => {
		const stderr = vi.fn();
		const store = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok", source: "env" }),
				stderr,
			},
			resolveRepoContext: async () => null,
		});
		const result = await store.writeRun({
			localId: "abc123",
			record: runRecord,
			files: [],
		});
		expect(result).toEqual({ id: "abc123" });
		expect(stderr).toHaveBeenCalledWith(
			"warning: could not upload log (expected a GitHub origin); it is in .git/lapdog/runs/abc123/",
		);
	});

	it("skips writes when noUpload is true", async () => {
		const fetchImpl = vi.fn();
		const store = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok", source: "env" }),
				fetchImpl,
			},
		});
		expect(
			await store.writeRun({
				localId: "abc123",
				record: runRecord,
				files: [],
				repo: "owner/repo",
				branch: "feat",
				noUpload: true,
			}),
		).toEqual({ id: "abc123" });
		expect(
			await store.writeChecks({
				sha,
				repo: "owner/repo",
				branch: "feat",
				posts: [
					{
						context: "lapdog/lint",
						state: "success",
						description: "passed in 1s",
					},
				],
				logs: [{ name: "lint", log: "ok" }],
				noUpload: true,
			}),
		).toEqual({});
		expect(
			await store.writeScreens({
				repo: "owner/repo",
				branch: "feat",
				baseSha: "b".repeat(40),
				headSha: sha,
				results: [],
				outDir: "/tmp/out",
				noUpload: true,
			}),
		).toEqual({});
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
