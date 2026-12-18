import { expect, test } from "vitest";
import { checkStatus } from "../core/status.js";
import { ConfigSchema } from "../lib/check-config.js";
import type { PostedResult } from "./checks.js";
import { outcome, postingOutcome, shutdownPosts } from "./outcome.js";
import { planRun } from "./plan.js";

// biome-ignore lint/security/noSecrets: deterministic test fixture, not a credential
const sha = "abcdef1234567890";
const { checks } = ConfigSchema.parse({
	checks: [
		{ name: "build", command: "build" },
		{ name: "lint", command: "lint" },
		{ name: "docs", command: "docs", run_if_changed: ["docs/**"] },
	],
});
const [build, lint, docs] = checks;

test.each([
	{
		rule: "a passing Check posts success",
		result: { status: "passed" },
		state: "success",
		description: "passed in 2s",
		exitCode: 0,
	},
	{
		rule: "a failed Check posts its exit code",
		result: { status: "failed", code: 2 },
		state: "failure",
		description: "failed in 2s (exit 2)",
		exitCode: 1,
	},
	{
		rule: "a timed-out Check posts a timeout",
		result: { status: "failed", timedOut: true },
		state: "failure",
		description: "failed in 2s (timeout)",
		exitCode: 1,
	},
	{
		rule: "an incomplete workflow timeout posts an error",
		result: { status: "error", timedOut: true },
		state: "error",
		description: "timed out in 2s",
		exitCode: 1,
	},
	{
		rule: "a blocked Check posts every direct blocker as a failure",
		result: { status: "blocked", blockedOn: ["lint", "docs"] },
		state: "failure",
		description: "not run; depends on lint, docs",
		exitCode: 1,
	},
] satisfies {
	rule: string;
	result: Omit<PostedResult, "check" | "duration">;
	state: string;
	description: string;
	exitCode: number;
}[])("$rule", (scenario) => {
	const plan = planRun(checks, {
		only: ["build"],
		force: false,
		latest: new Map(),
		changed: [],
	});
	const report = outcome(
		plan,
		[{ check: build, duration: 2, ...scenario.result }],
		sha,
	);

	expect(
		report.checks.map(({ name, outcome }) => checkStatus(name, outcome)),
	).toEqual([
		{
			context: "lapdog/build",
			state: scenario.state,
			description: scenario.description,
		},
	]);
	expect(report.exitCode).toBe(scenario.exitCode);
});

test("an all-already-passed selection has a zero-run message and no posts", () => {
	const plan = planRun(checks, {
		only: ["lint"],
		force: false,
		latest: new Map([
			[
				"lint",
				{ name: "lint", outcome: { status: "passed", durationMs: 1000 } },
			],
		]),
		changed: [],
	});

	const report = outcome(plan, [], sha);

	expect(
		report.checks.map(({ name, outcome }) => checkStatus(name, outcome)),
	).toEqual([]);
	expect(report.message).toBe(
		"0 Checks run on abcdef1; 1 passed. --force runs them again",
	);
	expect(report.exitCode).toBe(0);
});

test("an all-path-skipped selection posts success without the zero-run message", () => {
	const plan = planRun(checks, {
		only: ["docs"],
		force: false,
		latest: new Map(),
		changed: ["src/index.ts"],
	});

	const report = outcome(plan, [], sha);

	expect(
		report.checks.map(({ name, outcome }) => checkStatus(name, outcome)),
	).toEqual([
		{
			context: "lapdog/docs",
			state: "success",
			description: "no matching changes",
		},
	]);
	expect(report.message).toBeUndefined();
	expect(report.exitCode).toBe(0);
});

test("the report uses config order and posts path skips before completed Checks", () => {
	const plan = planRun(checks, {
		force: false,
		latest: new Map(),
		changed: [],
	});
	const report = outcome(
		plan,
		[
			{ check: lint, status: "passed", duration: 1 },
			{ check: build, status: "failed", duration: 2, code: 1 },
		],
		sha,
	);

	expect(report.results.map((result) => result.check.name)).toEqual([
		"build",
		"lint",
		"docs",
	]);
	expect(report.checks.map((check) => check.name)).toEqual([
		"docs",
		"build",
		"lint",
	]);
	expect(
		postingOutcome(report, "sam/parser", sha, {
			posted: 2,
			pendingFailures: 0,
			finalFailures: 1,
		}),
	).toEqual({
		message:
			"\nposted 2 Commit Statuses to sam/parser abcdef1; 1 of 3 Checks failed",
		exitCode: 1,
	});
});

test.each([
	{
		rule: "a successful post reports the selected total",
		posted: 1,
		pendingFailures: 0,
		finalFailures: 0,
		exitCode: 0,
		message:
			"\nposted 1 Commit Status to sam/parser abcdef1; all 1 Checks passed",
	},
	{
		rule: "a failed pending post fails a passing Run",
		posted: 1,
		pendingFailures: 1,
		finalFailures: 0,
		exitCode: 1,
		message:
			"\nposted 1 Commit Status to sam/parser abcdef1; all 1 Checks passed",
	},
	{
		rule: "when every final post fails there is no posted-status message",
		posted: 0,
		pendingFailures: 0,
		finalFailures: 1,
		exitCode: 1,
		message: undefined,
	},
])("$rule", ({ exitCode, message, ...posting }) => {
	const plan = planRun(checks, {
		only: ["lint"],
		force: false,
		latest: new Map(),
		changed: [],
	});
	const report = outcome(
		plan,
		[{ check: lint, status: "passed", duration: 1 }],
		sha,
	);

	expect(postingOutcome(report, "sam/parser", sha, posting)).toEqual({
		exitCode,
		message,
	});
});

test("shutdown posts only recorded completions and successfully announced unfinished Checks", () => {
	const completed = new Map<string, PostedResult>([
		["build", { check: build, status: "passed", duration: 2 }],
	]);
	const pending = new Set(["lapdog/build", "lapdog/lint"]);

	expect(shutdownPosts([build, lint, docs], completed, pending)).toEqual([
		{
			context: "lapdog/build",
			state: "success",
			description: "passed in 2s",
		},
		{ context: "lapdog/lint", state: "error", description: "interrupted" },
	]);
});

test("shutdown can post a completed Check even if its pending post failed", () => {
	const completed = new Map<string, PostedResult>([
		["build", { check: build, status: "failed", duration: 3, code: 2 }],
	]);

	expect(shutdownPosts([build], completed, new Set())).toEqual([
		{
			context: "lapdog/build",
			state: "failure",
			description: "failed in 3s (exit 2)",
		},
	]);
});

test("not-run jobs appear in postingOutcome summary without posting Commit Statuses or failing exit code", () => {
	const plan = planRun(checks, {
		only: ["lint"],
		force: false,
		latest: new Map(),
		changed: [],
	});
	const notRun = [
		{ job: "ci.yml/e2e", jobId: "e2e", reason: "needs secret DATABASE_URL" },
		{ job: "ci.yml/mac", jobId: "mac", reason: "runs-on macos-latest" },
	];
	const report = outcome(
		plan,
		[{ check: lint, status: "passed", duration: 1 }],
		sha,
		notRun,
	);
	expect(report.checks).toHaveLength(1);
	expect(report.exitCode).toBe(0);
	expect(report.notRunCount).toBe(2);
	expect(
		postingOutcome(report, "rin/parser", sha, {
			posted: 1,
			pendingFailures: 0,
			finalFailures: 0,
		}),
	).toEqual({
		exitCode: 0,
		message:
			"\nposted 1 Commit Status to rin/parser abcdef1; all 1 Checks passed, 2 not run",
	});
});

test("workflow with only not-run jobs exits 0 with no Commit Statuses", () => {
	const plan = planRun([], {
		force: false,
		latest: new Map(),
		changed: [],
	});
	const report = outcome(plan, [], sha, [
		{ job: "ci.yml/mac", jobId: "mac", reason: "runs-on macos-latest" },
	]);
	expect(
		report.checks.map(({ name, outcome }) => checkStatus(name, outcome)),
	).toEqual([]);
	expect(report.exitCode).toBe(0);
	expect(report.message).toBe("0 Checks run on abcdef1; 1 not run");
});
