import { expect, test } from "vitest";
import { latestFromStore, parseFinalStatus } from "./status.js";

test("stored Checks retain provenance and blocked and path-skipped outcomes", () => {
	const createdAt = "2026-12-18T10:00:00.000Z";
	const latest = latestFromStore([
		{
			name: "build",
			createdAt,
			uploader: "sam",
			post: {
				context: "lapdog/build",
				state: "failure",
				description: "not run; depends on lint, test",
			},
		},
		{
			name: "docs",
			post: {
				context: "lapdog/docs",
				state: "success",
				description: "no matching changes",
			},
		},
	]);
	const build = latest.get("lapdog/build");
	const docs = latest.get("lapdog/docs");
	expect(build).toMatchObject({
		createdAt,
		creator: "sam",
		state: "failure",
		description: "not run; depends on lint, test",
	});
	expect(build && parseFinalStatus(build)).toEqual({
		status: "blocked",
		blockedOn: ["lint", "test"],
	});
	expect(docs && parseFinalStatus(docs)).toEqual({ status: "path-skipped" });
});
