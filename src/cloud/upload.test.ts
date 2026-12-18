vi.mock("../lib/clis/gh.js", () => ({ isPublic: async () => true }));

import { describe, expect, test, vi } from "vitest";
import type { FetchLike } from "../lib/auth-client.js";
import { uploadChecks } from "./upload.js";
import { prepareLogForUpload } from "./upload-transport.js";

const SHA = "a".repeat(40);

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("prepareLogForUpload", () => {
	test("returns bytes unchanged when within limit", () => {
		const content = "line 1\nline 2\n";
		const result = prepareLogForUpload(
			content,
			`.git/lapdog/attachments/checks/example/unit.log`,
			1024,
		);
		expect(new TextDecoder().decode(result)).toBe(content);
	});

	test("keeps the last maxBytes and prepends exact marker line when over limit", () => {
		const localPath = `.git/lapdog/attachments/checks/example/unit.log`;
		const content = `${"a".repeat(200)}TAIL_MARKER_END\n`;
		const maxBytes = 140;

		const result = prepareLogForUpload(content, localPath, maxBytes);
		expect(result.byteLength).toBeLessThanOrEqual(maxBytes);

		const text = new TextDecoder().decode(result);
		const firstNewline = text.indexOf("\n");
		expect(firstNewline).toBeGreaterThan(0);

		const header = text.slice(0, firstNewline);
		const body = text.slice(firstNewline + 1);
		const match =
			/^lapdog: first (\d+) bytes not uploaded; full log in (.+)$/.exec(header);
		expect(match).not.toBeNull();
		expect(match?.[2]).toBe(localPath);

		const omitted = Number(match?.[1]);
		const originalBytes = new TextEncoder().encode(content);
		const expectedTail = new TextDecoder().decode(
			originalBytes.subarray(omitted),
		);
		expect(body).toBe(expectedTail);
		expect(body.endsWith("TAIL_MARKER_END\n")).toBe(true);
	});
});

describe("uploadChecks", () => {
	const baseParams = {
		repo: "acme/web",
		sha: SHA,
		branch: "fix-login",
		checks: [
			{
				name: "lint",
				outcome: { status: "passed" as const, durationMs: 4000 },
			},
			{
				name: "unit",
				outcome: {
					status: "error" as const,
					durationMs: 0,
					reason: "act error",
				},
			},
			{
				name: "build",
				outcome: { status: "blocked" as const, blockedOn: ["unit"] },
			},
		],
		logs: [
			{
				check: { name: "lint" },
				localPath: ".git/lapdog/attachments/checks/example/lint.log",
				log: "lint ok\n",
			},
			{ check: { name: "unit" }, log: "FAIL test\n" },
		],
	};

	test("throws not_authenticated when there is no token", async () => {
		const fetchImpl = vi.fn<FetchLike>();
		const stdout = vi.fn();
		const stderr = vi.fn();

		await expect(
			uploadChecks(baseParams, {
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

		await uploadChecks(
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

	test("maps posts and logs to checks.create, PUTs blobs without auth, and finalizes", async () => {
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

			if (url === "https://cloud.test/api/v1/checks") {
				return jsonResponse({
					id: "run_123",
					url: "https://cloud.test/checks/run_123",
					uploads: [
						{ attachmentKey: "lint", uploadUrl: "https://blob.test/put/lint" },
						{ attachmentKey: "unit", uploadUrl: "https://blob.test/put/unit" },
					],
				});
			}
			if (url.startsWith("https://blob.test/put/")) {
				return new Response(null, { status: 200 });
			}
			if (url === "https://cloud.test/api/v1/checks/run_123/finalize") {
				return jsonResponse({ missing: [] });
			}
			return new Response("unexpected", { status: 500 });
		};

		const stdout = vi.fn();
		const stderr = vi.fn();

		await uploadChecks(baseParams, {
			apiUrl: "https://cloud.test",
			resolveToken: async () => ({ token: "tok_secret", source: "store" }),
			fetchImpl,
			stdout,
			stderr,
		});

		expect(calls).toHaveLength(4);
		expect(calls[0]?.url).toBe("https://cloud.test/api/v1/checks");
		expect(calls[0]?.method).toBe("POST");
		expect(calls[0]?.auth).toBe("Bearer tok_secret");
		expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
			repo: "acme/web",
			sha: SHA,
			branch: "fix-login",
			checks: [
				{
					name: "lint",
					outcome: { status: "passed", durationMs: 4000 },
					logBytes: 8,
				},
				{
					name: "unit",
					outcome: { status: "error", durationMs: 0, reason: "act error" },
					logBytes: 10,
				},
				{
					name: "build",
					outcome: { status: "blocked", blockedOn: ["unit"] },
				},
			],
		});

		expect(calls[1]?.url).toBe("https://blob.test/put/lint");
		expect(calls[1]?.method).toBe("PUT");
		expect(calls[1]?.auth).toBeNull();
		expect(calls[1]?.body).toBe("lint ok\n");

		expect(calls[2]?.url).toBe("https://blob.test/put/unit");
		expect(calls[2]?.method).toBe("PUT");
		expect(calls[2]?.auth).toBeNull();
		expect(calls[2]?.body).toBe("FAIL test\n");

		expect(calls[3]?.url).toBe(
			"https://cloud.test/api/v1/checks/run_123/finalize",
		);
		expect(calls[3]?.auth).toBe("Bearer tok_secret");

		expect(stderr).not.toHaveBeenCalled();
		expect(stdout).toHaveBeenCalledWith(
			"uploaded 2 logs: https://cloud.test/checks/run_123",
		);
	});

	test("continues after a failed PUT, calls finalize, and throws partial_upload", async () => {
		let finalizedCalled = false;
		const putUrls: string[] = [];

		const fetchImpl: FetchLike = (input, init) => {
			const req = input instanceof Request ? input : new Request(input, init);
			if (req.url === "https://cloud.test/api/v1/checks") {
				return Promise.resolve(
					jsonResponse({
						id: "run_456",
						url: "https://cloud.test/checks/run_456",
						uploads: [
							{
								attachmentKey: "lint",
								uploadUrl: "https://blob.test/put/lint",
							},
							{
								attachmentKey: "unit",
								uploadUrl: "https://blob.test/put/unit",
							},
						],
					}),
				);
			}
			if (req.url === "https://blob.test/put/lint") {
				putUrls.push(req.url);
				return Promise.resolve(new Response("upstream error", { status: 500 }));
			}
			if (req.url === "https://blob.test/put/unit") {
				putUrls.push(req.url);
				return Promise.resolve(new Response(null, { status: 200 }));
			}
			if (req.url === "https://cloud.test/api/v1/checks/run_456/finalize") {
				finalizedCalled = true;
				return Promise.resolve(jsonResponse({ missing: ["lint"] }));
			}
			return Promise.resolve(new Response("unexpected", { status: 500 }));
		};

		const stdout = vi.fn();
		const stderr = vi.fn();

		await expect(
			uploadChecks(baseParams, {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok_secret", source: "store" }),
				fetchImpl,
				stdout,
				stderr,
			}),
		).rejects.toMatchObject({
			code: "partial_upload",
			recordId: "run_456",
			recordUrl: "https://cloud.test/checks/run_456",
			missing: ["lint"],
			message:
				"could not upload logs for lint; local logs: .git/lapdog/attachments/checks/example/lint.log",
		});

		expect(putUrls).toEqual([
			"https://blob.test/put/lint",
			"https://blob.test/put/unit",
		]);
		expect(finalizedCalled).toBe(true);
		expect(stdout).toHaveBeenCalledWith(
			"uploaded 1 log: https://cloud.test/checks/run_456",
		);
	});

	test("treats 400 'already exists' on a PUT as uploaded", async () => {
		const fetchImpl: FetchLike = (input, init) => {
			const req = input instanceof Request ? input : new Request(input, init);
			if (req.url === "https://cloud.test/api/v1/checks") {
				return Promise.resolve(
					jsonResponse({
						id: "run_789",
						url: "https://cloud.test/checks/run_789",
						uploads: [
							{
								attachmentKey: "lint",
								uploadUrl: "https://blob.test/put/lint",
							},
						],
					}),
				);
			}
			if (req.url === "https://blob.test/put/lint") {
				return Promise.resolve(
					new Response("This blob already exists, use allowOverwrite: true", {
						status: 400,
					}),
				);
			}
			if (req.url === "https://cloud.test/api/v1/checks/run_789/finalize") {
				return Promise.resolve(jsonResponse({ missing: [] }));
			}
			return Promise.resolve(new Response("unexpected", { status: 500 }));
		};

		const stdout = vi.fn();
		const stderr = vi.fn();

		await uploadChecks(
			{
				...baseParams,
				checks: [baseParams.checks[0]],
				logs: [baseParams.logs[0]],
			},
			{
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "tok_secret", source: "store" }),
				fetchImpl,
				stdout,
				stderr,
			},
		);

		expect(stderr).not.toHaveBeenCalled();
		expect(stdout).toHaveBeenCalledWith(
			"uploaded 1 log: https://cloud.test/checks/run_789",
		);
	});

	test("throws unauthenticated on 401 from checks.create", async () => {
		const fetchImpl: FetchLike = async () =>
			jsonResponse(
				{
					defined: true,
					code: "UNAUTHENTICATED",
					status: 401,
					message: "Authentication required",
				},
				401,
			);

		const stdout = vi.fn();
		const stderr = vi.fn();

		await expect(
			uploadChecks(baseParams, {
				apiUrl: "https://cloud.test",
				resolveToken: async () => ({ token: "expired_tok", source: "store" }),
				fetchImpl,
				stdout,
				stderr,
			}),
		).rejects.toMatchObject({ code: "unauthenticated" });

		expect(stdout).not.toHaveBeenCalled();
	});
});
