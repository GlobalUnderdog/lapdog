import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	allOutput,
	installGitShim,
	makeRepo,
	readIfPresent,
	runChecks,
	type runCli,
} from "./cli-helpers.ts";

describe("lapdog CLI contract: logs, reuse, and --only", () => {
	test("prints passed, failed, timeout, previews, full log, totals, and writes logs", async () => {
		const config =
			"timeout: 1\nchecks:\n  - name: pass\n    command: echo passed\n  - name: fail\n    command: >-\n      node -e \"process.stdout.write('short failure'); process.exit(3)\"\n  - name: timeout\n    command: sleep 5\n";
		const repo = await makeRepo(config);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-post-")),
			"posts.log",
		);
		const result = runChecks(repo, [], { GH_POST_LOG: postLog });
		expect(result.status).toBe(1);
		expect(result.stdout.split("\n")).toContain("pass     passed   1s");
		expect(result.stdout.split("\n")).toContain("fail     failed   1s  exit 3");
		expect(result.stdout.split("\n")).toContain(
			"timeout  failed   1s  timeout",
		);
		expect(result.stdout).toContain("timeout");
		expect(result.stdout).toContain("fail output:\nshort failure");
		expect(result.stdout).not.toContain("fail output (last 1,500");
		expect(result.stdout.indexOf("fail output:")).toBeLessThan(
			result.stdout.indexOf("Commit Status"),
		);
		const path = result.stdout.match(/full log: (.+\/fail\.log)/)?.[1] ?? "";
		expect(path).toMatch(
			/^\.git\/lapdog\/attachments\/checks\/[^/]+\/fail.log$/,
		);
		expect(await readFile(join(repo.dir, path), "utf8")).toContain(
			"short failure",
		);
		expect(result.stdout).toContain(
			`posted 3 Commit Statuses to ${repo.remote.replace(/\.git$/, "")} ${repo.sha.slice(0, 7)}; 2 of 3 Checks failed`,
		);
		const posts = await readFile(postLog, "utf8");
		expect(posts).toContain("description=passed in 1s");
		expect(posts).toContain("description=failed in 1s (exit 3)");
		expect(posts).toContain("description=failed in 1s (timeout)");
		const long = await makeRepo(
			"checks:\n  - name: unit\n    command: >-\n      node -e \"process.stdout.write('x'.repeat(1596)+'TAIL'); process.exit(1)\"\n",
		);
		const longResult = runChecks(long);
		expect(longResult.status).toBe(1);
		expect(longResult.stdout).toContain(
			"unit output (last 1,500 of 1600 chars):",
		);
		expect(longResult.stdout).toContain("TAIL");
		expect(longResult.stdout).not.toContain("output:\nx");
	});

	test("reuses stored passes, force reruns, and handles all-skipped totals", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: unit\n    command: "echo ran"\n  - name: other\n    command: "echo other"\n',
		);
		expect(runChecks(repo, ["--only", "unit"]).status).toBe(0);
		let result = runChecks(repo, []);
		expect(result.status).toBe(0);
		expect(result.stdout).toMatch(/^unit +passed.*reused/m);
		expect(result.stdout).toContain(
			`posted 1 Commit Status to ${repo.remote.replace(/\.git$/, "")} ${repo.sha.slice(0, 7)}; all 2 Checks passed`,
		);
		result = runChecks(repo, []);
		if (result.status !== 0)
			throw new Error(`all skipped failed: ${result.stderr} ${result.stdout}`);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain(
			`0 Checks run on ${repo.sha.slice(0, 7)}; 2 passed. --force runs them again`,
		);
		result = runChecks(repo, ["--force"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("posted 2 Commit Statuses");
	});

	test("reuses a stored failure and its log without reading GitHub statuses", async () => {
		const repo = await makeRepo(
			"checks:\n  - name: unit\n    command: echo failed-test-output && exit 7\n  - name: build\n    command: echo built\n    depends_on: [unit]\n",
		);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-reuse-"));
		const api = join(dir, "api"),
			posts = join(dir, "posts");
		expect(runChecks(repo, [], { GH_API_LOG: api }).status).toBe(1);
		const second = runChecks(repo, [], { GH_API_LOG: api, GH_POST_LOG: posts });
		expect(second.status).toBe(1);
		expect(second.stdout).toMatch(/unit +failed.*reused/);
		expect(second.stdout).toContain("failed-test-output");
		expect(second.stdout).toContain("blocked  depends on unit, reused");
		expect(await readIfPresent(posts)).toBe("");
		expect(await readIfPresent(api)).not.toContain(
			`commits/${repo.sha}/status`,
		);
	});
	test("a failed signed-in read runs Checks even with a local pass and warns on failed upload", async () => {
		const repo = await makeRepo();
		expect(runChecks(repo).status).toBe(0);
		const result = runChecks(repo, [], {
			LAPDOG_API_URL: "http://127.0.0.1:1",
			LAPDOG_TOKEN: "test",
		});
		expect(result.status, result.stderr).toBe(0);
		expect(result.stderr).toContain("could not read earlier results");
		expect(result.stderr).toContain("running unit");
		expect(result.stderr).toContain("results not uploaded");
		expect(result.stdout).not.toContain("reused");
	});
	test("MC-06: --only runs and posts only the named Checks plus their dependencies", async () => {
		const config =
			'checks:\n  - name: one\n    command: "echo ran-one >> $TRACE"\n  - name: two\n    command: "echo ran-two >> $TRACE"\n  - name: three\n    command: "echo ran-three >> $TRACE"\n';
		const repo = await makeRepo(config);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-mc06-"));
		const trace = join(dir, "trace.log");
		const postLog = join(dir, "posts.log");
		const result = runChecks(repo, ["--only", "two"], {
			TRACE: trace,
			GH_POST_LOG: postLog,
		});
		expect(result.status).toBe(0);
		// Only the named Check gets a line; the rest are absent (invariant 1).
		expect(result.stdout).toContain("two  passed");
		expect(result.stdout).not.toContain("one");
		expect(result.stdout).not.toContain("three");
		// Invariant 3: a not-selected Check posts nothing, so the status from
		// an earlier Run stands — no pending and no result for one or three.
		const posts = await readFile(postLog, "utf8");
		expect(posts).toContain("state=pending -f context=lapdog/two");
		expect(posts).toContain("state=success -f context=lapdog/two");
		expect(posts).not.toContain("lapdog/one");
		expect(posts).not.toContain("lapdog/three");
		const traceText = await readFile(trace, "utf8");
		expect(traceText).toContain("ran-two");
		expect(traceText).not.toContain("ran-one");
		expect(traceText).not.toContain("ran-three");
	});

	test("MC-07: unknown --only name exits 2 with the exact error listing valid names", async () => {
		const config =
			"checks:\n  - name: lint\n    command: echo lint\n  - name: audit\n    command: echo audit\n  - name: verify\n    command: echo verify\n  - name: build\n    command: echo build\n  - name: browser-smoke\n    command: echo smoke\n";
		const repo = await makeRepo(config);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-mc07-")),
			"posts.log",
		);
		const result = runChecks(repo, ["--only", "verfy"], {
			GH_POST_LOG: postLog,
		});
		expect(result.status).toBe(2);
		expect(result.stderr.trim()).toBe(
			'error: unknown Check "verfy" for --only; Checks: lint, audit, verify, build, browser-smoke',
		);
		// Refused to start: nothing pushed, run, or posted.
		expect(allOutput(result)).not.toContain("pushed");
		expect(await readIfPresent(postLog)).toBe("");
	});

	test("MC-08: --only and --force combine; named Checks rerun", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: unit\n    command: "echo ran-unit >> $TRACE"\n  - name: other\n    command: "echo ran-other >> $TRACE"\n',
		);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-mc08-"));
		const trace = join(dir, "trace.log");
		const postLog = join(dir, "posts.log");
		expect(runChecks(repo, [], { TRACE: join(dir, "seed") }).status).toBe(0);
		const result = runChecks(repo, ["--only", "unit", "--force"], {
			TRACE: trace,
			GH_POST_LOG: postLog,
		});
		expect(result.status).toBe(0);
		// --force bypasses the already-passed skip for the named Check only.
		expect(result.stdout).toContain("unit  passed");
		expect(result.stdout).not.toContain("skipped");
		const traceText = await readFile(trace, "utf8");
		expect(traceText).toContain("ran-unit");
		expect(traceText).not.toContain("ran-other");
		const posts = await readFile(postLog, "utf8");
		expect(posts).toContain("state=success -f context=lapdog/unit");
		expect(posts).not.toContain("lapdog/other");
	});

	test("MC-09: every named Check already passed prints the zero-Checks line and exits 0", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: unit\n    command: "echo ran-unit"\n  - name: other\n    command: "echo ran-other"\n',
		);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-mc09-")),
			"posts.log",
		);
		expect(runChecks(repo).status).toBe(0);
		const result = runChecks(repo, ["--only", "unit,other"], {
			GH_POST_LOG: postLog,
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toContain(
			`0 Checks run on ${repo.sha.slice(0, 7)}; 2 passed. --force runs them again`,
		);
		expect(await readIfPresent(postLog)).toBe("");
	});

	test("MC-10: a positional argument is still an error", async () => {
		const repo = await makeRepo();
		const result = runChecks(repo, ["unit"]);
		expect(result.status).toBe(2);
		expect(result.stderr.trim()).toBe(
			"error: too many arguments for 'checks'. Expected 0 arguments but got 1: unit.",
		);
	});

	test("MC-39: the totals and posted-statuses lines count the selected closure, not the full config", async () => {
		const repo = await makeRepo(
			"checks:\n  - name: pass\n    command: echo ok\n  - name: fail\n    command: exit 3\n  - name: other\n    command: echo other\n",
		);
		expect(runChecks(repo, ["--only", "pass"]).status).toBe(0);
		const result = runChecks(repo, ["--only", "fail,pass"]);
		expect(result.status).toBe(1);
		expect(result.stdout).toMatch(/^pass +passed.*reused/m);
		expect(result.stdout).toContain("fail  failed   1s  exit 3");
		expect(result.stdout).not.toContain("other");
		// The denominator is the selection (2), never the config (3), and one
		// post reads in the singular.
		expect(result.stdout).toContain(
			`posted 1 Commit Status to ${repo.remote.replace(/\.git$/, "")} ${repo.sha.slice(0, 7)}; 1 of 2 Checks failed`,
		);
		expect(result.stdout).not.toContain("1 of 3");
	});

	test("--only parsing edges: trimmed names, duplicate names, missing value, = form, repeated flags are last-wins", {
		timeout: 15000,
	}, async () => {
		const config =
			'checks:\n  - name: lint\n    command: "echo ran-lint >> $TRACE"\n  - name: unit\n    command: "echo ran-unit >> $TRACE"\n  - name: other\n    command: "echo ran-other >> $TRACE"\n';
		type Edge = {
			label: string;
			args: string[];
			seed?: boolean;
			assert: (context: {
				result: ReturnType<typeof runCli>;
				label: string;
				sha: string;
				posts: string;
				trace: string;
			}) => void;
		};
		const cases: Edge[] = [
			{
				label: "whitespace around names is trimmed",
				args: ["--only", "lint, unit"],
				assert: ({ result, label, posts, trace }) => {
					expect(result.status, label).toBe(0);
					expect(result.stdout, label).toContain("lint  passed");
					expect(result.stdout, label).toContain("unit  passed");
					expect(posts, label).toContain("context=lapdog/lint");
					expect(posts, label).toContain("context=lapdog/unit");
					expect(trace, label).toContain("ran-lint");
					expect(trace, label).toContain("ran-unit");
				},
			},
			{
				label:
					"duplicate names run and post a Check once, with the unique selection as denominator",
				args: ["--only", "unit,unit"],
				assert: ({ result, label, posts, trace }) => {
					expect(result.status, label).toBe(0);
					expect(result.stdout, label).toContain("unit  passed");
					expect(posts.match(/context=lapdog\/unit/g), label).toHaveLength(2); // one pending, one result — never two Runs
					expect(posts.match(/state=pending/g), label).toHaveLength(1);
					expect(posts.match(/state=success/g), label).toHaveLength(1);
					expect(trace.match(/ran-unit/g), label).toHaveLength(1);
					expect(result.stdout, label).toContain("all 1 Checks passed");
					expect(result.stdout, label).not.toContain("other");
				},
			},
			{
				label: "the all-already-passed count uses the unique selection",
				args: ["--only", "unit,unit"],
				seed: true,
				assert: ({ result, label, sha, posts, trace }) => {
					expect(result.status, label).toBe(0);
					expect(result.stdout, label).toContain(
						`0 Checks run on ${sha.slice(0, 7)}; 1 passed. --force runs them again`,
					);
					expect(result.stdout, label).not.toContain("all 2");
					expect(posts, label).toBe("");
					expect(trace, label).toBe("");
				},
			},
			{
				// Pinned deliberately: a repeated --only is last-wins, matching
				// how a repeated --jobs value behaves.
				label: "a repeated --only flag is last-wins",
				args: ["--only", "lint", "--only", "unit"],
				assert: ({ result, label, posts, trace }) => {
					expect(result.status, label).toBe(0);
					expect(result.stdout, label).toContain("unit  passed");
					expect(result.stdout, label).not.toContain("lint");
					expect(result.stdout, label).not.toContain("other");
					expect(posts, label).toContain("context=lapdog/unit");
					expect(posts, label).not.toContain("lapdog/lint");
					expect(posts, label).not.toContain("lapdog/other");
					expect(trace, label).toContain("ran-unit");
					expect(trace, label).not.toContain("ran-lint");
				},
			},
			{
				label: "a missing value is an unknown Check error",
				args: ["--only"],
				assert: ({ result, label, posts }) => {
					expect(result.status, label).toBe(2);
					expect(result.stderr.trim(), label).toBe(
						'error: unknown Check "" for --only; Checks: lint, unit, other',
					);
					expect(posts, label).toBe("");
				},
			},
			{
				label: "the equals form selects the named Check",
				args: ["--only=unit"],
				assert: ({ result, label, posts }) => {
					expect(result.status, label).toBe(0);
					expect(result.stdout, label).toContain("unit  passed");
					expect(posts, label).toContain("context=lapdog/unit");
					expect(posts, label).not.toContain("lapdog/lint");
					expect(posts, label).not.toContain("lapdog/other");
				},
			},
		];
		for (const { label, args, seed, assert } of cases) {
			const repo = await makeRepo(config);
			const dir = await mkdtemp(join(tmpdir(), "lapdog-only-edge-"));
			const trace = join(dir, "trace.log");
			const postLog = join(dir, "posts.log");
			if (seed)
				expect(runChecks(repo, args, { TRACE: `${trace}.seed` }).status).toBe(
					0,
				);
			const result = runChecks(repo, args, {
				TRACE: trace,
				GH_POST_LOG: postLog,
			});
			await assert({
				result,
				label,
				sha: repo.sha,
				posts: await readIfPresent(postLog),
				trace: await readIfPresent(trace),
			});
		}
	});

	test("an invalid config surfaces before --only validation, with nothing pushed or posted", async () => {
		const repo = await makeRepo("checks:\n  - name: unit\n    timeout: 2\n");
		await installGitShim(repo, "record-push");
		const dir = await mkdtemp(join(tmpdir(), "lapdog-only-order-"));
		const pushLog = join(dir, "push.log");
		const postLog = join(dir, "posts.log");
		const result = runChecks(repo, ["--only", "verfy"], {
			NO_PUSH_LOG: pushLog,
			GH_POST_LOG: postLog,
		});
		expect(result.status).toBe(1);
		// The config error wins: exit 1, and validateOnly's message never ran.
		expect(result.stderr.trim()).toBe(
			"error: lapdog.yml is invalid\nchecks[0].command: has no command; add one, e.g. command: pnpm test",
		);
		expect(result.stderr).not.toContain("--only");
		expect(await readIfPresent(pushLog)).toBe("");
		expect(await readIfPresent(postLog)).toBe("");
	});
});
