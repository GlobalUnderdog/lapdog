import { expect, test } from "vitest";
import { ConfigSchema } from "../lib/check-config.js";
import { planRun } from "./plan.js";

const { checks } = ConfigSchema.parse({
	checks: [
		{ name: "app", command: "build app", depends_on: ["bundle"] },
		{ name: "lint", command: "lint" },
		{
			name: "bundle",
			command: "bundle",
			depends_on: ["compile"],
			run_if_changed: ["bundle/**"],
		},
		{ name: "compile", command: "compile" },
		{
			name: "docs",
			command: "build docs",
			run_if_changed: ["docs/**", "!docs/drafts/**", "docs/drafts/index.md"],
		},
	],
});

test.each([
	{
		rule: "--only includes transitive dependencies in config order",
		only: ["app", "app"],
		selected: ["app", "bundle", "compile"],
		run: ["app", "bundle", "compile"],
	},
	{
		rule: "already passed takes precedence over a path mismatch",
		only: ["docs"],
		passed: ["docs"],
		changed: ["src/main.ts"],
		selected: ["docs"],
		run: [],
		alreadyPassed: ["docs"],
	},
	{
		rule: "--force bypasses a previous success and still applies path filters",
		only: ["lint", "docs"],
		force: true,
		passed: ["lint", "docs"],
		changed: ["src/main.ts"],
		selected: ["lint", "docs"],
		run: ["lint"],
		pathSkipped: ["docs"],
	},
	{
		rule: "the last matching glob can exclude a changed file",
		only: ["docs"],
		changed: ["docs/drafts/chapter.md"],
		selected: ["docs"],
		run: [],
		pathSkipped: ["docs"],
	},
	{
		rule: "a later positive glob can reinclude a changed file",
		only: ["docs"],
		changed: ["docs/drafts/chapter.md", "docs/drafts/index.md"],
		selected: ["docs"],
		run: ["docs"],
	},
	{
		rule: "an empty diff skips path-filtered Checks",
		only: ["docs"],
		changed: [],
		selected: ["docs"],
		run: [],
		pathSkipped: ["docs"],
	},
	{
		rule: "an unavailable diff leaves path-filtered Checks eligible",
		selected: ["app", "lint", "bundle", "compile", "docs"],
		run: ["app", "lint", "bundle", "compile", "docs"],
	},
	{
		rule: "required dependencies run despite a path mismatch or a previous pass",
		only: ["app"],
		passed: ["compile"],
		changed: ["src/main.ts"],
		selected: ["app", "bundle", "compile"],
		run: ["app", "bundle", "compile"],
	},
	{
		rule: "a skipped Check stays out of the scheduler even when its dependency runs",
		only: ["bundle"],
		changed: ["src/main.ts"],
		selected: ["bundle", "compile"],
		run: ["compile"],
		pathSkipped: ["bundle"],
	},
])("$rule", (scenario) => {
	const plan = planRun(checks, {
		only: scenario.only,
		force: scenario.force ?? false,
		passed: new Set(scenario.passed?.map((name) => `lapdog/${name}`)),
		changed: scenario.changed,
	});

	expect(plan.selected.map((check) => check.name)).toEqual(scenario.selected);
	expect(plan.run.map((check) => check.name)).toEqual(scenario.run);
	expect(
		plan.skipped
			.filter((result) => result.status === "already-passed")
			.map((result) => result.check.name),
	).toEqual(scenario.alreadyPassed ?? []);
	expect(
		plan.skipped
			.filter((result) => result.status === "path-skipped")
			.map((result) => result.check.name),
	).toEqual(scenario.pathSkipped ?? []);
});
