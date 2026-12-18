vi.mock("../lib/clis/gh.js", () => ({ isPublic: async () => true }));

import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_IMAGE_BYTES, variants } from "../core/records.js";
import { uploadScreens } from "./upload.js";

const url = "https://cloud.test/screens/abc";
const record = {
	repo: "example/web",
	branch: "feature",
	baseSha: "a".repeat(40),
	headSha: "b".repeat(40),
};
const results = ["one", "two"].map((id) => ({
	id,
	title: "Button",
	name: id,
	status: "changed" as const,
	images: variants.map((variant) => ({
		file: variant,
		variant,
		githubUrl:
			variant === "after"
				? "https://github.com/user-attachments/assets/abc"
				: undefined,
	})),
}));
const uploads = results.flatMap(({ id: storyId }) =>
	variants.map((variant) => ({
		attachmentKey: `${storyId}/${variant}`,
		uploadUrl: `https://blob.test/${storyId}/${variant}`,
	})),
);
const deps = {
	apiUrl: "https://cloud.test",
	resolveToken: async () => ({ token: "token", source: "env" as const }),
	stderr: vi.fn(),
	stdout: vi.fn(),
};
let outDir: string;
beforeEach(async () => {
	vi.clearAllMocks();
	outDir = await mkdtemp(join(tmpdir(), "screens-"));
	for (const { file } of results[0].images)
		await writeFile(join(outDir, file), file);
});
afterEach(async () => {
	await rm(outDir, { recursive: true, force: true });
});

test("logged out throws not_authenticated and --no-upload skips all requests", async () => {
	const fetchImpl = vi.fn();
	const resolveToken = vi.fn(async () => null);
	await expect(
		uploadScreens(
			{ ...record, outDir, results, noUpload: false },
			{ ...deps, resolveToken, fetchImpl },
		),
	).rejects.toMatchObject({ code: "not_authenticated" });
	await uploadScreens(
		{ ...record, outDir, results, noUpload: true },
		{ ...deps, resolveToken, fetchImpl },
	);
	expect(resolveToken).toHaveBeenCalledTimes(1);
	expect(fetchImpl).not.toHaveBeenCalled();
	expect(deps.stderr).not.toHaveBeenCalled();
});

test("uploads four PNGs at a time, accepts existing blobs and finalizes after failures", async () => {
	let active = 0,
		peak = 0,
		payload: unknown;
	const puts: Request[] = [];
	const fetchImpl: typeof fetch = async (input, init) => {
		const req = input instanceof Request ? input : new Request(input, init);
		if (req.method === "PUT") {
			puts.push(req);
			peak = Math.max(peak, ++active);
			await new Promise((resolve) => setTimeout(resolve, 20));
			active--;
			if (req.url.endsWith("one/diff"))
				return new Response("already exists", { status: 400 });
			return new Response(null, {
				status: req.url.endsWith("two/after") ? 500 : 200,
			});
		}
		if (req.url.endsWith("/screens")) {
			payload = await req.json();
			return Response.json({ id: "abc", url, uploads });
		}
		return Response.json({ missing: ["two/after"] });
	};
	await expect(
		uploadScreens({ ...record, results, outDir }, { ...deps, fetchImpl }),
	).rejects.toMatchObject({
		code: "partial_upload",
		recordId: "abc",
		recordUrl: url,
		missing: ["two/after"],
	});
	expect(payload).toEqual({
		...record,
		stories: results.map(({ id, title, name }) => ({
			id,
			title,
			name,
			status: "changed",
			images: {
				githubUrls: { after: "https://github.com/user-attachments/assets/abc" },
				beforeBytes: 6,
				afterBytes: 5,
				diffBytes: 4,
			},
		})),
	});
	expect(peak).toBe(4);
	expect(puts).toHaveLength(6);
	for (const req of puts) {
		expect(req.headers.get("authorization")).toBeNull();
		expect(req.headers.get("content-type")).toBe("image/png");
		expect((await req.text()).toLowerCase()).toBe(req.url.split("/").pop());
	}
	expect(deps.stdout).toHaveBeenCalledWith(`uploaded 5 screenshots: ${url}`);
});

test("skips oversized files and throws upload_failed when finalize fails", async () => {
	await truncate(join(outDir, "diff"), MAX_IMAGE_BYTES + 1);
	let payload: unknown;
	const fetchImpl: typeof fetch = async (input) => {
		if (input instanceof Request && input.url.endsWith("/screens")) {
			payload = await input.json();
			return Response.json({
				id: "abc",
				url,
				uploads: uploads.filter((u) => !u.attachmentKey.endsWith("/diff")),
			});
		}
		return new Response(null, { status: input instanceof Request ? 500 : 200 });
	};
	await expect(
		uploadScreens({ ...record, results, outDir }, { ...deps, fetchImpl }),
	).rejects.toMatchObject({ code: "upload_failed" });
	expect(JSON.stringify(payload)).not.toContain("diffBytes");
	expect(deps.stderr).toHaveBeenCalledWith(expect.stringContaining("10 MB"));
});

test("uploads skipped reports without images", async () => {
	const fetchImpl = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ id: "abc", url, uploads: [] }))
		.mockResolvedValueOnce(Response.json({ missing: [] }));
	await uploadScreens(
		{ ...record, results: [], note: "Skipped", outDir },
		{ ...deps, fetchImpl },
	);
	expect(await fetchImpl.mock.calls[0][0].json()).toEqual({
		...record,
		stories: [],
		note: "Skipped",
	});
	expect(deps.stdout).toHaveBeenCalledWith(`uploaded screens report: ${url}`);
});

test.each([
	[401, "unauthenticated"],
	[500, "upload_failed"],
] as const)(
	"create failure %i throws typed CloudStoreError %s",
	async (status, code) => {
		const fetchImpl = async () =>
			Response.json({ message: "failed" }, { status });
		await expect(
			uploadScreens({ ...record, results, outDir }, { ...deps, fetchImpl }),
		).rejects.toMatchObject({ code });
	},
);
