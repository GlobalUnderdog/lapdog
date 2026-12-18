import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dedent from "dedent";
import { describe, expect, test } from "vitest";
import {
	deadPid,
	installGitShim,
	lastPidIn,
	makeRepo,
	readIfPresent,
	runChecks,
	sleep,
	spawnChecks,
	waitUntil,
} from "./cli-helpers.ts";

describe("lapdog CLI contract: signals and interruption", () => {
	test("MC-02: SIGTERM kills running Checks, posts error/interrupted for unfinished ones, and exits 130", {
		timeout: 30000,
	}, async () => {
		// -j 2: first and stubborn run, second stays queued and must never
		// start once the Run is interrupted. stubborn ignores SIGTERM, so only
		// the SIGKILL escalation can end it before the exit.
		const config = `checks:
  - name: first
    command: "echo $$ > $READY/first.pid; sleep 9871"
  - name: stubborn
    command: "trap '' TERM; echo $$ > $READY/stubborn.pid; sleep 9871"
  - name: second
    command: "echo $$ > $READY/second.pid; sleep 9871"
`;
		const repo = await makeRepo(config);
		const ready = join(await mkdtemp(join(tmpdir(), "lapdog-mc02-")), "ready");
		await mkdir(ready);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-mc02-")),
			"posts.log",
		);
		const runner = spawnChecks(repo, ["-j", "2"], {
			READY: ready,
			GH_POST_LOG: postLog,
		});
		// Each pid file holds its Check's process-group leader pid: Checks
		// spawn detached, so the sh pid is the pgid.
		const pgidOf = async (name: string): Promise<number | undefined> => {
			const pid = Number(await readIfPresent(join(ready, `${name}.pid`)));
			return Number.isInteger(pid) && pid > 0 ? pid : undefined;
		};
		const deadGroup = (pgid: number) => {
			try {
				process.kill(-pgid, 0);
				return false;
			} catch {
				return true;
			}
		};
		let first: number | undefined;
		let stubborn: number | undefined;
		try {
			await waitUntil(async () => {
				first = await pgidOf("first");
				stubborn = await pgidOf("stubborn");
				return first !== undefined && stubborn !== undefined;
			});
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			// The queued Check never started.
			expect(existsSync(join(ready, "second.pid"))).toBe(false);
			// Every Check that posted pending but has no final result is
			// interrupted, including the never-started one.
			const posts = await readFile(postLog, "utf8");
			expect(posts).toContain(
				"-f state=error -f context=lapdog/first -f description=interrupted",
			);
			expect(posts).toContain(
				"-f state=error -f context=lapdog/stubborn -f description=interrupted",
			);
			expect(posts).toContain(
				"-f state=error -f context=lapdog/second -f description=interrupted",
			);
			expect(posts).not.toContain("state=success");
			expect(posts).not.toContain("state=failure");
			// Both running Checks are gone before the exit, the
			// SIGTERM-ignorer included.
			if (first !== undefined) expect(deadGroup(first)).toBe(true);
			if (stubborn !== undefined) expect(deadGroup(stubborn)).toBe(true);
		} finally {
			// Stop only processes this test started, by exact process-group id,
			// whether or not the assertions above passed. Re-read every pid
			// file at cleanup time: one can appear after the setup above
			// already gave up, and killing only the Runner would leave its
			// detached Check group alive.
			for (const name of ["first", "stubborn", "second"]) {
				const pgid = await pgidOf(name);
				if (pgid === undefined) continue;
				try {
					process.kill(-pgid, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("TASK#6: SIGHUP kills running Checks and posts interrupted statuses", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo(
			dedent(`
			checks:
			  - name: slow
			    command: "echo $$ > $READY/slow.pid; sleep 30"
		`),
		);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-task6-"));
		const ready = join(dir, "ready");
		await mkdir(ready);
		const postLog = join(dir, "posts.log");
		const runner = spawnChecks(repo, [], {
			READY: ready,
			GH_POST_LOG: postLog,
		});
		try {
			await waitUntil(async () => existsSync(join(ready, "slow.pid")));
			runner.child.kill("SIGHUP");
			expect(await runner.exited).toBe(130);
			expect(await readFile(postLog, "utf8")).toContain(
				"-f state=error -f context=lapdog/slow -f description=interrupted",
			);
		} finally {
			const pid = Number(await readIfPresent(join(ready, "slow.pid")));
			if (Number.isInteger(pid) && pid > 0) {
				try {
					process.kill(-pid, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("MC-42: a signal while results are posting lets the in-flight posts finish and exits 130 without error posts", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo(
			'checks:\n  - name: a\n    command: "echo a"\n  - name: b\n    command: "echo b"\n',
		);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-mc42-")),
			"posts.log",
		);
		// Wait until both result requests are in flight and no Check is running.
		const runner = spawnChecks(repo, [], {
			GH_POST_LOG: postLog,
			GH_POST_DELAY: "2",
		});
		await waitUntil(
			async () =>
				((await readIfPresent(postLog)).match(/state=success/g)?.length ??
					0) === 2,
		);
		runner.child.kill("SIGTERM");
		expect(await runner.exited).toBe(130);
		const posts = await readFile(postLog, "utf8");
		expect(posts.match(/state=success/g)).toHaveLength(2);
		expect(posts).toContain("-f context=lapdog/a");
		expect(posts).toContain("-f context=lapdog/b");
		expect(posts).not.toContain("state=error");
	});

	test("a signal waits for every in-flight pending post before posting interruptions", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo(
			'checks:\n  - name: a\n    command: "echo a"\n  - name: b\n    command: "echo b"\n',
		);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const postLog = join(dir, "posts.log");
		const applyLog = join(dir, "applies.log");
		// Pending posts take 3s and every other post is fast, so without
		// serializing the shutdown the interruption would land before the
		// in-flight pending and be overwritten by it.
		const runner = spawnChecks(repo, [], {
			GH_POST_LOG: postLog,
			GH_APPLY_LOG: applyLog,
			GH_PENDING_DELAY: "3",
		});
		try {
			await waitUntil(
				async () =>
					((await readIfPresent(postLog)).match(/state=pending/g)?.length ??
						0) === 2,
			);
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			const applies = await readIfPresent(applyLog);
			for (const name of ["a", "b"]) {
				const pending = applies.indexOf(
					`state=pending -f context=lapdog/${name}`,
				);
				const interrupted = applies.indexOf(
					`state=error -f context=lapdog/${name}`,
				);
				expect(pending).toBeGreaterThanOrEqual(0);
				expect(interrupted).toBeGreaterThan(pending);
			}
			expect(applies).not.toContain("state=success");
		} finally {
			runner.child.kill("SIGKILL");
		}
	});

	test("an interrupt after one Check completed posts its result, not just interrupted statuses", {
		timeout: 30000,
	}, async () => {
		const config = dedent(`
			checks:
			  - name: quick
			    command: "echo quick-done >> $TRACE"
			  - name: slow
			    command: "echo $$ > $READY/slow.pid; sleep 9871"
		`);
		const repo = await makeRepo(config);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const ready = join(dir, "ready");
		await mkdir(ready);
		const trace = join(dir, "trace.log");
		const postLog = join(dir, "posts.log");
		const applyLog = join(dir, "applies.log");
		const runner = spawnChecks(repo, [], {
			READY: ready,
			TRACE: trace,
			GH_POST_LOG: postLog,
			GH_APPLY_LOG: applyLog,
			GH_POST_DELAY: "1",
		});
		try {
			await waitUntil(
				async () =>
					(await readIfPresent(postLog)).includes(
						"state=success -f context=lapdog/quick",
					) && existsSync(join(ready, "slow.pid")),
			);
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			const posts = await readFile(postLog, "utf8");
			expect(posts).toContain(
				"-f state=success -f context=lapdog/quick -f description=passed in 1s",
			);
			expect(posts).toContain(
				"-f state=error -f context=lapdog/slow -f description=interrupted",
			);
			expect(
				posts.match(/state=success -f context=lapdog\/quick/g),
			).toHaveLength(1);
			expect(await readIfPresent(applyLog)).toContain(
				"state=success -f context=lapdog/quick",
			);
			// quick's pending was replaced by its result, in order.
			expect(
				posts.indexOf("state=pending -f context=lapdog/quick"),
			).toBeLessThan(posts.indexOf("state=success -f context=lapdog/quick"));
		} finally {
			const pgid = Number(await readIfPresent(join(ready, "slow.pid")));
			if (Number.isInteger(pgid) && pgid > 0) {
				try {
					process.kill(-pgid, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("a signal during a blocked push exits 130 immediately with nothing posted", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo();
		await installGitShim(repo, "slow-push");
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const pushPidFile = join(dir, "push.pid");
		const postLog = join(dir, "posts.log");
		const applyLog = join(dir, "applies.log");
		const runner = spawnChecks(repo, [], {
			GH_POST_LOG: postLog,
			GH_APPLY_LOG: applyLog,
			SLOW_PUSH_PID: pushPidFile,
		});
		try {
			// The push is blocked in the shim's sleep 30.
			await waitUntil(async () => (await lastPidIn(pushPidFile)) !== undefined);
			const signaled = Date.now();
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			expect(Date.now() - signaled).toBeLessThan(2000);
			// No Check ran and no status was requested or applied.
			expect(await readIfPresent(postLog)).toBe("");
			expect(await readIfPresent(applyLog)).toBe("");
			// The blocked push child died with the Runner, not after it.
			const pushPid = await lastPidIn(pushPidFile);
			if (pushPid !== undefined) expect(deadPid(pushPid)).toBe(true);
		} finally {
			const pushPid = await lastPidIn(pushPidFile);
			if (pushPid !== undefined) {
				try {
					process.kill(pushPid, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("a blocked repoSlug git child dies before the signal exit", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo();
		await installGitShim(repo, "block-git");
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const pidFile = join(dir, "blocked.pid");
		const runner = spawnChecks(repo, [], {
			BLOCK_GIT_ARGS: "remote.origin.url",
			BLOCKED_GIT_PID: pidFile,
		});
		try {
			// The slug lookup inside statuses() blocks after the push.
			await waitUntil(async () => (await lastPidIn(pidFile)) !== undefined);
			runner.child.kill("SIGTERM");
			await sleep(300);
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			const blocked = await lastPidIn(pidFile);
			if (blocked !== undefined) expect(deadPid(blocked)).toBe(true);
		} finally {
			const blocked = await lastPidIn(pidFile);
			if (blocked !== undefined) {
				try {
					process.kill(blocked, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("a blocked preflight git child dies with the early signal handler", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo();
		await installGitShim(repo, "block-git");
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const pidFile = join(dir, "blocked.pid");
		const runner = spawnChecks(repo, [], {
			BLOCK_GIT_ARGS: "--porcelain",
			BLOCKED_GIT_PID: pidFile,
		});
		try {
			// The very first preflight call (git status --porcelain) blocks.
			await waitUntil(async () => (await lastPidIn(pidFile)) !== undefined);
			const signaled = Date.now();
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			expect(Date.now() - signaled).toBeLessThan(2000);
			const blocked = await lastPidIn(pidFile);
			if (blocked !== undefined) expect(deadPid(blocked)).toBe(true);
		} finally {
			const blocked = await lastPidIn(pidFile);
			if (blocked !== undefined) {
				try {
					process.kill(blocked, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("the early exit waits, bounded, for killed children to close", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo();
		await installGitShim(repo, "block-git");
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const pidFile = join(dir, "blocked.pid");
		const heldPidFile = join(dir, "held.pid");
		const runner = spawnChecks(repo, [], {
			BLOCK_GIT_ARGS: "--porcelain",
			BLOCKED_GIT_PID: pidFile,
			BLOCK_GIT_HOLD: "1",
			HELD_PID: heldPidFile,
		});
		try {
			await waitUntil(async () => (await lastPidIn(pidFile)) !== undefined);
			// The blocked child also left a grandchild OUTSIDE its process
			// group holding the Runner's pipes: the group SIGKILL ends the
			// tracked shell, but its stdio cannot drain until the grandchild
			// exits, so the wait must run to its bound before the exit.
			await waitUntil(async () => (await lastPidIn(heldPidFile)) !== undefined);
			const signaled = Date.now();
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			const elapsed = Date.now() - signaled;
			expect(elapsed).toBeGreaterThanOrEqual(2500);
			// The bound, not the pipe holder, ends the wait: no hang.
			expect(elapsed).toBeLessThan(8000);
			const blocked = await lastPidIn(pidFile);
			if (blocked !== undefined) expect(deadPid(blocked)).toBe(true);
		} finally {
			for (const file of [pidFile, heldPidFile]) {
				const pid = await lastPidIn(file);
				if (pid === undefined) continue;
				try {
					process.kill(pid, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("the stateful signal handler is installed before the early one is removed", async () => {
		const repo = await makeRepo();
		const swapLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-sig-")),
			"swap.log",
		);
		const result = runChecks(repo, [], { LAPDOG_SWAP_LOG: swapLog });
		expect(result.status).toBe(0);
		const swap = (await readFile(swapLog, "utf8")).trim().split("\n");
		expect(swap.indexOf("stateful-installed")).toBeGreaterThanOrEqual(0);
		expect(swap.indexOf("early-removed")).toBeGreaterThan(
			swap.indexOf("stateful-installed"),
		);
	});
});
