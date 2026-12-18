import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	git,
	installGitShim,
	makeRepo,
	readIfPresent,
	runChecks,
} from "./cli-helpers.ts";

describe("lapdog CLI contract: status posting and git env", () => {
	test("MC-01: posts a pending Commit Status for every Check about to run, after push, before execution", async () => {
		const config =
			'checks:\n  - name: one\n    command: "echo ran-one >> $TRACE"\n  - name: two\n    command: "echo ran-two >> $TRACE"\n  - name: done\n    command: "echo ran-done >> $TRACE"\n';
		const repo = await makeRepo(config);
		await installGitShim(repo, "trace-push");
		const trace = join(
			await mkdtemp(join(tmpdir(), "lapdog-mc01-")),
			"trace.log",
		);
		// One interleaved log: git push, every Commit Status post, and each
		// Check's first output, so ordering is provable.
		expect(
			runChecks(repo, ["--only", "done"], { TRACE: `${trace}.seed` }).status,
		).toBe(0);
		const result = runChecks(repo, [], {
			TRACE: trace,
			GH_POST_LOG: trace,
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toMatch(/^done +passed.*reused/m);
		const traceText = await readFile(trace, "utf8");
		expect(traceText).toContain(
			"-f state=pending -f context=lapdog/one -f description=running…",
		);
		expect(traceText).toContain(
			"-f state=pending -f context=lapdog/two -f description=running…",
		);
		// No pending for the Check that is not about to run.
		expect(traceText).not.toContain("lapdog/done");
		expect(traceText).not.toContain("ran-done");
		// The push precedes the pending posts, and every pending post precedes
		// its Check's execution.
		expect(traceText.indexOf("PUSH")).toBeLessThan(
			traceText.indexOf("state=pending"),
		);
		expect(traceText.indexOf("state=pending")).toBeLessThan(
			traceText.indexOf("ran-one"),
		);
		expect(traceText.indexOf("state=pending")).toBeLessThan(
			traceText.indexOf("ran-two"),
		);
		expect(traceText).toContain(
			"-f state=success -f context=lapdog/one -f description=passed in 1s",
		);
	});

	test("TASK#5: a log-write failure after Checks ran does not leave them pending", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo(`checks:
  - name: instant
    command: echo instant
  - name: slow
    command: "sleep 0.3"
`);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-task5-"));
		const postLog = join(dir, "posts.log");
		await mkdir(join(repo.dir, ".git/lapdog"), { recursive: true });
		await writeFile(join(repo.dir, ".git/lapdog/attachments"), "blocked");
		const result = runChecks(repo, [], { GH_POST_LOG: postLog });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("ENOTDIR");
		const posts = await readFile(postLog, "utf8");
		for (const name of ["instant", "slow"]) {
			expect(posts).toContain(`state=pending -f context=lapdog/${name}`);
			expect(
				posts.match(new RegExp(`state=success .*context=lapdog/${name}`, "g")),
			).toHaveLength(1);
		}
		expect(posts).not.toContain("state=error");
	});

	test("the repository slug is resolved once per Run, not once per post", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: a\n    command: "echo a"\n  - name: b\n    command: "echo b"\n',
		);
		await installGitShim(repo, "count-slug");
		const slugLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-sig-")),
			"slug.log",
		);
		const result = runChecks(repo, [], { SLUG_LOG: slugLog });
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("posted 2 Commit Statuses");
		// One lookup serves all pending/result posts.
		expect(
			(await readIfPresent(slugLog)).split("\n").filter(Boolean),
		).toHaveLength(1);
	});

	test("a failed slug lookup is attempted exactly once and still fails the Run", async () => {
		const repo = await makeRepo();
		await installGitShim(repo, "count-slug");
		const slugLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-sig-")),
			"slug.log",
		);
		const result = runChecks(repo, [], { SLUG_LOG: slugLog, SLUG_FAIL: "1" });
		expect(result.status).toBe(1);
		// Today's failure shape: the posting error names the context and the fix.
		expect(result.stderr).toContain(
			"error: failed to post Commit Status lapdog/unit to GitHub; run gh auth login, then lapdog checks",
		);
		// The failed lookup is cached like a successful one: one invocation
		// across every post.
		expect(
			(await readIfPresent(slugLog)).split("\n").filter(Boolean),
		).toHaveLength(1);
	});

	test("runs --no-push against a commit already on the remote without pushing", async () => {
		const repo = await makeRepo();
		git(["push", "-q", "-u", "origin", "feature/login"], repo.dir);
		await installGitShim(repo, "record-push");
		const pushLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-no-push-")),
			"push.log",
		);
		const result = runChecks(repo, ["--no-push"], { NO_PUSH_LOG: pushLog });
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("posted 1 Commit Status to");
		expect(existsSync(pushLog)).toBe(false);
	});

	test("passes noninteractive git and gh environment variables", async () => {
		const repo = await makeRepo();
		await installGitShim(repo, "record-env");
		const gitLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-env-")),
			"git.log",
		);
		const ghLog = join(await mkdtemp(join(tmpdir(), "lapdog-env-")), "gh.log");
		const result = runChecks(repo, [], {
			GIT_ENV_LOG: gitLog,
			GH_ENV_LOG: ghLog,
		});
		expect(result.status).toBe(0);
		expect(
			(await readFile(gitLog, "utf8"))
				.split("\n")
				.filter(Boolean)
				.every((line) => line === "0|"),
		).toBe(true);
		expect(
			(await readFile(ghLog, "utf8"))
				.split("\n")
				.filter(Boolean)
				.every((line) => line === "0|"),
		).toBe(true);
	});

	test("reports partial posting failures without corrupting check totals", async () => {
		const repo = await makeRepo(
			"checks:\n  - name: a\n    command: echo a\n  - name: b\n    command: echo b\n",
		);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-post-")),
			"posts.log",
		);
		const result = runChecks(repo, [], {
			GH_FAIL_CONTEXT: "lapdog/b",
			GH_POST_LOG: postLog,
		});
		expect(result.status).toBe(1);
		expect(result.stdout).toContain(
			`posted 1 Commit Status to ${repo.remote.replace(/\.git$/, "")} ${repo.sha.slice(0, 7)}; all 2 Checks passed`,
		);
		expect(result.stderr).toContain(
			"error: failed to post Commit Status lapdog/b to GitHub; run gh auth login, then lapdog checks",
		);
		const posts = await readFile(postLog, "utf8");
		expect(posts).toContain("state=success");
		expect(posts).toContain("description=passed in 1s");
	});

	test("reports posting failures and exits one", async () => {
		const repo = await makeRepo();
		const result = runChecks(repo, [], { GH_POST_FAIL: "1" });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			"error: failed to post Commit Status lapdog/unit to GitHub; run gh auth login, then lapdog checks",
		);
		expect(result.stdout).not.toContain("posted 1 Commit Status");
	});

	test("a failed pending post fails the Run even when every Check passes", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: unit\n    command: "echo ok"\n',
		);
		const result = runChecks(repo, [], { GH_PENDING_FAIL: "1" });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			"error: failed to post Commit Status lapdog/unit to GitHub; run gh auth login, then lapdog checks",
		);
		expect(result.stdout).toContain("unit  passed");
		expect(result.stdout).toContain("posted 1 Commit Status to");
	});
});
