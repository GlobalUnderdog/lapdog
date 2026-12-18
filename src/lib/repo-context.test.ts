import { expect, test } from "vitest";
import { parseGitHubRemote } from "./repo-context.js";

test.each([
	"https://github.com/example/Lapdog.git",
	"ssh://git@github.com/example/Lapdog",
	"git@github.com:example/Lapdog.git",
])("recognizes the GitHub owner and repository in %s", (remote) => {
	expect(parseGitHubRemote(remote)).toEqual({
		owner: "example",
		name: "Lapdog",
	});
});

test.each([
	"https://notgithub.com/example/Lapdog.git",
	"https://github.com.example.org/example/Lapdog",
	"https://example.org/github.com/example/Lapdog",
	"/tmp/lapdog.git",
])("rejects a non-GitHub origin %s", (remote) => {
	expect(() => parseGitHubRemote(remote)).toThrow(
		"origin is not a GitHub remote",
	);
});
