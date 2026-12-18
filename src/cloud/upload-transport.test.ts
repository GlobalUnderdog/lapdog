import { ORPCError } from "@orpc/client";
import { describe, expect, test, vi } from "vitest";
import { CloudStoreError } from "../core/store.js";
import type { FetchLike } from "../lib/auth-client.js";
import {
	classifyCloudError,
	describeError,
	isMissingAppError,
	isUnauthenticatedError,
	prepareLogForUpload,
	putBlob,
	resolveUploadContext,
} from "./upload-transport.js";

const decoder = new TextDecoder();

describe("upload-transport", () => {
	test("prepareLogForUpload keeps logs under limit intact and trims oversized logs with exact omitted byte count", () => {
		const small = prepareLogForUpload("hello\n", ".git/lapdog/a.log", 100);
		expect(decoder.decode(small)).toBe("hello\n");

		const big = "x".repeat(500);
		const trimmed = prepareLogForUpload(big, ".git/lapdog/a.log", 150);
		expect(trimmed.byteLength).toBeLessThanOrEqual(150);
		const text = decoder.decode(trimmed);
		const match = text.match(
			/^lapdog: first (\d+) bytes not uploaded; full log in \.git\/lapdog\/a\.log\n(x+)$/,
		);
		expect(match).not.toBeNull();
		const omitted = Number(match?.[1]);
		const kept = match?.[2]?.length ?? 0;
		expect(omitted + kept).toBe(500);
	});

	test("putBlob succeeds on 2xx and 400 already-exists, fails on other errors or throws", async () => {
		const body = new TextEncoder().encode("log");
		const okFetch: FetchLike = vi.fn(() =>
			Promise.resolve(new Response(null, { status: 200 })),
		);
		expect(await putBlob("https://blob.test/u", body, okFetch, 5000)).toBe(
			true,
		);

		const existsFetch: FetchLike = vi.fn(() =>
			Promise.resolve(new Response("Blob already exists", { status: 400 })),
		);
		expect(await putBlob("https://blob.test/u", body, existsFetch, 5000)).toBe(
			true,
		);

		const badFetch: FetchLike = vi.fn(() =>
			Promise.resolve(new Response("bad request", { status: 400 })),
		);
		expect(await putBlob("https://blob.test/u", body, badFetch, 5000)).toBe(
			false,
		);

		const throwFetch: FetchLike = vi.fn(() =>
			Promise.reject(new Error("network down")),
		);
		expect(await putBlob("https://blob.test/u", body, throwFetch, 5000)).toBe(
			false,
		);
	});

	test("error predicates and describeError classify ORPC and plain errors", () => {
		const unauth = new ORPCError("UNAUTHENTICATED", {
			status: 401,
			message: "expired",
		});
		const missingApp = new ORPCError("PRECONDITION_FAILED", {
			status: 412,
			message: "install app",
		});
		expect(isUnauthenticatedError(unauth)).toBe(true);
		expect(isUnauthenticatedError(missingApp)).toBe(false);
		expect(isMissingAppError(missingApp)).toBe(true);
		expect(isMissingAppError(unauth)).toBe(false);
		expect(describeError(unauth)).toBe("expired");
		expect(describeError(new Error("boom"))).toBe("boom");
		expect(describeError("raw")).toBe("raw");
	});

	test("classifyCloudError classifies 412, 401, and generic upload failures", () => {
		const missing = classifyCloudError(
			new ORPCError("PRECONDITION_FAILED", { status: 412 }),
		);
		expect(missing).toBeInstanceOf(CloudStoreError);
		expect(missing.code).toBe("missing_app");

		const unauth = classifyCloudError(
			new ORPCError("UNAUTHENTICATED", { status: 401 }),
		);
		expect(unauth.code).toBe("unauthenticated");
		expect(unauth.message).toContain("lapdog login expired");

		const generic = classifyCloudError(
			new Error("offline"),
			"it is in .git/lapdog/attachments/run/abc/output.log",
		);
		expect(generic.code).toBe("upload_failed");
		expect(generic.message).toBe("offline");
		expect(generic.localLocation).toBe(
			"it is in .git/lapdog/attachments/run/abc/output.log",
		);
	});

	test("resolveUploadContext throws not_authenticated when unauthenticated and builds context when authenticated", async () => {
		await expect(
			resolveUploadContext("org/repo", {
				apiUrl: "https://cloud.test",
				resolveToken: () => Promise.resolve(null),
			}),
		).rejects.toMatchObject({ code: "not_authenticated" });

		const ctx = await resolveUploadContext("org/repo", {
			apiUrl: "https://cloud.test",
			requireApp: false,
			resolveToken: () => Promise.resolve({ token: "tok", source: "env" }),
		});
		expect(ctx.client).toBeDefined();
	});
});
