import { expect, test } from "vitest";
import type { CheckOutcome } from "../core/outcomes.js";
import type { StoredCheck } from "../core/store.js";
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
		latest: new Map(
			scenario.passed?.map((name) => [
				name,
				{ name, outcome: { status: "passed", durationMs: 1000 } },
			]),
		),
		changed: scenario.changed,
	});

	expect(plan.selected.map((check) => check.name)).toEqual(scenario.selected);
	expect(plan.run.map((check) => check.name)).toEqual(scenario.run);
	expect(
		plan.skipped
			.filter((result) => result.status === "reused")
			.map((result) => result.check.name),
	).toEqual(scenario.alreadyPassed ?? []);
	expect(
		plan.skipped
			.filter((result) => result.status === "path-skipped")
			.map((result) => result.check.name),
	).toEqual(scenario.pathSkipped ?? []);
});

test.each<CheckOutcome>([
	{ status: "failed", durationMs: 2000, exitCode: 17 },
	{ status: "timed-out", durationMs: 3000, incomplete: false },
	{ status: "timed-out", durationMs: 3000, incomplete: true },
	{ status: "path-skipped" },
	{ status: "error", durationMs: 1000, reason: "act exited without a result" },
])("reuses $status only when final", (outcome) => {
	const expected =
		outcome.status !== "error" &&
		(outcome.status !== "timed-out" || !outcome.incomplete);
	const plan = planRun(checks, {
		only: ["lint"],
		force: false,
		changed: [],
		latest: new Map([["lint", { name: "lint", outcome }]]),
	});
	if (expected)
		expect(plan.skipped[0]).toMatchObject({
			status: "reused",
			stored: { outcome },
		});
	else expect(plan.skipped).toEqual([]);
	expect(plan.run.map(({ name }) => name)).toEqual(expected ? [] : ["lint"]);
});

test.each([
	[{ status: "failed", durationMs: 1000, exitCode: 1 }, []],
	[{ status: "timed-out", durationMs: 1000, incomplete: false }, []],
	[{ status: "passed", durationMs: 1000 }, ["app", "bundle", "compile"]],
	[undefined, ["app", "bundle", "compile"]],
] as const)(
	"reconsiders a chain of blocked Checks when the root is %s",
	(outcome, run) => {
		const latest = new Map<string, StoredCheck>([
			[
				"app",
				{ name: "app", outcome: { status: "blocked", blockedOn: ["bundle"] } },
			],
			[
				"bundle",
				{
					name: "bundle",
					outcome: { status: "blocked", blockedOn: ["compile"] },
				},
			],
		]);
		if (outcome) latest.set("compile", { name: "compile", outcome });
		const plan = planRun(checks, {
			only: ["app"],
			force: false,
			changed: undefined,
			latest,
		});
		expect(plan.run.map(({ name }) => name)).toEqual(run);
		expect(plan.skipped).toHaveLength(3 - run.length);
	},
);

test("force keeps an existing path-skipped result when the filter still excludes it", () => {
	const plan = planRun(checks, {
		only: ["docs"],
		force: true,
		changed: [],
		latest: new Map([
			["docs", { name: "docs", outcome: { status: "path-skipped" } }],
		]),
	});
	expect(plan.run).toEqual([]);
	expect(plan.skipped[0]?.status).toBe("reused");
});
