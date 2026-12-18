vi.mock("../lib/clis/gh.js", () => ({ isPublic: async () => true }));

import { describe, expect, test, vi } from "vitest";
import type { RunRecord } from "../core/records.js";
import type { FetchLike } from "../lib/auth-client.js";
import { uploadRun } from "./upload.js";

const SHA = "a".repeat(40);
const SHA256 = "b".repeat(64);

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const baseRecord: RunRecord = {
	version: 1,
	name: "migrate",
	commit: SHA,
	command: { argv: ["pnpm", "db:migrate", "--dry-run"], cwd: "apps/cloud" },
	outcome: "passed",
	exitCode: 0,
	startedAt: "2026-12-16T10:00:00.000Z",
	durationMs: 12_000,
};

const baseParams = {
	repo: "acme/web",
	branch: "add-migration",
	localId: "4ab31c2def",
	record: baseRecord,
	localPath: ".git/lapdog/attachments/run/4ab31c2def/output.log",
	log: "Applying 3 migrations\n",
};

describe("uploadRun", () => {
	test("throws not_authenticated when there is no token", async () => {
		const fetchImpl = vi.fn<FetchLike>();
		const stdout = vi.fn();
		const stderr = vi.fn();

		await expect(
			uploadRun(baseParams, {
				apiUrl: "https://cloud.test",
				resolveToken: async () => null,
				fetchImpl,
				stdout,
				stderr,
			}),
		).rejects.toMatchObject({ code: "not_authenticated" });

		expect(fetchImpl).not.toHaveBeenCalled();
		expect(stdout).not.toHaveBeenCalled();
		expect(stderr).not.toHaveBeenCalled();
	});

	test("sends nothing when --no-upload is set", async () => {
		const fetchImpl = vi.fn<FetchLike>();
		const resolveToken = vi.fn();
		const stdout = vi.fn();
		const stderr = vi.fn();

		await uploadRun(
			{ ...baseParams, noUpload: true },
			{
				apiUrl: "https://cloud.test",
				resolveToken,
				fetchImpl,
				stdout,
				stderr,
			},
		);

		expect(resolveToken).not.toHaveBeenCalled();
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(stdout).not.toHaveBeenCalled();
		expect(stderr).not.toHaveBeenCalled();
	});

	test("uploads 64-character SHA-256 commits cleanly", async () => {
		const calls: string[] = [];
		const fetchImpl: FetchLike = (input, init) => {
			const req = input instanceof Request ? input : new Request(input, init);
			calls.push(`${req.method} ${req.url}`);
			if (req.url === "https://cloud.test/api/v1/runs") {
				return Promise.resolve(
					jsonResponse({
						id: "run_sha256",
						url: "https://cloud.test/workspace/ws-1/runs/run_sha256",
						uploads: [
							{
								attachmentKey: "output.log",
								uploadUrl: "https://blob.test/put/migrate",
							},
						],
					}),
				);
			}
			if (req.url === "https://blob.test/put/migrate") {
				return Promise.resolve(new Response(null, { status: 200 }));
			}
			return Promise.resolve(jsonResponse({ missing: [] }));
		};
		const stdout = vi.fn();
		const stderr = vi.fn();

		const result = await uploadRun(
			{ ...baseParams, record: { ...baseRecord, commit: SHA256 } },
			{
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok_secret", source: "store" }),
				fetchImpl,
				stdout,
				stderr,
			},
		);

		expect(result).toEqual({
			id: "run_sha256",
			url: "https://cloud.test/workspace/ws-1/runs/run_sha256",
		});
		expect(calls).toHaveLength(3);
		expect(stderr).not.toHaveBeenCalled();
	});

	test("creates run, PUTs log without auth, finalizes, and prints URL", async () => {
		const calls: Array<{
			url: string;
			method: string;
			auth: string | null;
			body: string;
		}> = [];

		const fetchImpl: FetchLike = async (input, init) => {
			const req = input instanceof Request ? input : new Request(input, init);
			const url = req.url;
			const method = init?.method ?? req.method;
			const headers = new Headers(init?.headers ?? req.headers);
			const auth = headers.get("authorization");
			const body =
				init?.body === undefined
					? await req.text()
					: Buffer.isBuffer(init.body)
						? init.body.toString("utf8")
						: String(init.body);
			calls.push({ url, method, auth, body });

			if (url === "https://cloud.test/api/v1/runs") {
				return jsonResponse({
					id: "k3x9q2mf7a",
					url: "https://cloud.test/workspace/ws-1/runs/k3x9q2mf7a",
					uploads: [
						{
							attachmentKey: "output.log",
							uploadUrl: "https://blob.test/put/migrate",
						},
					],
				});
			}
			if (url === "https://blob.test/put/migrate") {
				return new Response(null, { status: 200 });
			}
			if (url === "https://cloud.test/api/v1/runs/k3x9q2mf7a/finalize") {
				return jsonResponse({ missing: [] });
			}
			return new Response("unexpected", { status: 500 });
		};

		const stdout = vi.fn();
		const stderr = vi.fn();

		const result = await uploadRun(baseParams, {
			apiUrl: "https://cloud.test",
			resolveToken: async () => ({ token: "tok_secret", source: "store" }),
			fetchImpl,
			stdout,
			stderr,
		});

		expect(result).toEqual({
			id: "k3x9q2mf7a",
			url: "https://cloud.test/workspace/ws-1/runs/k3x9q2mf7a",
		});
		expect(calls).toHaveLength(3);
		expect(calls[0]?.url).toBe("https://cloud.test/api/v1/runs");
		expect(calls[0]?.method).toBe("POST");
		expect(calls[0]?.auth).toBe("Bearer tok_secret");
		expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
			repo: "acme/web",
			sha: SHA,
			branch: "add-migration",
			name: "migrate",
			argv: ["pnpm", "db:migrate", "--dry-run"],
			cwd: "apps/cloud",
			outcome: "passed",
			exitCode: 0,
			durationMs: 12000,
			startedAt: "2026-12-16T10:00:00.000Z",
			localId: "4ab31c2def",
			logBytes: 22,
		});

		expect(calls[1]?.url).toBe("https://blob.test/put/migrate");
		expect(calls[1]?.method).toBe("PUT");
		expect(calls[1]?.auth).toBeNull();
		expect(calls[1]?.body).toBe("Applying 3 migrations\n");

		expect(calls[2]?.url).toBe(
			"https://cloud.test/api/v1/runs/k3x9q2mf7a/finalize",
		);
		expect(calls[2]?.auth).toBe("Bearer tok_secret");

		expect(stderr).not.toHaveBeenCalled();
		expect(stdout).toHaveBeenCalledWith(
			"uploaded log: https://cloud.test/workspace/ws-1/runs/k3x9q2mf7a",
		);
	});

	test("still calls finalize and throws partial_upload when PUT fails", async () => {
		let finalized = false;
		const fetchImpl: FetchLike = (input, init) => {
			const req = input instanceof Request ? input : new Request(input, init);
			if (req.url === "https://cloud.test/api/v1/runs") {
				return Promise.resolve(
					jsonResponse({
						id: "run_fail_put",
						url: "https://cloud.test/workspace/ws-1/runs/run_fail_put",
						uploads: [
							{
								attachmentKey: "output.log",
								uploadUrl: "https://blob.test/put/migrate",
							},
						],
					}),
				);
			}
			if (req.url === "https://blob.test/put/migrate") {
				return Promise.resolve(new Response("upstream error", { status: 500 }));
			}
			if (req.url === "https://cloud.test/api/v1/runs/run_fail_put/finalize") {
				finalized = true;
				return Promise.resolve(jsonResponse({ missing: ["output.log"] }));
			}
			return Promise.resolve(new Response("unexpected", { status: 500 }));
		};

		const stdout = vi.fn();
		const stderr = vi.fn();

		await expect(
			uploadRun(baseParams, {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok_secret", source: "store" }),
				fetchImpl,
				stdout,
				stderr,
			}),
		).rejects.toMatchObject({
			code: "partial_upload",
			recordId: "run_fail_put",
			recordUrl: "https://cloud.test/workspace/ws-1/runs/run_fail_put",
			missing: ["output.log"],
			message:
				"could not upload log for migrate; it is in .git/lapdog/attachments/run/4ab31c2def/output.log",
		});

		expect(finalized).toBe(true);
		expect(stdout).toHaveBeenCalledWith(
			"uploaded log: https://cloud.test/workspace/ws-1/runs/run_fail_put",
		);
	});

	test("treats 400 'already exists' on PUT as uploaded", async () => {
		const fetchImpl: FetchLike = (input, init) => {
			const req = input instanceof Request ? input : new Request(input, init);
			if (req.url === "https://cloud.test/api/v1/runs") {
				return Promise.resolve(
					jsonResponse({
						id: "run_exists",
						url: "https://cloud.test/workspace/ws-1/runs/run_exists",
						uploads: [
							{
								attachmentKey: "output.log",
								uploadUrl: "https://blob.test/put/migrate",
							},
						],
					}),
				);
			}
			if (req.url === "https://blob.test/put/migrate") {
				return Promise.resolve(
					new Response("This blob already exists, use allowOverwrite", {
						status: 400,
					}),
				);
			}
			if (req.url === "https://cloud.test/api/v1/runs/run_exists/finalize") {
				return Promise.resolve(jsonResponse({ missing: [] }));
			}
			return Promise.resolve(new Response("unexpected", { status: 500 }));
		};

		const stdout = vi.fn();
		const stderr = vi.fn();

		await uploadRun(baseParams, {
			apiUrl: "https://cloud.test",
			resolveToken: async () => ({ token: "tok_secret", source: "store" }),
			fetchImpl,
			stdout,
			stderr,
			requireApp: false,
		});

		expect(stderr).not.toHaveBeenCalled();
		expect(stdout).toHaveBeenCalledWith(
			"uploaded log: https://cloud.test/workspace/ws-1/runs/run_exists",
		);
	});
});
