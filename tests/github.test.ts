import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GitHubStatuses } from "../src/github.js";
import type { StatusPost } from "../src/outcome.js";
import { command } from "../src/proc.js";

vi.mock("../src/git.js", () => ({
	isGitHubOrigin: async () => true,
	repoSlug: async () => "owner/repo",
}));
vi.mock("../src/proc.js", () => ({ command: vi.fn() }));

const post: StatusPost = {
	context: "local-ci/unit",
	state: "success",
	description: "passed in 1s",
};

beforeEach(() => {
	for (const key of Object.keys(process.env)) {
		if (/^(https?|all)_proxy$/i.test(key)) vi.stubEnv(key, undefined);
	}
	vi.stubEnv("GH_HOST", undefined);
	vi.stubEnv("GH_CONFIG_DIR", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.resetAllMocks();
	vi.restoreAllMocks();
});

test("uses the preflight token for status reads and writes on github.com", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ statuses: [post, { ...post, state: "pending" }] }),
		)
		.mockResolvedValueOnce(Response.json({}, { status: 201 }));
	vi.stubGlobal("fetch", fetch);
	const github = new GitHubStatuses("fixture-token");

	expect(await github.statuses("sha")).toEqual(
		new Map([
			[post.context, { state: post.state, description: post.description }],
		]),
	);
	expect(await github.postStatus(post, "sha")).toBe(true);
	expect(fetch).toHaveBeenNthCalledWith(
		1,
		"https://api.github.com/repos/owner/repo/commits/sha/status?per_page=100",
		expect.objectContaining({ method: "GET" }),
	);
	expect(fetch).toHaveBeenNthCalledWith(
		2,
		"https://api.github.com/repos/owner/repo/statuses/sha",
		expect.objectContaining({
			method: "POST",
			headers: expect.objectContaining({
				Authorization: "Bearer fixture-token",
			}),
			body: JSON.stringify(post),
			redirect: "error",
		}),
	);
	expect(command).not.toHaveBeenCalled();
});

test.each(["timeout", "shutdown"])(
	"cancels a fetch write on %s without retrying through gh",
	async (mode) => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(Response.json({ statuses: [] }));
		fetch.mockImplementationOnce((_url, init) => {
			const signal = init?.signal;
			return new Promise<Response>((_resolve, reject) => {
				signal?.addEventListener("abort", () => reject(signal.reason), {
					once: true,
				});
			});
		});
		vi.stubGlobal("fetch", fetch);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const github = new GitHubStatuses("fixture-token");
		await github.statuses("sha");

		// Abort only after the request has started.
		const posted = github.postStatus(
			post,
			"sha",
			mode === "timeout" ? 20 : 10_000,
		);
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
		if (mode === "shutdown") github.abort();

		expect(await posted).toBe(false);
		expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
		expect(command).not.toHaveBeenCalled();
	},
);

test.each(["enterprise host", "rejected token"])(
	"uses gh for status reads and writes with a %s",
	async (mode) => {
		if (mode === "enterprise host") vi.stubEnv("GH_HOST", "github.example.com");
		const fetch = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
		vi.stubGlobal("fetch", fetch);
		vi.mocked(command).mockResolvedValue({ stdout: "{}", stderr: "" });
		const github = new GitHubStatuses("fixture-token");

		await github.statuses("sha");
		expect(await github.postStatus(post, "sha")).toBe(true);
		expect(fetch).toHaveBeenCalledTimes(mode === "enterprise host" ? 0 : 1);
		expect(command).toHaveBeenCalledTimes(2);
	},
);
