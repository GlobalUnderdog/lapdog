import { describe, expect, it, vi } from "vitest";
import type { RunRecord } from "../core/records.js";
import { CloudStore } from "./cloud-store.js";

const sha = "a".repeat(40);
const baseSha = "b".repeat(40);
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
	it("reads commit records, latestRun, and signed logs from cloud", async () => {
		const fetchImpl = vi.fn((input: string | URL | Request) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (url.includes(`/api/v1/commits/${sha}`)) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							checks: [
								{
									name: "lint",
									createdAt: runRecord.startedAt,
									uploader: "sam",
									outcome: { status: "failed", durationMs: 2000, exitCode: 1 },
									log: {
										status: "ready",
										readUrl: "https://blob.test/lint.log",
										sizeBytes: 9,
									},
								},
							],
							notRun: [{ job: "deploy", reason: "needs secrets" }],
							runs: [
								{
									id: "run_cloud_1",
									localId: "abc123",
									name: "migrate",
									argv: ["pnpm", "migrate"],
									cwd: ".",
									outcome: "passed",
									exitCode: 0,
									durationMs: 1000,
									startedAt: "2026-12-16T12:00:00.000Z",
									log: {
										status: "ready",
										readUrl: "https://blob.test/migrate.log",
										sizeBytes: 12,
									},
								},
							],
							screens: {
								url: "https://cloud.test/screens/id",
								baseSha,
								headSha: sha,
								note: "1 changed",
								storybookConfig: "apps/cloud/.storybook",
								stories: [
									{
										id: "btn",
										title: "Button",
										name: "Primary",
										status: "changed",
										githubUrls: {
											before: "https://github.com/user-attachments/assets/abc",
											after: null,
											diff: null,
										},
										images: {
											before: null,
											after: "https://blob.test/after.png",
											diff: "https://blob.test/diff.png",
										},
									},
								],
							},
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					),
				);
			}
			if (url === "https://blob.test/lint.log") {
				return Promise.resolve(new Response("lint fail", { status: 200 }));
			}
			if (url === "https://blob.test/migrate.log") {
				return Promise.resolve(new Response("migrated ok\n", { status: 200 }));
			}
			return Promise.resolve(new Response("not found", { status: 404 }));
		});

		const store = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok", source: "env" }),
				fetchImpl,
			},
			resolveRepoContext: async () => ({ repo: "acme/web", branch: "feat" }),
		});

		const commit = await store.readCommit(sha);
		expect(commit.checks).toEqual([
			{
				name: "lint",
				createdAt: runRecord.startedAt,
				uploader: "sam",
				outcome: { status: "failed", durationMs: 2000, exitCode: 1 },
			},
		]);
		expect(commit.notRun).toEqual([{ job: "deploy", reason: "needs secrets" }]);
		expect(commit.runs).toHaveLength(1);
		expect(commit.runs[0]).toMatchObject({
			id: "abc123",
			name: "migrate",
			record: runRecord,
			hasLog: true,
		});
		expect(commit.screens?.results[0].images[0].githubUrl).toBe(
			"https://github.com/user-attachments/assets/abc",
		);
		expect(commit.screens).toMatchObject({
			url: "https://cloud.test/screens/id",
			baseSha,
			headSha: sha,
			note: "1 changed",
			storybookConfig: "apps/cloud/.storybook",
		});

		expect(
			await store.readLog({ kind: "check", commit: sha, name: "lint" }),
		).toEqual({ content: "lint fail" });
		expect(
			await store.readLog({ kind: "run", commit: sha, id: "abc123" }),
		).toEqual({ content: "migrated ok\n" });
		expect(await store.latestRun(sha, "migrate")).toEqual({
			id: "abc123",
			record: runRecord,
		});
		expect(await store.latestRun(sha, "missing")).toBeUndefined();
	});

	it("fails strictly when reading without auth or repo context", async () => {
		const noRepo = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok", source: "env" }),
			},
			resolveRepoContext: async () => null,
		});
		await expect(noRepo.readCommit(sha)).rejects.toThrow(/repository context/);

		const noAuth = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => null,
			},
			resolveRepoContext: async () => ({ repo: "acme/web", branch: "feat" }),
		});
		await expect(noAuth.readCommit(sha)).rejects.toThrow(/not authenticated/);
	});

	it("throws not_authenticated when writing unauthenticated without resolving repo", async () => {
		const resolveRepoContext = vi.fn();
		const store = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => null,
			},
			resolveRepoContext,
		});
		await expect(
			store.writeRun({
				localId: "abc123",
				record: runRecord,
				files: [],
			}),
		).rejects.toMatchObject({ code: "not_authenticated" });
		await expect(
			store.writeChecks({
				sha,
				checks: [
					{ name: "lint", outcome: { status: "passed", durationMs: 0 } },
				],
				logs: [],
			}),
		).rejects.toMatchObject({ code: "not_authenticated" });
		await expect(
			store.writeScreens({
				baseSha,
				headSha: sha,
				results: [],
				outDir: "/tmp/out",
			}),
		).rejects.toMatchObject({ code: "not_authenticated" });
		expect(resolveRepoContext).not.toHaveBeenCalled();
	});

	it("throws missing_origin uniformly when authenticated writes lack a GitHub origin", async () => {
		const store = new CloudStore({
			deps: {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok", source: "env" }),
			},
			resolveRepoContext: async () => null,
		});
		await expect(
			store.writeRun({
				localId: "abc123",
				record: runRecord,
				files: [],
			}),
		).rejects.toMatchObject({ code: "missing_origin" });
		await expect(
			store.writeChecks({
				sha,
				checks: [
					{ name: "lint", outcome: { status: "passed", durationMs: 0 } },
				],
				logs: [],
			}),
		).rejects.toMatchObject({ code: "missing_origin" });
		await expect(
			store.writeScreens({
				baseSha,
				headSha: sha,
				results: [],
				outDir: "/tmp/out",
			}),
		).rejects.toMatchObject({ code: "missing_origin" });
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
				checks: [
					{
						name: "lint",
						outcome: { status: "passed", durationMs: 1000 },
					},
				],
				logs: [
					{
						name: "lint",
						log: "ok",
					},
				],
				noUpload: true,
			}),
		).toEqual({});
		expect(
			await store.writeScreens({
				repo: "owner/repo",
				branch: "feat",
				baseSha,
				headSha: sha,
				results: [],
				outDir: "/tmp/out",
				noUpload: true,
			}),
		).toEqual({});
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
